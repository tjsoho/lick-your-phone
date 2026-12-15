import axios from "axios";
import type { XeroRequestBlock } from "./xero-contact";
import type { SalesRepContact } from "./sales-rep";

/**
 * THE SIGNED CONTRACT, HANDED STRAIGHT TO MAKE.
 *
 * Make's contract scenario used to read everything back out of PandaDoc by
 * document id. The portal is the document now, so it has to send the whole
 * picture itself: "2b can no longer re-fetch from PandaDoc by doc_id, so the
 * portal needs to send the full information."
 *
 * The shape below is flat on purpose. Every field maps onto one variable the
 * scenario already branches on, so nothing in Make has to unpack an array or
 * guess at a name.
 */

const MAKE_CONTRACT_WEBHOOK_URL = process.env.MAKE_CONTRACT_WEBHOOK_URL;

/**
 * WHO GETS A COPY.
 *
 * "For all of emails please always cc the sales rep."
 *
 * Every payload carries the same block under the same name, so each of
 * Make's email steps reads one field. An empty address is sent as an empty
 * string, and Make falls back to the shared inbox, so its cc line is never
 * left with nothing in it.
 */
const salesRepBlock = (rep?: SalesRepContact | null) => ({
  sales_rep: { name: rep?.name ?? "", email: rep?.email ?? "" },
});

/** Punctuation and case vary between the two systems; meaning does not. */
const norm = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Portal service names, against the flags the Make scenario reads.
 *
 * Make asks "MetaAds = Yes?" and branches. It has no idea what a service is
 * called here, so the translation happens once, in this file, where it can
 * be read and corrected. A service that appears in neither list simply does
 * not turn a flag on.
 */
const SERVICE_FLAGS: Record<string, string[]> = {
  meta_ads: ["meta digital ads"],
  tiktok_ads: ["tiktok digital ads"],
  influencer_marketing: ["influencer marketing"],
  influencer_event: ["media event"],
  lyp_partnership: [
    "exclusive brand partnership",
    "paid partnership",
    "complimentary brand partnership",
  ],
  videography: ["videography reels", "videography reels subscription"],
  photography: ["photography images"],
  community_management: ["community management"],
};

/** Buffet Investment is an ordinary service here and a team flag in Make. */
const BUFFET = ["buffet investment"];

/**
 * Make routes on four values, and two of them are cities rather than states.
 * NSW and QLD are states, MEL and PER are Melbourne and Perth, so Victoria
 * and Western Australia have to be translated rather than passed through.
 * Anything unrecognised falls through to QLD, which is what the scenario
 * already does with a location it does not know.
 */
function locationFor(address: string): string {
  const a = ` ${norm(address)} `;
  if (/ nsw | new south wales | sydney /.test(a)) return "nsw";
  if (/ vic | victoria | melbourne /.test(a)) return "mel";
  if (/ wa | western australia | perth /.test(a)) return "per";
  if (/ qld | queensland | brisbane /.test(a)) return "qld";
  return "";
}

/** "Jane Mary Doe" becomes Jane / Mary Doe, which is how the contract reads. */
function splitName(full: string): { first: string; last: string } {
  const parts = full.trim().split(/\s+/);
  if (parts.length <= 1) return { first: full.trim(), last: "" };
  return { first: parts[0], last: parts.slice(1).join(" ") };
}

export interface MakeContractInput {
  proposalId: string;
  clientName: string;
  venueName: string;
  venueAddress: string;
  signerEmail: string;
  abn?: string | null;
  notes?: string | null;
  totalCents: number;
  signedAt: string;
  contractUrl: string;
  /** Where the client fills in their onboarding. The portal, not Jotform. */
  intakeUrl: string;
  /**
   * Set for a new client who has no Xero contact yet. Make's first step
   * finds or makes the contact and tells the portal its id. Left out for a
   * client who already has one, and the step is then skipped.
   */
  xero?: XeroRequestBlock | null;
  /** Copied in on the "client has signed" email. */
  salesRep?: SalesRepContact | null;
  lineItems: Array<{
    serviceName: string;
    priceCents: number;
    billing: string;
    term?: string | null;
  }>;
}

