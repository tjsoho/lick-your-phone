import Link from "next/link";
import { notFound } from "next/navigation";
import React from "react";
import { getProposal } from "@/server-actions/proposals";
import SignOffPanel from "@/components/admin/SignOffPanel";
import {
  formatCents,
  formatDate,
  formatDateTime,
  formatStatus,
} from "@/lib/format";
import { cn } from "@/lib/utils";
import { createAdminClient } from "@/utils/server";
import { getAppUrl } from "@/lib/app-url";
import {
  ArrowLeft,
  Eye,
  Clock,
  AlertCircle,
  CreditCard,
  FilePlus2,
  Send,
  FileSignature,
  ClipboardCheck,
  DollarSign,
  Activity,
  Landmark,
  Mail,
  PauseCircle,
  PhoneCall,
  PlayCircle,
} from "lucide-react";
import ProposalInternalNotes from "@/components/admin/ProposalInternalNotes";
import ProposalDeckOverview from "@/components/admin/ProposalDeckOverview";
import PaymentMethodCard from "@/components/admin/PaymentMethodCard";
import ReadingReport from "@/components/admin/ReadingReport";
import FollowUpsCard from "@/components/admin/FollowUpsCard";
import { loadFollowUpView } from "@/lib/followup-view";
import { STOP_REASON_LABELS, type StopReason } from "@/lib/followups";
import ProposalDiscountTimer from "@/components/admin/ProposalDiscountTimer";
import SendProposalButton from "@/components/admin/SendProposalButton";
import ProposalPortalLink from "@/components/admin/ProposalPortalLink";
import { getProposalPresentation } from "@/server-actions/proposal-presentation";
import { getProposalReview } from "@/server-actions/proposal-review";
import DeleteProposalButton from "@/components/admin/DeleteProposalButton";
import { proposalDeleteBlock } from "@/lib/delete-rules";

interface InternalNote {
  id: string;
  content: string;
  created_at: string;
}

interface AuditMetadata {
  clientEmail?: string;
  clientName?: string;
  signerEmail?: string;
  totalAmount?: number;
  isEdit?: boolean;
  amount?: number;
  assets?: string[];
  [key: string]: unknown;
}

const EASE = "ease-brand";

/**
 * "Superseded" sent the agency to a dictionary, so the pill says what actually
 * happened. The database keeps the enum value; only the label changes.
 */
const statusLabels: Record<string, string> = {
  superseded: "replaced",
};

/** Muted, tonal pills — saturated Tailwind defaults read cheap next to the brand. */
const statusStyles: Record<string, string> = {
  draft: "bg-[#F2EDED] text-[#6B5A5A]",
  sent: "bg-[#EDF1F7] text-[#5B7394]",
  intake_complete: "bg-[#FBF3E3] text-[#9A7B2E]",
  signed: "bg-[#E9F2EC] text-[#4A7A5C]",
  superseded: "bg-lyp-cherry/[0.07] text-lyp-cherry",
};

/**
 * Tonal pills for the send banner, borrowing the status palette above so the
 * stage speaks the same colour language as the header: cherry asks for a hand,
 * green is live, amber is waiting, blue is informational, grey is inert.
 */
const stageToneStyles = {
  go: "border-lyp-cherry/20 bg-lyp-cherry/[0.08] text-lyp-cherry",
  live: "border-[#DCE9E1] bg-[#E9F2EC] text-[#4A7A5C]",
  wait: "border-[#F0E4C9] bg-[#FBF3E3] text-[#9A7B2E]",
  info: "border-[#E2E8F1] bg-[#EDF1F7] text-[#5B7394]",
  neutral: "border-[#EFE6E6] bg-lyp-white text-[#6B5A5A]",
} as const;

type StageTone = keyof typeof stageToneStyles;

/** A pill's words and its tone, decided together. */
type StageState = { label: string; tone: StageTone };

/** Timestamps arrive as ISO strings or null; an unparseable one is no date. */
function toMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : null;
}

const eventDetails: Record<
  string,
  {
    title: string;
    color: string;
    icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
    getDescription: (metadata: AuditMetadata) => string;
  }
