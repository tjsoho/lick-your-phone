"use server";

import { createAdminClient, createClient } from "@/utils/server";
import {
  // `decryptField` is for the accounts taken before Pinch held them.
  // `encryptField` is for one thing only: Pinch's one-off code, held for the
  // minute or two before a new client's Pinch customer exists. Never a BSB
  // or an account number, which do not reach this server at all.
  bankDetailsConfigured,
  decryptField,
  encryptField,
  formatBsb,
} from "@/lib/bank-details";
import {
  createPayer,
  getPayer,
  getPublishableKey,
  isPinchToken,
  pinchMode,
  vaultSource,
} from "@/lib/pinch";
import { placeBankToken, type AttachClient } from "@/lib/pinch-attach";
import { requestXeroContactOnly } from "@/lib/xero-contact";
import { after } from "next/server";
import crypto from "crypto";
import { dispatchNotification } from "@/lib/notification-service";
import { logAuditEvent } from "@/lib/audit-service";
import { getAppUrl } from "@/lib/app-url";
import { CARD_PAYMENTS_ENABLED } from "@/lib/payment-options";
import { notePortalActivity } from "@/lib/followup-store";

/* ------------------------------------------------------------------ */
/*  Types                                                             */
/* ------------------------------------------------------------------ */

interface CardMeta {
  lastFour: string;
  brand: string;
  expiry: string; // MM/YY
}

interface CaptureResult {
  data: { paymentId: string } | null;
  error: string | null;
}

interface ProposalLineItem {
  id: string;
  proposal_id: string;
  service_id: string;
  price_snapshot_cents: number;
  billing_cycle_snapshot_months: number | null;
  services: {
    name: string;
    billing: "one_off" | "recurring_monthly" | "in_kind";
    term: string | null;
  } | null;
}

type DateBundle = {
  totalCents: number;
  lineItemIds: string[];
};

/* ------------------------------------------------------------------ */
/*  Main action – capture payment details and schedule payments       */
/* ------------------------------------------------------------------ */