export function buildMakeContractPayload(input: MakeContractInput) {
  const signed = input.lineItems.map((li) => norm(li.serviceName));
  const has = (keys: string[]) => keys.some((k) => signed.includes(k));
  const yes = (on: boolean) => (on ? "Yes" : "No");

  const services = Object.fromEntries(
    Object.entries(SERVICE_FLAGS).map(([flag, names]) => [flag, yes(has(names))]),
  ) as Record<keyof typeof SERVICE_FLAGS, string>;

  /** The term a service was sold on, where the line item carries one. */
  const termFor = (names: string[]) =>
    input.lineItems.find((li) => names.includes(norm(li.serviceName)))?.term ?? "";

  const { first, last } = splitName(input.clientName);

  return {
    record_id: input.proposalId,
    // Only present when there is something to ask for. Make's Xero step
    // runs on the presence of `xero.name` and is skipped without it.
    ...(input.xero ? { xero: input.xero } : {}),
    ...salesRepBlock(input.salesRep),
    business_name: input.venueName || input.clientName,
    abn: input.abn ?? "",
    contact: {
      first_name: first,
      last_name: last,
      email: input.signerEmail,
    },
    location: locationFor(input.venueAddress),
    signed_at: input.signedAt,
    contract_pdf_url: input.contractUrl,
    intake_url: input.intakeUrl,
    contract_pdf_filename: `${input.venueName || input.clientName} signed contract.pdf`,
    notes: input.notes ?? "",
    services,
    terms: {
      meta_ads: termFor(SERVICE_FLAGS.meta_ads),
      tiktok_ads: termFor(SERVICE_FLAGS.tiktok_ads),
      influencer: termFor(SERVICE_FLAGS.influencer_marketing),
      videography: termFor(SERVICE_FLAGS.videography),
    },
    /**
     * These three decide which questions the onboarding form asks, so an
     * empty one quietly shortens the form. Two are read off the services
     * that were actually signed. `main_investment` means the client bought
     * something other than the complimentary Buffet Investment, which is
     * the only reading of it the signed services support.
     */
    team_flags: {
      buffet_investment: yes(has(BUFFET)),
      main_investment: yes(signed.some((s) => !BUFFET.includes(s))),
      tiktok_marketing: services.tiktok_ads,
    },
    pricing: {
      currency: "AUD",
      total: input.totalCents / 100,
      items: input.lineItems.map((li) => ({
        name: li.serviceName,
        price: li.priceCents / 100,
        billing: li.billing,
      })),
    },
  };
}

/**
 * Fired alongside the existing n8n notification, not instead of it, so
 * nothing that works today stops working while this is being proved out.
 */
export async function sendContractToMake(input: MakeContractInput) {
  if (!MAKE_CONTRACT_WEBHOOK_URL) {
    console.warn("[make] MAKE_CONTRACT_WEBHOOK_URL missing, nothing sent");
    return;
  }
  const payload = buildMakeContractPayload(input);
  try {
    await axios.post(MAKE_CONTRACT_WEBHOOK_URL, payload, {
      headers: { "Content-Type": "application/json" },
      timeout: 15000,
    });
    console.log(`[make] contract ${input.proposalId} sent`);
  } catch (err) {
    console.error(`[make] contract ${input.proposalId} failed:`, err);
  }
}

/**
 * THE ONBOARDING FORM, HANDED TO MAKE THE SAME WAY THE CONTRACT IS.
 *
 * Make's onboarding scenario used to be triggered by a Jotform, one per
 * state, and dug the client's details back out of the submission. The
 * portal owns that form now, so it sends the finished thing: the same
 * record id the contract carried, so the two line up, and links to the two
 * files the client is emailed.
 *
 * The contract scenario already wrote a Backlog Data record under this
 * record id, holding the Drive folder and the ClickUp task ids. Make reads
 * those back rather than having them passed around again.
 */
