/**
 * THE CHASE, WHERE IT MEETS THE DATABASE.
 *
 * `followups.ts` decides. This file reads what it needs to decide with and
 * writes down what it decided. The cron, the admin actions and the hooks in
 * signing, onboarding and sending all come through here, so there is one
 * way a chase row is created, moved or stopped.
 *
 * Deliberately NOT a "use server" file. Everything exported from one of
 * those can be called from a browser, and nothing here checks who is
 * asking. The actions that do check live in `server-actions/followups.ts`.
 *
 * Every write is guarded by the state it expects to find. Two cron runs, or
 * a cron run and a person pressing Stop in the same second, cannot both
 * win: the database decides, and the loser changes nothing.
 */

import { createAdminClient } from "@/utils/server";
import { logAuditEvent } from "@/lib/audit-service";
import { dueAfterBusinessDays } from "@/lib/business-days";
import {
  blockerFor,
  decide,
  EMAIL_1_AFTER_DAYS,
  nextMorning,
  resolveRep,
  stageFor,
  type Decision,
  type FollowUpStage,
  type FollowUpState,
  type KnownUser,
  type ProposalFacts,
  type ResolvedRep,
  type StopReason,
} from "@/lib/followups";

export type Admin = Awaited<ReturnType<typeof createAdminClient>>;

/** One `proposal_followups` row, with the columns the app reads. */
export interface FollowUpRow extends FollowUpState {
  proposalId: string;
  lastSentAt: string | null;
  stoppedBy: string | null;
  repId: string | null;
}

/** A proposal with everything a chase needs, already resolved. */
export interface ChaseProposal {
  id: string;
  token: string;
  facts: ProposalFacts;
  /** The person, for "Hi Jane". */
  contactName: string;
  /** The venue, or the client where there is no venue. */
  businessName: string;
  clientId: string | null;
  salesRepId: string | null;
  createdBy: string | null;
  furthestPage: number | null;
}

const ROW_COLUMNS =
  "proposal_id, stage, step, anchor_at, next_due_at, last_sent_at, stopped_at, stop_reason, stopped_by, rep_id, alert_raised_at";

const PROPOSAL_COLUMNS = `id, token, status, sent_at, signed_at, first_viewed_at,
  last_viewed_at, furthest_page, offer_reminder_sent_at, signer_email,
  sales_rep_id, created_by, client_id,
  client:clients!client_id ( name, contact_name, email, followups_unsubscribed_at ),
  venue:venues!venue_id ( name )`;

/** Long lists of ids go in a URL, and a URL has a length. */
const CHUNK = 100;

function chunks<T>(list: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
  return out;
}

// The admin client carries no generated types, so rows arrive untyped.
// These are the shapes the selects above actually return.
interface RawRow {
  proposal_id: string;
  stage: string;
  step: number;
  anchor_at: string;
  next_due_at: string;
  last_sent_at: string | null;
  stopped_at: string | null;
  stop_reason: string | null;
  stopped_by: string | null;
  rep_id: string | null;
  alert_raised_at: string | null;
}

interface RawProposal {
  id: string;
  token: string;
  status: string | null;
  sent_at: string | null;
  signed_at: string | null;
  first_viewed_at: string | null;
  last_viewed_at: string | null;
  furthest_page: number | null;
  offer_reminder_sent_at: string | null;
  signer_email: string | null;
  sales_rep_id: string | null;
  created_by: string | null;
  client_id: string | null;
  client: {
    name: string | null;
    contact_name: string | null;
    email: string | null;
    followups_unsubscribed_at: string | null;
  } | null;
  venue: { name: string | null } | null;
}

function toRow(r: RawRow): FollowUpRow {
  return {
    proposalId: r.proposal_id,
    stage: r.stage as FollowUpStage,
    step: r.step,
    anchorAt: r.anchor_at,
    nextDueAt: r.next_due_at,
    lastSentAt: r.last_sent_at,
    stoppedAt: r.stopped_at,
    stopReason: r.stop_reason,
    stoppedBy: r.stopped_by,
    repId: r.rep_id,
    alertRaisedAt: r.alert_raised_at,
  };
}

