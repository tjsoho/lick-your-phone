import { createAdminClient } from "@/utils/server";
import { decryptField } from "./bank-details";
import {
  PinchApiError,
  findPayerByXeroContactId,
  getPayerSummary,
  pinchMode,
  vaultBankToken,
} from "./pinch";
import { requestXeroContactOnly, sendPortalAlert } from "./xero-contact";
import { logAuditEvent } from "./audit-service";
import { dispatchNotification } from "./notification-service";
import { getAppUrl } from "./app-url";

/**
 * PUTTING A CLIENT'S BANK ACCOUNT ON THE RIGHT PINCH CUSTOMER.
 *
 * The client fills in one form and presses Save once. What they cannot see
 * is that their Pinch customer may not exist yet: it is pulled in from Xero
 * by Pinch itself, a minute or two after the client signs.
 *
 * So Save does one of two things, and the client's screen is the same for
 * both.
 *
 * - The customer is there. The account is added to it on the spot.
 * - The customer is not there yet. Pinch's one-off code for the account is
 *   held, encrypted, and a job that runs every minute adds the account as
 *   soon as the customer appears. The code stands for the account. The BSB
 *   and the account number still never reach this server.
 *
 * The portal no longer makes a Pinch customer itself. That is what left two
 * records on Pinch's screen for every new client.
 */

type Supabase = Awaited<ReturnType<typeof createAdminClient>>;

export interface AttachClient {
  id: string;
  name: string;
  email: string;
  pinch_payer_id: string | null;
  pinch_payer_mode: string | null;
  xero_contact_id: string | null;
}

export type PlaceResult =
  | {
      kind: "attached";
      payerId: string;
      sourceId: string;
      savedTo: "linked" | "returning";
    }
  /** Nothing wrong, just not possible yet. Worth another go in a minute. */
  | { kind: "waiting"; reason: string }
  /** Pinch refused the code itself. It will never work, so ask again. */
  | { kind: "rejected"; reason: string };

/**
 * WHICH PINCH CUSTOMER, AND THEN THE ACCOUNT ONTO IT.
 *
 * Three ways a customer is known, in this order.
 *
 * - STORED, WITH A XERO ID. Staff linked the client, or an earlier run found
 *   the customer. It is read back and its Xero contact id compared before
 *   anything is added, so an account never lands on a customer that has
 *   since been pointed somewhere else.
 * - STORED, NO XERO ID. A customer this portal made before 14 December 2026.
 *   The same one is used again, so that client does not gain a third record.
 * - XERO ID ONLY. The new way. Pinch is searched for the one customer
 *   carrying that id. Not there yet is the normal answer for a minute or two.
 *
 * A client with none of these waits for Make to say which Xero contact they
 * are. Nobody is ever guessed at, and no customer is ever made here.
 */
