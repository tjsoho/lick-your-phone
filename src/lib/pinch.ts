/**
 * Pinch Payments API client (server-side only)
 *
 * Handles authentication, payer creation, source vaulting,
 * and payment scheduling via the Pinch REST API.
 *
 * Docs: https://docs.getpinch.com.au
 */

import axios from "axios";

const PINCH_API_URL =
  process.env.PINCH_API_URL || "https://api.getpinch.com.au/test";
const PINCH_AUTH_URL =
  process.env.PINCH_AUTH_URL || "https://auth.getpinch.com.au";
const PINCH_MERCHANT_ID = process.env.PINCH_MERCHANT_ID || "";
const PINCH_SECRET_KEY = process.env.PINCH_SECRET_KEY || "";

const PINCH_VERSION = "2020.1";

/**
 * WHICH PINCH THIS SERVER IS TALKING TO.
 *
 * The development copy talks to Pinch's test side and production to the live
 * side, and both write to the one database. So anything that stores a Pinch
 * id stores this beside it, and an id from one side is never sent to the
 * other.
 */
export type PinchMode = "live" | "test";

export function pinchMode(): PinchMode {
  return /\/live\/?$/.test(PINCH_API_URL) ? "live" : "test";
}

/* ------------------------------------------------------------------ */
/*  Auth – OAuth2 client-credentials flow                             */
/* ------------------------------------------------------------------ */

let cachedToken: { accessToken: string; expiresAt: number } | null = null;