export async function loadFollowUpRows(
  admin: Admin,
  proposalIds: string[],
): Promise<Map<string, FollowUpRow>> {
  const out = new Map<string, FollowUpRow>();
  for (const ids of chunks(proposalIds)) {
    const { data, error } = await admin
      .from("proposal_followups")
      .select(ROW_COLUMNS)
      .in("proposal_id", ids);
    if (error) throw new Error(error.message);
    for (const r of (data ?? []) as unknown as RawRow[]) out.set(r.proposal_id, toRow(r));
  }
  return out;
}

export async function loadFollowUpRow(
  admin: Admin,
  proposalId: string,
): Promise<FollowUpRow | null> {
  return (await loadFollowUpRows(admin, [proposalId])).get(proposalId) ?? null;
}

/** The staff switch, and when it was last turned on. */
export interface FollowUpSettings {
  enabled: boolean;
  /** Reminders start only for proposals sent from here on. */
  appliesFrom: string;
}

/**
 * Read the switch.
 *
 * It throws rather than guessing. A run that cannot tell whether the team
 * switched reminders off must not send, and a hook that cannot tell must
 * not start a chase. Both callers already treat a throw as "do nothing".
 */
export async function loadFollowUpSettings(admin: Admin): Promise<FollowUpSettings> {
  const { data, error } = await admin
    .from("followup_settings")
    .select("enabled, applies_from")
    .eq("id", "main")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("The reminder settings row is missing.");
  return {
    enabled: data.enabled === true,
    appliesFrom: data.applies_from as string,
  };
}

/**
 * Turn reminders on or off, from the Email Templates page.
 *
 * Off: nothing is sent to anybody. On: the clock for "new" starts now, so
 * only proposals sent from this moment are started on a chase. A chase that
 * was already running carries on. Guarded by the state it expects, so two
 * people pressing it together do one thing between them.
 */
export async function setFollowUpsSwitch(
  admin: Admin,
  enabled: boolean,
  actor: Actor,
): Promise<FollowUpSettings> {
  const nowIso = new Date().toISOString();
  const patch = enabled
    ? { enabled: true, applies_from: nowIso, updated_at: nowIso, updated_by: actor.id }
    : { enabled: false, updated_at: nowIso, updated_by: actor.id };
  const { error } = await admin
    .from("followup_settings")
    .update(patch)
    .eq("id", "main")
    .eq("enabled", !enabled);
  if (error) throw new Error(error.message);
  console.log(`[followups] reminders switched ${enabled ? "on" : "off"} by ${actor.name}`);
  return loadFollowUpSettings(admin);
}

/**
 * Read proposals the way the rules want them.
 *
 * Either a known set of ids, or everything in a set of statuses. The second
 * read, for newer versions pointing back, is what catches a replaced
 * proposal whose own status was never changed.
 */
export async function loadChaseProposals(
  admin: Admin,
  filter: { ids: string[] } | { statuses: string[]; limit: number },
): Promise<ChaseProposal[]> {
  const raw: RawProposal[] = [];

  if ("ids" in filter) {
    for (const ids of chunks(filter.ids)) {
      const { data, error } = await admin
        .from("proposals")
        .select(PROPOSAL_COLUMNS)
        .in("id", ids);
      if (error) throw new Error(error.message);
      raw.push(...((data ?? []) as unknown as RawProposal[]));
    }
  } else {
    const { data, error } = await admin
      .from("proposals")
      .select(PROPOSAL_COLUMNS)
      .in("status", filter.statuses)
      // Newest first. If the pipeline ever outgrows the limit, the ones
      // left out are the oldest, whose chases ran out long ago.
      .order("created_at", { ascending: false })
      .limit(filter.limit);
    if (error) throw new Error(error.message);
    raw.push(...((data ?? []) as unknown as RawProposal[]));
  }

  const replaced = new Set<string>();
  for (const ids of chunks(raw.map((p) => p.id))) {
    const { data, error } = await admin
      .from("proposals")
      .select("supersedes_id")
      .in("supersedes_id", ids);
    if (error) throw new Error(error.message);
    for (const r of data ?? []) {
      if (r.supersedes_id) replaced.add(r.supersedes_id as string);
    }
  }

  const settings = await loadFollowUpSettings(admin);

  return raw.map((p) => {
    const clientName = p.client?.name?.trim() ?? "";
    return {
      id: p.id,
      token: p.token,
      facts: {
        status: p.status,
        sentAt: p.sent_at,
        signedAt: p.signed_at,
        firstViewedAt: p.first_viewed_at,
        lastViewedAt: p.last_viewed_at,
        offerReminderSentAt: p.offer_reminder_sent_at,
        supersededByNewer: replaced.has(p.id),
        // The address they signed with wins. It is the one they chose.
        clientEmail: p.signer_email?.trim() || p.client?.email?.trim() || null,
        unsubscribedAt: p.client?.followups_unsubscribed_at ?? null,
        remindersOn: settings.enabled,
        remindersFrom: settings.appliesFrom,
      },
      // `contact_name` is legacy: records made before the client record
      // became the person still carry the person there.
      contactName: p.client?.contact_name?.trim() || clientName,
      businessName: p.venue?.name?.trim() || clientName,
      clientId: p.client_id,
      salesRepId: p.sales_rep_id,
      createdBy: p.created_by,
      furthestPage: p.furthest_page,
    };
  });
}

