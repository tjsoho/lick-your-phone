/**
 * THE AGREEMENT ADDRESS MAKE IS SENT, CHECKED WITHOUT TOUCHING ANYTHING REAL.
 *
 * Run with:  npx tsx scripts/test-agreement-fallback.ts
 *
 * A proposal marked signed by hand has no contract file. The onboarding
 * automation used to be sent an empty address for it and stopped at its
 * first step. These prove the address is never empty, and that the page
 * handed back in place of a contract is a real PDF.
 */
import assert from "node:assert/strict";
import {
  agreementUrlForMake,
  buildMakeOnboardingPayload,
} from "@/lib/make-webhook";
import { generateIntakePdf, generateNoAgreementPdf } from "@/lib/pdf";

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  ok    ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL  ${name}\n        ${(err as Error).message}`);
  }
}

const APP = "https://portal.example";
const TOKEN = "tok_zz_test_ignore";
const FILE = "https://files.example/contracts/contract-1.pdf";
const FALLBACK = `${APP}/api/contract/by-token/${TOKEN}?allow_empty=1`;

const base = {
  proposalId: "p1",
  businessName: "ZZ TEST IGNORE Venue",
  clientName: "ZZ Test Ignore",
  clientEmail: "zz-test@example.com",
  venueAddress: "1 Test Street",
  responsesUrl: `${APP}/api/intake/${TOKEN}`,
  intakeUrl: `${APP}/portal/${TOKEN}`,
  assets: [],
  isEdit: false,
};

async function main() {
  console.log("\nThe agreement address sent to Make\n");

  await test("a contract on file is sent as it is", () => {
    assert.equal(agreementUrlForMake(APP, TOKEN, FILE), FILE);
  });

  await test("no contract on file sends the portal's own address", () => {
    assert.equal(agreementUrlForMake(APP, TOKEN, null), FALLBACK);
  });

  await test("a missing value is treated the same as none", () => {
    assert.equal(agreementUrlForMake(APP, TOKEN, undefined), FALLBACK);
  });

  await test("an empty or blank value is treated the same as none", () => {
    assert.equal(agreementUrlForMake(APP, TOKEN, ""), FALLBACK);
    assert.equal(agreementUrlForMake(APP, TOKEN, "   "), FALLBACK);
  });

  await test("a trailing slash on the site address does not double up", () => {
    assert.equal(agreementUrlForMake(`${APP}/`, TOKEN, null), FALLBACK);
  });

  await test("the payload carries the fallback, never an empty address", () => {
    const payload = buildMakeOnboardingPayload({
      ...base,
      agreementUrl: agreementUrlForMake(APP, TOKEN, null),
    });
    assert.equal(payload.agreement_url, FALLBACK);
    assert.notEqual(payload.agreement_url, "");
  });

  await test("the payload carries the real file when there is one", () => {
    const payload = buildMakeOnboardingPayload({
      ...base,
      agreementUrl: agreementUrlForMake(APP, TOKEN, FILE),
    });
    assert.equal(payload.agreement_url, FILE);
  });

  console.log("\nThe page handed back in place of a contract\n");

  await test("it is a real PDF", async () => {
    const pdf = await generateNoAgreementPdf({
      venueName: "ZZ TEST IGNORE Venue",
      clientName: "ZZ Test Ignore",
      generatedAt: "2026-12-12T00:00:00.000Z",
    });
    assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
    assert.ok(pdf.length > 1000, `only ${pdf.length} bytes`);
  });

  await test("it still renders with no names on the record", async () => {
    const pdf = await generateNoAgreementPdf({
      generatedAt: "2026-12-12T00:00:00.000Z",
    });
    assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  });

  // An embedded picture shows up in the file as an image object. Counting
  // them is how the contract's own logos were checked, so the same here.
  const imageCount = (pdf: Buffer) =>
    (pdf.toString("latin1").match(/\/Subtype\s*\/Image/g) ?? []).length;

  await test("the page carries the LickYourPhone logo", async () => {
    const pdf = await generateNoAgreementPdf({
      venueName: "ZZ TEST IGNORE Venue",
      clientName: "ZZ Test Ignore",
      generatedAt: "2026-12-12T00:00:00.000Z",
    });
    assert.ok(imageCount(pdf) >= 1, "no image in the document");
  });

  await test("a client logo is drawn beside ours when there is one", async () => {
    // A 2x2 red PNG, so the test does not lean on anybody's stored file.
    const dot =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGPYpKYGRAwQCgAeBgP5zL6ZfwAAAABJRU5ErkJggg==";
    const withLogo = await generateNoAgreementPdf({
      venueName: "ZZ TEST IGNORE Venue",
      generatedAt: "2026-12-12T00:00:00.000Z",
      clientLogoUrl: dot,
    });
    const without = await generateNoAgreementPdf({
      venueName: "ZZ TEST IGNORE Venue",
      generatedAt: "2026-12-12T00:00:00.000Z",
    });
    assert.ok(
      imageCount(withLogo) > imageCount(without),
      `with ${imageCount(withLogo)}, without ${imageCount(without)}`,
    );
  });

  await test("a client logo that cannot be read does not break the page", async () => {
    const pdf = await generateNoAgreementPdf({
      venueName: "ZZ TEST IGNORE Venue",
      generatedAt: "2026-12-12T00:00:00.000Z",
      clientLogoUrl: "https://files.example/not-a-real-logo.png",
    });
    assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
    assert.ok(imageCount(pdf) >= 1, "our own logo went missing too");
  });

  // The client's onboarding answers go out beside the agreement, so they
  // carry the same marks.
  const answers = {
    venueName: "ZZ TEST IGNORE Venue",
    clientName: "ZZ Test Ignore",
    generatedAt: "2026-12-12T00:00:00.000Z",
    pages: [
      {
        title: "About Your Restaurant",
        sections: [
          {
            heading: null,
            questions: [
              {
                label: "Restaurant Name",
                answer: { kind: "text" as const, text: "ZZ TEST IGNORE Venue" },
              },
            ],
          },
        ],
      },
    ],
  };
  const DOT =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGPYpKYGRAwQCgAeBgP5zL6ZfwAAAABJRU5ErkJggg==";

  await test("the onboarding answers carry the LickYourPhone logo", async () => {
    const pdf = await generateIntakePdf(answers);
    assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
    assert.ok(imageCount(pdf) >= 1, "no image in the document");
  });

  await test("the onboarding answers carry the client's logo too", async () => {
    const withLogo = await generateIntakePdf({ ...answers, clientLogoUrl: DOT });
    const without = await generateIntakePdf(answers);
    assert.ok(
      imageCount(withLogo) > imageCount(without),
      `with ${imageCount(withLogo)}, without ${imageCount(without)}`,
    );
  });

  await test("an unreadable client logo does not break the answers", async () => {
    const pdf = await generateIntakePdf({
      ...answers,
      clientLogoUrl: "https://files.example/not-a-real-logo.png",
    });
    assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
    assert.ok(imageCount(pdf) >= 1, "our own logo went missing too");
  });

  await test("the answers still render with no answers and no names", async () => {
    const pdf = await generateIntakePdf({
      pages: [],
      generatedAt: "2026-12-12T00:00:00.000Z",
    });
    assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  });

  console.log(`\n${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main();
