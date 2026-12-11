"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient, createClient } from "@/utils/server";
import { MANUAL_STOP_REASONS, type ManualStopReason } from "@/lib/followups";
import {
  loadFollowUpSettings,
  setFollowUpsSwitch,
  resumeFollowUpByStaff,
  setFollowUpCompletedByStaff,
  setFollowUpRepByStaff,
  stopFollowUpByStaff,
  type Actor,
  type Admin,
  type StoreResult,
} from "@/lib/followup-store";

/**
 * WHAT THE TEAM CAN DO TO A CHASE, FROM THE PROPOSAL PAGE.
 *
 * Stop it, start it again, tick it off as done by hand, and choose whose
 * name goes on the emails. Nothing here sends anything. There is no "send
 * the next one now" on purpose: it is the easiest way there is to email
 * somebody by mistake.
 *
 * Every one of these checks for a signed-in member of staff first, because
 * a server action can be called by anybody who can reach the app. The
 * writes then go through the service role, since the follow-up tables are
 * closed to everything else.
 *
 * The work itself is in `lib/followup-store.ts`. Each write there is
 * guarded by the state it expects, so two people pressing the same button
 * at the same moment do one thing between them, and pressing a button twice
 * does nothing the second time.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function requireStaff(admin: Admin): Promise<Actor | null> {
  const session = await createClient();
  const {
    data: { user },
  } = await session.auth.getUser();
  if (!user) return null;

  // A name for the timeline, so it reads "stopped by Rita" and not a uuid.
  const { data } = await admin
    .from("users")
    .select("name")
    .eq("id", user.id)
    .maybeSingle();
  return {
    id: user.id,
    name: data?.name?.trim() || user.email || "A member of staff",
  };
}

/**
 * The part every action shares: who is asking, is the id an id, do the
 * work, and have the page read the result back.
 */
async function asStaff(
  proposalId: string,
  work: (admin: Admin, actor: Actor) => Promise<StoreResult>,
): Promise<StoreResult> {
  try {
    const admin = await createAdminClient();
    const actor = await requireStaff(admin);
    if (!actor) return { error: "Not signed in." };
    if (!UUID.test(proposalId)) return { error: "Proposal not found." };

    const result = await work(admin, actor);
    revalidatePath("/admin");
    revalidatePath(`/admin/proposals/${proposalId}`);
    return result;
  } catch (err) {
    return { error: (err as Error).message };
  }
}

export async function stopFollowUps(
  proposalId: string,
  reason: ManualStopReason,
): Promise<StoreResult> {
  // Checked here as well as typed, because the value arrives from a browser.
  if (!MANUAL_STOP_REASONS.includes(reason)) {
    return { error: "Choose a reason for stopping." };
  }
  return asStaff(proposalId, (admin, actor) =>
    stopFollowUpByStaff(admin, proposalId, reason, actor),
  );
}

export async function resumeFollowUps(proposalId: string): Promise<StoreResult> {
  return asStaff(proposalId, (admin, actor) =>
    resumeFollowUpByStaff(admin, proposalId, actor),
  );
}

/** The "Completed onboarding, signed and paid" tick, on and off. */
export async function setFollowUpsCompleted(
  proposalId: string,
  completed: boolean,
): Promise<StoreResult> {
  return asStaff(proposalId, (admin, actor) =>
    setFollowUpCompletedByStaff(admin, proposalId, completed === true, actor),
  );
}

/** Whose name goes on the emails. Null goes back to the proposal's rep. */
export async function setFollowUpRep(
  proposalId: string,
  repId: string | null,
): Promise<StoreResult> {
  if (repId !== null && !UUID.test(repId)) {
    return { error: "That person could not be found." };
  }
  return asStaff(proposalId, (admin) =>
    setFollowUpRepByStaff(admin, proposalId, repId),
  );
}

/**
 * THE SWITCH ON THE EMAIL TEMPLATES PAGE.
 *
 * One switch for all three reminders. Off means nobody is emailed. On means
 * reminders start for proposals sent from that moment, never for the
 * backlog. `available` is false on a copy of the portal that is not set up
 * to send at all, so the page can say so instead of showing a switch that
 * does nothing.
 */
export interface ReminderSwitch {
  enabled: boolean;
  appliesFrom: string | null;
  available: boolean;
  error: string | null;
}

const reminderSwitchAvailable = () => process.env.FOLLOWUPS_ENABLED === "true";

export async function getReminderSwitch(): Promise<ReminderSwitch> {
  try {
    const admin = await createAdminClient();
    if (!(await requireStaff(admin))) {
      return { enabled: false, appliesFrom: null, available: false, error: "Not signed in." };
    }
    const settings = await loadFollowUpSettings(admin);
    return { ...settings, available: reminderSwitchAvailable(), error: null };
  } catch (err) {
    return {
      enabled: false,
      appliesFrom: null,
      available: false,
      error: (err as Error).message,
    };
  }
}

export async function setReminderSwitch(enabled: boolean): Promise<ReminderSwitch> {
  try {
    const admin = await createAdminClient();
    const actor = await requireStaff(admin);
    if (!actor) {
      return { enabled: false, appliesFrom: null, available: false, error: "Not signed in." };
    }
    const settings = await setFollowUpsSwitch(admin, enabled === true, actor);
    revalidatePath("/admin");
    revalidatePath("/admin/email-templates");
    return { ...settings, available: reminderSwitchAvailable(), error: null };
  } catch (err) {
    return {
      enabled: false,
      appliesFrom: null,
      available: false,
      error: (err as Error).message,
    };
  }
}
