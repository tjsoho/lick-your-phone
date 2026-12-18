"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Loader2, X } from "lucide-react";

const EASE = "ease-brand";

const noopSubscribe = () => () => {};

type Props = {
  open: boolean;
  title: string;
  /** One or two short sentences. Each string is its own paragraph. */
  lines: string[];
  /**
   * The red button's words. Left out, the box only explains and offers a
   * single Close button: used when something cannot be deleted.
   */
  confirmLabel?: string;
  busy?: boolean;
  onConfirm?: () => void;
  onClose: () => void;
};

/**
 * The in-app "are you sure" box. Never the browser's own confirm(), which
 * looks like a system warning and cannot say what is about to go.
 *
 * Focus lands on Cancel, so a stray Enter does nothing harmful. Escape and
 * a click outside both close it, unless the delete is already running.
 */
export default function ConfirmDialog({
  open,
  title,
  lines,
  confirmLabel,
  busy = false,
  onConfirm,
  onClose,
}: Props) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  // True only in the browser, so the portal never runs on the server.
  const mounted = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );

  useEffect(() => {
    if (!open) return;
    cancelRef.current?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !busy) onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  if (!open || !mounted) return null;

  // Rendered on document.body, so a sticky table cell or any other stacking
  // context around the button cannot paint over the box.
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
    >
      <div
        className="absolute inset-0 bg-[#1a0606]/50 backdrop-blur-sm"
        onClick={() => !busy && onClose()}
      />

      <div className="relative w-full max-w-md rounded-3xl border border-[#EFE6E6] bg-lyp-white p-6 shadow-[0_40px_80px_-24px_rgba(61,11,17,0.45)]">
        <div className="flex items-start justify-between gap-4">
          <h2
            id="confirm-dialog-title"
            className="font-heading text-[20px] font-bold tracking-[-0.02em] text-lyp-black"
          >
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close"
            title="Close"
            className={`flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full border border-[#EFE6E6] text-[#867474] transition-all duration-500 ${EASE} hover:border-lyp-cherry/25 hover:text-lyp-cherry active:scale-95 disabled:opacity-40`}
          >
            <X strokeWidth={1.5} className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3 space-y-2">
          {lines.map((line) => (
            <p
              key={line}
              className="font-body text-[13.5px] leading-relaxed text-[#6B5A5A]"
            >
              {line}
            </p>
          ))}
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-end gap-2.5">
          <button
            ref={cancelRef}
            type="button"
            onClick={onClose}
            disabled={busy}
            className={`inline-flex items-center rounded-full border border-[#EFE6E6] bg-lyp-white px-5 py-2.5 font-body text-[13px] font-semibold text-lyp-black outline-none transition-all duration-500 ${EASE} hover:border-lyp-cherry/25 hover:text-lyp-cherry focus-visible:ring-2 focus-visible:ring-lyp-cherry/30 active:scale-[0.985] disabled:opacity-40`}
          >
            {confirmLabel ? "Cancel" : "Close"}
          </button>
          {confirmLabel && onConfirm && (
            <button
              type="button"
              onClick={onConfirm}
              disabled={busy}
              className={`inline-flex items-center gap-2 rounded-full bg-lyp-cherry px-5 py-2.5 font-body text-[13px] font-semibold text-lyp-white shadow-[0_10px_30px_-10px_rgba(178,38,38,0.5)] outline-none transition-all duration-500 ${EASE} hover:bg-[#c22e2e] focus-visible:ring-2 focus-visible:ring-lyp-cherry/40 active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-60`}
            >
              {busy && (
                <Loader2 strokeWidth={1.75} className="h-3.5 w-3.5 animate-spin" />
              )}
              {busy ? "Deleting" : confirmLabel}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