export async function placeBankToken(
  supabase: Supabase,
  ctx: { client: AttachClient | null; signerEmail: string | null; token: string },
): Promise<PlaceResult> {
  const { client } = ctx;
  if (!client) return { kind: "waiting", reason: "The proposal has no client." };
  const mode = pinchMode();
  const xeroId = (client.xero_contact_id ?? "").trim().toLowerCase();

  let payerId: string;
  let savedTo: "linked" | "returning";
  try {
    if (client.pinch_payer_id && client.pinch_payer_mode === mode) {
      const current = await getPayerSummary(client.pinch_payer_id);
      if (xeroId) {
        if ((current.xeroContactId ?? "").toLowerCase() !== xeroId) {
          return {
            kind: "waiting",
            reason:
              "The linked Pinch customer no longer carries the Xero contact it was linked with.",
          };
        }
        savedTo = "linked";
      } else {
        savedTo = "returning";
      }
      payerId = current.id;
    } else if (xeroId) {
      const found = await findPayerByXeroContactId(xeroId, [
        ctx.signerEmail,
        client.email,
        client.name,
      ]);
      if (!found) {
        return {
          kind: "waiting",
          reason: "Pinch has not picked the contact up from Xero yet.",
        };
      }
      payerId = found.id;
      savedTo = "linked";
      // Remembered, so the next look is a single read and staff can see on
      // the client's page which customer it is. A failure to remember must
      // not stop an account that is about to be saved.
      //
      // The development copy shares this database. It may fill an empty
      // link, but it never writes over one, so a test run cannot replace a
      // live customer with a test one.
      if (!client.pinch_payer_id || mode === "live") {
        const { error } = await supabase
          .from("clients")
          .update({
            pinch_payer_id: found.id,
            pinch_payer_mode: mode,
            pinch_linked_at: new Date().toISOString(),
            pinch_linked_by: "portal",
          })
          .eq("id", client.id);
        if (error) {
          console.error(
            "[pinch] could not remember the customer on the client:",
            error.message,
          );
        }
      }
    } else {
      return {
        kind: "waiting",
        reason: "Make has not said which Xero contact this client is yet.",
      };
    }
  } catch (err) {
    return { kind: "waiting", reason: (err as Error).message };
  }

  try {
    const source = await vaultBankToken(payerId, ctx.token);
    // Pinch refuses a card code on this path itself. This is the same check
    // from our side, so a card can never be written down as a bank account.
    if (source.sourceType && source.sourceType !== "bank-account") {
      return {
        kind: "rejected",
        reason: `Pinch saved a ${source.sourceType}, not a bank account.`,
      };
    }
    return { kind: "attached", payerId, sourceId: source.id, savedTo };
  } catch (err) {
    if (err instanceof PinchApiError && err.status === 400) {
      return { kind: "rejected", reason: err.detail || err.message };
    }
    return { kind: "waiting", reason: (err as Error).message };
  }
}

/* ------------------------------------------------------------------ */
/*  The job that runs every minute                                     */
/* ------------------------------------------------------------------ */

/** A person is told once a held account has waited this long. */
const ALERT_AFTER_MS = 15 * 60 * 1000;
/** After this long the held code is given up on and the client asked again. */
const GIVE_UP_AFTER_MS = 24 * 60 * 60 * 1000;
/** A row another run picked up this recently is left to that run. */
const CLAIM_FOR_MS = 90 * 1000;
/** How long Make is given to answer before it is asked again. */
const ASK_XERO_AGAIN_AFTER_MS = 3 * 60 * 1000;

interface PendingRow {
  id: string;
  proposal_id: string;
  created_at: string;
  bank_account_name: string | null;
  bank_account_last_three: string | null;
  pinch_pending_token: string | null;
  pinch_attach_attempts: number | null;
  pinch_attach_alerted_at: string | null;
}

export interface AttachRunSummary {
  mode: string;
  looked_at: number;
  attached: number;
  still_waiting: number;
  failed: number;
  notes: string[];
}

/**
 * WORK THROUGH THE HELD ACCOUNTS.
 *
 * Only rows held on the side this server talks to. The development copy and
 * production share a database but not a Pinch, and a code made on one side
 * means nothing on the other.
 */
export async function runPinchAttach(): Promise<AttachRunSummary> {
  const supabase = await createAdminClient();
  const mode = pinchMode();
  const summary: AttachRunSummary = {
    mode,
    looked_at: 0,
    attached: 0,
    still_waiting: 0,
    failed: 0,
    notes: [],
  };

  const { data: rows, error } = await supabase
    .from("payments")
    .select(
      "id, proposal_id, created_at, bank_account_name, bank_account_last_three, pinch_pending_token, pinch_attach_attempts, pinch_attach_alerted_at",
    )
    .eq("pinch_attach_status", "pending")
    .eq("pinch_attach_mode", mode)
    .order("created_at", { ascending: true })
    .limit(25);

  if (error) {
    summary.notes.push(`could not read the held accounts: ${error.message}`);
    return summary;
  }

  for (const row of (rows ?? []) as PendingRow[]) {
    summary.looked_at += 1;
    try {
      const outcome = await attachOne(supabase, row);
      if (outcome === "attached") summary.attached += 1;
      else if (outcome === "failed") summary.failed += 1;
      else if (outcome === "waiting") summary.still_waiting += 1;
    } catch (err) {
      summary.still_waiting += 1;
      summary.notes.push(`${row.id}: ${(err as Error).message}`);
    }
  }
  return summary;
}

