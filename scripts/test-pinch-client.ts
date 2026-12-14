/**
 * The Pinch client, with the network swapped out.
 *
 * Checks the parts the bank details step leans on: which Pinch the server
 * talks to, which key the browser is given, what is sent when a token is
 * saved, how a customer's Xero contact is read, and what reaches the logs.
 * No request leaves the machine.
 *
 *   npx tsx scripts/test-pinch-client.ts            (test side)
 *   npx tsx scripts/test-pinch-client.ts live       (live side)
 *   npx tsx scripts/test-pinch-client.ts live wrongkey
 */
process.env.PINCH_MERCHANT_ID = "mch_test";
process.env.PINCH_SECRET_KEY = "not-a-real-key";
process.env.PINCH_API_URL = process.argv[2] === "live"
  ? "https://pinch.invalid/live"
  : "https://pinch.invalid/test";

import axios from "axios";

const written: string[] = [];
for (const level of ["log", "info", "warn", "error", "debug"] as const) {
  console[level] = (...args: unknown[]) => {
    written.push(
      args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "),
    );
  };
}

globalThis.fetch = (async () =>
  new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  })) as typeof fetch;

type Sent = { url: string; method: string; data?: unknown };
const sent: Sent[] = [];
let merchant: Record<string, unknown> = {
  livePublishableKey: "pk_live_AAAA",
  testPublishableKey: "pk_test_BBBB",
  bankAccountNumber: "000111222",
};
const XERO = "c5903f40-6ae8-427d-aa12-afed2ffc80d7";

(axios as unknown as { request: unknown }).request = async (config: Sent) => {
  sent.push({ url: config.url, method: config.method, data: config.data });
  if (config.url.endsWith("/merchants")) return { data: merchant };
  if (config.url.includes("/payers?filter=")) {
    return {
      data: {
        data: [
          {
            id: "pyr_linked0001",
            firstName: "Sam",
            lastName: "-",
            emailAddress: "sam@example.com",
            companyName: "Sam's Diner",
            metadata: JSON.stringify([
              { MetaType: "AccountingPayerV1", AccountingContactId: XERO },
            ]),
            sources: [{ bankAccountNumber: "999888777" }],
          },
          {
            id: "pyr_plain00001",
            firstName: null,
            lastName: null,
            emailAddress: null,
            companyName: "No Xero Pty Ltd",
            metadata: null,
          },
        ],
      },
    };
  }
  if (config.url.includes("/sources")) {
    return { data: { id: "src_new", sourceType: "bank-account" } };
  }
  return { data: {} };
};

