/**
 * CHASING CLIENTS WHO GO QUIET, AS RULES WITH NO DATABASE IN THEM.
 *
 * The agency's own words for what they want: Email 1 two business days after
 * the last portal activity, Email 2 two business days after that, Email 3
 * three business days after that, and on the day of Email 3 a task for the
 * rep to pick up the phone. Then nothing more.
 *
 * Everything in this file is a plain function of what it is handed. Nothing
 * here reads a table, calls Make or looks at the clock on its own, which is
 * what lets the whole decision be tested from a script before a single
 * client is emailed. The cron, the hooks and the admin card all ask this
 * file what to do and then do it.
 */

import {
  at0930Sydney,
  dueAfterBusinessDays,
  isWithinSendWindow,
  nextBusinessDay,
  sydneyParts,
} from "@/lib/business-days";
import { renderTemplate, sanitiseEmailHtml, withEmailFont } from "@/lib/email-template";

/**
 * The day counts, in one place.
 *
 * Constants rather than a Settings screen. They were given to us once, in
 * writing, and a number that can be changed from a form is a number that
 * gets changed by accident.
 */
export const EMAIL_1_AFTER_DAYS = 2;
export const EMAIL_2_AFTER_DAYS = 2;
export const EMAIL_3_AFTER_DAYS = 3;

/**
 * A client who opens the link every other day would push Email 1 back for
 * ever, because every open counts as activity. After this many business
 * days with nothing sent, Email 1 goes regardless.
 */
export const BACKSTOP_DAYS = 10;

/** Two agency emails on one morning reads badly. See `decide`. */
export const OFFER_EMAIL_QUIET_HOURS = 24;

/** The team's own addresses. Test proposals are never chased. */
export const AGENCY_DOMAINS = ["lickyourphone.com", "lickyourphone.com.au"];

export const DEFAULT_REP_NAME = "The LickYourPhone team";

export const FOLLOWUP_TEMPLATE_KEYS = [
  "followup_1",
  "followup_2",
  "followup_3",
] as const;

export type FollowUpTemplateKey = (typeof FOLLOWUP_TEMPLATE_KEYS)[number];

/**
 * Where the client has got to. The onboarding form is locked until they
 * have signed, so these are the only two places a client can be stuck.
 */
export type FollowUpStage = "unsigned" | "awaiting_onboarding";

/** The reasons a person on the team can give for stopping a chase. */
export const MANUAL_STOP_REASONS = [
  "lost",
  "paused",
  "client_asked",
  "other",
] as const;

export type ManualStopReason = (typeof MANUAL_STOP_REASONS)[number];

export type StopReason =
  | ManualStopReason
  /** The client finished both steps on their own. */
  | "completed"
  /** Somebody ticked "Completed onboarding, signed and paid". */
  | "completed_manually"
  | "superseded"
  | "unsubscribed"
  /** All three emails have gone and the rep has been told. */
  | "finished";

/** Why a proposal is left alone for now, without closing the chase. */
export type SkipReason =
  | "not_sent"
  | "no_email"
  | "agency_address"
  /** Staff have switched reminders off on the Email Templates page. */
  | "reminders_off"
  /** It was sent before reminders were last switched on. */
  | "before_switch_on";

/** What the rules need to know about a proposal. Nothing else is read. */
export interface ProposalFacts {
  status: string | null;
  sentAt: string | null;
  signedAt: string | null;
  firstViewedAt: string | null;
  lastViewedAt: string | null;
  /** When the "offer ending" email last went, if it has. */
  offerReminderSentAt: string | null;
  /**
   * True when a newer version points back at this one. The status is not
   * always written when a proposal is replaced, so both are checked.
   */
  supersededByNewer: boolean;
  /** Where a chase would go: the signer's address, else the client's. */
  clientEmail: string | null;
  unsubscribedAt: string | null;
  /**
   * The staff switch on the Email Templates page. Left out, the rules
   * behave as if it were on, which is what the pure tests rely on.
   */
  remindersOn?: boolean;
  /**
   * When reminders were last switched on. A proposal sent before this is
   * never started on a chase: switching on is for what is sent from then,
   * not for the backlog.
   */
  remindersFrom?: string | null;
}

/** The follow-up row, as the rules see it. */
export interface FollowUpState {
  stage: FollowUpStage;
  /** How many of the three have gone in this stage. */
  step: number;
  anchorAt: string;
  nextDueAt: string;
  stoppedAt: string | null;
  stopReason: string | null;
  alertRaisedAt: string | null;
}

