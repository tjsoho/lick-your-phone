"use server";

import { after } from "next/server";
import { createAdminClient } from "@/utils/server";
import { getAppUrl } from "@/lib/app-url";
import { sendPasswordResetToMake } from "@/lib/make-webhook";

/**
 * "FORGOT YOUR PASSWORD?", FROM THE SIGN-IN PAGE.
 *
 * Until now the only way back in was for a colleague to open the Users page
 * and make a link by hand. That is no use to the one person in the office
 * late, or to whoever holds the shared login.
 *
 * Three rules, all for the same reason: this is the only thing on the site
 * that anybody can press without being signed in.
 *
 * 1. It says the same thing whether or not the address has a login, and it
 *    says it before any of the work is done. Nobody can use it to find out
 *    who works here.
 * 2. It will not send the same person more than three links in an hour, or
 *    two within a minute, so it cannot be used to fill an inbox.
 * 3. The link is never returned to the browser. It only ever travels to the
 *    inbox of the address it belongs to.
 */

const HOUR_MS = 60 * 60 * 1000;
const MAX_PER_HOUR = 3;
const MIN_GAP_MS = 60 * 1000;
const ACTION = "PASSWORD_RESET_REQUESTED";

export async function requestPasswordReset(
  rawEmail: string,
): Promise<{ error: string | null }> {
  const email = String(rawEmail ?? "").trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: "Enter the email address you sign in with." };
  }

  // Read while the request is still here: this is the address the link in
  // the email will point at.
  const appUrl = await getAppUrl();

  // Everything else happens after the answer has gone back, so a real
  // address and a made-up one take the same time to answer.
  after(() => sendResetLink(email, appUrl));

  return { error: null };
}

async function sendResetLink(email: string, appUrl: string): Promise<void> {
  try {
    const admin = await createAdminClient();

    const { data: list, error: listErr } = await admin.auth.admin.listUsers({
      perPage: 1000,
    });
    if (listErr) throw new Error(listErr.message);

    const user = (list?.users ?? []).find(
      (u) => (u.email ?? "").trim().toLowerCase() === email,
    );
    if (!user) {
      console.log("[password-reset] asked for an address with no login");
      return;
    }

    const since = new Date(Date.now() - HOUR_MS).toISOString();
    const { data: recent, error: recentErr } = await admin
      .from("audit_events")
      .select("created_at")
      .eq("entity_type", "user")
      .eq("entity_id", user.id)
      .eq("action", ACTION)
      .gte("created_at", since)
      .order("created_at", { ascending: false });
    if (recentErr) throw new Error(recentErr.message);

    const latest = recent?.[0]?.created_at;
    if (
      (recent?.length ?? 0) >= MAX_PER_HOUR ||
      (latest && Date.now() - new Date(latest).getTime() < MIN_GAP_MS)
    ) {
      console.log(`[password-reset] ${user.id} has asked too often, not sent`);
      return;
    }

    // Counted before the send, so a send that fails still counts. Otherwise
    // a broken email service would also be a way round the limit.
    const { error: logErr } = await admin.from("audit_events").insert({
      entity_type: "user",
      entity_id: user.id,
      action: ACTION,
      actor_type: "system",
      metadata: {},
    });
    if (logErr) throw new Error(logErr.message);

    const { data, error } = await admin.auth.admin.generateLink({
      type: "recovery",
      email,
    });
    const tokenHash = data?.properties?.hashed_token;
    if (error || !tokenHash) {
      throw new Error(error?.message ?? "No link came back.");
    }

    const sent = await sendPasswordResetToMake({ email, appUrl, tokenHash });
    if (!sent.ok) throw new Error(sent.error);

    console.log(`[password-reset] link emailed to ${user.id}`);
  } catch (err) {
    console.error("[password-reset] failed:", (err as Error).message);
  }
}
