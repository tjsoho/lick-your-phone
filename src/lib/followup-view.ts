/**
 * WHAT THE FOLLOW-UPS CARD SAYS, WORKED OUT ON THE SERVER.
 *
 * The card on the proposal page is deliberately thin. Every sentence it
 * shows is decided here, from the same rules the cron uses, so the screen
 * and the automation cannot disagree about when the next email goes or why
 * a chase has stopped. Dates are turned into words here too, in Sydney
 * time, which keeps the browser's own time zone out of it.
 */

import { createAdminClient } from "@/utils/server";
import { FOLLOWUP_FROM_EMAIL } from "@/lib/make-webhook";
import {
  blockerFor,
  enrolmentHold,
  displayDueAt,
  formatSydney,
  MANUAL_STOP_REASONS,
  outstandingStep,
  stageFor,
  STOP_REASON_LABELS,
  type ManualStopReason,
  type RepSource,
  type StopReason,
} from "@/lib/followups";
import {
  loadChaseProposals,
  loadFollowUpRow,
  loadKnownUsers,
  repFor,
} from "@/lib/followup-store";

export type FollowUpTone = "running" | "stopped" | "done" | "idle" | "warning";

export interface FollowUpView {
  /** False while FOLLOWUPS_ENABLED is off, or the team's switch is. The card says so. */
  switchedOn: boolean;
  /** True when it is the team's own switch, on Email Templates, that is off. */
  offInPortal: boolean;
  tone: FollowUpTone;
  headline: string;
  detail: string | null;
  /** "your agreement" or "your onboarding form". Null once there is nothing. */
  outstanding: string | null;
  /** How many of the three have gone in this stage. Null with no chase. */
  emailsSent: number | null;
  canStop: boolean;
  canResume: boolean;
  completedTicked: boolean;
  canTickCompleted: boolean;
  /** Who ticked or stopped it, and when, in words. */
  stoppedLine: string | null;
  rep: {
    name: string;
    /** Where the name came from, to follow the name after a comma. */
    because: string;
    overrideId: string | null;
    canChange: boolean;
    choices: Array<{ id: string; name: string }>;
  };
  sends: Array<{
    id: string;
    label: string;
    when: string;
    to: string;
    subject: string;
    status: "sent" | "failed" | "pending";
    error: string | null;
  }>;
  replyTo: string;
}

const REP_BECAUSE: Record<RepSource, string> = {
  override: "chosen for these emails",
  sales_rep: "the sales rep on this proposal",
  creator: "the person who created this proposal",
  default: "used because nobody on this proposal has a name on file",
};

/** Why nothing is being sent, for the reasons that are not a stop. */
const ON_HOLD: Record<string, string> = {
  not_sent: "The chase begins when the proposal is sent.",
  no_email: "There is no email address on file for this client.",
  agency_address:
    "The client email is one of our own addresses, so this is treated as a test and never chased.",
  reminders_off:
    "Reminders are switched off, so this proposal has not been started on them.",
  before_switch_on:
    "This proposal was sent before reminders were switched on, so it is not chased.",
};

const AUTO_STOPS: Record<"completed" | "superseded" | "unsubscribed", string> = {
  completed: "The client has finished, so there is nothing to chase.",
  superseded: "This proposal has been replaced, so it is not chased.",
  unsubscribed: "The client asked us to stop these reminders.",
};

const STAGE_WORDS: Record<string, string> = {
  unsigned: "agreement",
  awaiting_onboarding: "onboarding form",
};