/** The people a chase can be signed by. A small table, read whole. */
export async function loadKnownUsers(admin: Admin): Promise<KnownUser[]> {
  const { data, error } = await admin.from("users").select("id, name, email");
  if (error) throw new Error(error.message);
  return (data ?? []) as KnownUser[];
}

export function repFor(
  proposal: ChaseProposal,
  row: Pick<FollowUpRow, "repId"> | null,
  users: KnownUser[],
): ResolvedRep {
  return resolveRep(
    {
      override: row?.repId,
      salesRep: proposal.salesRepId,
      creator: proposal.createdBy,
    },
    users,
    process.env.FOLLOWUP_DEFAULT_REP_NAME,
  );
}

/**
 * The name of the slide they read as far as.
 *
 * Counted the way the client counted: hidden pages are dropped, with this
 * proposal's own overrides applied first.
 */
export async function furthestSlideTitle(
  admin: Admin,
  proposalId: string,
  furthestPage: number | null,
): Promise<string | null> {
  if (furthestPage == null) return null;
  const [{ data: pages }, { data: overrides }] = await Promise.all([
    admin
      .from("pages")
      .select("id, title, visible")
      .order("sequence", { ascending: true }),
    admin
      .from("proposal_page_settings")
      .select("page_id, visible")
      .eq("proposal_id", proposalId),
  ]);
  const override = new Map(
    (overrides ?? []).map((o) => [o.page_id as string, o.visible as boolean | null]),
  );
  const visible = (pages ?? []).filter(
    (p) => override.get(p.id as string) ?? (p.visible as boolean | null) ?? true,
  );
  return (visible[furthestPage]?.title as string | null | undefined) ?? null;
}

/**
 * THE CLIENT DID SOMETHING IN THE PORTAL.
 *
 * "Email 1 two business days after last portal activity." Opening a slide
 * is recorded by the browser, and a browser can fail to say so: a blocked
 * request, a tab closed mid-flight. Saving bank details or an answer on the
 * onboarding form reaches the server whatever the browser does, so those
 * are stamped here as well. A client who came back yesterday and got half
 * way is not reminded this morning.
 *
 * Never throws. A stamp that fails must not fail the save it rode in on.
 */
export async function notePortalActivity(proposalId: string): Promise<void> {
  try {
    const admin = await createAdminClient();
    await admin
      .from("proposals")
      .update({ last_viewed_at: new Date().toISOString() })
      .eq("id", proposalId);
  } catch (err) {
    console.error(`[followups] could not note activity on ${proposalId}:`, err);
  }
}

/**
 * Stop a chase, once.
 *
 * Only a row that is still running can be stopped, so pressing the button
 * twice, or a hook and the cron both noticing the same signature, writes
 * one stop and one line in the timeline.
 */