async function attachOne(
  supabase: Supabase,
  row: PendingRow,
): Promise<"attached" | "waiting" | "failed" | "skipped"> {
  // Claimed in the write itself, so two runs a second apart cannot both
  // spend the same one-off code.
  const now = new Date();
  const staleBefore = new Date(now.getTime() - CLAIM_FOR_MS).toISOString();
  const { data: claimed, error: claimErr } = await supabase
    .from("payments")
    .update({
      pinch_attach_claimed_at: now.toISOString(),
      pinch_attach_attempts: (row.pinch_attach_attempts ?? 0) + 1,
    })
    .eq("id", row.id)
    .eq("pinch_attach_status", "pending")
    .or(
      `pinch_attach_claimed_at.is.null,pinch_attach_claimed_at.lt.${staleBefore}`,
    )
    .select("id");
  if (claimErr) throw new Error(claimErr.message);
  if (!claimed || claimed.length === 0) return "skipped";

  const { data: proposal, error: proposalErr } = await supabase
    .from("proposals")
    .select(
      "id, token, signer_email, clients(id, name, email, pinch_payer_id, pinch_payer_mode, xero_contact_id, xero_requested_at), venues(name, address)",
    )
    .eq("id", row.proposal_id)
    .single();
  if (proposalErr || !proposal) {
    throw new Error(proposalErr?.message || "Proposal not found");
  }

  const client = proposal.clients as unknown as
    | (AttachClient & { xero_requested_at: string | null })
    | null;
  const venue = proposal.venues as unknown as {
    name: string;
    address: string | null;
  } | null;
  const ageMs = now.getTime() - new Date(row.created_at).getTime();
  const who = `${client?.name || "A client"} (${proposal.signer_email || client?.email || "no email"})`;

  // Make was asked when the client signed. If no answer has come, ask again,
  // but not more often than Make needs to get through a run.
  if (client && !client.xero_contact_id) {
    const askedAt = client.xero_requested_at
      ? new Date(client.xero_requested_at).getTime()
      : 0;
    if (now.getTime() - askedAt > ASK_XERO_AGAIN_AFTER_MS) {
      await requestXeroContactOnly(client.id, {
        signerEmail: proposal.signer_email,
      });
    }
  }

  let token: string;
  try {
    if (!row.pinch_pending_token) throw new Error("no code was held");
    token = decryptField(row.pinch_pending_token);
  } catch (err) {
    await giveUp(supabase, row, proposal.id, who, `The held code could not be read: ${(err as Error).message}`);
    return "failed";
  }

  const placed = await placeBankToken(supabase, {
    client,
    signerEmail: proposal.signer_email,
    token,
  });

  if (placed.kind === "attached") {
    const { error: saveErr } = await supabase
      .from("payments")
      .update({
        pinch_payer_id: placed.payerId,
        pinch_source_id: placed.sourceId,
        pinch_attach_status: "attached",
        pinch_attached_at: new Date().toISOString(),
        pinch_pending_token: null,
        pinch_attach_last_error: null,
        pinch_attach_claimed_at: null,
      })
      .eq("id", row.id);
    if (saveErr) {
      // The account IS on the Pinch customer. Only our note of it failed,
      // and the code is spent, so a person has to finish this one.
      await sendPortalAlert(
        `Bank details for ${client?.name || "a client"} are in Pinch but the portal could not record it`,
        [
          `Client: ${who}`,
          `Pinch customer: ${placed.payerId}`,
          `The account was added to the Pinch customer. The portal then failed to write that down: ${saveErr.message}`,
          "Nothing needs asking of the client. The portal's record needs fixing by hand.",
        ],
      );
      throw new Error(saveErr.message);
    }

    const appUrl = await getAppUrl();
    const payload = {
      proposalId: proposal.id,
      accountName: row.bank_account_name ?? "",
      accountLastThree: row.bank_account_last_three ?? "",
      client: {
        clientName: client?.name || "",
        clientEmail: proposal.signer_email || client?.email || "",
        venueName: venue?.name || "",
        venueAddress: venue?.address || "",
        portalUrl: `${appUrl}/portal/${proposal.token}`,
      },
      intakeUrl: `${appUrl}/intake/${proposal.token}`,
    };
    // The team is told now, when the account is really in Pinch, and not at
    // the moment the client pressed Save.
    await Promise.allSettled([
      logAuditEvent(
        proposal.id,
        "PAYMENT_CAPTURED",
        { ...payload, pinchCustomer: placed.savedTo },
        { actorType: "system" },
      ),
      dispatchNotification("PAYMENT_CAPTURED", payload),
    ]);
    return "attached";
  }

  if (placed.kind === "rejected") {
    await giveUp(supabase, row, proposal.id, who, `Pinch refused the held code: ${placed.reason}`);
    return "failed";
  }

  if (ageMs > GIVE_UP_AFTER_MS) {
    await giveUp(supabase, row, proposal.id, who, `Still not possible after a day: ${placed.reason}`);
    return "failed";
  }

  const patch: Record<string, unknown> = {
    pinch_attach_last_error: placed.reason.slice(0, 300),
    pinch_attach_claimed_at: null,
  };
  if (ageMs > ALERT_AFTER_MS && !row.pinch_attach_alerted_at) {
    const sent = await sendPortalAlert(
      `Bank details for ${client?.name || "a client"} are still waiting to reach Pinch`,
      [
        `Client: ${who}`,
        `Waiting for ${Math.round(ageMs / 60000)} minutes.`,
        `Why: ${placed.reason}`,
        "The client has finished their form and knows nothing of this. The portal keeps trying every minute for a day.",
        "Worth a look: is the client in Xero, and has Pinch pulled them in as a customer?",
      ],
    );
    if (sent) patch.pinch_attach_alerted_at = new Date().toISOString();
  }
  await supabase.from("payments").update(patch).eq("id", row.id);
  return "waiting";
}