async function main() {
  const out = process.stdout.write.bind(process.stdout);
  const wantLive = process.argv[2] === "live";
  const pinch = await import("../src/lib/pinch");
  const checks: Array<[string, boolean]> = [];
  const check = (label: string, ok: boolean) => checks.push([label, ok]);

  check(
    `the server knows it is on the ${wantLive ? "live" : "test"} side`,
    pinch.pinchMode() === (wantLive ? "live" : "test"),
  );

  // A key that belongs to the other side must never be handed to a browser.
  // Run on its own, because a good key is remembered once it has been read.
  if (process.argv[3] === "wrongkey") {
    merchant = wantLive
      ? { livePublishableKey: "pk_test_WRONG", testPublishableKey: "pk_test_BBBB" }
      : { livePublishableKey: "pk_live_AAAA", testPublishableKey: "pk_live_WRONG" };
    let threw = false;
    await pinch.getPublishableKey().catch(() => (threw = true));
    out(`${threw ? "PASS" : "FAIL"}  a key from the wrong side is refused (${wantLive ? "live" : "test"})\n`);
    process.exit(threw ? 0 : 1);
  }

  const key = await pinch.getPublishableKey();
  check(
    "the browser is given the key for the same side",
    key === (wantLive ? "pk_live_AAAA" : "pk_test_BBBB"),
  );
  check(
    "the key is always read from the live address, the only one that answers",
    sent.filter((r) => r.url.endsWith("/merchants")).every((r) => r.url === "https://pinch.invalid/live/merchants"),
  );
  await pinch.getPublishableKey();
  check(
    "the key is asked for once and then remembered",
    sent.filter((r) => r.url.endsWith("/merchants")).length === 1,
  );

  check("a real token is accepted", pinch.isPinchToken("tkn_No6EZix7SYHdK9gpPlTO13aHqz8M11vR"));
  check("an account number is not a token", !pinch.isPinchToken("12341234"));
  check("an empty value is not a token", !pinch.isPinchToken(""));
  check("an object is not a token", !pinch.isPinchToken({ token: "tkn_abcdefgh" }));
  check("a token with a path in it is refused", !pinch.isPinchToken("tkn_abcd/../../payers"));

  await pinch.vaultBankToken("pyr_linked0001", "tkn_No6EZix7SYHdK9gpPlTO13aHqz8M11vR");
  const save = sent.find((r) => r.url.includes("/sources"));
  check(
    "saving goes to the customer it was asked to",
    Boolean(save && save.url.endsWith("/payers/pyr_linked0001/sources") && save.method === "POST"),
  );
  check(
    "saving sends the token and the type, nothing else",
    JSON.stringify(save?.data) ===
      JSON.stringify({ sourceType: "bank-account", token: "tkn_No6EZix7SYHdK9gpPlTO13aHqz8M11vR" }),
  );
  let refused = false;
  await pinch.vaultBankToken("pyr_linked0001", "12341234").catch(() => (refused = true));
  check("a raw account number is refused before anything is sent", refused && sent.filter((r) => r.url.includes("/sources")).length === 1);

  const found = await pinch.searchPayers("sam@example.com");
  check("search finds both customers", found.length === 2);
  check("the Xero contact is read off the linked one", found[0].xeroContactId === XERO);
  check("a dash for a surname is dropped from the name", found[0].name === "Sam");
  check("no Xero contact is a normal answer", found[1].xeroContactId === null);
  check("a customer with no name falls back to the company", found[1].name === "No Xero Pty Ltd");
  check("search results carry no payment methods", !JSON.stringify(found).includes("999888777"));

  const x = pinch.xeroContactIdOf;
  check("metadata as an object, not a string", x({ metadata: [{ MetaType: "AccountingPayerV1", AccountingContactId: XERO }] }) === XERO);
  check("metadata as a single object", x({ metadata: JSON.stringify({ MetaType: "AccountingPayerV1", AccountingContactId: XERO }) }) === XERO);
  check("the id nested under MatchPayer", x({ metadata: JSON.stringify([{ MetaType: "AccountingPayerV1", MatchPayer: { AccountingContactId: XERO } }]) }) === XERO);
  check("somebody else's metadata is ignored", x({ metadata: JSON.stringify([{ customerId: "CUST-1", AccountingContactId: "not-ours" }]) }) === null);
  check("broken metadata is not an error", x({ metadata: "{not json" }) === null);
  check("a number for metadata is not an error", x({ metadata: 42 }) === null);
  check("an empty id counts as none", x({ metadata: JSON.stringify([{ MetaType: "AccountingPayerV1", AccountingContactId: "  " }]) }) === null);

  const all = written.join("\n");
  check("something was logged, so the next checks are real", written.length > 0);
  check("the token is not in the logs", !all.includes("tkn_No6EZix7SYHdK9gpPlTO13aHqz8M11vR"));
  check("the search text is not in the logs", !all.includes("sam@example.com") && !all.includes("sam%40example.com"));
  check("the merchant's own bank account is not in the logs", !all.includes("000111222"));

  let failed = 0;
  for (const [label, ok] of checks) {
    if (!ok) failed++;
    out(`${ok ? "PASS" : "FAIL"}  ${label}\n`);
  }
  out(`\n${checks.length - failed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main();
