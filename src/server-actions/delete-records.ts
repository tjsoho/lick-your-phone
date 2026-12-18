"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient, createClient } from "@/utils/server";
import {
  CLIENT_LINKED_REASON,
  CLIENT_SIGNED_REASON,
  CLIENT_VENUE_IN_USE_REASON,
  PROPOSAL_LOCKED_REASON,
  clientDeleteBlock,
  proposalDeleteBlock,
} from "@/lib/delete-rules";

/**
 * DELETING TEST PROPOSALS AND CLIENTS.
 *
 * Staff only, checked the same way every other admin action checks it. The
 * rules are run here on fresh rows, never on what the browser says, and the
 * delete itself is one database function so it either all goes or none of
 * it does. That function checks the rules once more inside the transaction.
 *
 * Nothing here calls Make, Pinch or Xero, or sends an email.
 */

async function requireUser() {
  const session = await createClient();
  const {
    data: { user },
  } = await session.auth.getUser();
  return user;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const GONE = "This has already been deleted.";
const FAILED = "That could not be deleted just now. Try again in a moment.";

/** The database function raises a code word; this turns it into a sentence. */
function reasonFromDatabase(message: string | undefined): string {
  const text = message ?? "";
  if (text.includes("LYP_NOT_FOUND")) return GONE;
  if (text.includes("LYP_PROPOSAL_LOCKED")) return PROPOSAL_LOCKED_REASON;
  if (text.includes("LYP_CLIENT_HAS_SIGNED")) return CLIENT_SIGNED_REASON;
  if (text.includes("LYP_CLIENT_LINKED")) return CLIENT_LINKED_REASON;
  if (text.includes("LYP_VENUE_IN_USE")) return CLIENT_VENUE_IN_USE_REASON;
  return FAILED;
}

type ProposalFactsRow = {
  id: string;
  status: string | null;
  signed_at: string | null;
  payments: { id: string }[] | null;
  documents: { id: string }[] | null;
  intake_responses: { id: string }[] | null;
};

const PROPOSAL_FACTS =
  "id, status, signed_at, payments(id), documents(id), intake_responses(id)";

function factsOf(row: ProposalFactsRow) {
  return {
    status: row.status,
    signedAt: row.signed_at,
    hasPayment: (row.payments?.length ?? 0) > 0,
    hasDocument: (row.documents?.length ?? 0) > 0,
    hasIntake: (row.intake_responses?.length ?? 0) > 0,
  };
}

export async function deleteProposal(
  proposalId: string,
): Promise<{ error: string | null }> {
  try {
    const user = await requireUser();
    if (!user) return { error: "Not signed in." };
    if (!UUID.test(proposalId ?? "")) return { error: GONE };

    const admin = await createAdminClient();

    const { data: row, error: readError } = await admin
      .from("proposals")
      .select(PROPOSAL_FACTS)
      .eq("id", proposalId)
      .maybeSingle();
    if (readError) throw new Error(readError.message);
    if (!row) return { error: GONE };

    const block = proposalDeleteBlock(factsOf(row as ProposalFactsRow));
    if (block) return { error: block };

    const { error } = await admin.rpc("admin_delete_proposal", {
      p_proposal_id: proposalId,
      p_actor_id: user.id,
    });
    if (error) {
      const reason = reasonFromDatabase(error.message);
      if (reason === FAILED) {
        console.error("[delete] proposal delete failed:", error.message);
      }
      return { error: reason };
    }

    revalidatePath("/admin", "layout");
    return { error: null };
  } catch (error) {
    console.error("[delete] proposal delete failed:", (error as Error).message);
    return { error: FAILED };
  }
}

export async function deleteClient(
  clientId: string,
): Promise<{ error: string | null }> {
  try {
    const user = await requireUser();
    if (!user) return { error: "Not signed in." };
    if (!UUID.test(clientId ?? "")) return { error: GONE };

    const admin = await createAdminClient();

    const { data: client, error: readError } = await admin
      .from("clients")
      .select(
        `id, pinch_payer_id, xero_contact_id, xero_request_token, proposals(${PROPOSAL_FACTS})`,
      )
      .eq("id", clientId)
      .maybeSingle();
    if (readError) throw new Error(readError.message);
    if (!client) return { error: GONE };

    const block = clientDeleteBlock({
      pinchPayerId: client.pinch_payer_id,
      xeroContactId: client.xero_contact_id,
      xeroRequestToken: client.xero_request_token,
      proposals: ((client.proposals ?? []) as ProposalFactsRow[]).map(factsOf),
    });
    if (block) return { error: block };

    const { error } = await admin.rpc("admin_delete_client", {
      p_client_id: clientId,
      p_actor_id: user.id,
    });
    if (error) {
      const reason = reasonFromDatabase(error.message);
      if (reason === FAILED) {
        console.error("[delete] client delete failed:", error.message);
      }
      return { error: reason };
    }

    revalidatePath("/admin", "layout");
    return { error: null };
  } catch (error) {
    console.error("[delete] client delete failed:", (error as Error).message);
    return { error: FAILED };
  }
}