> = {
  PROPOSAL_SENT: {
    title: "Proposal Sent",
    color: "border-[#E2E8F1] bg-[#EDF1F7] text-[#5B7394]",
    icon: Send,
    getDescription: (meta) =>
      `Sent to ${meta?.clientEmail || meta?.clientName || "Client"}`,
  },
  PROPOSAL_SIGNED: {
    title: "Proposal Signed",
    color: "border-[#DCE9E1] bg-[#E9F2EC] text-[#4A7A5C]",
    icon: FileSignature,
    getDescription: (meta) =>
      `Signed by ${meta?.signerEmail || meta?.clientName || "Client"}. Total: ${
        meta?.totalAmount ? formatCents(meta.totalAmount) : "—"
      }`,
  },
  INTAKE_COMPLETED: {
    title: "Onboarding Completed",
    color: "border-[#E4E2F0] bg-[#F0EEF8] text-[#6B6394]",
    icon: ClipboardCheck,
    getDescription: (meta) =>
      `${meta?.isEdit ? "Updated" : "Submitted"} by ${
        meta?.clientName || "Client"
      }${meta?.assets?.length ? ` with ${meta.assets.length} assets` : ""}`,
  },
  PAYMENT_CAPTURED: {
    title: "Payment Details Captured",
    color: "border-[#F0E4C9] bg-[#FBF3E3] text-[#9A7B2E]",
    icon: CreditCard,
    getDescription: (meta) =>
      `Payment details captured for ${meta?.clientName || "Client"}.`,
  },
  PAYMENT_SUCCEEDED: {
    title: "Payment Succeeded",
    color: "border-[#DCE9E1] bg-[#E9F2EC] text-[#4A7A5C]",
    icon: DollarSign,
    getDescription: (meta) =>
      `Payment of ${meta?.amount ? formatCents(meta.amount) : "—"} succeeded.`,
  },
  PROPOSAL_VIEWED: {
    title: "Opened by the Client",
    color: "border-[#E2E8F1] bg-[#EDF1F7] text-[#5B7394]",
    icon: Eye,
    getDescription: () => "The client opened their proposal for the first time.",
  },
  BANK_DETAILS_VIEWED: {
    title: "Bank Details Viewed",
    color: "border-[#F0E4C9] bg-[#FBF3E3] text-[#9A7B2E]",
    icon: Landmark,
    getDescription: (meta) =>
      `${meta?.viewedBy || "A staff member"} viewed the full account number.`,
  },
  // The minute or two between a new client pressing Save and their account
  // showing in Pinch, and the rare end where it never got there. Without
  // these two the timeline would print the raw record.
  PAYMENT_DETAILS_HELD: {
    title: "Bank Details Received",
    color: "border-[#F0E4C9] bg-[#FBF3E3] text-[#9A7B2E]",
    icon: Landmark,
    getDescription: () =>
      "The client saved their bank details. They are on their way to Pinch and will show as captured within a few minutes.",
  },
  PAYMENT_DETAILS_NOT_SAVED: {
    title: "Bank Details Not Saved",
    color: "border-lyp-cherry/15 bg-lyp-cherry/[0.06] text-lyp-cherry",
    icon: AlertCircle,
    getDescription: () =>
      "The client's bank details did not reach Pinch. Send them their portal link again and it will ask once more.",
  },
  PAYMENT_FAILED: {
    title: "Payment Failed",
    color: "border-lyp-cherry/15 bg-lyp-cherry/[0.06] text-lyp-cherry",
    icon: AlertCircle,
    getDescription: (meta) =>
      `Payment of ${meta?.amount ? formatCents(meta.amount) : "—"} failed.`,
  },
  // The chase emails. Without these four the timeline would fall back to
  // printing the raw record, which is no way to read "Email 2 went to Jane".
  FOLLOWUP_SENT: {
    title: "Follow-up Email",
    color: "border-[#E2E8F1] bg-[#EDF1F7] text-[#5B7394]",
    icon: Mail,
    getDescription: (meta) =>
      meta?.delivered === false
        ? `Email ${meta?.step ?? ""} to ${meta?.toEmail || "the client"} did not get through. It will not be sent again on its own.`
        : `Email ${meta?.step ?? ""} of 3 sent to ${meta?.toEmail || "the client"}, signed by ${meta?.repName || "the team"}.`,
  },
  FOLLOWUP_STOPPED: {
    title: "Follow-ups Stopped",
    color: "border-[#EFE6E6] bg-[#F7F1F1] text-[#6B5A5A]",
    icon: PauseCircle,
    getDescription: (meta) =>
      `${STOP_REASON_LABELS[meta?.reason as StopReason] ?? "Stopped"}${
        meta?.stoppedBy ? `, by ${meta.stoppedBy}` : ""
      }.`,
  },
  FOLLOWUP_RESUMED: {
    title: "Follow-ups Resumed",
    color: "border-[#DCE9E1] bg-[#E9F2EC] text-[#4A7A5C]",
    icon: PlayCircle,
    getDescription: (meta) =>
      `Started again by ${meta?.resumedBy || "the team"}.`,
  },
  FOLLOWUP_ALERT_RAISED: {
    title: "Call Task Raised",
    color: "border-[#F0E4C9] bg-[#FBF3E3] text-[#9A7B2E]",
    icon: PhoneCall,
    getDescription: (meta) =>
      `All three emails have gone. ${meta?.assignee || "The rep"} has a task to call, due ${meta?.dueDate || "the next working day"}.`,
  },
};