export async function loadFollowUpView(proposalId: string): Promise<FollowUpView | null> {
  const admin = await createAdminClient();
  const [proposal] = await loadChaseProposals(admin, { ids: [proposalId] });
  if (!proposal) return null;

  const [row, users, { data: ledger }] = await Promise.all([
    loadFollowUpRow(admin, proposalId),
    loadKnownUsers(admin),
    admin
      .from("proposal_followup_sends")
      .select("id, step, stage, to_email, subject, webhook_status, webhook_error, sent_at")
      .eq("proposal_id", proposalId)
      .order("sent_at", { ascending: true }),
  ]);

  const now = new Date();
  const facts = proposal.facts;
  const blocker = blockerFor(facts);
  const stage = stageFor(facts);
  const rep = repFor(proposal, row, users);
  const nameOf = (id: string | null) =>
    users.find((u) => u.id === id)?.name?.trim() || null;

  let tone: FollowUpTone = "idle";
  let headline = "Not started";
  let detail: string | null = null;
  let stoppedLine: string | null = null;

  if (!row) {
    if (blocker?.kind === "stop") {
      tone = "done";
      headline = "Nothing to chase";
      detail = AUTO_STOPS[blocker.reason];
    } else if (blocker) {
      detail = ON_HOLD[blocker.why];
    } else {
      const hold = enrolmentHold(facts);
      detail = hold
        ? ON_HOLD[hold]
        : "This proposal will be picked up at the next hourly run.";
    }
  } else if (row.stoppedAt) {
    const reason = (row.stopReason ?? "other") as StopReason;
    const who = nameOf(row.stoppedBy);
    tone = reason === "completed" || reason === "completed_manually" ? "done" : "stopped";
    headline = STOP_REASON_LABELS[reason] ?? "Stopped";
    if (reason === "finished") {
      tone = "done";
      detail = `No more emails will go. ${rep.name} has a task to call the client.`;
    } else {
      detail =
        reason === "completed_manually"
          ? "No more emails will go. Untick the box below to start them again."
          : "No more emails will go unless it is resumed.";
      if (reason === "completed" || reason === "superseded" || reason === "unsubscribed") {
        detail = AUTO_STOPS[reason];
      }
    }
    stoppedLine = `${reason === "completed_manually" ? "Ticked" : "Stopped"}${who ? ` by ${who}` : ""} on ${formatSydney(row.stoppedAt)}.`;
  } else if (blocker?.kind === "stop") {
    tone = "stopped";
    headline = "Stopping";
    detail = `${AUTO_STOPS[blocker.reason]} Nothing more will go.`;
  } else if (blocker) {
    tone = "warning";
    headline = "On hold";
    detail = ON_HOLD[blocker.why];
  } else if (row.step >= 3) {
    tone = "warning";
    headline = "All three emails have gone";
    detail =
      "The task for the rep has not got through yet. It is tried again every hour.";
  } else {
    tone = "running";
    const next = row.step + 1;
    const due = displayDueAt(facts, row);
    headline =
      due && due.getTime() > now.getTime()
        ? `Email ${next} of 3 goes ${formatSydney(due)}`
        : `Email ${next} of 3 is due`;
    detail =
      due && due.getTime() > now.getTime()
        ? next === 1
          ? "This moves back if the client opens their link before then."
          : null
        : "It goes at the next half past the hour, between 8am and 7pm on a working day.";
  }

  const complete = blocker?.kind === "stop" && blocker.reason === "completed";
  const replaced = blocker?.kind === "stop" && blocker.reason === "superseded";
  const ticked = row?.stopReason === "completed_manually";
  const stoppedByPerson =
    Boolean(row?.stoppedAt) &&
    MANUAL_STOP_REASONS.includes(row?.stopReason as ManualStopReason);

  return {
    switchedOn:
      process.env.FOLLOWUPS_ENABLED === "true" && facts.remindersOn !== false,
    offInPortal: facts.remindersOn === false,
    tone,
    headline,
    detail,
    outstanding: complete || replaced ? null : outstandingStep(stage),
    emailsSent: row ? row.step : null,
    canStop: !row?.stoppedAt && blocker?.kind !== "stop",
    canResume:
      stoppedByPerson &&
      blocker?.kind !== "stop" &&
      !(row && row.step >= 3 && row.alertRaisedAt),
    completedTicked: ticked,
    canTickCompleted: ticked || !(complete || replaced),
    stoppedLine,
    rep: {
      name: rep.name,
      because: REP_BECAUSE[rep.source],
      overrideId: row?.repId ?? null,
      canChange: Boolean(row),
      choices: users
        .filter((u) => u.name?.trim())
        .map((u) => ({ id: u.id, name: u.name!.trim() }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    },
    sends: (ledger ?? []).map((s) => ({
      id: s.id as string,
      label: `Email ${s.step}, ${STAGE_WORDS[s.stage as string] ?? s.stage}`,
      when: formatSydney(s.sent_at as string),
      to: (s.to_email as string | null) ?? "",
      subject: (s.subject as string | null) ?? "",
      status:
        s.webhook_status === "sent"
          ? "sent"
          : s.webhook_status === "failed"
            ? "failed"
            : "pending",
      error: (s.webhook_error as string | null) ?? null,
    })),
    replyTo: FOLLOWUP_FROM_EMAIL,
  };
}
