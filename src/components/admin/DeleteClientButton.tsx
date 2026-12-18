"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import { Trash2 } from "lucide-react";
import { deleteClient } from "@/server-actions/delete-records";
import { clientDeleteSummary } from "@/lib/delete-rules";
import ConfirmDialog from "./ConfirmDialog";

const EASE = "ease-brand";

type Props = {
  clientId: string;
  name: string;
  counts: { proposals: number; venues: number; contacts: number };
  /** Null when it can go, otherwise the one line explaining why not. */
  blockReason: string | null;
};

/**
 * Delete a client, along with their unsigned proposals, venues and contacts.
 *
 * The confirm box names everything that will go. A client who cannot be
 * deleted still shows the control, and clicking it says why.
 */
export default function DeleteClientButton({
  clientId,
  name,
  counts,
  blockReason,
}: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const lines = blockReason
    ? [blockReason]
    : [clientDeleteSummary(name, counts), "This cannot be undone."];

  async function handleConfirm() {
    setBusy(true);
    const { error } = await deleteClient(clientId);
    setBusy(false);
    setOpen(false);

    if (error) {
      toast.error(error);
      router.refresh();
      return;
    }

    toast.success(`${name} deleted.`);
    router.push("/admin/clients");
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={blockReason ?? `Delete ${name}`}
        className={`group inline-flex items-center gap-1.5 font-body text-[12px] font-semibold tracking-wide text-[#867474] transition-colors duration-500 ${EASE} hover:text-lyp-cherry`}
      >
        <Trash2 strokeWidth={1.5} className="h-3.5 w-3.5" />
        Delete client
      </button>

      <ConfirmDialog
        open={open}
        title={blockReason ? "Cannot delete" : `Delete ${name}?`}
        lines={lines}
        confirmLabel={blockReason ? undefined : "Delete client"}
        busy={busy}
        onConfirm={handleConfirm}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
