"use client";

import { useFormStatus } from "react-dom";

/**
 * The one button on the unsubscribe page.
 *
 * A client component only so it can say that something is happening. The
 * form works without it: with scripts off, this is still an ordinary submit
 * button on an ordinary form.
 */
export default function UnsubscribeButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="w-full rounded-lg bg-lyp-cherry px-6 py-3 font-heading text-lg text-lyp-white transition-[background-color,transform] duration-300 ease-brand hover:bg-lyp-maroon active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none motion-reduce:active:scale-100"
    >
      {pending ? "Stopping" : "Stop reminders"}
    </button>
  );
}
