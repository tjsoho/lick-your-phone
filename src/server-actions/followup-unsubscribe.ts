"use server";

import { redirect } from "next/navigation";
import { createAdminClient } from "@/utils/server";
import { logAuditEvent } from "@/lib/audit-service";
import { stopFollowUpRow } from "@/lib/followup-store";

/**
 * A CLIENT SAYING "STOP EMAILING ME ABOUT THIS".
 *
 * The only one of the follow-up actions with no login on it, because the
 * person pressing the button is the client. What stands in for a login is
 * the portal token: the same link they were sent, which nobody else holds.
 *
 * It is a form POST and never a link. Mail scanners and link previewers
 * open every address in an email before the client has read it, so a link
 * that unsubscribed on being opened would stop reminders for people who
 * never asked. The page asks first, and only the button does anything.
 *
 * The stamp goes on the client, not the proposal. Somebody who has said
 * stop should not be chased again when their next proposal goes out.
 */
export async function unsubscribeFromFollowUps(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "").trim();
  const back = `/followups/unsubscribe/${encodeURIComponent(token)}`;

  // The team's own link opens the same deck. It is not the client's to
  // unsubscribe with, and the page will say the link is not valid.
  if (!token || token.startsWith("team-")) redirect(back);

  try {
    const admin = await createAdminClient();
    const { data: proposal } = await admin
      .from("proposals")
      .select("id, client_id")
      .eq("token", token)
      .maybeSingle();

    if (proposal) {
      const now = new Date().toISOString();
      let newlyStamped = false;
      let proposalIds: string[] = [proposal.id];

      if (proposal.client_id) {
        // Only if not already set, so pressing the button twice keeps the
        // date they first asked on.
        const { data: stamped } = await admin
          .from("clients")
          .update({
            followups_unsubscribed_at: now,
            followups_unsubscribed_source: "email_link",
          })
          .eq("id", proposal.client_id)
          .is("followups_unsubscribed_at", null)
          .select("id");
        newlyStamped = Boolean(stamped && stamped.length > 0);

        // Every chase this client is in, not only the one they clicked from.
        const { data: theirs } = await admin
          .from("proposals")
          .select("id")
          .eq("client_id", proposal.client_id);
        proposalIds = Array.from(
          new Set([proposal.id, ...(theirs ?? []).map((p) => p.id as string)]),
        );
      }

      let stoppedThisOne = false;
      for (const id of proposalIds) {
        const stopped = await stopFollowUpRow(admin, id, "unsubscribed");
        if (id === proposal.id) stoppedThisOne = stopped;
      }

      // Stopping a running chase writes its own line on the timeline. If
      // there was nothing running here, the request is still recorded, so
      // the proposal's history shows the client asked.
      if (newlyStamped && !stoppedThisOne) {
        await logAuditEvent(
          proposal.id,
          "FOLLOWUP_STOPPED",
          { reason: "unsubscribed" },
          { actorType: "client" },
        );
      }
    }
  } catch (err) {
    // The page reads the real state back, so a failure here shows as the
    // question being asked again rather than a false "all done".
    console.error("[followups] unsubscribe failed:", err);
  }

  redirect(back);
}
