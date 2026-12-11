"use client";

import { useState, useTransition } from "react";
import toast from "react-hot-toast";
import { BellOff, BellRing } from "lucide-react";
import { setReminderSwitch, type ReminderSwitch } from "@/server-actions/followups";

const EASE = "ease-brand";

/** "11 December 2026, 9:30am", in Sydney, which is where the emails are timed. */
function sydney(iso: string): string {
  return new Date(iso)
    .toLocaleString("en-AU", {
      timeZone: "Australia/Sydney",
      day: "numeric",
      month: "long",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    })
    .replace(" at ", ", ")
    .replace(/\s?(am|pm)$/i, (m) => m.trim().toLowerCase());
}

/**
 * ONE SWITCH FOR THE THREE CHASE EMAILS.
 *
 * It sits above the list because it is about the last three emails as a
 * set, not about any one of them. The wording under it changes with the
 * switch, so whoever flips it can read what they have just done: who gets
 * emailed now, and which proposals it covers.
 */
export default function RemindersSwitch({ initial }: { initial: ReminderSwitch }) {
  const [state, setState] = useState(initial);
  const [pending, startTransition] = useTransition();

  function flip() {
    const next = !state.enabled;
    startTransition(async () => {
      const res = await setReminderSwitch(next);
      if (res.error) {
        toast.error(res.error);
        return;
      }
      setState(res);
      toast.success(
        res.enabled
          ? "Reminders are on, for proposals sent from now."
          : "Reminders are off. Nobody will be emailed.",
      );
    });
  }

  if (initial.error) {
    return (
      <p className="mb-6 rounded-3xl border border-lyp-cherry/15 bg-lyp-cherry/[0.04] px-5 py-4 font-body text-[13px] text-lyp-cherry">
        The reminders switch could not be loaded. {initial.error}
      </p>
    );
  }

  const on = state.enabled;
  const Icon = on ? BellRing : BellOff;

  return (
    <section
      aria-label="Automatic reminders"
      className="mb-6 rounded-3xl border border-[#EFE6E6] bg-lyp-white p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <Icon
            strokeWidth={1.75}
            className={`mt-0.5 h-4 w-4 flex-shrink-0 ${on ? "text-lyp-cherry" : "text-[#BFADAD]"}`}
          />
          <div className="min-w-0">
            <h2 className="font-body text-[14px] font-semibold text-lyp-black">
              Automatic reminders
            </h2>
            <p className="mt-1.5 max-w-[44rem] font-body text-[12px] leading-relaxed text-[#6B5A5A]">
              A client who goes quiet is sent Chase 1, Chase 2 and Chase 3, the
              last three emails in the list below. This switch turns all three
              on or off.
            </p>
          </div>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Automatic reminders"
          onClick={flip}
          disabled={pending}
          className={`inline-flex flex-shrink-0 items-center gap-3 rounded-full border px-3.5 py-2 transition-all duration-500 ${EASE} disabled:cursor-wait disabled:opacity-60 ${
            on
              ? "border-lyp-cherry/30 bg-lyp-cherry/[0.05]"
              : "border-[#EFE6E6] bg-[#FBF8F8] hover:border-lyp-cherry/20"
          }`}
        >
          <span
            className={`font-body text-[12.5px] font-semibold ${on ? "text-lyp-cherry" : "text-[#867474]"}`}
          >
            {on ? "On" : "Off"}
          </span>
          <span
            className={`relative h-5 w-9 rounded-full transition-colors duration-500 ${EASE} ${
              on ? "bg-lyp-cherry" : "bg-[#D9CFCF]"
            }`}
          >
            <span
              className={`absolute top-0.5 h-4 w-4 rounded-full bg-lyp-white transition-all duration-500 ${EASE} ${
                on ? "left-[18px]" : "left-0.5"
              }`}
            />
          </span>
        </button>
      </div>

      <div className="mt-4 rounded-2xl border border-[#EFE6E6] bg-[#FCFAFA] px-4 py-3.5">
        {on ? (
          <ul className="space-y-1.5 font-body text-[12px] leading-relaxed text-[#6B5A5A]">
            <li>
              <span className="font-semibold text-lyp-black">Reminders are on.</span>{" "}
              {state.appliesFrom
                ? `They cover proposals sent from this portal since ${sydney(state.appliesFrom)}.`
                : "They cover proposals sent from this portal from now."}
            </li>
            <li>Proposals sent before then are left alone. Nobody from the backlog is chased.</li>
            <li>Switch this off and nobody is emailed until you switch it back on.</li>
          </ul>
        ) : (
          <ul className="space-y-1.5 font-body text-[12px] leading-relaxed text-[#6B5A5A]">
            <li>
              <span className="font-semibold text-lyp-black">Reminders are off.</span>{" "}
              Nobody is being emailed.
            </li>
            <li>
              Switch this on and reminders start with the next proposal you send.
              Proposals sent while it was off are left alone.
            </li>
            <li>
              A client who was already part way through their reminders picks up
              where they left off once it is back on.
            </li>
          </ul>
        )}
        {!state.available && (
          <p className="mt-2.5 font-body text-[11px] leading-relaxed text-[#8A6E2A]">
            This copy of the portal is not set up to send reminders, so nothing
            goes out from here whichever way the switch is set.
          </p>
        )}
      </div>
    </section>
  );
}