export async function stopFollowUpRow(
  admin: Admin,
  proposalId: string,
  reason: StopReason,
  by?: { userId?: string | null; name?: string | null },
): Promise<boolean> {
  const now = new Date().toISOString();
  const { data, error } = await admin
    .from("proposal_followups")
    .update({
      stopped_at: now,
      stop_reason: reason,
      stopped_by: by?.userId ?? null,
      updated_at: now,
    })
    .eq("proposal_id", proposalId)
    .is("stopped_at", null)
    .select("proposal_id");
  if (error) throw new Error(error.message);
  if (!data || data.length === 0) return false;

  // Running out of emails is not somebody stopping it. The alert that goes
  // with Email 3 is already on the timeline and says the same thing.
  if (reason !== "finished") {
    await logAuditEvent(
      proposalId,
      "FOLLOWUP_STOPPED",
      { reason, ...(by?.name ? { stoppedBy: by.name } : {}) },
      by?.userId
        ? { actorType: "staff", actorId: by.userId }
        : { actorType: reason === "unsubscribed" ? "client" : "system" },
    );
  }
  return true;
}

/**
 * Write down a decision that is only bookkeeping.
 *
 * Enrol, restart at Email 1, stop, push a date back, close. Never a send:
 * sending is the cron's alone, because it is the only caller that has
 * checked the templates, the webhooks and the kill switch first.
 *
 * Returns whether anything was actually written.
 */
export async function applyBookkeeping(
  admin: Admin,
  proposalId: string,
  row: FollowUpRow | null,
  decision: Decision,
): Promise<boolean> {
  const now = new Date().toISOString();

  switch (decision.action) {
    case "enrol": {
      // One row per proposal, enforced by the database. A second enrolment
      // arriving at the same moment is dropped rather than raised.
      const { data, error } = await admin
        .from("proposal_followups")
        .upsert(
          {
            proposal_id: proposalId,
            stage: decision.stage,
            step: 0,
            anchor_at: decision.anchorAt.toISOString(),
            next_due_at: decision.nextDueAt.toISOString(),
          },
          { onConflict: "proposal_id", ignoreDuplicates: true },
        )
        .select("proposal_id");
      if (error) throw new Error(error.message);
      return Boolean(data && data.length > 0);
    }

    case "restage": {
      if (!row) return false;
      let q = admin
        .from("proposal_followups")
        .update({
          stage: decision.stage,
          step: 0,
          anchor_at: decision.anchorAt.toISOString(),
          next_due_at: decision.nextDueAt.toISOString(),
          alert_raised_at: null,
          stopped_at: null,
          stop_reason: null,
          stopped_by: null,
          updated_at: now,
        })
        .eq("proposal_id", proposalId)
        .eq("stage", row.stage);
      // A row that ran out of emails may be reopened. One a person stopped
      // may not, and the rules never ask for that. This is the second lock.
      q = row.stoppedAt ? q.eq("stop_reason", "finished") : q.is("stopped_at", null);
      const { data, error } = await q.select("proposal_id");
      if (error) throw new Error(error.message);
      return Boolean(data && data.length > 0);
    }

    case "stop":
      return stopFollowUpRow(admin, proposalId, decision.reason);

    case "finish":
      return stopFollowUpRow(admin, proposalId, "finished");

    case "reschedule": {
      if (!row) return false;
      const { data, error } = await admin
        .from("proposal_followups")
        .update({ next_due_at: decision.nextDueAt.toISOString(), updated_at: now })
        .eq("proposal_id", proposalId)
        .eq("stage", row.stage)
        .eq("step", row.step)
        .is("stopped_at", null)
        .select("proposal_id");
      if (error) throw new Error(error.message);
      return Boolean(data && data.length > 0);
    }

    default:
      return false;
  }
}

/**
 * BRING ONE PROPOSAL'S CHASE UP TO DATE, AT THE MOMENT SOMETHING HAPPENS.
 *
 * Called from sending, signing, finishing onboarding and replacing a
 * proposal. The cron would notice each of those within the hour, but an
 * hour is long enough for a reminder to reach somebody who signed forty
 * minutes ago. Stopping at the source closes that gap, and the cron's own
 * re-read stays as the net underneath.
 *
 * IT NEVER THROWS, AND IT NEVER SENDS. A client who has just signed must
 * not be told their signature failed because a reminder table could not be
 * written. Anything that goes wrong here is logged and left for the cron.
 *
 * `linkSent` is for the send button: it stamps when the link first went
 * out, and where a chase is already waiting on Email 1 it counts the resend
 * as fresh activity, so the client is not reminded the morning after being
 * emailed the link again.
 */
