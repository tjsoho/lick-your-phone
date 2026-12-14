import axios from "axios";
import crypto from "crypto";
import { createAdminClient } from "@/utils/server";
import { getAppUrl } from "./app-url";
import { pinchMode } from "./pinch";

/**
 * A NEW CLIENT IS MADE IN XERO FIRST, AND PINCH FOLLOWS.
 *
 * Making a Pinch customer through Pinch's API leaves two records on the
 * screen the agency's staff use. Pinch support confirmed there is no way
 * round that from the API side. A contact made in Xero is different: Pinch
 * pulls it in by itself a minute or two later, as one customer, and a bank
 * account added to that customer leaves it as one. Proven on the live
 * account on 14 December 2026, three times over.
 *
 * So the portal never makes a Pinch customer for a new client. It asks the
 * Toby-Automation scenario in Make to find or make the Xero contact, Make
 * tells the portal the contact's id, and the bank account is added to the
 * Pinch customer that carries that id.
 *
 * Make cannot answer the request directly, because Toby-Automation works
 * through one run at a time and a queued run has nobody to answer. So the
 * request carries an address to call back and a one-off word to prove the
 * call is the answer to this request. See `api/webhooks/xero-contact`.
 */

const MAKE_CONTRACT_WEBHOOK_URL = process.env.MAKE_CONTRACT_WEBHOOK_URL;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isXeroContactId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value.trim());
}

/** What Make's Xero step reads. The field names are fixed by the scenario. */
export interface XeroRequestBlock {
  name: string;
  email: string;
  first_name: string;
  last_name: string;
  client_id: string;
  callback_token: string;
  /** Left out when there is nowhere Make could reach, as on a laptop. */
  callback_url?: string;
}

/**
 * Where Make should send the contact's id.
 *
 * Only ever a public https address. A development copy has none, so it asks
 * for the contact and is simply not told the answer.
 */
async function callbackUrl(): Promise<string | undefined> {
  const appUrl = await getAppUrl();
  if (!/^https:\/\//i.test(appUrl)) return undefined;
  if (/^https:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(appUrl)) {
    return undefined;
  }
  return `${appUrl}/api/webhooks/xero-contact`;
}

/** "Jane Mary Doe" as Jane / Mary Doe. One word is a first name only. */
function splitPerson(full: string): { first: string; last: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: "", last: "" };
  return { first: parts[0], last: parts.slice(1).join(" ") };
}

/**
 * WHAT TO ASK MAKE FOR, OR NULL WHEN THERE IS NOTHING TO ASK.
 *
 * Nothing is asked for a client who already has a Xero contact id, or who
 * already has a Pinch customer on the side this server talks to. Those two
 * are the clients staff linked and the clients an earlier submission dealt
 * with, and neither needs a new contact.
 *
 * The one-off word is made once and kept, not changed on every request. A
 * second request can go out while the first run is still queued in Make, and
 * the answer to either must be accepted.
 *
 * Never throws. A failure here must not stop a signed contract reaching the
 * rest of the automation.
 */
export async function prepareXeroRequest(
  clientId: string | null | undefined,
  opts?: { signerEmail?: string | null },
): Promise<XeroRequestBlock | null> {
  try {
    if (!clientId) return null;
    const supabase = await createAdminClient();
    const { data: client, error } = await supabase
      .from("clients")
      .select(
        "id, name, email, contact_name, xero_contact_id, pinch_payer_id, pinch_payer_mode, xero_request_token",
      )
      .eq("id", clientId)
      .maybeSingle();
    if (error || !client) return null;
    if (client.xero_contact_id) return null;
    if (client.pinch_payer_id && client.pinch_payer_mode === pinchMode()) {
      return null;
    }

    const name = (client.name ?? "").trim();
    if (!name) return null;

    const token =
      client.xero_request_token || crypto.randomBytes(24).toString("hex");
    const { error: saveErr } = await supabase
      .from("clients")
      .update({
        xero_request_token: token,
        xero_requested_at: new Date().toISOString(),
      })
      .eq("id", client.id);
    if (saveErr) {
      console.error("[xero] could not note the request:", saveErr.message);
      return null;
    }

    // The person, where the client record names one who is not the business.
    const person = (client.contact_name ?? "").trim();
    const { first, last } =
      person && person.toLowerCase() !== name.toLowerCase()
        ? splitPerson(person)
        : { first: "", last: "" };

    const block: XeroRequestBlock = {
      name,
      email: (opts?.signerEmail || client.email || "").trim(),
      first_name: first,
      last_name: last,
      client_id: client.id,
      callback_token: token,
    };
    const url = await callbackUrl();
    if (url) block.callback_url = url;
    return block;
  } catch (err) {
    console.error("[xero] could not prepare the request:", err);
    return null;
  }
}

/**
 * ASK FOR THE CONTACT ON ITS OWN, WITH NO CONTRACT ATTACHED.
 *
 * Signing asks as part of the contract it already sends. This is the second
 * chance: the background job calls it when a client has pressed Save and
 * still has no Xero contact id. `xero_only` tells Make to run its Xero step
 * and nothing else, so no second set of ClickUp tasks or Drive folders is
 * made.
 *
 * Asking twice is safe. Make looks for the contact by name before it makes
 * one, and it works through its runs one at a time.
 */
export async function requestXeroContactOnly(
  clientId: string,
  opts?: { signerEmail?: string | null },
): Promise<{ asked: boolean; reason?: string }> {
  if (!MAKE_CONTRACT_WEBHOOK_URL) {
    return { asked: false, reason: "MAKE_CONTRACT_WEBHOOK_URL is not set" };
  }
  const xero = await prepareXeroRequest(clientId, opts);
  if (!xero) return { asked: false, reason: "nothing to ask for" };
  try {
    await axios.post(
      MAKE_CONTRACT_WEBHOOK_URL,
      { record_id: clientId, xero_only: true, xero },
      { headers: { "Content-Type": "application/json" }, timeout: 15000 },
    );
    console.log(`[xero] contact asked for, client ${clientId}`);
    return { asked: true };
  } catch (err) {
    const reason = (err as Error).message;
    console.error(`[xero] could not ask for client ${clientId}:`, reason);
    return { asked: false, reason };
  }
}

/**
 * TELL TOBY SOMETHING NEEDS A PERSON.
 *
 * Goes through the same Make scenario as everything else, which sends it
 * from the alerts address the other MAKE.COM ALERT emails come from.
 * `xero_only` keeps the contract steps out of it. Never throws.
 */
export async function sendPortalAlert(
  subject: string,
  lines: string[],
): Promise<boolean> {
  if (!MAKE_CONTRACT_WEBHOOK_URL) return false;
  const esc = (text: string) =>
    text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const label = pinchMode() === "live" ? "" : "TEST MODE, IGNORE. ";
  try {
    await axios.post(
      MAKE_CONTRACT_WEBHOOK_URL,
      {
        record_id: "portal-alert",
        xero_only: true,
        portal_alert: {
          subject: `${label}${subject}`,
          html: lines.map((line) => `<p>${esc(line)}</p>`).join(""),
        },
      },
      { headers: { "Content-Type": "application/json" }, timeout: 15000 },
    );
    return true;
  } catch (err) {
    console.error("[alert] could not be sent:", (err as Error).message);
    return false;
  }
}
