/**
 * Cards are switched off. This proves the server refuses one sent to it
 * directly, before anything is looked up or handed to Pinch.
 *
 *   npx tsx scripts/test-card-refused.ts
 */
process.env.PINCH_API_URL = "https://pinch.invalid/test";
import axios from "axios";
let calls = 0;
(axios as unknown as { request: unknown }).request = async () => { calls++; return { data: {} }; };
globalThis.fetch = (async () => { calls++; return new Response("{}", { status: 500 }); }) as typeof fetch;
async function main() {
  const { capturePaymentDetails } = await import("../src/server-actions/payment");
  const r = await capturePaymentDetails("119921b3-edfd-4ecc-ba91-935e48254114", "tkn_abcdefgh12345678", { brand: "visa", lastFour: "4242", expiry: "12/30" } as never, { schedulePayments: true });
  const ok = r.data === null && /not accepted/.test(r.error ?? "") && calls === 0;
  process.stdout.write(`${ok ? "PASS" : "FAIL"}  a card sent straight to the server is refused, nothing looked up, nothing sent (${calls} outside calls)\n`);
  process.exit(ok ? 0 : 1);
}
main();