/**
 * A HELD ACCOUNT THAT WILL NEVER REACH PINCH.
 *
 * The row stops counting as payment details, so the client's own link asks
 * for their bank details again the next time they open it, and nothing on
 * the proposal still says an account is on file. Then a person is told.
 */
async function giveUp(
  supabase: Supabase,
  row: PendingRow,
  proposalId: string,
  who: string,
  reason: string,
) {
  await supabase
    .from("payments")
    .update({
      status: null,
      pinch_attach_status: "failed",
      pinch_pending_token: null,
      pinch_attach_last_error: reason.slice(0, 300),
      pinch_attach_claimed_at: null,
      bank_account_name: null,
      bank_account_last_three: null,
      bank_authorised_at: null,
    })
    .eq("id", row.id);

  await Promise.allSettled([
    logAuditEvent(
      proposalId,
      "PAYMENT_DETAILS_NOT_SAVED",
      { reason: reason.slice(0, 300) },
      { actorType: "system" },
    ),
    sendPortalAlert(`Bank details for ${who} did not reach Pinch`, [
      `Client: ${who}`,
      `Why: ${reason}`,
      "Nothing was saved in Pinch for this attempt.",
      "What to do: send the client their portal link again. It will ask for their bank details once more.",
    ]),
  ]);
}