export default async function ProposalDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { data: proposal, error } = await getProposal(id);

  if (error || !proposal) return notFound();

  const supabase = await createAdminClient();

  // Who released the automations, where somebody did. The id on the proposal
  // is an auth user, so the readable name comes from the users table beside
  // it rather than being shown as a uuid.
  let signedOffByName: string | null = null;
  if (proposal.signed_off_by) {
    const { data: signer } = await supabase
      .from("users")
      .select("name, email")
      .eq("id", proposal.signed_off_by)
      .maybeSingle();
    signedOffByName = signer?.name ?? signer?.email ?? null;
  }

  const { data: auditEvents } = await supabase
    .from("audit_events")
    .select("*")
    .eq("entity_id", id)
    .eq("entity_type", "proposal")
    .order("created_at", { ascending: false });

  const events = auditEvents || [];

  // What decides whether this proposal can be deleted. The server action
  // checks again on delete; this only decides what the button says.
  const [{ count: documentCount }, { count: intakeCount }] = await Promise.all([
    supabase
      .from("documents")
      .select("id", { count: "exact", head: true })
      .eq("proposal_id", id),
    supabase
      .from("intake_responses")
      .select("id", { count: "exact", head: true })
      .eq("proposal_id", id),
  ]);
  const deleteBlock = proposalDeleteBlock({
    status: proposal.status,
    signedAt: proposal.signed_at,
    hasPayment: (proposal.payments?.length ?? 0) > 0,
    hasDocument: (documentCount ?? 0) > 0,
    hasIntake: (intakeCount ?? 0) > 0,
  });

  // The account the client put on file, if they gave one. Only the name, the
  // last three digits and the authority date are read here: the numbers stay
  // encrypted in the row and come out one deliberate click at a time.
  const { data: methodRow } = await supabase
    .from("payments")
    .select(
      "bank_account_name, bank_account_last_three, bank_authorised_at, card_brand, card_last_four, card_expiry",
    )
    .eq("proposal_id", id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const notes = (proposal.internal_notes ?? []) as unknown as InternalNote[];

  const { data: presentationPages } = await getProposalPresentation(id);

  // The deck as the client sees it, so a slide index in the reading report
  // can be named rather than numbered. Hidden pages are dropped, because the
  // client never counted them either.
  const deckTitles = (presentationPages ?? [])
    .filter((p) => p.overrideVisible ?? p.globalVisible)
    .map((p) => p.title ?? "Untitled");
  const { data: review } = await getProposalReview(id);

  // The chase emails for this proposal, already turned into sentences. A
  // failure here costs the card, never the page: the rest of the workspace
  // is how the team does its job and must not go down with it.
  const followUps = await loadFollowUpView(id).catch((err) => {
    console.error("[followups] the card could not be loaded:", err);
    return null;
  });

  // Versions started at 1 and only legacy rows are missing a number.
  const version = Number(proposal.version) || 1;

  // Notes are captured after signing, so the review section stays shut until then.
  const isOnboardingComplete = proposal.status === "intake_complete";
  const isSigned = proposal.status === "signed" || isOnboardingComplete;

  // A draft goes out for the first time; a sent proposal can have its link
  // emailed again. Signed and superseded ones have nowhere left to go.
  const isDraft = proposal.status === "draft";
  const canSend = isDraft || proposal.status === "sent";

  const appUrl = await getAppUrl();
  const portalUrl = proposal.token ? `${appUrl}/portal/${proposal.token}` : null;

  // THE TEAM'S OWN WAY IN.
  //
  // "At the moment Open client view uses the client link, so our opens are
  // recorded as the client's." Same deck, different token: a visit on this
  // one is not written to the proposal's first open, last open or reading
  // heat map. Every control on this page that opens the deck uses it; the
  // only link that stays the client's is the one you copy and send.
  const internalUrl = proposal.internal_token
    ? `${appUrl}/portal/${proposal.internal_token}`
    : portalUrl;

  // There is no sent_at column, so the audit trail is the record — and it is
  // already loaded above, newest first.
  const lastSentAt =
    events.find((event) => event.action === "PROPOSAL_SENT")?.created_at ??
    null;

  // Which of the four discount states the agency is looking at, decided once
  // on the server so the banner can say it in a pill. The running countdown
  // stays inside the timer, which ticks.
  const timerLocked = isSigned || proposal.status === "superseded";
  const discountStartMs = toMs(proposal.discount_starts_at);
  const discountEndMs = toMs(proposal.discount_expires_at);
  const nowMs = Date.now();

  let discountChip: StageState;
  if (timerLocked) {
    discountChip = { label: "Locked", tone: "neutral" };
  } else if (!proposal.discount_timer_active) {
    discountChip = { label: "Off — client sees full prices", tone: "neutral" };
  } else if (discountEndMs != null && discountEndMs <= nowMs) {
    discountChip = { label: "Window closed — set a new one", tone: "go" };
  } else if (discountStartMs != null && discountStartMs > nowMs) {
    discountChip = {
      label: `Scheduled — opens ${formatDateTime(proposal.discount_starts_at)}`,
      tone: "wait",
    };
  } else {
    discountChip = {
      label:
        discountEndMs != null
          ? `Running — ends ${formatDateTime(proposal.discount_expires_at)}`
          : "Running",
      tone: "live",
    };
  }

  // What the banner leads with. Four states, four honest headings — a signed
  // or replaced proposal says so instead of offering the same button again.
  const sendStage: StageState & { heading: string; lead: string } =
    proposal.status === "superseded"
      ? {
          heading: "Replaced by a newer version",
          label: "Replaced",
          tone: "neutral",
          lead: "This one was closed off when the next version was created. Nothing here reaches the client any more — send that version instead.",
        }
      : isSigned
        ? {
            heading: "Signed — nothing left to send",
            label: proposal.signed_at
              ? `Signed ${formatDate(proposal.signed_at)}`
              : "Signed",
            tone: "live",
            lead: "The client has signed, so the prices and the countdown are locked. Pick it up in Post-Signature Review below.",
          }
        : isDraft
          ? {
              heading: "Send it to the client",
              label: "Not sent yet",
              tone: "go",
              lead: "Nothing has reached the client yet. Set the discount window if you want one, then copy their link or email it — that is the whole of it.",
            }
          : {
              heading: "Sent — resend it if you need to",
              label: lastSentAt ? `Sent ${formatDate(lastSentAt)}` : "Sent",
              tone: "info",
              lead: "The client has their link. Anything changed above is live the moment they reload, and sending again emails the same link.",
            };

  return (
    <div className="mx-auto max-w-[64rem]">
      {/* ─────────────── Header ─────────────── */}
      <header className="animate-rise mb-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            href="/admin/proposals"
            title="Back to all proposals"
            className={`group inline-flex items-center gap-1.5 font-body text-[12px] font-semibold tracking-wide text-[#6B5A5A] transition-colors duration-500 ${EASE} hover:text-lyp-cherry`}
          >
            <ArrowLeft
              strokeWidth={1.5}
              className={`h-3.5 w-3.5 transition-transform duration-500 ${EASE} group-hover:-translate-x-0.5`}
            />
            Back to proposals
          </Link>

          {/* Quiet on purpose, and always here: a signed proposal still
              shows it, and clicking says why it cannot go. */}
          <DeleteProposalButton
            proposalId={id}
            clientName={proposal.clients?.name ?? null}
            venueName={proposal.venues?.name ?? null}
            status={proposal.status}
            blockReason={deleteBlock}
          />
        </div>

        <div className="mt-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div>
            <div className="flex items-center gap-3">
              <span className="h-px w-7 bg-lyp-cherry/30" />
              <span className="font-body text-[10px] font-medium uppercase tracking-[0.32em] text-lyp-cherry/70">
                Proposal
              </span>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <h1 className="font-heading text-[28px] font-bold leading-[1.05] tracking-[-0.03em] text-lyp-black">
                {proposal.clients?.name ?? "Proposal"}
              </h1>
              <span
                className={cn(
                  "inline-block rounded-full px-2.5 py-1 font-body text-[10px] font-medium uppercase tracking-[0.14em]",
                  statusStyles[proposal.status] ??
                    "bg-[#F2EDED] text-[#6B5A5A]",
                )}
              >
                {statusLabels[proposal.status] ??
                  formatStatus(proposal.status)}
              </span>
            </div>

            {/* The same pill the send banner ends with, repeated here:
                "love this button below, can we please duplicate it on top."
                Where a proposal stands is the first thing they look for, and
                it was eight sections down. */}
            <div className="mt-3">
              <StageChip label={sendStage.label} tone={sendStage.tone} />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {internalUrl && (
              <a
                href={internalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={`group inline-flex items-center gap-3 rounded-full border border-lyp-cherry/25 bg-lyp-cherry/[0.06] py-1.5 pl-5 pr-1.5 font-body text-[13px] font-semibold tracking-wide text-lyp-cherry transition-all duration-500 ${EASE} hover:bg-lyp-cherry/[0.12] active:scale-[0.985]`}
                title="Open the proposal on the team's own link — this visit is not recorded as a client open"
              >
                View Proposal
                <span
                  className={`flex h-8 w-8 items-center justify-center rounded-full bg-lyp-white transition-transform duration-500 ${EASE} group-hover:scale-105`}
                >
                  <Eye strokeWidth={1.5} className="h-3.5 w-3.5" />
                </span>
              </a>
            )}
            {/* No "Edit" button: this page *is* the editing surface. Everything
                a proposal can change — which pages show, the discounts, the
                timer — is below, in one scroll. */}
            {/* Was "Supersede", which the agency had to look up — and it
                carried a copy icon, which read as "copy the client link".
                Both are now plain. */}
            {proposal.status !== "superseded" && (
              <Link
                href={`/admin/proposals/${id}/edit?mode=supersede`}
                title="Close this proposal off and start the next version of it"
                className={`group inline-flex items-center gap-3 rounded-full border border-[#EFE6E6] bg-lyp-white py-1.5 pl-5 pr-1.5 font-body text-[13px] font-semibold tracking-wide text-lyp-black transition-all duration-500 ${EASE} hover:border-lyp-cherry/25 hover:text-lyp-cherry active:scale-[0.985]`}
              >
                Create new version
                <span
                  className={`flex h-8 w-8 items-center justify-center rounded-full bg-[#F7F1F1] transition-transform duration-500 ${EASE} group-hover:scale-105`}
                >
                  <FilePlus2 strokeWidth={1.5} className="h-3.5 w-3.5" />
                </span>
              </Link>
            )}
          </div>
        </div>
      </header>

      {/* ─────────────── Summary ─────────────── */}
      <dl
        className="animate-rise mb-8 grid grid-cols-2 gap-3 md:grid-cols-4"
        style={{ animationDelay: "80ms" }}
      >
        <InfoCard label="Client" value={proposal.clients?.name} />
        <InfoCard label="Venue" value={proposal.venues?.name} />
        <InfoCard
          label="Total"
          numeric
          value={
            proposal.total_snapshot_cents != null
              ? formatCents(proposal.total_snapshot_cents)
              : "—"
          }
        />
        <InfoCard
          label="Created"
          numeric
          value={formatDate(proposal.created_at)}
        />
        {version > 1 && (
          <InfoCard
            label="Version"
            numeric
            value={`v${version} — replaces v${version - 1}`}
          />
        )}
        {proposal.signed_at && (
          <InfoCard
            label="Signed"
            numeric
            value={formatDate(proposal.signed_at)}
          />
        )}
        {proposal.signer_email && (
          <InfoCard label="Signer" value={proposal.signer_email} />
        )}
      </dl>

      {/* ─────────────── Deck overview ─────────────── */}
      {/* The pill again, over the deck's pages: "not sent yet button needs to
          be at the top of the content pages as well so we can see if it's sent
          or not." Twenty-five page cards is a long way to scroll with no idea
          whether any of it has reached the client. */}
      <Section
        title="Deck Overview"
        delay="140ms"
        aside={<StageChip label={sendStage.label} tone={sendStage.tone} />}
      >
        <ProposalDeckOverview
          proposalId={id}
          initialPages={presentationPages ?? []}
          timerActive={proposal.discount_timer_active ?? false}
          timerStartsAt={proposal.discount_starts_at}
          timerExpiresAt={proposal.discount_expires_at}
          pricesLocked={isSigned || proposal.status === "superseded"}
        />
      </Section>

      {/* ─────────────── Review & Send ─────────────── */}
      {/* Two halves, deliberately unalike. Above: the quiet read — what the
          client gets and what it comes to, on the same white as the rest of
          the page. Below: a tinted banner, bled to the card's edges, holding
          the only three things on this page that still want a hand. The
          agency's note was that the send never looked like a stage; it does
          now because it has its own ground to stand on. */}
      <Section title="Review & Send" delay="200ms">
        <p className="font-body text-[13px] leading-relaxed text-[#6B5A5A]">
          {canSend
            ? "A last read of what the client gets. Everything that needs doing is in the band at the foot of this card."
            : "Nothing left to send from here — this is a record of what went out."}
        </p>

        {review && (
          <>
            {/* Three tiles, not four: "remove the pages the client sees from
                this step". The deck's own list above already says how many
                pages there are, by being the list. */}
            <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <ReviewTile
                label="Services offered"
                value={String(review.lines.length)}
                hint={
                  review.lines.length === 0
                    ? "no priced services in this deck"
                    : review.lines.some((line) => line.hasChoice)
                      ? "some have tiers the client picks from"
                      : "one price each"
                }
              />
              <ReviewTile
                label="One-off total"
                value={
                  review.oneOffCents > 0
                    ? formatCents(review.oneOffCents)
                    : "—"
                }
                hint="if they take everything"
              />
              {/* The cadence the client is quoted in, so this reads as the
                  deck reads. The monthly figure stays beside it because that
                  is what will actually be billed. */}
              <ReviewTile
                label="Weekly total"
                value={
                  review.weeklyCents > 0
                    ? `${formatCents(review.weeklyCents)}/wk`
                    : "—"
                }
                hint="if they take everything"
              />
              <ReviewTile
                label="Monthly total"
                value={
                  review.monthlyCents > 0
                    ? `${formatCents(review.monthlyCents)}/mo`
                    : "—"
                }
                hint="the same money, as billed"
              />
            </dl>

            {/* Said once, plainly, rather than left to be inferred from the
                timer below: these numbers are either the discounted ones or
                they are not. */}
            <p className="mt-3 font-body text-[12px] leading-relaxed text-[#6B5A5A]">
              {review.discountLive
                ? "These are the discounted prices — the offer is running now."
                : review.startsAt &&
                    new Date(review.startsAt).getTime() > Date.now()
                  ? `These are full prices. The discount is scheduled and opens ${formatDateTime(review.startsAt)}.`
                  : "These are full prices — no discount is reaching the client. Set the window below."}
            </p>

            {review.lines.length > 0 && (
              <ul className="mt-4 divide-y divide-[#F7F1F1] rounded-2xl border border-[#EFE6E6] bg-[#FCFAFA] px-4">
                {review.lines.map((line) => (
                  <li
                    key={line.serviceId}
                    className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5"
                  >
                    <span className="font-body text-[13px] text-lyp-black">
                      {line.name}
                      {line.discountPct != null && (
                        <span className="ml-2 rounded-full bg-lyp-cherry/[0.08] px-2 py-0.5 font-body text-[9px] font-medium uppercase tracking-[0.16em] text-lyp-cherry">
                          {Math.round(line.discountPct * 100)}% off
                        </span>
                      )}
                    </span>
                    <span className="font-body text-[13px] tabular-nums text-[#6B5A5A]">
                      {line.period === "in_kind" ? (
                        "Complimentary"
                      ) : (
                        <>
                          {line.hasChoice ? "from " : ""}
                          {formatCents(line.fromCents)}
                          {line.period === "week"
                            ? "/wk"
                            : line.period === "month"
                              ? "/mo"
                              : ""}
                        </>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        {/* ───── The send banner ───── */}
        {/* Negative margins take it to the card's own edges, so the tint runs
            edge to edge and the stage reads as a footer to the review rather
            than another paragraph of it. */}
        <div className="-mx-5 -mb-5 mt-7 border-t border-lyp-cherry/15 bg-lyp-cherry/[0.045] px-5 py-5">
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5">
                <span className="h-px w-5 bg-lyp-cherry/40" />
                <span className="font-body text-[10px] font-medium uppercase tracking-[0.3em] text-lyp-cherry">
                  {canSend ? "Final step" : "Final step — closed"}
                </span>
              </div>
              <h3 className="mt-2.5 font-heading text-[19px] font-bold leading-[1.15] tracking-[-0.02em] text-lyp-black">
                {sendStage.heading}
              </h3>
              <p className="mt-1.5 max-w-[44rem] font-body text-[12.5px] leading-relaxed text-[#6B5A5A]">
                {sendStage.lead}
              </p>
            </div>
            <StageChip label={sendStage.label} tone={sendStage.tone} />
          </div>

          <div className="mt-5 space-y-3.5">
            {/* 1 — the discount window. The pill is a server snapshot of which
                of the four states this is in; the live countdown belongs to
                the timer, which has a clock. */}
            <SendStep
              index={canSend ? 1 : undefined}
              title="Discount window"
              chip={discountChip.label}
              chipTone={discountChip.tone}
            >
              <ProposalDiscountTimer
                proposalId={id}
                initialActive={proposal.discount_timer_active ?? false}
                initialStartsAt={proposal.discount_starts_at}
                initialExpiresAt={proposal.discount_expires_at}
                locked={timerLocked}
                variant="step"
              />
            </SendStep>

            {/* 2 — the client's own link, which stays useful after signing:
                it is how anyone opens the client view. */}
            {portalUrl && (
              <SendStep
                index={canSend ? 2 : undefined}
                title="Client link"
                chip={canSend ? "Ready to copy" : "Still opens"}
                chipTone="neutral"
              >
                <ProposalPortalLink
                  url={portalUrl}
                  internalUrl={internalUrl !== portalUrl ? internalUrl : null}
                  variant="step"
                />
              </SendStep>
            )}

            {/* 3 — the end of it. */}
            <SendStep
              index={canSend ? 3 : undefined}
              title={
                canSend
                  ? isDraft
                    ? "Send the proposal"
                    : "Send the link again"
                  : "Nothing left to send"
              }
            >
              {canSend ? (
                <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
                  <p className="min-w-0 flex-1 font-body text-[12.5px] leading-relaxed text-[#6B5A5A]">
                    {isDraft
                      ? "Emails the client their link and marks this proposal as sent. Everything above is live the moment they open it. This is the last thing on this page."
                      : "The client already has this link. Sending again emails the same one — they always see the deck and discount as set above."}
                  </p>
                  <SendProposalButton
                    proposalId={id}
                    status={proposal.status}
                    variant="pill"
                  />
                </div>
              ) : (
                <p className="font-body text-[12.5px] leading-relaxed text-[#6B5A5A]">
                  {proposal.status === "superseded"
                    ? "This proposal has been replaced by a newer version. Send that one instead."
                    : "The client has signed. Finish up in Post-Signature Review below."}
                </p>
              )}
            </SendStep>
          </div>
        </div>
      </Section>

      {/* ─────────────── How They Read It ───────────────

          This sits ABOVE Post-Signature Review and outside its signed-only
          branch, on purpose. It used to live inside it, which meant the
          reading report only appeared once the client had signed — by which
          point nobody needs to know how far they got. The whole reason the
          agency asked for it was the client who goes quiet, and that client
          has not signed. It now shows the moment they open their link. */}
      <Section title="How They Read It" delay="220ms">
        <ReadingReport
          firstViewedAt={proposal.first_viewed_at}
          lastViewedAt={proposal.last_viewed_at}
          furthestPage={proposal.furthest_page}
          pageSeconds={(proposal.page_seconds ?? {}) as Record<string, number>}
          pageTitles={deckTitles}
        />
      </Section>

      {/* ─────────────── Follow-ups ───────────────

          Beside the reading report on purpose. That says how far a quiet
          client got, and this says what is being done about it. Like the
          report it sits outside the signed-only branch, because the client
          being chased is usually the one who has not signed. */}
      <Section title="Follow-ups" delay="230ms">
        {followUps ? (
          <FollowUpsCard proposalId={id} view={followUps} />
        ) : (
          <p className="font-body text-[13px] leading-relaxed text-[#6B5A5A]">
            The follow-ups for this proposal could not be loaded. Reload the
            page to try again.
          </p>
        )}
      </Section>

      {/* ─────────────── Post-Signature Review ─────────────── */}
      <Section title="Post-Signature Review" delay="240ms">
        {!isSigned ? (
          <div className="space-y-5">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-[#F7F1F1]">
                <Clock strokeWidth={1.25} className="h-4 w-4 text-[#867474]" />
              </span>
              <p className="font-body text-[13px] leading-relaxed text-[#6B5A5A]">
                Opens once the client signs.
              </p>
            </div>

            {/* Superseding carries notes over, so show them rather than
                hiding the team's own words until the client signs again. */}
            {notes.length > 0 && (
              <div className="rounded-2xl border border-[#EFE6E6] bg-[#FCFAFA] px-4 py-3.5">
                <p className="mb-2.5 font-body text-[10px] font-medium uppercase tracking-[0.22em] text-[#867474]">
                  Notes carried over
                </p>
                <ul className="space-y-2.5">
                  {notes.map((note) => (
                    <li
                      key={note.id}
                      className="border-l-2 border-[#EFE6E6] pl-3 font-body text-[13px] leading-relaxed text-[#6B5A5A]"
                    >
                      {note.content}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-6">
            {methodRow && (
              <PaymentMethodCard
                proposalId={id}
                accountName={methodRow.bank_account_name}
                lastThree={methodRow.bank_account_last_three}
                authorisedAt={methodRow.bank_authorised_at}
                cardBrand={methodRow.card_brand}
                cardLastFour={methodRow.card_last_four}
                cardExpiry={methodRow.card_expiry}
              />
            )}

            {/* Onboarding form check */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#EFE6E6] bg-[#FCFAFA] px-4 py-3.5">
              <div className="flex items-start gap-3">
                <span
                  className={cn(
                    "mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full",
                    isOnboardingComplete
                      ? "bg-lyp-cherry/[0.08]"
                      : "bg-[#F7F1F1]",
                  )}
                >
                  <ClipboardCheck
                    strokeWidth={1.25}
                    className={cn(
                      "h-4 w-4",
                      isOnboardingComplete
                        ? "text-lyp-cherry"
                        : "text-[#867474]",
                    )}
                  />
                </span>
                <div>
                  <p className="font-body text-[13px] font-semibold text-lyp-black">
                    Onboarding form
                  </p>
                  <p className="mt-0.5 font-body text-[12px] text-[#6B5A5A]">
                    {isOnboardingComplete
                      ? "Submitted by the client — check it has everything the team needs."
                      : "Not submitted yet. Chase the client before briefing the team."}
                  </p>
                </div>
              </div>
              <Link
                href={`/admin/proposals/${id}/intake`}
                title="Read the client's onboarding answers"
                className={`inline-flex flex-shrink-0 items-center gap-2 rounded-full border border-[#EFE6E6] bg-lyp-white px-4 py-2 font-body text-[12.5px] font-semibold tracking-wide text-lyp-black transition-all duration-500 ${EASE} hover:border-lyp-cherry/25 hover:text-lyp-cherry active:scale-[0.985]`}
              >
                Review form
              </Link>
            </div>

            {/* THE SIGN-OFF, which is what actually releases the team's
                half of the automation and carries the notes to ClickUp. */}
            <div>
              <p className="mb-1 font-body text-[10px] font-medium uppercase tracking-[0.22em] text-[#867474]">
                Sign Off
              </p>
              <p className="mb-3.5 font-body text-[12px] text-[#6B5A5A]">
                Nothing reaches the team until this is done.
              </p>
              <SignOffPanel
                proposalId={id}
                status={proposal.status}
                signedAt={proposal.signed_at ?? null}
                signedOffAt={proposal.signed_off_at ?? null}
                signedOffByName={signedOffByName}
                existingNotes={proposal.sign_off_notes ?? null}
              />
            </div>

            {/* Internal notes */}
            <div>
              <p className="mb-1 font-body text-[10px] font-medium uppercase tracking-[0.22em] text-[#867474]">
                Internal Notes
              </p>
              <p className="mb-3.5 font-body text-[12px] text-[#6B5A5A]">
                A running record for this proposal, kept here. It is the sign
                off note above that reaches the ClickUp task.
              </p>
              <ProposalInternalNotes proposalId={id} initialNotes={notes} />
            </div>
          </div>
        )}
      </Section>

      {/* ─────────────── Activity Timeline ─────────────── */}
      <Section title="Activity Timeline" delay="280ms">
        {events.length === 0 ? (
          <EmptyRow icon={Activity} message="No activity recorded yet." />
        ) : (
          <div className="relative ml-4 space-y-6 border-l border-[#F1E8E8] pl-6">
            {events.map((event) => {
              const meta = (event.metadata || {}) as AuditMetadata;
              const config = eventDetails[event.action] || {
                title: event.action.replace(/_/g, " "),
                color: "border-[#EFE6E6] bg-[#F7F1F1] text-[#6B5A5A]",
                icon: Activity,
                getDescription: (m: AuditMetadata) =>
                  m && Object.keys(m).length > 0
                    ? JSON.stringify(m)
                    : "No details available.",
              };
              const Icon = config.icon;
              return (
                <div key={event.id} className="relative">
                  {/* Timeline dot */}
                  <span
                    className={cn(
                      "absolute -left-[37px] top-0.5 flex h-6 w-6 items-center justify-center rounded-full border",
                      config.color,
                    )}
                  >
                    <Icon strokeWidth={1.5} className="h-3.5 w-3.5" />
                  </span>

                  {/* Timeline content */}
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="font-heading text-[14px] font-bold capitalize tracking-[-0.01em] text-lyp-black">
                        {config.title}
                      </h4>
                      <span className="rounded-full bg-[#F7F1F1] px-2 py-0.5 font-body text-[9px] font-medium uppercase tracking-[0.18em] text-[#867474]">
                        {event.actor_type}
                      </span>
                    </div>
                    <p className="mt-1 font-body text-[13px] leading-relaxed text-[#6B5A5A]">
                      {config.getDescription(meta)}
                    </p>
                    <p className="mt-1.5 font-body text-[11px] tabular-nums text-[#9C8C8C]">
                      {formatDateTime(event.created_at)}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Section>
    </div>
  );
}

function InfoCard({
  label,
  value,
  numeric = false,
}: {
  label: string;
  value?: string | null;
  numeric?: boolean;
}) {
  return (
    <div
      className={`rounded-2xl border border-[#EFE6E6] bg-lyp-white px-4 py-3.5 transition-all duration-500 ${EASE} hover:shadow-[0_12px_28px_-16px_rgba(61,11,17,0.25)]`}
    >
      <dt className="font-body text-[10px] font-medium uppercase tracking-[0.22em] text-[#867474]">
        {label}
      </dt>
      <dd
        className={cn(
          "mt-1.5 break-words font-body text-[14px] text-lyp-black",
          numeric && "tabular-nums",
        )}
      >
        {value ?? "—"}
      </dd>
    </div>
  );
}

/** A single number in the review stage, with the sentence that qualifies it. */
function ReviewTile({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint: string;
}) {
  return (
    <div className="rounded-2xl border border-[#EFE6E6] bg-[#FCFAFA] px-4 py-3.5">
      <dt className="font-body text-[10px] font-medium uppercase tracking-[0.22em] text-[#867474]">
        {label}
      </dt>
      <dd className="mt-1.5 font-heading text-[18px] font-bold tabular-nums tracking-[-0.02em] text-lyp-black">
        {value}
      </dd>
      <p className="mt-1 font-body text-[11px] leading-relaxed text-[#867474]">
        {hint}
      </p>
    </div>
  );
}

/** The state of one thing, said in three or four words with a dot of colour. */
function StageChip({ label, tone }: { label: string; tone: StageTone }) {
  return (
    <span
      className={cn(
        "inline-flex flex-shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 font-body text-[11px] font-semibold tracking-wide",
        stageToneStyles[tone],
      )}
    >
      <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-current" />
      {label}
    </span>
  );
}

/**
 * One of the three things in the send banner, on its own frosted panel.
 *
 * `index` numbers it while there is still something to do. Once the proposal
 * is signed or replaced the numbers come off — a numbered list invites the
 * list to be worked through, and by then there is nothing to work through.
 */
function SendStep({
  index,
  title,
  chip,
  chipTone = "neutral",
  children,
}: {
  index?: number;
  title: string;
  chip?: string;
  chipTone?: StageTone;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-lyp-cherry/10 bg-lyp-white/70 px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 items-center gap-3">
          <span
            className={cn(
              "flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full font-body text-[11px] font-semibold tabular-nums",
              index != null
                ? "bg-lyp-cherry text-lyp-white"
                : "bg-[#F2EDED] text-[#867474]",
            )}
          >
            {index ?? <span className="h-1.5 w-1.5 rounded-full bg-current" />}
          </span>
          <p className="font-heading text-[14px] font-bold tracking-[-0.01em] text-lyp-black">
            {title}
          </p>
        </div>
        {chip && <StageChip label={chip} tone={chipTone} />}
      </div>
      <div className="mt-3.5">{children}</div>
    </div>
  );
}

function EmptyRow({
  icon: Icon,
  message,
}: {
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  message: string;
}) {
  return (
    <div className="px-6 py-10 text-center">
      <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-lyp-cherry/[0.05] ring-1 ring-lyp-cherry/10">
        <Icon strokeWidth={1} className="h-5 w-5 text-lyp-cherry/60" />
      </span>
      <p className="mt-4 font-body text-[13px] text-[#6B5A5A]">{message}</p>
    </div>
  );
}

function Section({
  title,
  children,
  delay,
  aside,
}: {
  title: string;
  children: React.ReactNode;
  delay: string;
  /** Sits on the heading row, hard right. Used for the send-stage pill. */
  aside?: React.ReactNode;
}) {
  return (
    <section className="animate-rise mb-8" style={{ animationDelay: delay }}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 className="font-heading text-[16px] font-bold tracking-[-0.02em] text-lyp-black">
          {title}
        </h2>
        {aside}
      </div>
      <div className="mt-3.5 overflow-hidden rounded-2xl border border-[#EFE6E6] bg-lyp-white p-5">
        {children}
      </div>
    </section>
  );
}