export async function capturePaymentDetails(
  proposalId: string,
  token: string,
  cardMeta: CardMeta,
  options?: {
    /**
     * Whether to lay down the debit schedule as well as vaulting the card.
     *
     * Off by default, and off from the portal: "we're not actually making any
     * payment we're simply storing". The card is held at Pinch so accounting
     * can charge it when they choose. Turn this on and the old behaviour
     * comes back, a row per instalment for the cron to work through.
     */
    schedulePayments?: boolean;
  },
): Promise<CaptureResult> {
  try {
    // Cards are switched off. The form does not show them, and this is the
    // same switch on the server, so a card sent here directly is turned away
    // before anything is looked up or handed to Pinch.
    if (!CARD_PAYMENTS_ENABLED) {
      throw new Error(
        "Card payments are not accepted. Please use a bank account.",
      );
    }

    const supabase = await createAdminClient();

    // 1. Fetch proposal + client + line items
    const { data: proposal, error: proposalErr } = await supabase
      .from("proposals")
      .select(
        "*, clients(id, name, email, phone), proposal_line_items(*, services(name, billing, term)), venues(name, address)",
      )
      .eq("id", proposalId)
      .single();

    if (proposalErr || !proposal) {
      throw new Error(proposalErr?.message || "Proposal not found");
    }

    if (proposal.status !== "signed") {
      throw new Error(
        "Proposal must be signed before payment details can be captured",
      );
    }

    const client = proposal.clients as {
      id: string;
      name: string;
      email: string;
      phone: string | null;
    };

    // 2. Create Pinch payer
    const nameParts = (client.name || "").trim().split(/\s+/);
    const firstName = nameParts[0] || "Client";
    const lastName = nameParts.slice(1).join(" ") || "-";

    const payer = await createPayer({
      firstName,
      lastName,
      emailAddress: client.email,
      companyName: client.name,
    });

    // 3. Vault the tokenised card
    const source = await vaultSource(payer.id, token);

    // 4. Create payment record
    const { data: payment, error: paymentErr } = await supabase
      .from("payments")
      .insert({
        proposal_id: proposalId,
        pinch_payer_id: payer.id,
        pinch_source_id: source.id,
        card_last_four: cardMeta.lastFour,
        card_brand: cardMeta.brand,
        card_expiry: cardMeta.expiry,
        status: "details_captured",
        details_captured_at: new Date().toISOString(),
      })
      .select()
      .single();

    if (paymentErr || !payment) {
      throw new Error(paymentErr?.message || "Failed to create payment record");
    }

    // The reminders count from the client's last activity. This is some.
    await notePortalActivity(proposalId);

    // 5. Schedule payments based on line items
    const lineItems = (proposal.proposal_line_items ||
      []) as Array<ProposalLineItem>;

    const schedules: Array<{
      payment_id: string;
      pinch_payment_id: string | null;
      amount_cents: number;
      scheduled_date: string;
      status: string;
      idempotency_key: string;
      description: string;
      retry_count: number;
      metadata?: Record<string, unknown>;
    }> = [];

    // Determine campaign start date (use proposal signed_at + 14 days as default)
    const campaignStart = new Date();
    const signedAt = proposal.signed_at ? new Date(proposal.signed_at) : null;
    if (signedAt) {
      campaignStart.setTime(signedAt.getTime());
    }
    campaignStart.setDate(campaignStart.getDate() + 14);

    const bundles = new Map<string, DateBundle>();
    for (const item of lineItems) {
      const svc = item.services;
      if (!svc || svc.billing === "in_kind" || item.price_snapshot_cents <= 0)
        continue;

      if (svc.billing === "one_off") {
        const d = new Date(campaignStart);
        const dateKey = d.toISOString().split("T")[0];

        if (!bundles.has(dateKey)) {
          bundles.set(dateKey, { totalCents: 0, lineItemIds: [] });
        }

        const bundle = bundles.get(dateKey)!;
        bundle.totalCents += item.price_snapshot_cents;
        bundle.lineItemIds.push(item.id);
      } else if (svc.billing === "recurring_monthly") {
        // Recurring: first debit 7 days before campaign start, then monthly
        const termMonths = item.billing_cycle_snapshot_months || 1;

        for (let month = 0; month < termMonths; month++) {
          const d = new Date(campaignStart);

          if (month === 0) {
            d.setDate(d.getDate() - 7); // First debit 7 days before campaign start
          } else {
            d.setMonth(d.getMonth() + month); // Subsequent debits monthly
          }

          const dateKey = d.toISOString().split("T")[0];

          if (!bundles.has(dateKey)) {
            bundles.set(dateKey, { totalCents: 0, lineItemIds: [] });
          }

          const bundle = bundles.get(dateKey)!;
          bundle.totalCents += item.price_snapshot_cents;
          bundle.lineItemIds.push(item.id);
        }
      }
    }

    const sortedEntries = Array.from(bundles.entries()).sort((a, b) =>
      a[0].localeCompare(b[0]),
    );

    let sequence = 1;
    for (const [dateKey, bundle] of sortedEntries) {
      const idempotencyKey = `${payment.id}-bundle-${dateKey}-${crypto.randomUUID()}`;

      // Create a description for the payment schedule
      const clientName = client.name || "Client";
      const description =
        sequence === 1
          ? `LickYourPhone (${clientName}) - Initial Deposit / Setup`
          : `LickYourPhone (${clientName}) - Scheduled Payment (${dateKey})`;

      schedules.push({
        payment_id: payment.id,
        pinch_payment_id: null,
        amount_cents: bundle.totalCents,
        scheduled_date: dateKey,
        status: "pending",
        idempotency_key: idempotencyKey,
        retry_count: 0,
        metadata: { included_items: bundle.lineItemIds },
        description,
      });

      sequence++;
    }

    // 6. Insert payment schedules, if this capture is meant to charge at all.
    if (options?.schedulePayments && schedules.length > 0) {
      const { error: schedErr } = await supabase
        .from("payment_schedules")
        .insert(schedules);

      if (schedErr) {
        throw new Error(
          `Failed to save payment schedules: ${schedErr.message}`,
        );
      }
    }

    const appUrl = await getAppUrl();
    const payload = {
      amount: schedules.reduce((sum, s) => sum + s.amount_cents, 0),
      paymentId: payment.id,
      paymentSchedules: schedules.map((s) => ({
        date: s.scheduled_date,
        description: s.description,
        amount: s.amount_cents,
      })),
      client: {
        clientName: client.name,
        clientEmail: proposal.signer_email || "",
        venueName: proposal.venues?.name || "",
        venueAddress: proposal.venues?.address || "",
        portalUrl: `${appUrl}/portal/${proposal.token}`,
      },
      intakeUrl: `${appUrl}/intake/${proposal.token}`,
    };

    // 7. Write audit event and dispatch notification
    await Promise.allSettled([
      logAuditEvent(proposalId, "PAYMENT_CAPTURED", payload),
      dispatchNotification("PAYMENT_CAPTURED", payload),
    ]);

    return { data: { paymentId: payment.id }, error: null };
  } catch (error) {
    return { data: null, error: (error as Error).message };
  }
}