/**
 * THE AGREEMENT, AS AN ADDRESS MAKE CAN ALWAYS FETCH.
 *
 * Both onboarding scenarios fetch this as a file before they do anything
 * else. A proposal marked signed by hand has no contract file, and the
 * address used to go out empty, which stopped the run at its first step.
 *
 * Where a contract is on file, this is that file. Where there is none, it is
 * the portal's own address for the agreement with `allow_empty`, which
 * answers with one page saying no copy is held. Never empty.
 */
export function agreementUrlForMake(
  appUrl: string,
  proposalToken: string,
  agreementFileUrl?: string | null,
): string {
  const file = agreementFileUrl?.trim();
  if (file) return file;
  return `${appUrl.replace(/\/+$/, "")}/api/contract/by-token/${proposalToken}?allow_empty=1`;
}

const MAKE_ONBOARDING_WEBHOOK_URL = process.env.MAKE_ONBOARDING_WEBHOOK_URL;

export interface MakeOnboardingInput {
  proposalId: string;
  businessName: string;
  clientName: string;
  clientEmail: string;
  venueAddress: string;
  /** The signed contract, and the answers, both resolvable by token. */
  agreementUrl: string | null;
  responsesUrl: string;
  intakeUrl: string;
  /** Files the client uploaded on the form. */
  assets: string[];
  isEdit: boolean;
  notes?: string | null;
  totalCents?: number;
  contractLength?: string | null;
  lineItems?: Array<{ serviceName: string; priceCents: number; billing: string }>;
  /** Copied in on the welcome, payment and sign-off emails. */
  salesRep?: SalesRepContact | null;
}

export function buildMakeOnboardingPayload(input: MakeOnboardingInput) {
  const signed = (input.lineItems ?? []).map((li) => norm(li.serviceName));
  const has = (keys: string[]) => keys.some((k) => signed.includes(k));
  const yes = (on: boolean) => (on ? "Yes" : "No");
  const { first, last } = splitName(input.clientName);

  return {
    record_id: input.proposalId,
    ...salesRepBlock(input.salesRep),
    business_name: input.businessName || input.clientName,
    contact: { first_name: first, last_name: last, email: input.clientEmail },
    venue_address: input.venueAddress,
    agreement_url: input.agreementUrl ?? "",
    responses_url: input.responsesUrl,
    intake_url: input.intakeUrl,
    assets: input.assets,
    is_edit: input.isEdit,
    notes: input.notes ?? "",
    contract_length: input.contractLength ?? "",
    services: Object.fromEntries(
      Object.entries(SERVICE_FLAGS).map(([flag, names]) => [flag, yes(has(names))]),
    ),
    pricing: { currency: "AUD", total: (input.totalCents ?? 0) / 100 },
  };
}

/**
 * THE INTERNAL HALF, WHICH NOW WAITS FOR A HUMAN.
 *
 * Drive, ClickUp, the task status and the Slack post. This used to fire the
 * moment a client pressed Submit, so Slack announced a finished client
 * before anybody had read a word of their answers. It is now sent by the
 * sign-off action instead, once sales has checked the form and written
 * their notes.
 */
export async function sendOnboardingToMake(input: MakeOnboardingInput) {
  if (!MAKE_ONBOARDING_WEBHOOK_URL) {
    console.warn("[make] MAKE_ONBOARDING_WEBHOOK_URL missing, nothing sent");
    return;
  }
  const payload = buildMakeOnboardingPayload(input);
  try {
    await axios.post(MAKE_ONBOARDING_WEBHOOK_URL, payload, {
      headers: { "Content-Type": "application/json" },
      timeout: 15000,
    });
    console.log(`[make] onboarding ${input.proposalId} sent`);
  } catch (err) {
    console.error(`[make] onboarding ${input.proposalId} failed:`, err);
  }
}

/**
 * THE CLIENT'S HALF, WHICH DOES NOT WAIT.
 *
 * "Here's what happens next" and the payment reminder. These are the
 * client's own two emails, so they go the moment they submit: a client who
 * fills the form in on a Friday night should never be left wondering
 * whether it went through until somebody signs off on Monday.
 *
 * Its scenario also tells sales there is a form waiting to be read, which
 * is the notification that starts the sign-off step.
 */