export async function getPinchToken(): Promise<string> {
  if (!PINCH_MERCHANT_ID || !PINCH_SECRET_KEY) {
    throw new Error(
      "Pinch credentials not configured. Set PINCH_MERCHANT_ID and PINCH_SECRET_KEY.",
    );
  }

  // Reuse token if still valid (with 60s buffer)
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) {
    console.log(
      `Using cached Pinch token (expires in ${Math.round(
        (cachedToken.expiresAt - Date.now()) / 1000,
      )}s)`,
    );
    return cachedToken.accessToken;
  }

  console.log(
    "Fetching new Pinch token from auth endpoint...",
    `${PINCH_AUTH_URL}/connect/token`,
  );

  const base64Credentials = Buffer.from(
    `${PINCH_MERCHANT_ID}:${PINCH_SECRET_KEY}`,
  ).toString("base64");

  const res = await fetch(`${PINCH_AUTH_URL}/connect/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${base64Credentials}`,
    },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      /**
       * The live credentials refuse a token without this and answer
       * `invalid_request`, with nothing to say which field is missing. The
       * sandbox credentials do not care either way, which is why it was
       * never noticed. The agency's own working Make scenario sends it.
       */
      scope: "api1",
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Pinch auth failed (${res.status}): ${body}`);
  }

  const json = await res.json();
  cachedToken = {
    accessToken: json.access_token as string,
    expiresAt: Date.now() + (json.expires_in as number) * 1000,
  };

  return cachedToken.accessToken;
}

/* ------------------------------------------------------------------ */
/*  Helpers                                                           */
/* ------------------------------------------------------------------ */

async function pinchFetch<T>(
  path: string,
  options: { method: string; body?: unknown; baseUrl?: string },
): Promise<T> {
  const token = await getPinchToken();
  const baseUrl = options.baseUrl ?? PINCH_API_URL;

  // The path only, never the body. The body of a bank account request is the
  // BSB and the account number, and a log is the last place those belong.
  // The query string is left off as well: a customer search carries a name
  // or an email address in it.
  const logPath = path.split("?")[0];
  console.log(`Pinch ${options.method} ${baseUrl}${logPath}`);

  try {
    const res = await axios.request<T>({
      url: `${baseUrl}${path}`,
      method: options.method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "pinch-version": PINCH_VERSION,
      },
      data: options.body,
    });

    return res.data;
  } catch (error: unknown) {
    const status = axios.isAxiosError(error)
      ? (error.response?.status ?? null)
      : null;
    const detail = axios.isAxiosError(error)
      ? pinchErrorText(error.response?.data)
      : "";
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error(
      `Pinch ${options.method} ${logPath} failed:`,
      message,
      detail,
    );
    throw new PinchApiError(
      `Pinch ${options.method} ${logPath} failed: ${message}`,
      status,
      detail,
    );
  }
}

/**
 * A FAILED CALL TO PINCH, WITH THE STATUS IT CAME BACK WITH.
 *
 * The background job that attaches a held account has to tell two failures
 * apart. A 400 means Pinch read the request and refused it, so trying again
 * with the same one-off code will never work. Anything else, a timeout or a
 * 500, says nothing about the code and is worth another go a minute later.
 */
export class PinchApiError extends Error {
  constructor(
    message: string,
    /** The HTTP status, or null when no answer came back at all. */
    public readonly status: number | null,
    /** Pinch's own wording, with anything that looks like a secret removed. */
    public readonly detail: string,
  ) {
    super(message);
    this.name = "PinchApiError";
  }
}

/**
 * Pinch's error body, cut down to its sentences.
 *
 * One of them quotes the one-off code back ("Token tkn_... has already been
 * consumed"), so codes are masked, and any long run of digits goes the same
 * way in case a message ever quotes an account.
 */
function pinchErrorText(data: unknown): string {
  const lines: string[] = [];
  const entries = Array.isArray(data) ? data : data ? [data] : [];
  for (const entry of entries) {
    if (typeof entry === "string") lines.push(entry);
    else if (entry && typeof entry === "object") {
      const text = (entry as Record<string, unknown>).errorMessage;
      if (typeof text === "string") lines.push(text);
    }
  }
  return lines
    .join(" ")
    .replace(/tkn_[A-Za-z0-9]+/g, "tkn_***")
    .replace(/\d{5,}/g, "***")
    .slice(0, 300);
}

/* ------------------------------------------------------------------ */
/*  Payers                                                            */
/* ------------------------------------------------------------------ */

export interface PinchPayer {
  id: string;
  firstName: string;
  lastName: string;
  emailAddress: string;
}

export async function createPayer(data: {
  firstName: string;
  lastName: string;
  emailAddress: string;
  companyName?: string;
}): Promise<PinchPayer> {
  return pinchFetch<PinchPayer>("/payers", {
    method: "POST",
    body: data,
  });
}

/* ------------------------------------------------------------------ */
/*  Sources (vault a tokenised card)                                  */
/* ------------------------------------------------------------------ */

export interface PinchSource {
  id: string;
  sourceType: string;
}

export async function vaultSource(
  payerId: string,
  token: string,
): Promise<PinchSource> {
  return pinchFetch<PinchSource>(`/payers/${payerId}/sources`, {
    method: "POST",
    body: {
      sourceType: "credit-card",
      token: token,
    },
  });
}

/**
 * THE CLIENT'S BANK ACCOUNT, HELD BY PINCH RATHER THAN BY US.
 *
 * The portal used to encrypt the BSB and the account number into our own
 * database, because the card path tokenised in the browser and there was
 * nothing equivalent for an account. There is: Pinch takes a bank account on
 * the same endpoint a card goes to, with `sourceType: "bank-account"`, and
 * holds it. We then hold nothing worth stealing.
 *
 * Two things to know, both confirmed against Pinch's own test environment
 * rather than read off a page:
 *
 * - Pinch raises a Direct Debit Request agreement itself, and marks it active
 *   the same second. So handing it an account is not a silent act, and the
 *   wording the client agrees to has to match that.
 * - The source comes back with `supportsRealtime: false`. An account can be
 *   debited on a schedule and never charged on the spot, which suits an
 *   agency that does not take payment in the portal at all.
 */
export async function vaultBankAccount(
  payerId: string,
  account: { accountName: string; bsb: string; accountNumber: string },
): Promise<PinchSource> {
  return pinchFetch<PinchSource>(`/payers/${payerId}/sources`, {
    method: "POST",
    body: {
      sourceType: "bank-account",
      bankAccountName: account.accountName,
      bankAccountBsb: account.bsb,
      bankAccountNumber: account.accountNumber,
    },
  });
}

export interface PinchPayerWithSources extends PinchPayer {
  sources: Array<{
    id: string;
    sourceType: string;
    bankAccountName: string | null;
    bankAccountBsb: string | null;
    bankAccountNumber: string | null;
  }>;
}

/**
 * Read a payer back, sources and all.
 *
 * Pinch returns the whole account number, which is what lets accounting see
 * what they are debiting without us keeping a copy. There is no endpoint for
 * a single source, so the payer is fetched and the one we want picked out.
 */
export async function getPayer(payerId: string): Promise<PinchPayerWithSources> {
  return pinchFetch<PinchPayerWithSources>(`/payers/${payerId}`, {
    method: "GET",
  });
}

/* ------------------------------------------------------------------ */
/*  The browser's key                                                 */
/* ------------------------------------------------------------------ */

let cachedPublishableKey: { key: string; mode: PinchMode } | null = null;

/**
 * THE KEY THE CLIENT'S BROWSER TOKENISES WITH.
 *
 * Read from Pinch rather than from an environment variable. The variable in
 * production held another developer's test key for months and nothing said
 * so, because a publishable key that belongs to the wrong account still makes
 * tokens. They are simply no use to us. Asking Pinch with our own credentials
 * cannot return somebody else's key, and it follows the mode by itself.
 *
 * A publishable key is meant to be public. It can make a token and nothing
 * else.
 */
export async function getPublishableKey(): Promise<string> {
  const mode = pinchMode();
  if (cachedPublishableKey && cachedPublishableKey.mode === mode) {
    return cachedPublishableKey.key;
  }
  // Pinch only answers this on the live address ("Cannot access this endpoint
  // using test keys"), and the one answer carries both keys. So it is always
  // read from there, and the key for the side this server talks to is the
  // one picked out. A read of the account's own record, nothing more.
  const merchant = await pinchFetch<{
    livePublishableKey?: string | null;
    testPublishableKey?: string | null;
  }>("/merchants", {
    method: "GET",
    baseUrl: PINCH_API_URL.replace(/\/test\/?$/, "/live"),
  });
  const key =
    mode === "live" ? merchant.livePublishableKey : merchant.testPublishableKey;
  if (!key || !key.startsWith(mode === "live" ? "pk_live_" : "pk_test_")) {
    throw new Error(`Pinch returned no ${mode} publishable key.`);
  }
  cachedPublishableKey = { key, mode };
  return key;
}

/* ------------------------------------------------------------------ */
/*  A bank account, by token                                          */
/* ------------------------------------------------------------------ */

/** What Pinch's capture script hands back for a tokenised account. */
export function isPinchToken(value: unknown): value is string {
  return typeof value === "string" && /^tkn_[A-Za-z0-9]{8,64}$/.test(value);
}

/**
 * SAVE A BANK ACCOUNT TO A CUSTOMER WITHOUT EVER SEEING IT.
 *
 * The client's browser hands the BSB and the account number to Pinch and gets
 * a short-lived token back. That token is all this server is given, and this
 * call swaps it for a saved account on the customer. Pinch raises the direct
 * debit agreement itself and emails the client their copy.
 */
export async function vaultBankToken(
  payerId: string,
  token: string,
): Promise<PinchSource> {
  if (!isPinchToken(token)) {
    throw new Error("That is not a Pinch token.");
  }
  return pinchFetch<PinchSource>(`/payers/${payerId}/sources`, {
    method: "POST",
    body: { sourceType: "bank-account", token },
  });
}

/* ------------------------------------------------------------------ */
/*  Finding the customer that is already there                        */
/* ------------------------------------------------------------------ */

/**
 * THE XERO CONTACT A PINCH CUSTOMER BELONGS TO.
 *
 * Pinch keeps it in the customer's metadata, as a string of JSON, in an
 * entry it writes itself once the customer and the Xero contact are tied
 * together. The same metadata can hold anything else a merchant chose to put
 * there, in any shape, so every step of this is defensive: no id is a normal
 * answer, never an error.
 */
export function xeroContactIdOf(payer: { metadata?: unknown }): string | null {
  let parsed: unknown = payer.metadata;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return null;
    }
  }
  const entries = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if (record.MetaType !== "AccountingPayerV1") continue;
    const direct = record.AccountingContactId;
    if (typeof direct === "string" && direct.trim()) return direct.trim();
    const match = record.MatchPayer;
    if (match && typeof match === "object") {
      const nested = (match as Record<string, unknown>).AccountingContactId;
      if (typeof nested === "string" && nested.trim()) return nested.trim();
    }
  }
  return null;
}

export interface PinchCustomerSummary {
  id: string;
  name: string;
  companyName: string | null;
  emailAddress: string | null;
  xeroContactId: string | null;
}

interface PinchPayerListItem {
  id: string;
  firstName: string | null;
  lastName: string | null;
  emailAddress: string | null;
  companyName: string | null;
  metadata?: unknown;
}

function summarise(payer: PinchPayerListItem): PinchCustomerSummary {
  const name = [payer.firstName, payer.lastName]
    .filter((part) => part && part !== "-")
    .join(" ")
    .trim();
  return {
    id: payer.id,
    name: name || payer.companyName || payer.id,
    companyName: payer.companyName || null,
    emailAddress: payer.emailAddress || null,
    xeroContactId: xeroContactIdOf(payer),
  };
}

/** Pinch's own search over name and email. Never returns a bank account. */
export async function searchPayers(
  filter: string,
): Promise<PinchCustomerSummary[]> {
  const res = await pinchFetch<{ data?: PinchPayerListItem[] }>(
    `/payers?filter=${encodeURIComponent(filter)}&pageSize=25`,
    { method: "GET" },
  );
  return (res.data ?? []).map(summarise);
}

/** One customer, cut down to what a link needs. No payment methods. */
export async function getPayerSummary(
  payerId: string,
): Promise<PinchCustomerSummary> {
  const payer = await pinchFetch<PinchPayerListItem>(`/payers/${payerId}`, {
    method: "GET",
  });
  return summarise(payer);
}

/**
 * THE PINCH CUSTOMER THAT CAME FROM A GIVEN XERO CONTACT.
 *
 * A new client is made in Xero first, and Pinch pulls the contact in by
 * itself a minute or two later. That customer is the one the bank account
 * belongs on: adding an account to it leaves one record on Pinch's screen,
 * where making a customer through the API leaves two.
 *
 * Pinch has no lookup by Xero contact id, so this searches by what we know
 * (an email address, a name) and keeps only the customer whose Xero contact
 * id is exactly ours. The search finds candidates. The id decides.
 *
 * Null means Pinch has not picked the contact up yet, which is the normal
 * answer for the first minute or two. Two different customers carrying the
 * same Xero contact id is not something to choose between, so that throws.
 */
export async function findPayerByXeroContactId(
  xeroContactId: string,
  hints: Array<string | null | undefined>,
): Promise<PinchCustomerSummary | null> {
  const wanted = xeroContactId.trim().toLowerCase();
  if (!wanted) return null;
  const searches = Array.from(
    new Set(
      hints
        .map((hint) => (hint ?? "").trim())
        .filter((hint) => hint.length >= 3),
    ),
  );
  const matches = new Map<string, PinchCustomerSummary>();
  for (const search of searches) {
    for (const customer of await searchPayers(search)) {
      if ((customer.xeroContactId ?? "").toLowerCase() === wanted) {
        matches.set(customer.id, customer);
      }
    }
    // The first search that finds it is enough. A second one can only find
    // the same customer again.
    if (matches.size > 0) break;
  }
  if (matches.size > 1) {
    throw new Error(
      `${matches.size} Pinch customers carry the same Xero contact id.`,
    );
  }
  return matches.values().next().value ?? null;
}

/* ------------------------------------------------------------------ */
/*  Payments                                                          */
/* ------------------------------------------------------------------ */

export interface PinchPayment {
  id: string;
  status: string;
}

export async function schedulePayment(
  payerId: string,
  sourceId: string,
  amountCents: number,
  date: string, // YYYY-MM-DD
  idempotencyKey: string,
  description: string = "LickYourPhone campaign",
): Promise<PinchPayment> {
  return pinchFetch<PinchPayment>("/payments", {
    method: "POST",
    body: {
      payerId,
      sourceId,
      amount: amountCents, // Pinch uses cents for scheduled payments
      transactionDate: date,
      description,
      idempotencyKey,
    },
  });
}

export async function chargeRealtime(
  payerId: string,
  sourceId: string,
  amountCents: number,
  idempotencyKey: string,
): Promise<PinchPayment> {
  return pinchFetch<PinchPayment>("/payments/realtime", {
    method: "POST",
    body: {
      payerId,
      sourceId,
      amount: amountCents, // Pinch uses cents for realtime payments
      description: "LickYourPhone campaign – one-off",
      idempotencyKey,
    },
  });
}