export async function resedNotificationForPayment(proposalId: string) {
  try {
    const supabase = await createAdminClient();
    const { data: payment, error: paymentErr } = await supabase
      .from("payments")
      .select("*, proposal_id, payment_schedules(*)")
      .eq("proposal_id", proposalId)
      .single();

    if (paymentErr || !payment) {
      console.error(
        `Failed to fetch payment for proposal ${proposalId}:`,
        paymentErr,
      );
      throw new Error("Payment not found");
    }

    const { data: proposal, error: proposalErr } = await supabase
      .from("proposals")
      .select("*, clients(id, name, email, phone), venues(name, address)")
      .eq("id", proposalId)
      .single();

    if (proposalErr || !proposal) {
      throw new Error("Proposal not found");
    }

    const totalAmount = payment.payment_schedules.reduce(
      (sum: number, s: { amount_cents: number }) => sum + s.amount_cents,
      0,
    );

    const appUrl = await getAppUrl();
    const payload = {
      amount: totalAmount,
      paymentId: payment.id,
      paymentSchedules: payment.payment_schedules.map(
        (s: {
          scheduled_date: Date;
          description: string;
          amount_cents: number;
        }) => ({
          date: s.scheduled_date,
          description: s.description,
          amount: s.amount_cents,
        }),
      ),
      client: {
        clientName: proposal.clients?.name || "",
        clientEmail: proposal.signer_email || "",
        venueName: proposal.venues?.name || "",
        venueAddress: proposal.venues?.address || "",
        portalUrl: `${appUrl}/portal/${proposal.token}`,
      },
      intakeUrl: `${appUrl}/intake/${proposal.token}`,
    };

    await dispatchNotification("PAYMENT_CAPTURED", payload);
  } catch (error) {
    throw new Error(
      `Failed to resend notification: ${(error as Error).message}`,
    );
  }
}

/* ------------------------------------------------------------------ */
/*  Bank account details, held for accounting                         */
/* ------------------------------------------------------------------ */

/**
 * The key the payment form tokenises with, read from Pinch for whichever
 * side this server talks to. Public by design: it makes tokens, nothing else.
 */
export async function getPinchPublishableKey(): Promise<{
  data: { publishableKey: string } | null;
  error: string | null;
}> {
  try {
    return { data: { publishableKey: await getPublishableKey() }, error: null };
  } catch (error) {
    console.error(
      "[pinch] could not read the publishable key:",
      (error as Error).message,
    );
    return { data: null, error: TRY_AGAIN };
  }
}

/**
 * HOLDING AN ACCOUNT, NOT CHARGING IT. HELD BY PINCH, NOT BY US.
 *
 * "Collect BSB and account number instead of credit card details", and no
 * payment is taken: accounting debits the account later out of band.
 *
 * This used to encrypt the BSB and the account number into our own database.
 * Then it posted them to this server, which passed them on to Pinch. Now the
 * client's browser hands them to Pinch directly and this server is given a
 * token, exactly as a card always worked. We keep nothing but the name, the
 * last three digits and the two ids Pinch gave back.
 *
 * What that buys: the BSB and the account number never reach this server at
 * all, so they cannot be in its logs, its memory or its database.
 *
 * Which customer the account lands on is decided by `placeBankToken`: the
 * one staff linked, the one an earlier submission made, or the one Pinch
 * pulled in from the client's Xero contact. This portal never makes a Pinch
 * customer itself, because one made through the API shows twice on Pinch's
 * screen.
 *
 * A new client's customer may not exist yet when they press Save. Then
 * Pinch's one-off code is held, encrypted, and added a minute or two later
 * by `api/cron/pinch-attach`. The client's screen is the same either way.
 *
 * What it costs: a Pinch outage stops a client submitting, rather than
 * quietly storing something we would then have to move. That is the right way
 * round. The client is told to try again and nothing half-happens.
 *
 * One thing the client sees. Pinch raises a Direct Debit Request agreement
 * itself the moment an account is handed to it, and marks it active, so the
 * client may receive a DDR confirmation from Pinch. The wording above the
 * tick box says as much.
 */