export async function syncFollowUp(
  proposalId: string,
  options: { linkSent?: boolean } = {},
): Promise<void> {
  try {
    const admin = await createAdminClient();
    const now = new Date();

    if (options.linkSent) {
      // Only ever the first time. The first send is what the chase counts
      // from, and a resend must not make an old proposal look new.
      await admin
        .from("proposals")
        .update({ sent_at: now.toISOString() })
        .eq("id", proposalId)
        .is("sent_at", null);
    }

    const [proposal] = await loadChaseProposals(admin, { ids: [proposalId] });
    if (!proposal) return;

    const row = await loadFollowUpRow(admin, proposalId);
    const decision = decide(proposal.facts, row, now);

    if (
      decision.action === "enrol" ||
      decision.action === "restage" ||
      decision.action === "stop"
    ) {
      await applyBookkeeping(admin, proposalId, row, decision);
      return;
    }

    if (options.linkSent && row && !row.stoppedAt && row.step === 0) {
      // Two business days from this send, whatever the backstop says. The
      // stored date is a floor the rules respect, so even a proposal that
      // has been out for weeks gets its two days after a resend.
      const due = dueAfterBusinessDays(now, EMAIL_1_AFTER_DAYS);
      await admin
        .from("proposal_followups")
        .update({
          anchor_at: now.toISOString(),
          next_due_at: due.toISOString(),
          updated_at: now.toISOString(),
        })
        .eq("proposal_id", proposalId)
        .eq("step", 0)
        .is("stopped_at", null);
    }
  } catch (err) {
    console.error(`[followups] could not update the chase for ${proposalId}:`, err);
  }
}

/* ───────────────────────── What a person can do ─────────────────────────
 *
 * The workings behind the buttons on the proposal page. They take the
 * person as an argument and check nothing about them, which is why they
 * live here and not in a "use server" file: the actions in
 * `server-actions/followups.ts` do the checking and then call these.
 */

export interface Actor {
  id: string;
  name: string;
}

export type StoreResult = { error: string | null };

/** Why a chase cannot be started again, said the way the card says it. */
const CANNOT_RESUME: Record<"completed" | "superseded" | "unsubscribed", string> = {
  completed: "This client has finished, so there is nothing left to chase.",
  superseded: "This proposal has been replaced, so its follow-ups cannot be resumed.",
  unsubscribed:
    "The client asked not to get these reminders, so they cannot be resumed.",
};

/**
 * Stop a chase for a reason, whatever state it is in.
 *
 * A proposal that has not been sent yet has no row to stop, so one is made
 * already stopped. That way a chase somebody has ruled out cannot start on
 * its own when the proposal goes out later.
 */
export async function stopFollowUpByStaff(
  admin: Admin,
  proposalId: string,
  reason: StopReason,
  actor: Actor,
): Promise<StoreResult> {
  const existing = await loadFollowUpRow(admin, proposalId);

  if (!existing) {
    const [proposal] = await loadChaseProposals(admin, { ids: [proposalId] });
    if (!proposal) return { error: "Proposal not found." };

    const now = new Date();
    const { data, error } = await admin
      .from("proposal_followups")
      .upsert(
        {
          proposal_id: proposalId,
          stage: stageFor(proposal.facts),
          step: 0,
          anchor_at: now.toISOString(),
          next_due_at: nextMorning(now).toISOString(),
          stopped_at: now.toISOString(),
          stop_reason: reason,
          stopped_by: actor.id,
        },
        { onConflict: "proposal_id", ignoreDuplicates: true },
      )
      .select("proposal_id");
    if (error) return { error: error.message };

    if (data && data.length > 0) {
      await logAuditEvent(
        proposalId,
        "FOLLOWUP_STOPPED",
        { reason, stoppedBy: actor.name },
        { actorType: "staff", actorId: actor.id },
      );
      return { error: null };
    }
    // A row appeared between the read and the write. Stop that one instead.
  }

  await stopFollowUpRow(admin, proposalId, reason, {
    userId: actor.id,
    name: actor.name,
  });
  return { error: null };
}

