"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient, createClient } from "@/utils/server";
import {
  getPayerSummary,
  pinchMode,
  searchPayers,
  type PinchCustomerSummary,
} from "@/lib/pinch";

/**
 * TYING A CLIENT TO THE PINCH CUSTOMER THEY ALREADY HAVE.
 *
 * Most clients who reach the payment step are already in Pinch, because the
 * agency has been debiting them for years. If the portal does not know that,
 * it makes them a second customer, and Pinch makes that a second contact in
 * Xero. The link is how the portal knows.
 *
 * Staff only, and nothing here can read or change a bank account. A search
 * returns names, emails and whether the customer is tied to a Xero contact.
 */

async function requireStaff() {
  const session = await createClient();
  const {
    data: { user },
  } = await session.auth.getUser();
  return user;
}

const PAYER_ID = /^pyr_[A-Za-z0-9]{6,40}$/;

export async function searchPinchCustomers(query: string): Promise<{
  data: PinchCustomerSummary[] | null;
  error: string | null;
}> {
  try {
    if (!(await requireStaff())) return { data: null, error: "Not signed in." };
    const text = (query ?? "").trim();
    if (text.length < 2) return { data: [], error: null };
    if (text.length > 80) return { data: null, error: "That is too long to search for." };
    return { data: await searchPayers(text), error: null };
  } catch (error) {
    console.error("[pinch] customer search failed:", (error as Error).message);
    return { data: null, error: "Pinch could not be searched just now. Try again in a moment." };
  }
}

export async function linkClientToPinchCustomer(
  clientId: string,
  payerId: string,
): Promise<{ error: string | null }> {
  try {
    const user = await requireStaff();
    if (!user) return { error: "Not signed in." };
    if (!PAYER_ID.test(payerId ?? "")) {
      return { error: "That is not a Pinch customer." };
    }

    const mode = pinchMode();

    // Read from Pinch again here, never taken from the browser. The Xero
    // contact id stored with the link is the one the bank details step
    // checks against, so it has to be Pinch's own answer.
    let customer: PinchCustomerSummary;
    try {
      customer = await getPayerSummary(payerId);
    } catch {
      return { error: "Pinch does not have that customer." };
    }

    /**
     * Pinch's condition for adding to a customer that already exists is that
     * we hold its Xero contact id. A customer without one cannot be linked
     * on the live account. Pinch's test side never ties anything to Xero, so
     * the rule would make the link untestable there and is not applied.
     */
    if (mode === "live" && !customer.xeroContactId) {
      return {
        error:
          "That Pinch customer is not tied to a Xero contact, so it cannot be linked.",
      };
    }

    const supabase = await createAdminClient();

    const { data: taken, error: takenErr } = await supabase
      .from("clients")
      .select("id, name")
      .eq("pinch_payer_id", customer.id)
      .eq("pinch_payer_mode", mode)
      .neq("id", clientId)
      .limit(1);
    if (takenErr) throw new Error(takenErr.message);
    if (taken && taken.length > 0) {
      return {
        error: `That Pinch customer is already linked to ${taken[0].name}.`,
      };
    }

    const { error } = await supabase
      .from("clients")
      .update({
        pinch_payer_id: customer.id,
        pinch_payer_mode: mode,
        xero_contact_id: customer.xeroContactId,
        pinch_linked_at: new Date().toISOString(),
        pinch_linked_by: user.email ?? user.id,
      })
      .eq("id", clientId);
    if (error) throw new Error(error.message);

    revalidatePath(`/admin/clients/${clientId}`);
    return { error: null };
  } catch (error) {
    console.error("[pinch] link failed:", (error as Error).message);
    return { error: "The link could not be saved. Try again in a moment." };
  }
}

export async function unlinkClientFromPinchCustomer(
  clientId: string,
): Promise<{ error: string | null }> {
  try {
    if (!(await requireStaff())) return { error: "Not signed in." };
    const supabase = await createAdminClient();
    const { error } = await supabase
      .from("clients")
      .update({
        pinch_payer_id: null,
        pinch_payer_mode: null,
        xero_contact_id: null,
        pinch_linked_at: null,
        pinch_linked_by: null,
      })
      .eq("id", clientId);
    if (error) throw new Error(error.message);
    revalidatePath(`/admin/clients/${clientId}`);
    return { error: null };
  } catch (error) {
    console.error("[pinch] unlink failed:", (error as Error).message);
    return { error: "The link could not be removed. Try again in a moment." };
  }
}

/**
 * What the client page shows about the link. One read of Pinch, and only
 * when there is a link made on the Pinch this server talks to.
 */
export async function getPinchLinkState(client: {
  pinch_payer_id: string | null;
  pinch_payer_mode: string | null;
}): Promise<{
  mode: "live" | "test";
  customer: PinchCustomerSummary | null;
  /** A link exists but Pinch would not show the customer just now. */
  unreadable: boolean;
}> {
  const mode = pinchMode();
  // Everything exported from this file can be called from a browser, so this
  // asks who is calling like the rest, and tells a stranger nothing.
  if (!(await requireStaff())) {
    return { mode, customer: null, unreadable: false };
  }
  if (
    !client.pinch_payer_id ||
    !PAYER_ID.test(client.pinch_payer_id) ||
    client.pinch_payer_mode !== mode
  ) {
    return { mode, customer: null, unreadable: false };
  }
  try {
    return {
      mode,
      customer: await getPayerSummary(client.pinch_payer_id),
      unreadable: false,
    };
  } catch {
    return { mode, customer: null, unreadable: true };
  }
}
