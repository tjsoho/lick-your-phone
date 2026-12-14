import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { createAdminClient } from "@/utils/server";
import { isXeroContactId } from "@/lib/xero-contact";

/**
 * MAKE TELLS THE PORTAL WHICH XERO CONTACT A NEW CLIENT IS.
 *
 * The portal asked for the contact when the client signed. Make found or
 * made it in Xero and calls here with its id. From then on the bank account
 * can be added to the one Pinch customer that carries that id.
 *
 * THE LOCK. The request the portal sent carried a one-off word, kept on the
 * client's row. Make sends it back. No word, or the wrong word, and nothing
 * is written. That word never leaves the server and Make, so knowing this
 * address is not enough to use it.
 *
 * WHAT IT WILL NOT DO. It never replaces an id that is already there. A
 * client staff linked by hand, or one answered a minute ago, keeps what it
 * has, and a different id arriving later is refused rather than believed.
 */

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const dynamic = "force-dynamic";

function sameWord(given: string, wanted: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(wanted);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Not JSON." }, { status: 400 });
  }

  const clientId = typeof body.client_id === "string" ? body.client_id : "";
  const token = typeof body.token === "string" ? body.token : "";
  const xeroContactId =
    typeof body.xero_contact_id === "string" ? body.xero_contact_id.trim() : "";

  if (!UUID.test(clientId) || !token || !isXeroContactId(xeroContactId)) {
    return NextResponse.json({ error: "Missing or malformed." }, { status: 400 });
  }

  const supabase = await createAdminClient();
  const { data: client, error } = await supabase
    .from("clients")
    .select("id, xero_contact_id, xero_request_token")
    .eq("id", clientId)
    .maybeSingle();

  if (error) {
    console.error("[xero] callback could not read the client:", error.message);
    return NextResponse.json({ error: "Try again." }, { status: 500 });
  }
  // The same answer for "no such client" and "wrong word", so a guess learns
  // nothing about which clients exist.
  if (
    !client ||
    !client.xero_request_token ||
    !sameWord(token, client.xero_request_token)
  ) {
    return NextResponse.json({ error: "Unauthorised." }, { status: 401 });
  }

  const incoming = xeroContactId.toLowerCase();
  if (client.xero_contact_id) {
    if (client.xero_contact_id.toLowerCase() === incoming) {
      return NextResponse.json({ ok: true, stored: false });
    }
    console.error(
      `[xero] client ${clientId} already has a different Xero contact id, the new one was refused`,
    );
    return NextResponse.json(
      { error: "This client already has a different Xero contact." },
      { status: 409 },
    );
  }

  // `is null` again in the write itself, so two answers arriving together
  // cannot both win.
  const { data: written, error: writeErr } = await supabase
    .from("clients")
    .update({ xero_contact_id: incoming })
    .eq("id", clientId)
    .is("xero_contact_id", null)
    .select("id");

  if (writeErr) {
    console.error("[xero] callback could not save the id:", writeErr.message);
    return NextResponse.json({ error: "Try again." }, { status: 500 });
  }

  console.log(
    `[xero] client ${clientId} is Xero contact ${incoming.slice(0, 8)}, ${
      body.created === true ? "newly made" : "already there"
    }`,
  );
  return NextResponse.json({ ok: true, stored: (written ?? []).length > 0 });
}
