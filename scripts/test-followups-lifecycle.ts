/**
 * THE CHASE, START TO FINISH, AGAINST THE REAL DATABASE AND A PRETEND CLOCK.
 *
 * Run with:  npx tsx scripts/test-followups-lifecycle.ts
 *
 * `test-followups.ts` proves the rules as plain functions. This proves the
 * thing the agency is most afraid of getting wrong, with everything real
 * except the clock and the post box: a client who goes quiet is reminded,
 * and a client who comes back and finishes is never reminded again.
 *
 * It uses one test proposal, clearly marked, and keeps every pass to that
 * proposal alone, so no real client's chase can move. The two Make
 * addresses are pointed at a server inside this script, so nothing is
 * emailed and no task is raised. When it ends, the proposal and its chase
 * are put back exactly as they were found.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";

/** A draft under the client "Toby Carroll Ignore". Never a real one. */
const TEST_PROPOSAL_ID = "119921b3-edfd-4ecc-ba91-935e48254114";
const LIVE_URL = "https://lick-your-phone.vercel.app";

for (const line of fs.readFileSync(".env.local", "utf8").split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !(m[1] in process.env)) {
    process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}
// Links in the emails must be ones a client could open.
process.env.NEXT_PUBLIC_APP_URL = LIVE_URL;

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`  ok    ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL  ${name}\n        ${(err as Error).message.split("\n").join("\n        ")}`);
  }
}

/** A Sydney wall-clock time in February 2027, which is on daylight time. */
const syd = (date: string, time: string) => new Date(`${date}T${time}:00+11:00`);

interface Posted {
  path: string;
  body: Record<string, unknown> & {
    contact?: { email?: string; first_name?: string };
  };
}