const MAKE_ONBOARDING_SUBMITTED_WEBHOOK_URL =
  process.env.MAKE_ONBOARDING_SUBMITTED_WEBHOOK_URL;

export async function sendOnboardingSubmittedToMake(
  input: MakeOnboardingInput & { signOffUrl: string },
) {
  if (!MAKE_ONBOARDING_SUBMITTED_WEBHOOK_URL) {
    console.warn(
      "[make] MAKE_ONBOARDING_SUBMITTED_WEBHOOK_URL missing, nothing sent",
    );
    return;
  }
  const payload = {
    ...buildMakeOnboardingPayload(input),
    /** Where sales reads the answers and signs off. Never sent to a client. */
    sign_off_url: input.signOffUrl,
  };
  try {
    await axios.post(MAKE_ONBOARDING_SUBMITTED_WEBHOOK_URL, payload, {
      headers: { "Content-Type": "application/json" },
      timeout: 15000,
    });
    console.log(`[make] onboarding submitted ${input.proposalId} sent`);
  } catch (err) {
    console.error(
      `[make] onboarding submitted ${input.proposalId} failed:`,
      err,
    );
  }
}

/**
 * THE PROPOSAL LINK, EMAILED TO THE CLIENT.
 *
 * "The automatic proposal email isn't arriving. Could you fix the send and
 * also check the resend link?"
 *
 * It was going to an n8n webhook that answers 404: the workflow behind it is
 * no longer registered, so every send since has gone nowhere. Worse, the
 * dispatcher swallowed the failure, so the button still said "Proposal sent".
 *
 * It now goes to Make, alongside the contract and onboarding scenarios, on
 * the same Gmail connection that already sends as the agency. This one
 * reports whether it got through, so a dead webhook can never again look
 * like a successful send.
 */
const MAKE_PROPOSAL_WEBHOOK_URL = process.env.MAKE_PROPOSAL_WEBHOOK_URL;

export interface MakeProposalInput {
  proposalId: string;
  businessName: string;
  clientName: string;
  clientEmail: string;
  /** The client's own link. Never the team's. */
  portalUrl: string;
  /** False the first time it goes out, true every time after. */
  isResend: boolean;
  /** Copied in on the proposal email. */
  salesRep?: SalesRepContact | null;
}

export function buildMakeProposalPayload(input: MakeProposalInput) {
  const { first, last } = splitName(input.clientName);
  return {
    record_id: input.proposalId,
    ...salesRepBlock(input.salesRep),
    business_name: input.businessName || input.clientName,
    contact: { first_name: first, last_name: last, email: input.clientEmail },
    portal_url: input.portalUrl,
    is_resend: input.isResend,
  };
}

/**
 * Unlike the other two, this one throws. The team is standing at the button
 * waiting to hear whether their client got the link, so a failure has to
 * reach them rather than a console nobody is reading.
 */
export async function sendProposalEmailToMake(input: MakeProposalInput) {
  if (!MAKE_PROPOSAL_WEBHOOK_URL) {
    throw new Error(
      "The proposal email is not configured yet, so nothing was sent.",
    );
  }
  if (!input.clientEmail) {
    throw new Error("This client has no email address on file.");
  }

  const payload = buildMakeProposalPayload(input);
  const res = await axios.post(MAKE_PROPOSAL_WEBHOOK_URL, payload, {
    headers: { "Content-Type": "application/json" },
    timeout: 15000,
    validateStatus: () => true,
  });

  if (res.status < 200 || res.status >= 300) {
    throw new Error(
      `The email service refused the send (${res.status}). Nothing has gone to the client.`,
    );
  }

  console.log(`[make] proposal ${input.proposalId} link emailed`);
}

