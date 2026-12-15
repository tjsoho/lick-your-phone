import { createAdminClient } from "@/utils/server";

/**
 * WHO LOOKS AFTER THIS PROPOSAL, FOR THE CC LINE.
 *
 * "For all of emails please always cc the sales rep."
 *
 * Every email Make sends for a proposal carries this, and Make copies the
 * rep in. The sales rep chosen on the proposal comes first. A proposal from
 * before reps existed falls back to whoever made it.
 *
 * Unlike the name that signs a reminder, this needs only an address. A rep
 * with no name on file still gets their copy.
 *
 * Never throws. An email that goes out without a copy is better than an
 * email that does not go out.
 */
export interface SalesRepContact {
  name: string;
  email: string;
}

export const NO_SALES_REP: SalesRepContact = { name: "", email: "" };

export async function salesRepForProposal(
  proposalId: string,
): Promise<SalesRepContact> {
  try {
    const admin = await createAdminClient();
    const { data: proposal } = await admin
      .from("proposals")
      .select("sales_rep_id, created_by")
      .eq("id", proposalId)
      .maybeSingle();
    if (!proposal) return NO_SALES_REP;

    const ids = [proposal.sales_rep_id, proposal.created_by].filter(
      (id): id is string => typeof id === "string" && id.length > 0,
    );

    for (const id of ids) {
      const { data: row } = await admin
        .from("users")
        .select("name, email")
        .eq("id", id)
        .maybeSingle();

      let email = row?.email?.trim() ?? "";
      let name = row?.name?.trim() ?? "";

      // The login is what makes somebody a rep. The `users` row is only
      // where their name is kept, so a missing row is not a missing person.
      if (!email) {
        const { data: auth } = await admin.auth.admin.getUserById(id);
        email = auth?.user?.email?.trim() ?? "";
        name = name || ((auth?.user?.user_metadata?.name as string) ?? "").trim();
      }

      if (email) return { name, email: email.toLowerCase() };
    }
    return NO_SALES_REP;
  } catch (err) {
    console.error(
      `[sales-rep] could not be looked up for ${proposalId}:`,
      (err as Error).message,
    );
    return NO_SALES_REP;
  }
}