/**
 * Start a stopped chase again.
 *
 * It picks up where it left off: emails that have gone are never sent a
 * second time. The next one is held until 9:30 the next working morning, so
 * pressing Resume at four in the afternoon does not send something at half
 * past four.
 *
 * `only` limits it to a chase stopped for one particular reason. Unticking
 * the "completed" box uses that, so it cannot quietly restart a chase that
 * was stopped because the client asked.
 */
export async function resumeFollowUpByStaff(
  admin: Admin,
  proposalId: string,
  actor: Actor,
  only?: StopReason,
): Promise<StoreResult> {
  const row = await loadFollowUpRow(admin, proposalId);
  // Already running, or never stopped. A second click lands here.
  if (!row || !row.stoppedAt || !row.stopReason) return { error: null };
  if (only && row.stopReason !== only) return { error: null };

  const [proposal] = await loadChaseProposals(admin, { ids: [proposalId] });
  if (!proposal) return { error: "Proposal not found." };

  const blocker = blockerFor(proposal.facts);
  if (blocker?.kind === "stop") return { error: CANNOT_RESUME[blocker.reason] };
  if (row.stopReason === "finished" || (row.step >= 3 && row.alertRaisedAt)) {
    return { error: "All three emails have gone, so there is nothing left to resume." };
  }

  const now = new Date();
  const floor = nextMorning(now).toISOString();
  const { data, error } = await admin
    .from("proposal_followups")
    .update({
      stopped_at: null,
      stop_reason: null,
      stopped_by: null,
      next_due_at: floor,
      updated_at: now.toISOString(),
    })
    .eq("proposal_id", proposalId)
    .eq("stop_reason", row.stopReason)
    .not("stopped_at", "is", null)
    .select("proposal_id");
  if (error) return { error: error.message };
  if (!data || data.length === 0) return { error: null };

  await logAuditEvent(
    proposalId,
    "FOLLOWUP_RESUMED",
    { resumedBy: actor.name, previousReason: row.stopReason },
    { actorType: "staff", actorId: actor.id },
  );

  // If they signed while it was stopped, the chase is for the onboarding
  // form now. That resets the date, so the hold until tomorrow morning is
  // put back afterwards.
  await syncFollowUp(proposalId);
  await admin
    .from("proposal_followups")
    .update({ next_due_at: floor, updated_at: new Date().toISOString() })
    .eq("proposal_id", proposalId)
    .is("stopped_at", null)
    .lt("next_due_at", floor);

  return { error: null };
}

/**
 * THE TICK: "COMPLETED ONBOARDING, SIGNED AND PAID".
 *
 * For the client who did it all another way: signed on paper, paid by
 * transfer, briefed over the phone. The portal will never see any of that,
 * so without this they would be reminded three times to do things they
 * have already done.
 *
 * Ticking it stops the whole chase and records who ticked it and when. It
 * takes over from any other reason the chase was stopped for, because
 * "they are done" is the stronger statement. Unticking it is a resume, with
 * the same rules as Resume.
 */
export async function setFollowUpCompletedByStaff(
  admin: Admin,
  proposalId: string,
  completed: boolean,
  actor: Actor,
): Promise<StoreResult> {
  if (!completed) {
    return resumeFollowUpByStaff(admin, proposalId, actor, "completed_manually");
  }

  const result = await stopFollowUpByStaff(admin, proposalId, "completed_manually", actor);
  if (result.error) return result;

  // Already stopped for some other reason: the stop above matched nothing,
  // so the reason is replaced here. Ticked twice, this matches nothing
  // either.
  const now = new Date().toISOString();
  const { data, error } = await admin
    .from("proposal_followups")
    .update({
      stopped_at: now,
      stop_reason: "completed_manually",
      stopped_by: actor.id,
      updated_at: now,
    })
    .eq("proposal_id", proposalId)
    .not("stopped_at", "is", null)
    .neq("stop_reason", "completed_manually")
    .select("proposal_id");
  if (error) return { error: error.message };
  if (data && data.length > 0) {
    await logAuditEvent(
      proposalId,
      "FOLLOWUP_STOPPED",
      { reason: "completed_manually", stoppedBy: actor.name },
      { actorType: "staff", actorId: actor.id },
    );
  }
  return { error: null };
}