/**
 * THE CHASE EMAILS, AND THE TASK THAT FOLLOWS THE THIRD.
 *
 * Two webhooks. The first hands Make a finished email for a client who has
 * stopped part way: the subject and the HTML are rendered here, from the
 * templates the agency edits, so Make has nothing to decide and nothing to
 * look up. The second tells the team after Email 3, so Make can raise the
 * ClickUp task for the rep to call.
 *
 * Neither throws. Both report whether Make took it, because the cron writes
 * that answer onto the proposal: a chase that failed has to be visible to a
 * person, since it is never sent a second time on its own.
 */

/**
 * WHERE A CHASE COMES FROM, AND WHERE A REPLY GOES.
 *
 * The email is signed by the sales rep, but it is sent from the shared
 * inbox and replies land there too. Only the name on it is the rep's. One
 * constant, so the address cannot be right in one payload and wrong in the
 * other.
 */
export const FOLLOWUP_FROM_EMAIL =
  process.env.FOLLOWUP_FROM_EMAIL?.trim() || "info@lickyourphone.com";

const followUpWebhookUrl = () => process.env.MAKE_FOLLOWUP_WEBHOOK_URL?.trim() || "";
const followUpAlertWebhookUrl = () =>
  process.env.MAKE_FOLLOWUP_ALERT_WEBHOOK_URL?.trim() || "";

/**
 * Whether each webhook has somewhere to go.
 *
 * The cron asks this before it does anything. With either one missing it
 * must not claim or advance a single row: a chase marked as sent that never
 * left would be skipped for good.
 */
export function followUpWebhooksConfigured(): { email: boolean; alert: boolean } {
  return {
    email: Boolean(followUpWebhookUrl()),
    alert: Boolean(followUpAlertWebhookUrl()),
  };
}

export type MakeSendResult = { ok: true } | { ok: false; error: string };

export interface MakeFollowUpInput {
  proposalId: string;
  step: 1 | 2 | 3;
  stage: "unsigned" | "awaiting_onboarding";
  templateKey: string;
  businessName: string;
  /** The person, not the business. */
  contactName: string;
  clientEmail: string;
  /** Whose name is on it. Their own address is passed along for reference only. */
  repName: string;
  repEmail: string | null;
  subject: string;
  html: string;
  portalUrl: string;
  unsubscribeUrl: string;
  sentAt: string;
}

export function buildMakeFollowUpPayload(input: MakeFollowUpInput) {
  const { first, last } = splitName(input.contactName);
  return {
    record_id: input.proposalId,
    /** The same for a repeat of the same email, so Make can refuse a double. */
    idempotency_key: `${input.proposalId}:${input.stage}:${input.step}`,
    kind: "followup",
    template_key: input.templateKey,
    step: input.step,
    stage: input.stage,
    business_name: input.businessName,
    contact: { first_name: first, last_name: last, email: input.clientEmail },
    rep: { name: input.repName, email: input.repEmail ?? "" },
    ...salesRepBlock({ name: input.repName, email: input.repEmail ?? "" }),
    /** The display name is the rep's. The address is the shared inbox. */
    from_name: input.repName,
    from_email: FOLLOWUP_FROM_EMAIL,
    reply_to: FOLLOWUP_FROM_EMAIL,
    subject: input.subject,
    html: input.html,
    portal_url: input.portalUrl,
    unsubscribe_url: input.unsubscribeUrl,
    sent_at: input.sentAt,
  };
}

async function postToMake(
  url: string,
  payload: unknown,
  label: string,
): Promise<MakeSendResult> {
  try {
    const res = await axios.post(url, payload, {
      headers: { "Content-Type": "application/json" },
      timeout: 15000,
      validateStatus: () => true,
    });
    if (res.status < 200 || res.status >= 300) {
      console.error(`[make] ${label} refused (${res.status})`);
      return { ok: false, error: `The email service refused it (${res.status}).` };
    }
    console.log(`[make] ${label} sent`);
    return { ok: true };
  } catch (err) {
    console.error(`[make] ${label} failed:`, err);
    return { ok: false, error: "The email service could not be reached." };
  }
}

