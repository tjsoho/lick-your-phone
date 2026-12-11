/**
 * ONE PASS OF THE CHASE.
 *
 * The cron calls this every hour at half past. Most hours it finds nothing
 * due and writes nothing. At 9:30 on a Sydney working morning it finds the
 * day's reminders and sends them.
 *
 * The order inside matters more than anything else in the feature:
 *
 *   1. Check all three templates render. If one is broken, send nothing.
 *   2. Look at every proposal in play and do the bookkeeping: enrol the new
 *      ones, restart the ones who have signed, stop the ones who are done.
 *   3. For each email that is due: read the proposal again, render the
 *      email, CLAIM the row, write the ledger, and only then call Make.
 *
 * Claiming before sending is the opposite of what the offer reminder does,
 * and on purpose. A reminder that fails and is not retried is a nuisance. A
 * reminder sent twice, or sent to somebody who signed in the meantime, is
 * the outcome the agency is most afraid of. So a failed send is written on
 * the ledger for a person to see, and is never sent again on its own.
 *
 * A dry run goes through the same steps and writes nothing at all.
 */

import { createAdminClient } from "@/utils/server";
import { getAppUrl } from "@/lib/app-url";
import { logAuditEvent } from "@/lib/audit-service";
import {
  sendFollowUpAlertToMake,
  sendFollowUpToMake,
} from "@/lib/make-webhook";
import {
  alertDueDate,
  alertTaskTitle,
  checkFollowUpTemplates,
  decide,
  firstNameOf,
  FOLLOWUP_TEMPLATE_KEYS,
  formatSydney,
  outstandingStep,
  renderFollowUpEmail,
  type FollowUpMergeValues,
  type FollowUpStage,
  type FollowUpTemplateKey,
  type KnownUser,
  type ResolvedRep,
} from "@/lib/followups";
import {
  applyBookkeeping,
  claimFollowUpAlert,
  claimFollowUpSend,
  furthestSlideTitle,
  loadChaseProposals,
  loadFollowUpRow,
  loadFollowUpRows,
  loadKnownUsers,
  releaseFollowUpAlert,
  repFor,
  stopFollowUpRow,
  type Admin,
  type ChaseProposal,
  type FollowUpRow,
} from "@/lib/followup-store";

/** The most emails one pass will send. The rest wait for the next hour. */
export const BATCH_CAP = 50;

/** A breath between sends, so Make is not handed fifty at once. */
const PAUSE_MS = 200;

/** Stop starting new sends after this long. The function is cut off at 60s. */
const TIME_BUDGET_MS = 45_000;

/** Statuses a chase can start from. Everything else is finished or not begun. */
const IN_PLAY = ["sent", "signed"];

interface Line {
  proposalId: string;
  business: string;
  note: string;
}

interface SendLine {
  proposalId: string;
  business: string;
  to: string;
  step: number;
  stage: FollowUpStage;
  template: FollowUpTemplateKey;
  subject: string;
  signedBy: string;
  nextDue: string | null;
  error?: string;
}

interface AlertLine {
  proposalId: string;
  business: string;
  taskTitle: string;
  dueDate: string;
  assignee: string;
  error?: string;
}

export interface RunReport {
  dry: boolean;
  /** The moment this pass treated as now, and the same in Sydney words. */
  ranAt: string;
  sydneyTime: string;
  message: string;
  /** Set when the whole run was refused. Nothing was sent. */
  refused?: "templates" | "app-url";
  problems?: string[];
  enrolled: Line[];
  restarted: Line[];
  stopped: Line[];
  pushedBack: Line[];
  /** In a dry run: what would have been sent. */
  sent: SendLine[];
  failed: SendLine[];
  alerts: AlertLine[];
  alertsFailed: AlertLine[];
  /** Proposals a person should look at, such as one with no email address. */
  needsAttention: Line[];
  /** Due, but over the cap or out of time. They go next hour. */
  deferred: number;
  errors: Line[];
}

interface Template {
  key: string;
  subject: string;
  body_html: string;
  enabled: boolean;
}