/**
 * Choose whose name goes on this client's reminders.
 *
 * Null clears the choice, and the name falls back to the proposal's sales
 * rep. Only somebody with a name on file can be chosen, because the email
 * is signed off with it.
 */
export async function setFollowUpRepByStaff(
  admin: Admin,
  proposalId: string,
  repId: string | null,
): Promise<StoreResult> {
  if (repId !== null) {
    const { data: rep } = await admin
      .from("users")
      .select("id, name")
      .eq("id", repId)
      .maybeSingle();
    if (!rep?.name?.trim()) {
      return {
        error:
          "That person has no name on the Users page, so the emails cannot be signed by them.",
      };
    }
  }

  const { data, error } = await admin
    .from("proposal_followups")
    .update({ rep_id: repId, updated_at: new Date().toISOString() })
    .eq("proposal_id", proposalId)
    .select("proposal_id");
  if (error) return { error: error.message };
  if (!data || data.length === 0) {
    return {
      error:
        "Follow-ups have not started for this proposal yet. Change the sales rep on the proposal instead.",
    };
  }
  return { error: null };
}

/* ───────────────────────── The two claims ───────────────────────── */

/**
 * THE CLAIM ON AN EMAIL.
 *
 * Moves the row on one step, and only if it is still exactly where the
 * caller last saw it: the same step, the same stage, not stopped, and
 * actually due. Returns whether this caller won. If two runs overlap, or a
 * client signs between the read and this write, it matches nothing and the
 * caller must send nothing.
 */
export async function claimFollowUpSend(
  admin: Admin,
  proposalId: string,
  claim: {
    step: 1 | 2 | 3;
    stage: FollowUpStage;
    now: Date;
    /** When the next one is due. Null after Email 3. */
    nextDueAt: Date | null;
  },
): Promise<boolean> {
  const nowIso = claim.now.toISOString();
  const { data, error } = await admin
    .from("proposal_followups")
    .update({
      step: claim.step,
      last_sent_at: nowIso,
      anchor_at: nowIso,
      // After Email 3 the row stays due, so the alert is retried if the
      // first attempt at it fails.
      next_due_at: (claim.nextDueAt ?? claim.now).toISOString(),
      updated_at: nowIso,
    })
    .eq("proposal_id", proposalId)
    .eq("step", claim.step - 1)
    .eq("stage", claim.stage)
    .is("stopped_at", null)
    .lte("next_due_at", nowIso)
    .select("proposal_id");
  if (error) throw new Error(error.message);
  return Boolean(data && data.length > 0);
}

/**
 * The claim on the rep's alert. Once per stage, and only after Email 3.
 */
export async function claimFollowUpAlert(
  admin: Admin,
  proposalId: string,
  stage: FollowUpStage,
  now: Date,
): Promise<boolean> {
  const nowIso = now.toISOString();
  const { data, error } = await admin
    .from("proposal_followups")
    .update({ alert_raised_at: nowIso, updated_at: nowIso })
    .eq("proposal_id", proposalId)
    .eq("stage", stage)
    .eq("step", 3)
    .is("alert_raised_at", null)
    .is("stopped_at", null)
    .select("proposal_id");
  if (error) throw new Error(error.message);
  return Boolean(data && data.length > 0);
}

/** Hand an alert claim back, so the next pass can try again. */
export async function releaseFollowUpAlert(
  admin: Admin,
  proposalId: string,
): Promise<void> {
  await admin
    .from("proposal_followups")
    .update({ alert_raised_at: null, updated_at: new Date().toISOString() })
    .eq("proposal_id", proposalId)
    .eq("step", 3)
    .is("stopped_at", null);
}