export type Decision =
  /** No row yet, and the proposal qualifies. */
  | { action: "enrol"; stage: FollowUpStage; anchorAt: Date; nextDueAt: Date }
  /** No row yet, and it does not qualify. Nothing is written. */
  | { action: "skip"; why: SkipReason | StopReason }
  | { action: "stop"; reason: StopReason }
  /** The client moved on a step, so start again at Email 1. */
  | { action: "restage"; stage: FollowUpStage; anchorAt: Date; nextDueAt: Date }
  | {
      action: "reschedule";
      nextDueAt: Date;
      why: "activity" | "offer_email" | SkipReason;
    }
  | { action: "wait"; why: "not_due" | "outside_window" | "stopped" }
  | {
      action: "send";
      step: 1 | 2 | 3;
      stage: FollowUpStage;
      templateKey: FollowUpTemplateKey;
      /** When the one after this is due. Null after Email 3. */
      nextDueAt: Date | null;
    }
  /** Email 3 has gone but the rep has not been told yet. */
  | { action: "alert" }
  /** Email 3 has gone and the rep has been told. Close it. */
  | { action: "finish" };

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : null;
};

/** Both spellings exist in the database enum, so both mean finished. */
export function isOnboardingComplete(status: string | null): boolean {
  return status === "intake_complete" || status === "intake_completed";
}

export function stageFor(p: Pick<ProposalFacts, "signedAt">): FollowUpStage {
  return p.signedAt ? "awaiting_onboarding" : "unsigned";
}

/**
 * What the email says is still to do.
 *
 * Two phrases, agreed with the agency. Payment details sit between the
 * signature and the form, but the portal walks the client through payment
 * on the way to the form, so "your onboarding form" covers both.
 */
export function outstandingStep(stage: FollowUpStage): string {
  return stage === "unsigned" ? "your agreement" : "your onboarding form";
}

