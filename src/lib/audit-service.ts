import { createAdminClient, createClient } from "@/utils/server";

type Client = {
  clientName: string;
  clientEmail: string;
  portalUrl: string;
  venueName: string;
  venueAddress: string;
};

export type AuditEvent =
  | "PROPOSAL_SENT"
  | "PROPOSAL_SIGNED"
  | "PAYMENT_FAILED"
  | "INTAKE_COMPLETED"
  | "PAYMENT_SUCCEEDED"
  | "PAYMENT_CAPTURED"
  | "PAYMENT_DETAILS_HELD"
  | "PAYMENT_DETAILS_NOT_SAVED"
  | "PROPOSAL_VIEWED"
  | "PROPOSAL_SIGNED_OFF"
  | "BANK_DETAILS_VIEWED"
  | "FOLLOWUP_SENT"
  | "FOLLOWUP_STOPPED"
  | "FOLLOWUP_RESUMED"
  | "FOLLOWUP_ALERT_RAISED";

interface AuditPayloadMap {
  PROPOSAL_SENT: Client;
  /**
   * The client opened their proposal for the first time. Timeline only — this
   * one is never dispatched to the agency's automations, since an open is not
   * something anybody needs an email about.
   */
  PROPOSAL_VIEWED: { firstViewedAt: string };
  /**
   * Sales read the finished onboarding form, wrote their notes and released
   * the internal automations. The timeline is where "who let this through,
   * and when" is answered.
   */
  PROPOSAL_SIGNED_OFF: { notes: string };
  PROPOSAL_SIGNED: {
    client: Client;
    totalAmount: number;
    contractUrl: string;
    intakeUrl: string;
    signerEmail: string;
    proposalId: string;
    services: { name: string; billing: string; term: string | null }[];
  };
  PAYMENT_FAILED: {
    client: Client;
    payment: {
      description: string;
      amount: number;
      date: string;
      id: string;
    };
  };
  INTAKE_COMPLETED: {
    client: Client;
    proposalId: string;
    intakeUrl: string;
    isEdit: boolean;
    assets: string[];
  };
  PAYMENT_SUCCEEDED: {
    client: Client;
    payment: {
      description: string;
      amount: number;
      date: string;
      id: string;
    };
  };
  PAYMENT_CAPTURED: {
    client: Client;
    intakeUrl: string;
    /** A card capture schedules the debits; a bank account on file does not. */
    amount?: number;
    paymentId?: string;
    paymentSchedules?: {
      date: string;
      description: string;
      amount: number;
    }[];
    /** Set when what was captured was a bank account rather than a card. */
    accountName?: string;
    accountLastThree?: string;
    proposalId?: string;
    /**
     * Which Pinch customer the account was saved to: the one staff linked,
     * the one an earlier submission made, or a new one.
     */
    pinchCustomer?: "linked" | "returning" | "new";
  };
  /**
   * THE MINUTE OR TWO BETWEEN SAVE AND PINCH. Timeline only, both of them.
   *
   * A new client's Pinch customer is pulled in from Xero by Pinch itself, a
   * little after they sign. If they press Save before it has arrived, the
   * account is held and added as soon as it does. `PAYMENT_CAPTURED` is
   * written then, when the account is really in Pinch, so the bell and the
   * team's email never say "captured" about something still on its way.
   *
   * `PAYMENT_DETAILS_NOT_SAVED` is the rare end where it never arrived and
   * the client has to be asked again.
   */
  PAYMENT_DETAILS_HELD: {
    proposalId: string;
    accountName: string;
    accountLastThree: string;
    reason: string;
  };
  PAYMENT_DETAILS_NOT_SAVED: { reason: string };
  /**
   * A member of staff asked to see a stored account in full. Timeline only,
   * never dispatched: it is a record of who looked, for the agency's own
   * sake, and it carries no part of the number.
   */
  /**
   * `heldBy` says where the numbers were read from: "pinch" for an account
   * Pinch holds, "portal" for one taken before that and still encrypted in
   * our own database. It tells whoever reads the timeline which of the two
   * stores was actually opened.
   */
  BANK_DETAILS_VIEWED: {
    proposalId: string;
    viewedBy: string;
    heldBy?: "pinch" | "portal";
  };
  /**
   * THE CHASE EMAILS. Timeline only, all four of them.
   *
   * None of these is dispatched and none of them rings the bell: the team
   * asked for only the big moments there, and a reminder going out is not
   * one. They are here so the proposal's own history can answer "what did
   * we send this client, and who stopped it".
   *
   * `delivered` is false when Make would not take the email. The chase has
   * still moved on by then, on purpose, so a failure is shown to a person
   * rather than sent twice.
   */
  FOLLOWUP_SENT: {
    step: number;
    stage: string;
    toEmail: string;
    subject: string;
    repName: string;
    delivered: boolean;
    error?: string;
  };
  /** `stoppedBy` is a name where a person did it, and absent otherwise. */
  FOLLOWUP_STOPPED: { reason: string; stoppedBy?: string };
  FOLLOWUP_RESUMED: { resumedBy: string; previousReason: string };
  FOLLOWUP_ALERT_RAISED: {
    taskTitle: string;
    dueDate: string;
    assignee: string;
  };
}

export async function logAuditEvent<K extends AuditEvent>(
  proposalId: string,
  event: K,
  payload: AuditPayloadMap[K],
  options?: {
    actorType?: "staff" | "client" | "system";
    actorId?: string;
  },
) {
  console.log(
    `[Audit Service] Logging event: ${event} for proposal: ${proposalId}`,
  );

  try {
    const adminSupabase = await createAdminClient();

    let actorType: "staff" | "client" | "system" =
      options?.actorType || "system";
    let actorId: string | null = options?.actorId || null;

    // If actor info not explicitly provided, try to infer it from current session
    if (!options?.actorType && !options?.actorId) {
      try {
        const clientSupabase = await createClient();
        const {
          data: { user },
        } = await clientSupabase.auth.getUser();
        if (user) {
          actorType = "staff";
          actorId = user.id;
        }
      } catch {
        // Ignore cookie reading error if executed in environments without cookies
      }
    }

    // Default actorType based on action context
    if (actorType === "system") {
      if (event === "PROPOSAL_SIGNED" || event === "INTAKE_COMPLETED") {
        actorType = "client";
      }
    }

    const { error } = await adminSupabase.from("audit_events").insert({
      entity_type: "proposal",
      entity_id: proposalId,
      action: event,
      actor_id: actorId,
      actor_type: actorType,
      metadata: payload,
    });

    if (error) {
      console.error("[Audit Service] Supabase insert error:", error);
    }
  } catch (error) {
    console.error(`[Audit Service] Error logging ${event}:`, error);
  }
}