export async function sendFollowUpToMake(
  input: MakeFollowUpInput,
): Promise<MakeSendResult> {
  const url = followUpWebhookUrl();
  if (!url) return { ok: false, error: "The follow-up email is not configured." };
  if (!input.clientEmail) {
    return { ok: false, error: "This client has no email address on file." };
  }
  return postToMake(
    url,
    buildMakeFollowUpPayload(input),
    `follow-up ${input.step} for ${input.proposalId}`,
  );
}

export interface MakeFollowUpAlertInput {
  proposalId: string;
  stage: "unsigned" | "awaiting_onboarding";
  /** Written by the app, so the wording lives with the rest of the copy. */
  taskTitle: string;
  /** A Sydney date, YYYY-MM-DD. */
  dueDate: string;
  outstandingStep: string;
  businessName: string;
  contactName: string;
  clientEmail: string;
  repName: string;
  /** Who the task is for. Empty when nobody with a name could be found. */
  repEmail: string | null;
  firstViewedAt: string | null;
  lastViewedAt: string | null;
  /** How far they read, for whoever makes the call. */
  furthestSlideTitle: string | null;
  proposalUrl: string;
  portalUrl: string;
  slackText: string;
}

export function buildMakeFollowUpAlertPayload(input: MakeFollowUpAlertInput) {
  const { first, last } = splitName(input.contactName);
  return {
    record_id: input.proposalId,
    idempotency_key: `${input.proposalId}:${input.stage}:alert`,
    kind: "internal_alert",
    task_title: input.taskTitle,
    due_date: input.dueDate,
    assignee_email: input.repEmail ?? "",
    assignee_name: input.repName,
    /**
     * Where the task is sent. The rep when there is one, the shared inbox
     * when there is not, so Make never has an empty address to send to.
     */
    notify_email: input.repEmail?.trim() || FOLLOWUP_FROM_EMAIL,
    outstanding_step: input.outstandingStep,
    stage: input.stage,
    business_name: input.businessName,
    contact: { first_name: first, last_name: last, email: input.clientEmail },
    first_viewed_at: input.firstViewedAt ?? "",
    last_viewed_at: input.lastViewedAt ?? "",
    furthest_slide_title: input.furthestSlideTitle ?? "",
    proposal_url: input.proposalUrl,
    portal_url: input.portalUrl,
    slack_text: input.slackText,
  };
}

export async function sendFollowUpAlertToMake(
  input: MakeFollowUpAlertInput,
): Promise<MakeSendResult> {
  const url = followUpAlertWebhookUrl();
  if (!url) return { ok: false, error: "The follow-up alert is not configured." };
  return postToMake(
    url,
    buildMakeFollowUpAlertPayload(input),
    `follow-up alert for ${input.proposalId}`,
  );
}

/**
 * A RESET LINK FOR SOMEBODY WHO HAS FORGOTTEN THEIR PASSWORD.
 *
 * "When we are logging in there is no 'forgot your password?' option to
 * reset a password if we forgot it."
 *
 * The portal sends no email of its own, so this goes through the same Make
 * scenario as the contract, on the Gmail connection that already sends as
 * the agency. `xero_only` keeps the contract steps out of it.
 *
 * Only three things are handed over: who it is for, which copy of the
 * portal they asked from, and the one-off token. The wording and the link
 * are put together in Make, and Make refuses any address for the portal it
 * does not know. So this webhook cannot be used to send somebody an email
 * that says whatever the caller likes.
 */
export async function sendPasswordResetToMake(input: {
  email: string;
  appUrl: string;
  tokenHash: string;
}): Promise<MakeSendResult> {
  if (!MAKE_CONTRACT_WEBHOOK_URL) {
    return { ok: false, error: "The reset email is not configured." };
  }
  return postToMake(
    MAKE_CONTRACT_WEBHOOK_URL,
    {
      record_id: "password-reset",
      xero_only: true,
      password_reset: {
        email: input.email,
        app_url: input.appUrl.replace(/\/+$/, ""),
        token_hash: input.tokenHash,
      },
    },
    "password reset",
  );
}