export function isAgencyAddress(email: string | null | undefined): boolean {
  const domain = (email ?? "").trim().toLowerCase().split("@")[1];
  if (!domain) return false;
  return AGENCY_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

/**
 * Why this proposal should not be chased, if there is a reason.
 *
 * Two kinds. A "stop" is final and closes the chase: they finished, the
 * proposal was replaced, or they asked not to be emailed. A "skip" is not
 * final: there is no address yet, or it is one of our own test proposals,
 * and it is looked at again later rather than shut for good.
 */
export function blockerFor(
  p: ProposalFacts,
):
  | { kind: "stop"; reason: "completed" | "superseded" | "unsubscribed" }
  | { kind: "skip"; why: SkipReason }
  | null {
  if (isOnboardingComplete(p.status)) return { kind: "stop", reason: "completed" };
  if (p.status === "superseded" || p.supersededByNewer) {
    return { kind: "stop", reason: "superseded" };
  }
  if (p.unsubscribedAt) return { kind: "stop", reason: "unsubscribed" };

  if (stageFor(p) === "unsigned") {
    // A draft has not gone anywhere, so there is nobody to chase yet.
    if (p.status !== "sent" || !p.sentAt) return { kind: "skip", why: "not_sent" };
  } else if (p.status !== "signed" && p.status !== "sent") {
    return { kind: "skip", why: "not_sent" };
  }

  if (!p.clientEmail || !p.clientEmail.includes("@")) {
    return { kind: "skip", why: "no_email" };
  }
  if (isAgencyAddress(p.clientEmail)) return { kind: "skip", why: "agency_address" };
  return null;
}

/**
 * Why a proposal with no chase yet should not be given one.
 *
 * Only ever asked at the door. A chase that has already started is not
 * touched by this: a client part way through their reminders carries on
 * when the switch comes back on.
 */
export function enrolmentHold(
  p: ProposalFacts,
): "reminders_off" | "before_switch_on" | null {
  if (p.remindersOn === false) return "reminders_off";
  const from = ms(p.remindersFrom ?? null);
  if (from === null) return null;
  const sent = ms(p.sentAt);
  return sent === null || sent < from ? "before_switch_on" : null;
}

/** When this stage began: the link going out, or the signature. */
export function stageStart(p: ProposalFacts, stage: FollowUpStage): Date | null {
  const t = ms(stage === "unsigned" ? p.sentAt : p.signedAt);
  return t === null ? null : new Date(t);
}

/**
 * The last time anything happened on the portal.
 *
 * The view stamps can be trusted for this because the team opens the deck
 * on its own link, which is never recorded as a client open. `anchorAt` is
 * the row's own anchor, which moves when the link is emailed again.
 */
export function lastActivity(
  p: ProposalFacts,
  anchorAt?: string | null,
): Date | null {
  const stamps = [
    ms(p.sentAt),
    ms(p.firstViewedAt),
    ms(p.lastViewedAt),
    ms(p.signedAt),
    ms(anchorAt),
  ].filter((t): t is number => t !== null);
  return stamps.length ? new Date(Math.max(...stamps)) : null;
}

/**
 * When Email 1 is due.
 *
 * Two business days after the last activity, at 9:30am Sydney. Capped by
 * the backstop, so a client who keeps looking without acting is still
 * chased in the end.
 */
export function email1DueAt(
  p: ProposalFacts,
  stage: FollowUpStage,
  anchorAt?: string | null,
): Date | null {
  const start = stageStart(p, stage);
  if (!start) return null;
  const activity = lastActivity(p, anchorAt) ?? start;
  const byActivity = dueAfterBusinessDays(activity, EMAIL_1_AFTER_DAYS);
  const backstop = dueAfterBusinessDays(start, BACKSTOP_DAYS);
  return byActivity.getTime() <= backstop.getTime() ? byActivity : backstop;
}

/**
 * When the next email is due, counted from the one that has just gone.
 *
 * Emails 2 and 3 do not move when the client opens the link. That is how
 * the agency wrote the rule, and it means a chase that has started always
 * finishes on a known date.
 */
export function dueAfterEmail(stepJustSent: 1 | 2, sentAt: Date): Date {
  return dueAfterBusinessDays(
    sentAt,
    stepJustSent === 1 ? EMAIL_2_AFTER_DAYS : EMAIL_3_AFTER_DAYS,
  );
}

/** Half past nine on the next working morning after `now`. */
export function nextMorning(now: Date): Date {
  return at0930Sydney(nextBusinessDay(sydneyParts(now).date));
}

/**
 * THE WHOLE DECISION.
 *
 * Given a proposal, its follow-up row if it has one, and the time, say what
 * should happen next. One answer at a time: the caller acts on it and asks
 * again if it wants to know what follows.
 *
 * The order of the checks is the order of how bad a mistake would be. The
 * things that must stop a chase come first, so nothing further down can
 * send an email to somebody who has signed, been replaced or said no.
 */
export function decide(
  p: ProposalFacts,
  row: FollowUpState | null,
  now: Date,
): Decision {
  const blocker = blockerFor(p);
  const stage = stageFor(p);

  if (!row) {
    if (blocker) {
      return { action: "skip", why: blocker.kind === "stop" ? blocker.reason : blocker.why };
    }
    const hold = enrolmentHold(p);
    if (hold) return { action: "skip", why: hold };
    const start = stageStart(p, stage);
    const due = email1DueAt(p, stage);
    if (!start || !due) return { action: "skip", why: "not_sent" };
    return { action: "enrol", stage, anchorAt: start, nextDueAt: due };
  }

  if (row.stoppedAt) {
    // "If the client completes one step but not the other, restart at
    // Email 1." A chase that ran its three emails while they were unsigned
    // starts again once they sign. One a person stopped does not.
    if (row.stopReason === "finished" && row.stage !== stage && !blocker) {
      const start = stageStart(p, stage);
      const due = email1DueAt(p, stage);
      if (start && due) {
        return { action: "restage", stage, anchorAt: start, nextDueAt: due };
      }
    }
    return { action: "wait", why: "stopped" };
  }

  if (blocker?.kind === "stop") return { action: "stop", reason: blocker.reason };

  if (row.stage !== stage) {
    const start = stageStart(p, stage);
    const due = email1DueAt(p, stage);
    if (start && due) {
      return { action: "restage", stage, anchorAt: start, nextDueAt: due };
    }
  }

  const nextDue = ms(row.nextDueAt) ?? now.getTime();

  if (row.step >= 3) {
    if (row.alertRaisedAt) return { action: "finish" };
    return isWithinSendWindow(now)
      ? { action: "alert" }
      : { action: "wait", why: "outside_window" };
  }

  if (blocker?.kind === "skip") {
    // Pushed to tomorrow rather than left due. A row that stays due is read
    // again every hour and takes a place in the batch from one that could go.
    return nextDue <= now.getTime()
      ? { action: "reschedule", nextDueAt: nextMorning(now), why: blocker.why }
      : { action: "wait", why: "not_due" };
  }

  // Only Email 1 moves with activity. The stored date still counts as a
  // floor, because a resume or a clash with another email sets it on purpose.
  const ruleDue =
    row.step === 0
      ? (email1DueAt(p, stage, row.anchorAt)?.getTime() ?? nextDue)
      : nextDue;
  const due = Math.max(ruleDue, nextDue);

  if (due > now.getTime()) {
    return due !== nextDue
      ? { action: "reschedule", nextDueAt: new Date(due), why: "activity" }
      : { action: "wait", why: "not_due" };
  }

  // The last line of defence against a time zone mistake becoming a 3am email.
  if (!isWithinSendWindow(now)) return { action: "wait", why: "outside_window" };

  const offerAt = ms(p.offerReminderSentAt);
  if (
    offerAt !== null &&
    now.getTime() - offerAt < OFFER_EMAIL_QUIET_HOURS * 3_600_000 &&
    offerAt <= now.getTime()
  ) {
    return { action: "reschedule", nextDueAt: nextMorning(now), why: "offer_email" };
  }

  const step = (row.step + 1) as 1 | 2 | 3;
  return {
    action: "send",
    step,
    stage,
    templateKey: `followup_${step}` as FollowUpTemplateKey,
    nextDueAt: step < 3 ? dueAfterEmail(step as 1 | 2, now) : null,
  };
}

/**
 * When the card should say the next email goes.
 *
 * The stored date is only refreshed when the cron runs, so for Email 1 the
 * card works it out again from the latest activity rather than showing a
 * date the client has already pushed back by opening the link.
 */
export function displayDueAt(p: ProposalFacts, row: FollowUpState): Date | null {
  const stored = ms(row.nextDueAt);
  if (stored === null) return null;
  if (row.step !== 0) return new Date(stored);
  const rule = email1DueAt(p, stageFor(p), row.anchorAt)?.getTime() ?? stored;
  return new Date(Math.max(rule, stored));
}

/* ───────────────────────── Who signs the email ───────────────────────── */

export interface KnownUser {
  id: string;
  name: string | null;
  email: string | null;
}

export type RepSource = "override" | "sales_rep" | "creator" | "default";

export interface ResolvedRep {
  id: string | null;
  /** Their full name, for the "from" line and the task. */
  name: string;
  /** What goes in the sign-off. */
  firstName: string;
  /** Their own address. Never where replies go. Null for the default. */
  email: string | null;
  source: RepSource;
}

export function firstNameOf(full: string): string {
  return full.trim().split(/\s+/)[0] ?? "";
}

/**
 * WHOSE NAME GOES AT THE BOTTOM.
 *
 * In order: somebody chosen on this chase, then the proposal's sales rep,
 * then whoever created it. Each only counts if there is a name on file for
 * them, because an email signed off with an email address, or by a
 * colleague who has never heard of the client, is worse than one signed by
 * the team. When nobody qualifies the default name is used whole.
 */
export function resolveRep(
  candidates: { override?: string | null; salesRep?: string | null; creator?: string | null },
  users: KnownUser[],
  defaultName?: string | null,
): ResolvedRep {
  const byId = new Map(users.map((u) => [u.id, u]));
  const order: Array<[RepSource, string | null | undefined]> = [
    ["override", candidates.override],
    ["sales_rep", candidates.salesRep],
    ["creator", candidates.creator],
  ];
  for (const [source, id] of order) {
    const user = id ? byId.get(id) : undefined;
    const name = user?.name?.trim();
    if (user && name) {
      return {
        id: user.id,
        name,
        firstName: firstNameOf(name),
        email: user.email?.trim() || null,
        source,
      };
    }
  }
  const fallback = defaultName?.trim() || DEFAULT_REP_NAME;
  return { id: null, name: fallback, firstName: fallback, email: null, source: "default" };
}

/* ───────────────────────── The email itself ───────────────────────── */

/** Every value a chase template may ask for. Nothing else is filled in. */
export interface FollowUpMergeValues {
  first_name: string;
  last_name: string;
  client_email: string;
  business_name: string;
  outstanding_step: string;
  /** Both names are filled in. The templates were written with `portal_url`. */
  portal_link: string;
  portal_url: string;
  rep_name: string;
  unsubscribe_url: string;
}

/** Made-up values, for checking the templates before anything is sent. */
export const SAMPLE_MERGE_VALUES: FollowUpMergeValues = {
  first_name: "Martin",
  last_name: "Lynch",
  client_email: "martin@example.com",
  business_name: "The Example Hotel",
  outstanding_step: "your agreement",
  portal_link: "https://example.com/portal/example",
  portal_url: "https://example.com/portal/example",
  rep_name: "Sam",
  unsubscribe_url: "https://example.com/followups/unsubscribe/example",
};

/** Anything still in double braces after the values have gone in. */
export function unresolvedPlaceholders(text: string): string[] {
  return Array.from(new Set(text.match(/\{\{[^{}]*\}\}/g) ?? []));
}

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/**
 * Fill a chase template in, or refuse.
 *
 * The shared renderer leaves an unknown placeholder on the page. That is
 * right for the editor's preview and wrong here: a client who reads
 * "Hi {{first_name}}" has been shown how the sausage is made. So this one
 * throws, and the caller sends nothing.
 */
export function renderFollowUpEmail(
  template: { subject: string; body_html: string },
  values: FollowUpMergeValues,
): { subject: string; html: string } {
  const required: Array<keyof FollowUpMergeValues> = [
    "first_name",
    "outstanding_step",
    "portal_url",
    "rep_name",
    "unsubscribe_url",
  ];
  for (const key of required) {
    if (!values[key]?.trim()) throw new Error(`Nothing to put in {{${key}}}.`);
  }

  const plain = values as unknown as Record<string, unknown>;
  // A name with an ampersand in it has to survive being put inside HTML.
  const escaped = Object.fromEntries(
    Object.entries(values).map(([k, v]) => [k, escapeHtml(String(v))]),
  );

  const subject = renderTemplate(template.subject, plain)
    .replace(/<[^>]*>/g, "")
    .trim();
  const html = withEmailFont(
    sanitiseEmailHtml(renderTemplate(template.body_html, escaped)),
  );

  const left = [...unresolvedPlaceholders(subject), ...unresolvedPlaceholders(html)];
  if (left.length) {
    throw new Error(`Placeholders with nothing behind them: ${left.join(", ")}.`);
  }
  if (!subject) throw new Error("The subject line is empty.");
  if (!html.replace(/<[^>]*>/g, "").trim()) throw new Error("The email body is empty.");

  return { subject, html };
}

/**
 * Check all three templates before a run sends anything.
 *
 * Returns what is wrong, in words. An empty list means every one of them is
 * there, switched on, and renders clean. If one is broken the whole run is
 * refused: sending Email 1 to everybody and then discovering Email 2 cannot
 * be sent leaves a chase half done.
 */
export function checkFollowUpTemplates(
  templates: Array<{
    key: string;
    subject: string;
    body_html: string;
    enabled: boolean;
  }>,
): string[] {
  const problems: string[] = [];
  for (const key of FOLLOWUP_TEMPLATE_KEYS) {
    const t = templates.find((x) => x.key === key);
    if (!t) {
      problems.push(`${key} is missing.`);
      continue;
    }
    if (!t.enabled) {
      problems.push(`${key} is switched off.`);
      continue;
    }
    try {
      renderFollowUpEmail(t, SAMPLE_MERGE_VALUES);
    } catch (err) {
      problems.push(`${key}: ${(err as Error).message}`);
    }
  }
  return problems;
}

/* ───────────────────────── The rep's task ───────────────────────── */

/** The task title, in the agency's own wording. */
export function alertTaskTitle(
  firstName: string,
  businessName: string,
  stage: FollowUpStage,
): string {
  return `Call ${firstName} at ${businessName} - onboarding incomplete (${outstandingStep(stage)})`;
}

/** The task is due the next business day, as a Sydney date. */
export function alertDueDate(now: Date): string {
  return nextBusinessDay(sydneyParts(now).date);
}

/* ───────────────────────── Saying it in words ───────────────────────── */

const SYDNEY_WORDS = new Intl.DateTimeFormat("en-AU", {
  timeZone: "Australia/Sydney",
  weekday: "long",
  day: "numeric",
  month: "long",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

/** "Thursday 27 November, 9:30am", always in Sydney time. */
export function formatSydney(at: Date | string): string {
  const p = Object.fromEntries(
    SYDNEY_WORDS.formatToParts(new Date(at)).map((x) => [x.type, x.value]),
  ) as Record<string, string>;
  const half = (p.dayPeriod ?? "").toLowerCase().replace(/[^apm]/g, "");
  return `${p.weekday} ${p.day} ${p.month}, ${p.hour}:${p.minute}${half}`;
}

export const STOP_REASON_LABELS: Record<StopReason, string> = {
  lost: "Marked as lost",
  paused: "Paused by the team",
  client_asked: "The client asked us to stop",
  other: "Stopped by the team",
  completed: "The client finished",
  completed_manually: "Marked as completed, signed and paid",
  superseded: "Replaced by a newer version",
  unsubscribed: "The client stopped the reminders",
  finished: "All three emails have gone",
};