async function main() {
  // The post box. Everything Make would have been sent lands here instead.
  const posted: Posted[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      posted.push({ path: req.url ?? "", body: JSON.parse(raw || "{}") });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  process.env.MAKE_FOLLOWUP_WEBHOOK_URL = `http://127.0.0.1:${port}/email`;
  process.env.MAKE_FOLLOWUP_ALERT_WEBHOOK_URL = `http://127.0.0.1:${port}/alert`;

  const { createAdminClient } = await import("@/utils/server");
  const { runFollowUps } = await import("@/lib/followup-run");
  const store = await import("@/lib/followup-store");
  const admin = await createAdminClient();
  const startedAt = new Date().toISOString();

  const { data: before, error: readErr } = await admin
    .from("proposals")
    .select(
      "id, token, status, sent_at, signed_at, first_viewed_at, last_viewed_at, client:clients!client_id ( name, email )",
    )
    .eq("id", TEST_PROPOSAL_ID)
    .single();
  if (readErr || !before) throw new Error("The test proposal could not be read.");
  const client = before.client as unknown as { name: string; email: string };
  if (!/ignore/i.test(client.name) || before.status !== "draft") {
    throw new Error(
      `Refusing to run: expected a draft under a client marked Ignore, found "${client.name}" (${before.status}).`,
    );
  }

  // The buttons on the proposal page record who pressed them, so the test
  // presses them as the test account rather than as nobody.
  const { data: tester } = await admin
    .from("users")
    .select("id")
    .eq("email", process.env.ADMIN_TEST_EMAIL ?? "")
    .single();
  if (!tester) throw new Error("The test account is not in the users table.");
  const staff = { id: tester.id as string, name: "Lifecycle test" };

  const emails = () => posted.filter((p) => p.path === "/email");
  const alerts = () => posted.filter((p) => p.path === "/alert");
  const row = () => store.loadFollowUpRow(admin, TEST_PROPOSAL_ID);
  const ledger = async () => {
    const { data } = await admin
      .from("proposal_followup_sends")
      .select("stage, step, webhook_status, to_email")
      .eq("proposal_id", TEST_PROPOSAL_ID)
      .order("sent_at", { ascending: true });
    return (data ?? []).map((r) => `${r.stage}:${r.step}:${r.webhook_status}`);
  };
  const setProposal = async (fields: Record<string, unknown>) => {
    const { error } = await admin.from("proposals").update(fields).eq("id", TEST_PROPOSAL_ID);
    if (error) throw new Error(error.message);
  };
  /** One pass, kept to the test proposal, at a time of our choosing. */
  const pass = (now: Date) => runFollowUps({ dry: false, now, only: [TEST_PROPOSAL_ID] });

  const wipeChase = async () => {
    await admin.from("proposal_followup_sends").delete().eq("proposal_id", TEST_PROPOSAL_ID);
    await admin.from("proposal_followups").delete().eq("proposal_id", TEST_PROPOSAL_ID);
    posted.length = 0;
  };
  const reset = async () => {
    await wipeChase();
    await setProposal({
      status: "draft",
      sent_at: null,
      signed_at: null,
      first_viewed_at: null,
      last_viewed_at: null,
    });
  };
  /** The link goes out on Monday 1 February 2027 at ten. */
  const sendLink = async () => {
    await setProposal({ status: "sent", sent_at: syd("2027-02-01", "10:00").toISOString() });
  };

  // Every step below expects reminders to be on. With the switch off the
  // rules would refuse to start a chase and the failures would mislead.
  if (!(await store.loadFollowUpSettings(admin)).enabled) {
    throw new Error("Refusing to run: reminders are switched off on the Email Templates page.");
  }

  try {
    await reset();

    console.log("\nA client who comes back and finishes");

    await test("a draft is left alone", async () => {
      const r = await pass(syd("2027-02-01", "09:30"));
      assert.equal(r.sent.length + r.enrolled.length, 0);
      assert.equal(await row(), null);
    });

    await test("sent before reminders were switched on: never started, never emailed", async () => {
      const settings = await store.loadFollowUpSettings(admin);
      const before = new Date(new Date(settings.appliesFrom).getTime() - 86_400_000);
      await setProposal({ status: "sent", sent_at: before.toISOString() });
      // The hook that fires when a link goes out, then a month of mornings.
      await store.syncFollowUp(TEST_PROPOSAL_ID);
      assert.equal(await row(), null);
      for (const day of ["2027-02-03", "2027-02-10", "2027-02-17", "2027-03-01"]) {
        const r = await pass(syd(day, "09:30"));
        assert.equal(r.enrolled.length + r.sent.length, 0, JSON.stringify(r));
      }
      assert.equal(await row(), null);
      assert.equal(emails().length + alerts().length, 0);
      await reset();
    });

    await sendLink();

    await test("the day after the link goes out: enrolled, nothing sent", async () => {
      const r = await pass(syd("2027-02-02", "09:30"));
      assert.equal(r.enrolled.length, 1);
      assert.equal(r.sent.length, 0);
      assert.equal(emails().length, 0);
      assert.equal((await row())?.stage, "unsigned");
    });

    await test("two business days on, before 9:30: still nothing", async () => {
      const r = await pass(syd("2027-02-03", "08:30"));
      assert.equal(r.sent.length, 0);
      assert.equal(emails().length, 0);
    });

    await test("two business days on at 9:30: Email 1, asking for the agreement", async () => {
      const r = await pass(syd("2027-02-03", "09:30"));
      assert.equal(r.sent.length, 1, JSON.stringify(r));
      assert.equal(emails().length, 1);
      const body = emails()[0].body;
      assert.equal(body.contact?.email, client.email);
      assert.equal(body.step, 1);
      assert.equal(body.stage, "unsigned");
      assert.equal(body.template_key, "followup_1");
      assert.equal(body.reply_to, "info@lickyourphone.com");
      assert.equal(body.from_email, "info@lickyourphone.com");
      const html = String(body.html);
      assert.ok(html.includes("your agreement"), "the email names the agreement");
      assert.ok(!html.includes("your onboarding form"));
      assert.ok(html.includes(`${LIVE_URL}/portal/${before.token}`), "the button goes to their portal");
      assert.ok(html.includes(`${LIVE_URL}/followups/unsubscribe/${before.token}`));
      assert.ok(!/\{\{|\}\}/.test(html + String(body.subject)), "no merge field left unfilled");
      assert.ok(!/[—–…]/.test(html + String(body.subject)), "no long dashes in the email");
    });

    await test("the same morning, run again: no second copy", async () => {
      await pass(syd("2027-02-03", "10:30"));
      await pass(syd("2027-02-03", "11:30"));
      assert.equal(emails().length, 1);
    });

    await test("they open the link on Thursday: Email 2 still goes Friday", async () => {
      await setProposal({
        first_viewed_at: syd("2027-02-04", "15:00").toISOString(),
        last_viewed_at: syd("2027-02-04", "15:00").toISOString(),
      });
      const thursday = await pass(syd("2027-02-04", "15:30"));
      assert.equal(thursday.sent.length, 0);
      const friday = await pass(syd("2027-02-05", "09:30"));
      assert.equal(friday.sent.length, 1);
      assert.equal(emails().length, 2);
      assert.equal(emails()[1].body.step, 2);
      assert.equal(emails()[1].body.stage, "unsigned");
    });

    await test("they sign on Monday: the chase starts again for the onboarding form", async () => {
      await setProposal({ status: "signed", signed_at: syd("2027-02-08", "14:00").toISOString() });
      await store.syncFollowUp(TEST_PROPOSAL_ID); // what signing calls
      const r = await row();
      assert.equal(r?.stage, "awaiting_onboarding");
      assert.equal(r?.step, 0);
      assert.equal(r?.stoppedAt, null);
    });

    await test("Wednesday, when Email 3 for the agreement would have gone: Email 1 for the form instead", async () => {
      const tuesday = await pass(syd("2027-02-09", "09:30"));
      assert.equal(tuesday.sent.length, 0);
      const r = await pass(syd("2027-02-10", "09:30"));
      assert.equal(r.sent.length, 1, JSON.stringify(r));
      assert.equal(emails().length, 3);
      const body = emails()[2].body;
      assert.equal(body.step, 1);
      assert.equal(body.stage, "awaiting_onboarding");
      assert.ok(String(body.html).includes("your onboarding form"));
      assert.ok(!String(body.html).includes("your agreement"));
      assert.equal(alerts().length, 0, "no call task: they are moving");
    });

    await test("they finish the form on Thursday: the chase stops there and then", async () => {
      await setProposal({ status: "intake_complete" });
      await store.syncFollowUp(TEST_PROPOSAL_ID); // what submitting the form calls
      const r = await row();
      assert.ok(r?.stoppedAt, "stopped");
      assert.equal(r?.stopReason, "completed");
    });

    await test("every working morning for the next month: nothing more is sent", async () => {
      const mornings = [
        "2027-02-12", "2027-02-15", "2027-02-16", "2027-02-17", "2027-02-18",
        "2027-02-19", "2027-02-22", "2027-02-24", "2027-03-01", "2027-03-12",
      ];
      for (const day of mornings) {
        const r = await pass(syd(day, "09:30"));
        assert.equal(r.sent.length + r.alerts.length + r.failed.length, 0, day);
      }
      assert.equal(emails().length, 3);
      assert.equal(alerts().length, 0);
      assert.deepEqual(await ledger(), [
        "unsigned:1:sent",
        "unsigned:2:sent",
        "awaiting_onboarding:1:sent",
      ]);
    });

    await test("staff cannot restart a chase for a client who has finished", async () => {
      const result = await store.resumeFollowUpByStaff(admin, TEST_PROPOSAL_ID, staff);
      assert.ok(result.error, "resume is refused");
      assert.ok((await row())?.stoppedAt);
    });

    console.log("\nA client who finishes while nobody is looking");
    await reset();
    await sendLink();

    await test("Email 1 goes on Wednesday", async () => {
      await pass(syd("2027-02-02", "09:30"));
      await pass(syd("2027-02-03", "09:30"));
      assert.equal(emails().length, 1);
    });

    await test("they sign and finish, and the hooks never fire: the morning run still sends nothing", async () => {
      await setProposal({
        status: "intake_complete",
        signed_at: syd("2027-02-04", "11:00").toISOString(),
      });
      // No syncFollowUp here on purpose. The run has to notice by itself.
      const r = await pass(syd("2027-02-05", "09:30"));
      assert.equal(r.sent.length, 0, JSON.stringify(r.sent));
      assert.equal(emails().length, 1);
      assert.equal((await row())?.stopReason, "completed");
      const later = await pass(syd("2027-02-10", "09:30"));
      assert.equal(later.sent.length + later.alerts.length, 0);
    });

    console.log("\nA client who is marked as finished by the team");
    await reset();
    await sendLink();

    await test("ticked as completed after Email 1: no Email 2, no Email 3, no call task", async () => {
      await pass(syd("2027-02-02", "09:30"));
      await pass(syd("2027-02-03", "09:30"));
      assert.equal(emails().length, 1);
      const result = await store.setFollowUpCompletedByStaff(admin, TEST_PROPOSAL_ID, true, staff);
      assert.equal(result.error, null);
      for (const day of ["2027-02-05", "2027-02-10", "2027-02-11", "2027-02-18"]) {
        const r = await pass(syd(day, "09:30"));
        assert.equal(r.sent.length + r.alerts.length, 0, day);
      }
      assert.equal(emails().length, 1);
      assert.equal(alerts().length, 0);
      assert.equal((await row())?.stopReason, "completed_manually");
    });

    console.log("\nA client who never comes back");
    await reset();
    await sendLink();

    await test("three emails on the right mornings, then the call task, then silence", async () => {
      await pass(syd("2027-02-02", "09:30"));
      const sentOn: string[] = [];
      for (const day of [
        "2027-02-03", "2027-02-04", "2027-02-05", "2027-02-08", "2027-02-09",
        "2027-02-10", "2027-02-11", "2027-02-12", "2027-02-15", "2027-02-22",
      ]) {
        const r = await pass(syd(day, "09:30"));
        for (const s of r.sent) sentOn.push(`${day}:${s.step}`);
      }
      assert.deepEqual(sentOn, ["2027-02-03:1", "2027-02-05:2", "2027-02-10:3"]);
      assert.equal(emails().length, 3);
      assert.equal(alerts().length, 1);
      const task = alerts()[0].body;
      assert.equal(
        task.task_title,
        "Call Toby at Toby Carroll Ignore Venue - onboarding incomplete (your agreement)",
      );
      assert.equal(task.due_date, "2027-02-11", "due the next business day");
      assert.equal((await row())?.stopReason, "finished");
    });

    await test("they sign weeks later: reminded about the form, starting at Email 1", async () => {
      await setProposal({ status: "signed", signed_at: syd("2027-03-01", "10:00").toISOString() });
      await store.syncFollowUp(TEST_PROPOSAL_ID);
      const r = await row();
      assert.equal(r?.stage, "awaiting_onboarding");
      assert.equal(r?.stoppedAt, null);
      const run = await pass(syd("2027-03-03", "09:30"));
      assert.equal(run.sent.length, 1);
      assert.equal(emails()[3].body.stage, "awaiting_onboarding");
      assert.equal(emails()[3].body.step, 1);
    });
  } finally {
    await reset();
    await admin
      .from("audit_events")
      .delete()
      .eq("entity_id", TEST_PROPOSAL_ID)
      .like("action", "FOLLOWUP_%")
      .gte("created_at", startedAt);
    const { data: after } = await admin
      .from("proposals")
      .select("status, sent_at, signed_at, first_viewed_at, last_viewed_at")
      .eq("id", TEST_PROPOSAL_ID)
      .single();
    const tidy =
      after?.status === "draft" && !after.sent_at && !after.signed_at && (await row()) === null;
    console.log(`\n  ${tidy ? "ok   " : "FAIL "} the test proposal is back as a draft with no chase on it`);
    if (!tidy) failed++;
    server.close();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