interface Queued {
  proposal: ChaseProposal;
  row: FollowUpRow;
  step: 1 | 2 | 3;
  stage: FollowUpStage;
}

const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

const isLoopback = (url: string) =>
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(url);

/** "Tuesday 15 December", from a plain date. */
function dateInWords(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "UTC",
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date(Date.UTC(y, m - 1, d, 12)));
}

function mergeValues(
  proposal: ChaseProposal,
  stage: FollowUpStage,
  rep: ResolvedRep,
  appUrl: string,
): FollowUpMergeValues {
  const [first, ...rest] = proposal.contactName.trim().split(/\s+/);
  const portal = `${appUrl}/portal/${proposal.token}`;
  return {
    first_name: first ?? "",
    last_name: rest.join(" "),
    client_email: proposal.facts.clientEmail ?? "",
    business_name: proposal.businessName,
    outstanding_step: outstandingStep(stage),
    portal_link: portal,
    portal_url: portal,
    rep_name: rep.firstName,
    unsubscribe_url: `${appUrl}/followups/unsubscribe/${proposal.token}`,
  };
}

function alertFor(
  proposal: ChaseProposal,
  stage: FollowUpStage,
  rep: ResolvedRep,
  now: Date,
) {
  const first = firstNameOf(proposal.contactName) || "the client";
  const dueDate = alertDueDate(now);
  return {
    taskTitle: alertTaskTitle(first, proposal.businessName, stage),
    dueDate,
    slackText:
      `${first} at ${proposal.businessName} has had three reminders and has ` +
      `not finished (${outstandingStep(stage)}). ${rep.name} to call by ` +
      `${dateInWords(dueDate)}.`,
  };
}

/**
 * Tell the team, once, that the emails have run out.
 *
 * Claimed before it is sent, like the emails. Unlike the emails the claim
 * is handed back if Make refuses, so the next pass tries again: a second
 * task in ClickUp is a small nuisance, and a call nobody was asked to make
 * is the whole point of the chase lost.
 */
async function raiseAlert(
  admin: Admin,
  proposal: ChaseProposal,
  stage: FollowUpStage,
  rep: ResolvedRep,
  appUrl: string,
  now: Date,
): Promise<{ line: AlertLine; ok: boolean } | null> {
  if (!(await claimFollowUpAlert(admin, proposal.id, stage, now))) return null;

  const alert = alertFor(proposal, stage, rep, now);
  const line: AlertLine = {
    proposalId: proposal.id,
    business: proposal.businessName,
    taskTitle: alert.taskTitle,
    dueDate: alert.dueDate,
    assignee: rep.name,
  };

  const result = await sendFollowUpAlertToMake({
    proposalId: proposal.id,
    stage,
    taskTitle: alert.taskTitle,
    dueDate: alert.dueDate,
    outstandingStep: outstandingStep(stage),
    businessName: proposal.businessName,
    contactName: proposal.contactName,
    clientEmail: proposal.facts.clientEmail ?? "",
    repName: rep.name,
    repEmail: rep.email,
    firstViewedAt: proposal.facts.firstViewedAt,
    lastViewedAt: proposal.facts.lastViewedAt,
    furthestSlideTitle: await furthestSlideTitle(
      admin,
      proposal.id,
      proposal.furthestPage,
    ),
    proposalUrl: `${appUrl}/admin/proposals/${proposal.id}`,
    portalUrl: `${appUrl}/portal/${proposal.token}`,
    slackText: alert.slackText,
  });

  if (!result.ok) {
    await releaseFollowUpAlert(admin, proposal.id);
    return { line: { ...line, error: result.error }, ok: false };
  }

  await stopFollowUpRow(admin, proposal.id, "finished");
  await logAuditEvent(
    proposal.id,
    "FOLLOWUP_ALERT_RAISED",
    { taskTitle: alert.taskTitle, dueDate: alert.dueDate, assignee: rep.name },
    { actorType: "system" },
  );
  return { line, ok: true };
}

