"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  Mail,
  PauseCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  resumeFollowUps,
  setFollowUpRep,
  setFollowUpsCompleted,
  stopFollowUps,
} from "@/server-actions/followups";
import type { FollowUpTone, FollowUpView } from "@/lib/followup-view";
import type { ManualStopReason } from "@/lib/followups";

const EASE = "ease-brand";

const EYEBROW =
  "font-body text-[10px] font-medium uppercase tracking-[0.22em] text-[#867474]";

const PILL = `inline-flex flex-shrink-0 items-center gap-2 rounded-full border border-[#EFE6E6] bg-lyp-white px-4 py-2 font-body text-[12.5px] font-semibold tracking-wide text-lyp-black transition-all duration-500 ${EASE} hover:border-lyp-cherry/25 hover:text-lyp-cherry active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-55`;

const FIELD = `rounded-xl border border-[#EFE6E6] bg-lyp-white px-3.5 py-2.5 font-body text-[13px] text-lyp-black transition-colors duration-500 ${EASE} focus:border-lyp-cherry/40 focus:outline-none disabled:opacity-60`;

/** The reasons a person can give, in the order they are most often true. */
const REASONS: Array<{ value: ManualStopReason; label: string }> = [
  { value: "paused", label: "Paused for now" },
  { value: "client_asked", label: "The client asked us to stop" },
  { value: "lost", label: "The deal is lost" },
  { value: "other", label: "Another reason" },
];

const TONE_ICON: Record<
  FollowUpTone,
  {
    icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
    ring: string;
    ink: string;
  }
> = {
  running: { icon: Mail, ring: "bg-lyp-cherry/[0.08]", ink: "text-lyp-cherry" },
  stopped: { icon: PauseCircle, ring: "bg-[#F7F1F1]", ink: "text-[#867474]" },
  done: { icon: CheckCircle2, ring: "bg-[#E9F2EC]", ink: "text-[#4A7A5C]" },
  idle: { icon: Clock, ring: "bg-[#F7F1F1]", ink: "text-[#867474]" },
  warning: { icon: AlertTriangle, ring: "bg-[#FBF3E3]", ink: "text-[#9A7B2E]" },
};

/**
 * THE REMINDERS FOR A CLIENT WHO HAS GONE QUIET, AND THE WAY TO CALL THEM OFF.
 *
 * Three emails go on their own, and the worry with anything automatic is
 * that it carries on after it should have stopped. So this card answers the
 * questions somebody would ask before trusting it: is it running, what is
 * it waiting on, when does the next one go, whose name is on it, and what
 * has already been sent. Then it gives them the three ways to end it.
 *
 * There is no button to send one now. It is the easiest way to email
 * somebody by mistake, and the schedule is the whole point.
 *
 * Every sentence and date arrives ready from the server, worked out by the
 * same rules the hourly job uses, so this cannot say one thing while the
 * job does another.
 */
