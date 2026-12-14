/**
 * Bank details must never reach a log.
 *
 * Runs the real Pinch client with the network swapped out, sends a bank
 * account through it, and reads back everything that was written to the
 * console. No request leaves the machine.
 *
 *   npx tsx scripts/test-pinch-logging.ts
 */
process.env.PINCH_MERCHANT_ID = "mch_test";
process.env.PINCH_SECRET_KEY = "not-a-real-key";
process.env.PINCH_API_URL = "https://pinch.invalid/test";

import axios from "axios";

const BSB = "012003";
const ACCOUNT = "456789123";
const NAME = "Logging Check Pty Ltd";

const written: string[] = [];
for (const level of ["log", "info", "warn", "error", "debug"] as const) {
  console[level] = (...args: unknown[]) => {
    written.push(
      args
        .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
        .join(" "),
    );
  };
}

globalThis.fetch = (async () =>
  new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  })) as typeof fetch;

let failNext = false;
const sent: unknown[] = [];
(axios as unknown as { request: unknown }).request = async (config: {
  data?: unknown;
}) => {
  sent.push(config.data);
  if (failNext) throw new Error("Request failed with status code 422");
  return { data: { id: "src_check", sourceType: "bank-account" } };
};

async function main() {
  const out = process.stdout.write.bind(process.stdout);
  const { createPayer, vaultBankAccount } = await import("../src/lib/pinch");

  await createPayer({
    firstName: "Logging",
    lastName: "Check",
    emailAddress: "logging-check@example.com",
    companyName: NAME,
  });
  await vaultBankAccount("pyr_check", {
    accountName: NAME,
    bsb: BSB,
    accountNumber: ACCOUNT,
  });
  failNext = true;
  await vaultBankAccount("pyr_check", {
    accountName: NAME,
    bsb: BSB,
    accountNumber: ACCOUNT,
  }).catch(() => undefined);

  const all = written.join("\n");
  const checks: Array<[string, boolean]> = [
    ["the bank account was still sent to Pinch", JSON.stringify(sent).includes(ACCOUNT)],
    ["something was logged, so the check is real", written.length > 0],
    ["no account number in the logs", !all.includes(ACCOUNT)],
    ["no BSB in the logs", !all.includes(BSB)],
    ["no account name in the logs", !all.includes(NAME)],
    ["no email address in the logs", !all.includes("logging-check@example.com")],
    ["the failed request was logged without the body", all.includes("failed") && !all.includes(ACCOUNT)],
  ];
  let failed = 0;
  for (const [label, ok] of checks) {
    if (!ok) failed++;
    out(`${ok ? "PASS" : "FAIL"}  ${label}\n`);
  }
  out(`\n${checks.length - failed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main();