export async function captureBankDetails(
  proposalId: string,
  input: {
    /** What Pinch's script gave the browser in exchange for the account. */
    token: string;
    accountName: string;
    /** For recognising the account on a screen. Never enough to debit it. */
    lastThree: string;
  },
): Promise<CaptureResult> {
  try {
    const accountName = (input.accountName ?? "").trim();
    if (accountName.length < 2) {
      throw new Error("Enter the name on the account.");
    }
    if (!isPinchToken(input.token)) {
      throw new Error(TRY_AGAIN);
    }
    const accountLastThree = /^\d{3}$/.test(input.lastThree ?? "")
      ? input.lastThree
      : null;

    const supabase = await createAdminClient();

    const { data: proposal, error: proposalErr } = await supabase
      .from("proposals")
      .select(
        "id, status, token, signer_email, clients(id, name, email, pinch_payer_id, pinch_payer_mode, xero_contact_id), venues(name, address)",
      )
      .eq("id", proposalId)
      .single();

    if (proposalErr || !proposal) {
      throw new Error(proposalErr?.message || "Proposal not found");
    }
    // The same gate the card path has: nothing is collected before signing.
    if (proposal.status !== "signed") {
      throw new Error(
        "Proposal must be signed before bank details can be captured",
      );
    }

    const clientRow = proposal.clients as unknown as AttachClient | null;

    /**
     * HAND IT TO PINCH BEFORE ANYTHING IS WRITTEN DOWN HERE.
     *
     * Three answers. Attached: it is on the customer. Rejected: Pinch
     * refused the code itself, nothing is recorded and the client is asked
     * to try again. Waiting: the customer is not there yet, so the code is
     * held and the job that runs every minute finishes it.
     */
    const placed = await placeBankToken(supabase, {
      client: clientRow,
      signerEmail: proposal.signer_email,
      token: input.token,
    });

    if (placed.kind === "rejected") {
      console.error("[pinch] bank account could not be saved:", placed.reason);
      throw new Error(TRY_AGAIN);
    }

    let heldCode: string | null = null;
    if (placed.kind === "waiting") {
      // With no key there is nowhere safe to keep the code, and a code kept
      // unsafely is worse than a client pressing the button again.
      if (!bankDetailsConfigured()) {
        console.error(
          "[pinch] the account has to wait but no key is set to hold it:",
          placed.reason,
        );
        throw new Error(TRY_AGAIN);
      }
      heldCode = encryptField(input.token);
      console.log("[pinch] bank account held for now:", placed.reason);
    }

    const now = new Date().toISOString();
    const { data: payment, error: paymentErr } = await supabase
      .from("payments")
      .insert({
        proposal_id: proposalId,
        bank_account_name: accountName,
        // The two ids are the whole record of the account. Neither is any
        // use without our Pinch credentials. Both are empty while it waits.
        pinch_payer_id: placed.kind === "attached" ? placed.payerId : null,
        pinch_source_id: placed.kind === "attached" ? placed.sourceId : null,
        // Enough to recognise an account on a screen, not enough to debit it.
        bank_account_last_three: accountLastThree,
        // Submitting the form IS the authority; the wording sits above the
        // button and the tick is required before it can be pressed.
        bank_authorised_at: now,
        status: "details_captured",
        details_captured_at: now,
        pinch_attach_status: placed.kind === "attached" ? "attached" : "pending",
        pinch_attach_mode: pinchMode(),
        pinch_pending_token: heldCode,
        pinch_attached_at: placed.kind === "attached" ? now : null,
        pinch_attach_last_error:
          placed.kind === "waiting" ? placed.reason.slice(0, 300) : null,
      })
      .select("id")
      .single();

    if (paymentErr || !payment) {
      throw new Error(paymentErr?.message || "Failed to store bank details");
    }

    // The reminders count from the client's last activity. This is some.
    await notePortalActivity(proposalId);

    const venue = proposal.venues as unknown as {
      name: string;
      address: string | null;
    } | null;
    const appUrl = await getAppUrl();

    // No card, no schedule, so the payload says what there is: an account on
    // file, by its last three digits, which is all anyone needs to recognise
    // it. The digits themselves never go in a notification or an audit row,
    // and since the token they never reach this server either.
    const payload = {
      proposalId,
      accountName,
      accountLastThree: accountLastThree ?? "",
      client: {
        clientName: clientRow?.name || "",
        clientEmail: proposal.signer_email || clientRow?.email || "",
        venueName: venue?.name || "",
        venueAddress: venue?.address || "",
        portalUrl: `${appUrl}/portal/${proposal.token}`,
      },
      intakeUrl: `${appUrl}/intake/${proposal.token}`,
    };

    if (placed.kind === "attached") {
      await Promise.allSettled([
        logAuditEvent(proposalId, "PAYMENT_CAPTURED", {
          ...payload,
          pinchCustomer: placed.savedTo,
        }),
        dispatchNotification("PAYMENT_CAPTURED", payload),
      ]);
    } else {
      // Held, not captured. The team is told when it is really in Pinch.
      await logAuditEvent(
        proposalId,
        "PAYMENT_DETAILS_HELD",
        {
          proposalId,
          accountName,
          accountLastThree: accountLastThree ?? "",
          reason: placed.reason,
        },
        { actorType: "client" },
      );
      // Signing already asked Make for the Xero contact. If no answer has
      // come, ask again now and do not make the client wait for it.
      if (clientRow && !clientRow.xero_contact_id) {
        const clientId = clientRow.id;
        const signerEmail = proposal.signer_email;
        after(() =>
          requestXeroContactOnly(clientId, { signerEmail }).catch((err) =>
            console.error("[xero] request after save failed:", err),
          ),
        );
      }
    }

    return { data: { paymentId: payment.id }, error: null };
  } catch (error) {
    return { data: null, error: (error as Error).message };
  }
}