export async function runFollowUps(options: {
  dry: boolean;
  now: Date;
  /**
   * Keep the pass to these proposals and look at nothing else. It is how a
   * test proposal can be walked through its three emails on a made-up
   * clock without a real client's chase moving by a single step.
   */
  only?: string[];
}): Promise<RunReport> {
  const { dry, now } = options;
  const only = options.only?.length ? [...new Set(options.only)] : null;
  const started = Date.now();
  const nowIso = now.toISOString();
  const admin = await createAdminClient();

  const report: RunReport = {
    dry,
    ranAt: nowIso,
    sydneyTime: formatSydney(now),
    message: dry
      ? "Dry run. Nothing was sent and nothing was written."
      : "Follow-ups run.",
    enrolled: [],
    restarted: [],
    stopped: [],
    pushedBack: [],
    sent: [],
    failed: [],
    alerts: [],
    alertsFailed: [],
    needsAttention: [],
    deferred: 0,
    errors: [],
  };

  // 1. The templates, before anything else.
  const { data: templateRows, error: templateErr } = await admin
    .from("email_templates")
    .select("key, subject, body_html, enabled")
    .in("key", [...FOLLOWUP_TEMPLATE_KEYS]);
  if (templateErr) throw new Error(templateErr.message);
  const templates = (templateRows ?? []) as Template[];

  const problems = checkFollowUpTemplates(templates);
  if (problems.length > 0) {
    console.error("[followups] run refused, the templates do not render:", problems);
    return {
      ...report,
      refused: "templates",
      problems,
      message: "Refused. A follow-up template is missing or does not render, so nothing was sent.",
    };
  }

  // A live run from a laptop would email clients a link to localhost.
  const appUrl = await getAppUrl();
  if (!dry && isLoopback(appUrl)) {
    console.error(`[followups] run refused, the app address is ${appUrl}`);
    return {
      ...report,
      refused: "app-url",
      problems: [`The app address resolved to ${appUrl}, which a client cannot open.`],
      message: "Refused. The links in the emails would not work, so nothing was sent.",
    };
  }

  // 2. Everything in play, plus any row that is due on a proposal that has
  //    since left the pipeline. Those are the ones a hook missed, and this
  //    is where they get closed.
  let proposals: ChaseProposal[];
  if (only) {
    // Named proposals, whatever their status. Nothing else is read.
    proposals = await loadChaseProposals(admin, { ids: only });
  } else {
    const pipeline = await loadChaseProposals(admin, { statuses: IN_PLAY, limit: 500 });
    const seen = new Set(pipeline.map((p) => p.id));

    const { data: dueRows, error: dueErr } = await admin
      .from("proposal_followups")
      .select("proposal_id")
      .is("stopped_at", null)
      .lte("next_due_at", nowIso)
      .order("next_due_at", { ascending: true })
      .limit(200);
    if (dueErr) throw new Error(dueErr.message);

    const strays = (dueRows ?? [])
      .map((r) => r.proposal_id as string)
      .filter((id) => !seen.has(id));
    proposals = strays.length
      ? [...pipeline, ...(await loadChaseProposals(admin, { ids: strays }))]
      : pipeline;
  }

  const rows = await loadFollowUpRows(
    admin,
    proposals.map((p) => p.id),
  );

  const queue: Queued[] = [];
  const alertQueue: Array<{ proposal: ChaseProposal; row: FollowUpRow }> = [];

  for (const proposal of proposals) {
    const line = (note: string): Line => ({
      proposalId: proposal.id,
      business: proposal.businessName,
      note,
    });

    try {
      let row = rows.get(proposal.id) ?? null;

      // A proposal can need two things in one pass: enrolled, then sent.
      // Three rounds is one more than that ever takes.
      for (let round = 0; round < 3; round++) {
        const decision = decide(proposal.facts, row, now);

        if (decision.action === "enrol" || decision.action === "restage") {
          if (!dry) {
            const wrote = await applyBookkeeping(admin, proposal.id, row, decision);
            // Somebody else got there first. Leave it for the next pass.
            if (!wrote) break;
          }
          (decision.action === "enrol" ? report.enrolled : report.restarted).push(
            line(
              `${outstandingStep(decision.stage)} outstanding, Email 1 due ${formatSydney(decision.nextDueAt)}`,
            ),
          );
          row = {
            proposalId: proposal.id,
            stage: decision.stage,
            step: 0,
            anchorAt: decision.anchorAt.toISOString(),
            nextDueAt: decision.nextDueAt.toISOString(),
            lastSentAt: row?.lastSentAt ?? null,
            stoppedAt: null,
            stopReason: null,
            stoppedBy: null,
            repId: row?.repId ?? null,
            alertRaisedAt: null,
          };
          continue;
        }

        if (decision.action === "stop" || decision.action === "finish") {
          if (!dry) await applyBookkeeping(admin, proposal.id, row, decision);
          report.stopped.push(
            line(decision.action === "stop" ? decision.reason : "finished"),
          );
        } else if (decision.action === "reschedule") {
          if (!dry) await applyBookkeeping(admin, proposal.id, row, decision);
          report.pushedBack.push(
            line(`${decision.why}, now due ${formatSydney(decision.nextDueAt)}`),
          );
          if (decision.why === "no_email") {
            report.needsAttention.push(line("No email address on file for this client."));
          }
        } else if (decision.action === "send" && row) {
          queue.push({ proposal, row, step: decision.step, stage: decision.stage });
        } else if (decision.action === "alert" && row) {
          alertQueue.push({ proposal, row });
        } else if (decision.action === "skip" && decision.why === "no_email") {
          report.needsAttention.push(line("No email address on file for this client."));
        }
        break;
      }
    } catch (err) {
      report.errors.push(line((err as Error).message));
    }
  }

  // 3. The sends. Oldest first, so a long queue is fair.
  queue.sort((a, b) => a.row.nextDueAt.localeCompare(b.row.nextDueAt));
  const batch = queue.slice(0, BATCH_CAP);
  report.deferred = queue.length - batch.length;

  const users: KnownUser[] =
    batch.length || alertQueue.length ? await loadKnownUsers(admin) : [];

  for (let i = 0; i < batch.length; i++) {
    const item = batch[i];
    const baseLine = { proposalId: item.proposal.id, business: item.proposal.businessName };

    if (!dry && Date.now() - started > TIME_BUDGET_MS) {
      report.deferred += batch.length - i;
      break;
    }

    try {
      let proposal = item.proposal;
      let row = item.row;

      if (!dry) {
        // Read again, immediately before claiming. Minutes may have passed
        // since the list was built, and a signature takes one second.
        const [fresh] = await loadChaseProposals(admin, { ids: [proposal.id] });
        const freshRow = await loadFollowUpRow(admin, proposal.id);
        if (!fresh || !freshRow) {
          report.pushedBack.push({
            ...baseLine,
            note: "Gone while the run was in progress. Nothing sent.",
          });
          continue;
        }
        proposal = fresh;
        row = freshRow;
      }

      const decision = decide(proposal.facts, row, now);
      if (
        decision.action !== "send" ||
        decision.step !== item.step ||
        decision.stage !== item.stage
      ) {
        report.pushedBack.push({
          ...baseLine,
          note: "Changed while the run was in progress. Left for the next pass.",
        });
        continue;
      }
      const nextDue = decision.nextDueAt;

      const rep = repFor(proposal, row, users);
      const templateKey = decision.templateKey;
      const template = templates.find((t) => t.key === templateKey)!;
      const values = mergeValues(proposal, item.stage, rep, appUrl);

      // Rendered before the claim. If this client's own details cannot be
      // put into the email, nothing has been used up by finding that out.
      const email = renderFollowUpEmail(template, values);

      const sendLine: SendLine = {
        ...baseLine,
        to: values.client_email,
        step: item.step,
        stage: item.stage,
        template: templateKey,
        subject: email.subject,
        signedBy: rep.name,
        nextDue: nextDue ? formatSydney(nextDue) : null,
      };

      if (dry) {
        report.sent.push(sendLine);
        if (item.step === 3) {
          const alert = alertFor(proposal, item.stage, rep, now);
          report.alerts.push({
            ...baseLine,
            taskTitle: alert.taskTitle,
            dueDate: alert.dueDate,
            assignee: rep.name,
          });
        }
        continue;
      }

      // THE CLAIM. Only a row still at the step we read, in the stage we
      // read, not stopped and actually due, can be moved on. If two runs
      // overlap, one of them matches nothing and sends nothing.
      const won = await claimFollowUpSend(admin, proposal.id, {
        step: item.step,
        stage: item.stage,
        now,
        nextDueAt: nextDue,
      });
      if (!won) {
        report.pushedBack.push({
          ...baseLine,
          note: "Another run claimed it first. Nothing sent from this one.",
        });
        continue;
      }

      // The ledger is the second lock: one row per proposal, stage and
      // step, enforced by the database. If the claim were ever loosened,
      // this insert would still refuse a repeat, and nothing is sent.
      const { data: ledger, error: ledgerErr } = await admin
        .from("proposal_followup_sends")
        .insert({
          proposal_id: proposal.id,
          step: item.step,
          stage: item.stage,
          to_email: values.client_email,
          rep_email: rep.email,
          subject: email.subject,
          webhook_status: "pending",
          sent_at: nowIso,
        })
        .select("id")
        .single();
      if (ledgerErr || !ledger) {
        report.errors.push({
          ...baseLine,
          note: `Email ${item.step} was already on the ledger, so it was not sent again.`,
        });
        continue;
      }

      const result = await sendFollowUpToMake({
        proposalId: proposal.id,
        step: item.step,
        stage: item.stage,
        templateKey,
        businessName: proposal.businessName,
        contactName: proposal.contactName,
        clientEmail: values.client_email,
        repName: rep.name,
        repEmail: rep.email,
        subject: email.subject,
        html: email.html,
        portalUrl: values.portal_url,
        unsubscribeUrl: values.unsubscribe_url,
        sentAt: nowIso,
      });

      await admin
        .from("proposal_followup_sends")
        .update({
          webhook_status: result.ok ? "sent" : "failed",
          webhook_error: result.ok ? null : result.error,
        })
        .eq("id", ledger.id);

      await logAuditEvent(
        proposal.id,
        "FOLLOWUP_SENT",
        {
          step: item.step,
          stage: item.stage,
          toEmail: values.client_email,
          subject: email.subject,
          repName: rep.name,
          delivered: result.ok,
          ...(result.ok ? {} : { error: result.error }),
        },
        { actorType: "system" },
      );

      if (result.ok) report.sent.push(sendLine);
      else report.failed.push({ ...sendLine, error: result.error });

      // The same pass as Email 3, as the agency asked. It goes whether or
      // not the email got through: if anything, a third reminder that
      // failed is more reason for the rep to call, not less.
      if (item.step === 3) {
        const raised = await raiseAlert(admin, proposal, item.stage, rep, appUrl, now);
        if (raised) (raised.ok ? report.alerts : report.alertsFailed).push(raised.line);
      }

      await sleep(PAUSE_MS);
    } catch (err) {
      report.errors.push({ ...baseLine, note: (err as Error).message });
    }
  }

  // 4. Alerts left over from an earlier pass, where Email 3 went but the
  //    team could not be told at the time.
  for (const { proposal, row } of alertQueue) {
    try {
      const rep = repFor(proposal, row, users);
      if (dry) {
        const alert = alertFor(proposal, row.stage, rep, now);
        report.alerts.push({
          proposalId: proposal.id,
          business: proposal.businessName,
          taskTitle: alert.taskTitle,
          dueDate: alert.dueDate,
          assignee: rep.name,
        });
        continue;
      }
      const raised = await raiseAlert(admin, proposal, row.stage, rep, appUrl, now);
      if (raised) (raised.ok ? report.alerts : report.alertsFailed).push(raised.line);
    } catch (err) {
      report.errors.push({
        proposalId: proposal.id,
        business: proposal.businessName,
        note: (err as Error).message,
      });
    }
  }

  return report;
}