export default function FollowUpsCard({
  proposalId,
  view,
}: {
  proposalId: string;
  view: FollowUpView;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<null | "stop" | "resume" | "tick" | "rep">(null);
  const [reason, setReason] = useState<ManualStopReason>("paused");

  /** One at a time, and the page is read again after each, win or lose. */
  async function run(
    kind: "stop" | "resume" | "tick" | "rep",
    action: () => Promise<{ error: string | null }>,
    done: string,
  ) {
    if (busy) return;
    setBusy(kind);
    const res = await action();
    if (res?.error) toast.error(res.error);
    else toast.success(done);
    router.refresh();
    setBusy(null);
  }

  const tone = TONE_ICON[view.tone];
  const Icon = tone.icon;

  return (
    <div className="space-y-5">
      {!view.switchedOn && (
        <div className="flex items-start gap-2.5 rounded-xl border border-[#F2E2C4] bg-[#FDF8EE] px-3.5 py-3">
          <AlertTriangle
            strokeWidth={1.75}
            className="mt-px h-3.5 w-3.5 flex-shrink-0 text-[#9A7B2E]"
          />
          <p className="font-body text-[11px] leading-relaxed text-[#8A6E2A]">
            Follow-ups are switched off at the moment, so nothing will be
            sent. The dates here show what would happen if they were on.
            {view.offInPortal && (
              <>
                {" "}
                Switch them back on from{" "}
                <a href="/admin/email-templates" className="underline">
                  Email Templates
                </a>
                .
              </>
            )}
          </p>
        </div>
      )}

      {/* Where it stands, and what has gone. */}
      <div className="rounded-2xl border border-[#EFE6E6] bg-[#FCFAFA] px-4 py-3.5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span
              className={cn(
                "mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full",
                tone.ring,
              )}
            >
              <Icon strokeWidth={1.25} className={cn("h-4 w-4", tone.ink)} />
            </span>
            <div>
              <p className="font-body text-[13px] font-semibold text-lyp-black">
                {view.headline}
              </p>
              {view.detail && (
                <p className="mt-0.5 font-body text-[12px] text-[#6B5A5A]">
                  {view.detail}
                </p>
              )}
              {view.outstanding && (
                <p className="mt-0.5 font-body text-[12px] text-[#6B5A5A]">
                  Still to do: {view.outstanding.replace(/^your /, "the ")}
                  {view.emailsSent != null &&
                    ` · ${view.emailsSent} of 3 emails sent`}
                </p>
              )}
              {view.stoppedLine && (
                <p className="mt-0.5 font-body text-[12px] text-[#867474]">
                  {view.stoppedLine}
                </p>
              )}
            </div>
          </div>

          {view.canResume && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                run(
                  "resume",
                  () => resumeFollowUps(proposalId),
                  "Follow-ups resumed.",
                )
              }
              title="Start the reminders again from where they stopped. Nothing already sent is sent twice."
              className={PILL}
            >
              {busy === "resume" && (
                <Loader2 strokeWidth={1.75} className="h-3.5 w-3.5 animate-spin" />
              )}
              Resume
            </button>
          )}
        </div>

        <div className="mt-4 border-t border-[#F1E8E8] pt-3.5">
          <p className={cn("mb-2.5", EYEBROW)}>What has gone</p>
          {view.sends.length === 0 ? (
            <p className="font-body text-[12px] text-[#6B5A5A]">
              Nothing has been sent yet.
            </p>
          ) : (
            <ul className="space-y-2">
              {view.sends.map((send) => (
                <li key={send.id}>
                  <p className="font-body text-[12px] text-lyp-black">
                    {send.label}
                    <span className="text-[#6B5A5A]">
                      {" · "}
                      {send.when}
                      {send.to && ` · to ${send.to}`}
                    </span>
                  </p>
                  {send.subject && (
                    <p className="mt-0.5 font-body text-[12px] text-[#867474]">
                      {send.subject}
                    </p>
                  )}
                  {send.status === "failed" && (
                    <p className="mt-0.5 font-body text-[12px] font-semibold text-lyp-cherry">
                      This one did not get through. {send.error ?? ""} It will
                      not be sent again on its own.
                    </p>
                  )}
                  {send.status === "pending" && (
                    <p className="mt-0.5 font-body text-[12px] font-semibold text-[#9A7B2E]">
                      Not confirmed. Check before assuming the client got it.
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Whose name is on them. */}
      <div>
        <p className={cn("mb-1", EYEBROW)}>Signed By</p>
        <p className="mb-3.5 font-body text-[12px] text-[#6B5A5A]">
          {view.rep.name}, {view.rep.because}. Replies go to {view.replyTo}.
        </p>
        {view.rep.canChange && view.rep.choices.length > 0 && (
          <>
            <label htmlFor="followup-rep" className="sr-only">
              Sign these emails as
            </label>
            <select
              id="followup-rep"
              value={view.rep.overrideId ?? ""}
              disabled={busy !== null}
              onChange={(e) =>
                run(
                  "rep",
                  () => setFollowUpRep(proposalId, e.target.value || null),
                  "Saved.",
                )
              }
              className={cn(FIELD, "w-full sm:w-auto")}
            >
              <option value="">Use the sales rep on the proposal</option>
              {view.rep.choices.map((choice) => (
                <option key={choice.id} value={choice.id}>
                  Sign as {choice.name}
                </option>
              ))}
            </select>
          </>
        )}
      </div>

      {/* Calling it off for a reason. */}
      {view.canStop && (
        <div>
          <p className={cn("mb-1", EYEBROW)}>Stop Follow-ups</p>
          <p className="mb-3.5 font-body text-[12px] text-[#6B5A5A]">
            No more reminders go to this client. You can resume it later.
          </p>
          <div className="flex flex-wrap items-center gap-2.5">
            <label htmlFor="followup-reason" className="sr-only">
              Reason for stopping
            </label>
            <select
              id="followup-reason"
              value={reason}
              disabled={busy !== null}
              onChange={(e) => setReason(e.target.value as ManualStopReason)}
              className={FIELD}
            >
              {REASONS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                run(
                  "stop",
                  () => stopFollowUps(proposalId, reason),
                  "Follow-ups stopped.",
                )
              }
              title="Stop the reminders for this client"
              className={PILL}
            >
              {busy === "stop" && (
                <Loader2 strokeWidth={1.75} className="h-3.5 w-3.5 animate-spin" />
              )}
              Stop follow-ups
            </button>
          </div>
        </div>
      )}

      {/* The tick, for a client who did it all outside the portal. */}
      <label
        htmlFor="followup-completed"
        className={cn(
          "flex items-start gap-3 rounded-2xl border border-[#EFE6E6] bg-[#FCFAFA] px-4 py-3.5",
          view.canTickCompleted ? "cursor-pointer" : "opacity-60",
        )}
      >
        <input
          id="followup-completed"
          type="checkbox"
          checked={view.completedTicked}
          disabled={busy !== null || !view.canTickCompleted}
          onChange={(e) =>
            run(
              "tick",
              () => setFollowUpsCompleted(proposalId, e.target.checked),
              e.target.checked
                ? "Marked as completed. Follow-ups stopped."
                : "Unticked. Follow-ups resumed.",
            )
          }
          className="mt-0.5 h-4 w-4 flex-shrink-0 accent-lyp-cherry"
        />
        <span>
          <span className="block font-body text-[13px] font-semibold text-lyp-black">
            Completed onboarding, signed and paid
          </span>
          <span className="mt-0.5 block font-body text-[12px] text-[#6B5A5A]">
            Tick this when the client has done everything another way. It
            stops every reminder for this proposal. Untick it to start them
            again.
          </span>
        </span>
      </label>

      <p className="font-body text-[11px] leading-relaxed text-[#867474]">
        Reminders go at 9:30am Sydney time on working days, and never on a
        weekend or a NSW public holiday.
      </p>
    </div>
  );
}