const TRY_AGAIN =
  "We could not save those details just now. Please try again in a moment.";

/**
 * Show a member of staff the whole account, once, on purpose.
 *
 * Guarded by a real session rather than the service role alone, and every
 * look is written to the proposal's timeline with the email of whoever asked.
 * Accounting needs the numbers; nobody needs them by accident.
 */
export async function revealBankDetails(proposalId: string): Promise<{
  data: { accountName: string; bsb: string; accountNumber: string } | null;
  error: string | null;
}> {
  try {
    const session = await createClient();
    const {
      data: { user },
    } = await session.auth.getUser();
    if (!user) return { data: null, error: "Not signed in." };

    const supabase = await createAdminClient();
    const { data: payment, error } = await supabase
      .from("payments")
      .select(
        "bank_account_name, bank_bsb_encrypted, bank_account_number_encrypted, pinch_payer_id, pinch_source_id",
      )
      .eq("proposal_id", proposalId)
      .or("pinch_source_id.not.is.null,bank_bsb_encrypted.not.is.null")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!payment) {
      // Held for a new client whose Pinch customer has not arrived yet.
      const { data: held } = await supabase
        .from("payments")
        .select("id")
        .eq("proposal_id", proposalId)
        .eq("pinch_attach_status", "pending")
        .limit(1)
        .maybeSingle();
      return {
        data: null,
        error: held
          ? "These details are still on their way to Pinch. Try again in a few minutes."
          : "No bank details on file.",
      };
    }

    let accountName = payment.bank_account_name ?? "";
    let bsb: string;
    let accountNumber: string;

    if (payment.pinch_payer_id && payment.pinch_source_id) {
      /**
       * The account lives at Pinch now, so this fetches it rather than
       * decrypting anything. There is no endpoint for a single source, so
       * the payer comes back whole and the one we stored is picked out.
       */
      const payer = await getPayer(payment.pinch_payer_id);
      const source = (payer.sources ?? []).find(
        (sc) => sc.id === payment.pinch_source_id,
      );
      if (!source || source.sourceType !== "bank-account") {
        return {
          data: null,
          error: "Pinch no longer holds a bank account for this client.",
        };
      }
      accountName = source.bankAccountName ?? accountName;
      bsb = source.bankAccountBsb ?? "";
      accountNumber = source.bankAccountNumber ?? "";
      // Pinch does not always hand a saved account back in full. Showing a
      // row of blanks would read as "there is no account", which is wrong.
      if (!bsb.trim() || !accountNumber.trim()) {
        return {
          data: null,
          error:
            "Pinch holds this account but did not return the numbers. Open the customer in Pinch to see them.",
        };
      }
    } else if (
      payment.bank_bsb_encrypted &&
      payment.bank_account_number_encrypted
    ) {
      // Taken before the account went to Pinch, and still readable here.
      bsb = decryptField(payment.bank_bsb_encrypted);
      accountNumber = decryptField(payment.bank_account_number_encrypted);
    } else {
      return { data: null, error: "No bank details on file." };
    }

    await logAuditEvent(proposalId, "BANK_DETAILS_VIEWED", {
      proposalId,
      viewedBy: user.email ?? user.id,
      heldBy: payment.pinch_source_id ? "pinch" : "portal",
    });

    return {
      data: {
        accountName,
        bsb: formatBsb(bsb),
        accountNumber,
      },
      error: null,
    };
  } catch (error) {
    return { data: null, error: (error as Error).message };
  }
}
