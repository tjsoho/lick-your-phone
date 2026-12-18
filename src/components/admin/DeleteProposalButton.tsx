"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import { Trash2 } from "lucide-react";
import { deleteProposal } from "@/server-actions/delete-records";
import { PROPOSAL_LOCKED_REASON } from "@/lib/delete-rules";
import ConfirmDialog from "./ConfirmDialog";

const EASE = "ease-brand";

type Props = {
  proposalId: string;
  clientName: string | null;
  venueName: string | null;
  status: string | null;
  /** Null when it can go, otherwise the one line explaining why not. */
  blockReason: string | null;
  /**
   * "link" is the quiet labelled control on the proposal page. "icon" is the
   * bin in a row of the proposals table, shown only when it can be deleted.
   */
  variant?: "link" | "icon";
  /** Class for the icon variant, so it matches the row's other buttons. */
  className?: string;
};

/**
 * Delete a proposal that has never been signed.
 *
 * A signed one still shows the control on its own page, and clicking it says
 * why it cannot go, so nobody is left hunting for a button that is not there.
 */
export default function DeleteProposalButton({
  proposalId,
  clientName,
  venueName,
  status,
  blockReason,
  variant = "link",
  className,
}: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const who = clientName
    ? venueName
      ? `${clientName} at ${venueName}`
      : clientName
    : "this client";

  // A signed proposal is changed by starting its next version. That button
  // is on the proposal page for every status except "superseded".
  const lines = blockReason
    ? [
        blockReason,
        ...(blockReason === PROPOSAL_LOCKED_REASON && status !== "superseded"
          ? ["To change it, use Create new version on the proposal."]
          : []),
      ]
    : [
        `This deletes the proposal for ${who}.`,
        ...(status === "sent"
          ? ["The client has been sent a link to it. That link will stop working."]
          : []),
        "This cannot be undone.",
      ];

  async function handleConfirm() {
    setBusy(true);
    const { error } = await deleteProposal(proposalId);
    setBusy(false);

    if (error) {
      setOpen(false);
      toast.error(error);
      router.refresh();
      return;
    }

    setOpen(false);
    toast.success("Proposal deleted.");
    if (variant === "icon") {
      router.refresh();
    } else {
      router.push("/admin/proposals");
    }
  }

  return (
    <>
      {variant === "icon" ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          title="Delete this proposal"
          aria-label={`Delete the proposal for ${who}`}
          className={className}
        >
          <Trash2 strokeWidth={1.75} className="h-4 w-4" />
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          title={blockReason ?? "Delete this proposal"}
          className={`group inline-flex items-center gap-1.5 font-body text-[12px] font-semibold tracking-wide text-[#867474] transition-colors duration-500 ${EASE} hover:text-lyp-cherry`}
        >
          <Trash2 strokeWidth={1.5} className="h-3.5 w-3.5" />
          Delete proposal
        </button>
      )}

      <ConfirmDialog
        open={open}
        title={blockReason ? "Cannot delete" : "Delete this proposal?"}
        lines={lines}
        confirmLabel={blockReason ? undefined : "Delete proposal"}
        busy={busy}
        onConfirm={handleConfirm}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
