import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { runPinchAttach } from "@/lib/pinch-attach";

/**
 * HELD BANK ACCOUNTS, ADDED TO PINCH. ONCE A MINUTE.
 *
 * A new client's Pinch customer is pulled in from Xero by Pinch itself, a
 * minute or two after they sign. A client who presses Save before it has
 * arrived is not kept waiting: their account is held and this job adds it
 * as soon as the customer appears. Measured on the live account, that is
 * one to three minutes after signing.
 *
 * Every minute because the client may be the quick sort, and because the
 * team should see the account in Pinch soon after the client finishes. A
 * run with nothing held is one small read and nothing else.
 *
 * THE LOCK is the same as the chase emails': Vercel sends the secret on its
 * own once CRON_SECRET is set, and with no secret set nothing gets in.
 *
 * It takes no payment and schedules none. It only ever adds an account a
 * client has already authorised to that client's own Pinch customer.
 */

export const maxDuration = 60;
export const dynamic = "force-dynamic";

function authorised(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const wanted = Buffer.from(`Bearer ${secret}`);
  return given.length === wanted.length && crypto.timingSafeEqual(given, wanted);
}

export async function GET(request: NextRequest) {
  if (!authorised(request)) {
    return NextResponse.json({ error: "Unauthorised." }, { status: 401 });
  }
  const summary = await runPinchAttach();
  if (summary.looked_at > 0 || summary.notes.length > 0) {
    console.log("[pinch-attach]", JSON.stringify(summary));
  }
  return NextResponse.json(summary);
}
