/**
 * THE CHASE RULES, CHECKED WITHOUT TOUCHING ANYTHING REAL.
 *
 * Run with:  npx tsx scripts/test-followups.ts
 *
 * Everything under test is a plain function, so this needs no database, no
 * Make and no server. It is the place to prove a rule before a client is
 * emailed on the strength of it. Dates are fixed, never "today", so a pass
 * this month is still a pass next month.
 */
import assert from "node:assert/strict";
import {
  alertDueDate,
  alertTaskTitle,
  blockerFor,
  enrolmentHold,
  checkFollowUpTemplates,
  decide,
  displayDueAt,
  dueAfterEmail,
  email1DueAt,
  formatSydney,
  isAgencyAddress,
  outstandingStep,
  renderFollowUpEmail,
  resolveRep,
  SAMPLE_MERGE_VALUES,
  stageFor,
  unresolvedPlaceholders,
  type FollowUpState,
  type ProposalFacts,
} from "@/lib/followups";

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  ok    ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL  ${name}\n        ${(err as Error).message}`);
  }
}

/** A Sydney wall-clock time in December (daylight saving, UTC+11). */
const dec = (day: number, time = "09:30") =>
  new Date(`2026-12-${String(day).padStart(2, "0")}T${time}:00+11:00`);
/** The same for November, which is also on daylight saving. */
const nov = (day: number, time = "09:30") =>
  new Date(`2026-11-${String(day).padStart(2, "0")}T${time}:00+11:00`);

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function proposal(over: Partial<ProposalFacts> = {}): ProposalFacts {
  return {
    status: "sent",
    sentAt: dec(10, "10:00").toISOString(), // a Thursday
    signedAt: null,
    firstViewedAt: null,
    lastViewedAt: null,
    offerReminderSentAt: null,
    supersededByNewer: false,
    clientEmail: "jane@examplehotel.com.au",
    unsubscribedAt: null,
    ...over,
  };
}

function row(over: Partial<FollowUpState> = {}): FollowUpState {
  return {
    stage: "unsigned",
    step: 0,
    anchorAt: dec(10, "10:00").toISOString(),
    nextDueAt: dec(14).toISOString(),
    stoppedAt: null,
    stopReason: null,
    alertRaisedAt: null,
    ...over,
  };
}

console.log("\nWeekends and public holidays");

test("sent on a Thursday, Email 1 is due Monday 9:30am", () => {
  assert.equal(iso(email1DueAt(proposal(), "unsigned")), "2026-12-13T22:30:00.000Z");
});

test("sent on a Friday, Email 1 is due Tuesday 9:30am", () => {
  const p = proposal({ sentAt: dec(11, "16:00").toISOString() });
  assert.equal(iso(email1DueAt(p, "unsigned")), iso(dec(15)));
});

test("sent on a Saturday counts from the weekend and lands on Tuesday", () => {
  const p = proposal({ sentAt: dec(12, "11:00").toISOString() });
  assert.equal(iso(email1DueAt(p, "unsigned")), iso(dec(15)));
});

test("Christmas, Boxing Day and the Monday in lieu are all skipped", () => {
  // Wed 23 Dec, then Thu 24, then nothing until Tue 29.
  const p = proposal({ sentAt: dec(23, "10:00").toISOString() });
  assert.equal(iso(email1DueAt(p, "unsigned")), iso(dec(29)));
});

test("Email 3 is three business days on, across the same holidays", () => {
  // Email 2 went Tue 22 Dec. Wed 23, Thu 24, then Tue 29.
  assert.equal(iso(dueAfterEmail(2, dec(22))), iso(dec(29)));
});

test("Email 2 is two business days after Email 1", () => {
  assert.equal(iso(dueAfterEmail(1, dec(14))), iso(dec(16)));
});

test("a June long weekend is skipped, on winter time", () => {
  // Thu 4 June 2026. Fri 5, then Mon 8 is the King's Birthday, so Tue 9.
  // Winter is UTC+10, so 9:30am is 23:30 the evening before in UTC.
  const p = proposal({ sentAt: "2026-06-04T02:00:00.000Z" });
  assert.equal(iso(email1DueAt(p, "unsigned")), "2026-06-08T23:30:00.000Z");
});

console.log("\nWho gets enrolled");

test("a sent proposal with an address is enrolled", () => {
  const d = decide(proposal(), null, dec(10, "10:05"));
  assert.equal(d.action, "enrol");
  if (d.action !== "enrol") return;
  assert.equal(d.stage, "unsigned");
  assert.equal(iso(d.nextDueAt), iso(dec(14)));
});

test("a draft is not enrolled", () => {
  const d = decide(proposal({ status: "draft", sentAt: null }), null, dec(10));
  assert.deepEqual(d, { action: "skip", why: "not_sent" });
});

test("a sent proposal with no sent date is not enrolled", () => {
  const d = decide(proposal({ sentAt: null }), null, dec(10));
  assert.deepEqual(d, { action: "skip", why: "not_sent" });
});

test("no email address means no chase", () => {
  const d = decide(proposal({ clientEmail: null }), null, dec(10));
  assert.deepEqual(d, { action: "skip", why: "no_email" });
});

test("an agency address is never chased", () => {
  for (const email of [
    "toby@lickyourphone.com",
    "Test@LickYourPhone.com",
    "someone@mail.lickyourphone.com",
    "info@lickyourphone.com.au",
  ]) {
    assert.equal(isAgencyAddress(email), true, email);
    const d = decide(proposal({ clientEmail: email }), null, dec(10));
    assert.deepEqual(d, { action: "skip", why: "agency_address" }, email);
  }
});

test("an address that only looks like the agency is still a client", () => {
  assert.equal(isAgencyAddress("jane@notlickyourphone.com"), false);
  assert.equal(isAgencyAddress("jane@lickyourphone.com.evil.com"), false);
  assert.equal(isAgencyAddress(""), false);
  assert.equal(isAgencyAddress(null), false);
});

test("an agency address already enrolled is pushed back, not sent", () => {
  const d = decide(
    proposal({ clientEmail: "toby@lickyourphone.com" }),
    row(),
    dec(14),
  );
  assert.equal(d.action, "reschedule");
  if (d.action !== "reschedule") return;
  assert.equal(d.why, "agency_address");
  assert.equal(iso(d.nextDueAt), iso(dec(15)));
});

test("an unsubscribed client is not enrolled", () => {
  const d = decide(proposal({ unsubscribedAt: dec(9).toISOString() }), null, dec(10));
  assert.deepEqual(d, { action: "skip", why: "unsubscribed" });
});

test("an unsubscribed client already in a chase is stopped", () => {
  const d = decide(proposal({ unsubscribedAt: dec(12).toISOString() }), row(), dec(14));
  assert.deepEqual(d, { action: "stop", reason: "unsubscribed" });
});

console.log("\nReplaced proposals");

test("status superseded stops the chase", () => {
  const d = decide(proposal({ status: "superseded" }), row(), dec(14));
  assert.deepEqual(d, { action: "stop", reason: "superseded" });
});

test("a newer version pointing back stops it, even if the status was missed", () => {
  const d = decide(proposal({ supersededByNewer: true }), row(), dec(14));
  assert.deepEqual(d, { action: "stop", reason: "superseded" });
});

test("a replaced proposal is never enrolled, by either check", () => {
  assert.deepEqual(decide(proposal({ status: "superseded" }), null, dec(14)), {
    action: "skip",
    why: "superseded",
  });
  assert.deepEqual(decide(proposal({ supersededByNewer: true }), null, dec(14)), {
    action: "skip",
    why: "superseded",
  });
});

console.log("\nNothing after onboarding is complete");

test("intake_complete stops a running chase", () => {
  const p = proposal({ status: "intake_complete", signedAt: dec(8).toISOString() });
  const d = decide(p, row({ stage: "awaiting_onboarding", step: 1 }), dec(14));
  assert.deepEqual(d, { action: "stop", reason: "completed" });
});

test("the other spelling in the database, intake_completed, counts too", () => {
  const p = proposal({ status: "intake_completed", signedAt: dec(8).toISOString() });
  assert.deepEqual(decide(p, row({ stage: "awaiting_onboarding" }), dec(14)), {
    action: "stop",
    reason: "completed",
  });
});

test("a completed proposal is never enrolled", () => {
  const p = proposal({ status: "intake_complete", signedAt: dec(8).toISOString() });
  assert.deepEqual(decide(p, null, dec(14)), { action: "skip", why: "completed" });
  assert.deepEqual(blockerFor(p), { kind: "stop", reason: "completed" });
});

test("completed wins even when Email 3 has gone and the alert has not", () => {
  const p = proposal({ status: "intake_complete", signedAt: dec(8).toISOString() });
  const d = decide(p, row({ stage: "awaiting_onboarding", step: 3 }), dec(14));
  assert.deepEqual(d, { action: "stop", reason: "completed" });
});

console.log("\nSending, in order");

test("Email 1 goes when it is due, and Email 2 is set two business days on", () => {
  const d = decide(proposal(), row(), dec(14));
  assert.equal(d.action, "send");
  if (d.action !== "send") return;
  assert.equal(d.step, 1);
  assert.equal(d.templateKey, "followup_1");
  assert.equal(d.stage, "unsigned");
  assert.equal(iso(d.nextDueAt), iso(dec(16)));
});

test("nothing goes before it is due", () => {
  assert.deepEqual(decide(proposal(), row(), dec(11, "09:30")), {
    action: "wait",
    why: "not_due",
  });
});

test("Email 2 then Email 3, three business days apart", () => {
  const d2 = decide(proposal(), row({ step: 1, nextDueAt: dec(16).toISOString() }), dec(16));
  assert.equal(d2.action, "send");
  if (d2.action !== "send") return;
  assert.equal(d2.step, 2);
  assert.equal(d2.templateKey, "followup_2");
  assert.equal(iso(d2.nextDueAt), iso(dec(21)));

  const d3 = decide(proposal(), row({ step: 2, nextDueAt: dec(21).toISOString() }), dec(21));
  assert.equal(d3.action, "send");
  if (d3.action !== "send") return;
  assert.equal(d3.step, 3);
  assert.equal(d3.templateKey, "followup_3");
  assert.equal(d3.nextDueAt, null);
});

test("after Email 3 the rep is told, and then it is finished", () => {
  const sent3 = row({ step: 3, nextDueAt: dec(21).toISOString() });
  assert.deepEqual(decide(proposal(), sent3, dec(21, "09:31")), { action: "alert" });
  const told = { ...sent3, alertRaisedAt: dec(21, "09:31").toISOString() };
  assert.deepEqual(decide(proposal(), told, dec(21, "10:30")), { action: "finish" });
});

test("there is no fourth email", () => {
  const told = row({ step: 3, alertRaisedAt: dec(21).toISOString() });
  const d = decide(proposal(), told, dec(30, "10:00"));
  assert.notEqual(d.action, "send");
});

test("a stopped chase sends nothing, whatever is due", () => {
  const stopped = row({ stoppedAt: dec(12).toISOString(), stopReason: "paused" });
  assert.deepEqual(decide(proposal(), stopped, dec(14)), { action: "wait", why: "stopped" });
});

console.log("\nActivity moves Email 1, and only Email 1");

test("an open on Friday afternoon pushes Email 1 from Monday to Tuesday", () => {
  const p = proposal({
    firstViewedAt: dec(11, "15:00").toISOString(),
    lastViewedAt: dec(11, "15:00").toISOString(),
  });
  const d = decide(p, row(), dec(14));
  assert.equal(d.action, "reschedule");
  if (d.action !== "reschedule") return;
  assert.equal(d.why, "activity");
  assert.equal(iso(d.nextDueAt), iso(dec(15)));
});

test("an open does not move Email 2", () => {
  const p = proposal({ lastViewedAt: dec(15, "20:00").toISOString() });
  const d = decide(p, row({ step: 1, nextDueAt: dec(16).toISOString() }), dec(16));
  assert.equal(d.action, "send");
});

test("emailing the link again counts as activity", () => {
  // The row's anchor moves when the link is resent.
  const resent = row({ anchorAt: dec(11, "17:00").toISOString() });
  const d = decide(proposal(), resent, dec(14));
  assert.equal(d.action, "reschedule");
  if (d.action !== "reschedule") return;
  assert.equal(iso(d.nextDueAt), iso(dec(15)));
});

test("the card shows the pushed-back date, not the stale stored one", () => {
  const p = proposal({ lastViewedAt: dec(11, "15:00").toISOString() });
  assert.equal(iso(displayDueAt(p, row())), iso(dec(15)));
  assert.equal(iso(displayDueAt(proposal(), row())), iso(dec(14)));
});

console.log("\nThe ten business day backstop");

test("a client who keeps opening the link is chased on day ten anyway", () => {
  // Sent Mon 2 Nov. Ten business days on is Mon 16 Nov.
  // They last opened it on Sun 15 Nov, which on its own would mean Tue 17.
  const p = proposal({
    sentAt: nov(2, "10:00").toISOString(),
    firstViewedAt: nov(3, "10:00").toISOString(),
    lastViewedAt: nov(15, "20:00").toISOString(),
  });
  assert.equal(iso(email1DueAt(p, "unsigned")), iso(nov(16)));
  const stale = row({
    anchorAt: nov(2, "10:00").toISOString(),
    nextDueAt: nov(4).toISOString(),
  });
  const d = decide(p, stale, nov(16));
  assert.equal(d.action, "send");
  if (d.action !== "send") return;
  assert.equal(d.step, 1);
});

test("before day ten, the same client is still being pushed back", () => {
  const p = proposal({
    sentAt: nov(2, "10:00").toISOString(),
    lastViewedAt: nov(11, "20:00").toISOString(),
  });
  const stale = row({
    anchorAt: nov(2, "10:00").toISOString(),
    nextDueAt: nov(4).toISOString(),
  });
  const d = decide(p, stale, nov(12));
  assert.equal(d.action, "reschedule");
  if (d.action !== "reschedule") return;
  assert.equal(iso(d.nextDueAt), iso(nov(13)));
});

test("the backstop never makes Email 1 later than activity would", () => {
  assert.equal(iso(email1DueAt(proposal(), "unsigned")), iso(dec(14)));
});

console.log("\nThe reset when a client signs");

const signed = proposal({
  status: "signed",
  signedAt: dec(8, "14:00").toISOString(), // a Tuesday
  sentAt: dec(1, "10:00").toISOString(),
  lastViewedAt: dec(8, "13:50").toISOString(),
});

test("signing part way through starts again at Email 1", () => {
  const d = decide(signed, row({ step: 2, nextDueAt: dec(9).toISOString() }), dec(9));
  assert.equal(d.action, "restage");
  if (d.action !== "restage") return;
  assert.equal(d.stage, "awaiting_onboarding");
  assert.equal(iso(d.anchorAt), signed.signedAt);
  assert.equal(iso(d.nextDueAt), iso(dec(10)));
});

test("after the reset, Email 1 goes again with the new outstanding step", () => {
  const reset = row({
    stage: "awaiting_onboarding",
    step: 0,
    anchorAt: signed.signedAt!,
    nextDueAt: dec(10).toISOString(),
  });
  const d = decide(signed, reset, dec(10));
  assert.equal(d.action, "send");
  if (d.action !== "send") return;
  assert.equal(d.step, 1);
  assert.equal(d.stage, "awaiting_onboarding");
  assert.equal(d.templateKey, "followup_1");
  assert.equal(outstandingStep(d.stage), "your onboarding form");
});

test("the wording is your agreement before signing", () => {
  assert.equal(stageFor(proposal()), "unsigned");
  assert.equal(outstandingStep("unsigned"), "your agreement");
  assert.equal(stageFor(signed), "awaiting_onboarding");
});

test("a chase that ran all three emails starts again once they sign", () => {
  const done = row({
    step: 3,
    stoppedAt: dec(5).toISOString(),
    stopReason: "finished",
    alertRaisedAt: dec(5).toISOString(),
  });
  const d = decide(signed, done, dec(9));
  assert.equal(d.action, "restage");
});

test("a chase the team stopped does not start again when they sign", () => {
  for (const reason of ["lost", "paused", "client_asked", "other", "completed_manually"]) {
    const stopped = row({ step: 1, stoppedAt: dec(5).toISOString(), stopReason: reason });
    assert.deepEqual(decide(signed, stopped, dec(9)), { action: "wait", why: "stopped" }, reason);
  }
});

test("a signed proposal with no row is enrolled for the onboarding form", () => {
  const d = decide(signed, null, dec(8, "14:05"));
  assert.equal(d.action, "enrol");
  if (d.action !== "enrol") return;
  assert.equal(d.stage, "awaiting_onboarding");
  assert.equal(iso(d.nextDueAt), iso(dec(10)));
});

test("the backstop for the onboarding form counts from the signature", () => {
  // Sent weeks ago, signed on Tue 8 Dec. Day ten must count from the 8th,
  // or it would already be overdue the moment they sign.
  const old = { ...signed, sentAt: nov(2, "10:00").toISOString() };
  assert.equal(iso(email1DueAt(old, "awaiting_onboarding")), iso(dec(10)));
});

console.log("\nThe send window, 8am to 7pm Sydney");

const dueRow = row({ nextDueAt: dec(14).toISOString() });

test("7:59am is too early", () => {
  // Overdue since Monday, looked at on Tuesday before the window opens.
  assert.deepEqual(decide(proposal(), dueRow, dec(15, "07:59")), {
    action: "wait",
    why: "outside_window",
  });
});

test("8:00am is allowed", () => {
  assert.equal(decide(proposal(), dueRow, dec(15, "08:00")).action, "send");
});

test("6:59pm is allowed", () => {
  assert.equal(decide(proposal(), dueRow, dec(14, "18:59")).action, "send");
});

test("7:00pm is too late", () => {
  assert.deepEqual(decide(proposal(), dueRow, dec(14, "19:00")), {
    action: "wait",
    why: "outside_window",
  });
});

test("3am is refused even when the stored date says it is due", () => {
  assert.deepEqual(decide(proposal(), dueRow, dec(15, "03:00")), {
    action: "wait",
    why: "outside_window",
  });
});

test("a Saturday is refused", () => {
  assert.deepEqual(decide(proposal(), dueRow, dec(19, "10:00")), {
    action: "wait",
    why: "outside_window",
  });
});

test("Christmas Day is refused", () => {
  assert.deepEqual(decide(proposal(), dueRow, dec(25, "10:00")), {
    action: "wait",
    why: "outside_window",
  });
});

test("the rep's alert waits for the window too", () => {
  const sent3 = row({ step: 3 });
  assert.deepEqual(decide(proposal(), sent3, dec(14, "20:00")), {
    action: "wait",
    why: "outside_window",
  });
});

console.log("\nNot two agency emails on one morning");

test("an offer email in the last 24 hours pushes the chase to tomorrow", () => {
  const p = proposal({ offerReminderSentAt: dec(13, "19:00").toISOString() });
  const d = decide(p, dueRow, dec(14));
  assert.equal(d.action, "reschedule");
  if (d.action !== "reschedule") return;
  assert.equal(d.why, "offer_email");
  assert.equal(iso(d.nextDueAt), iso(dec(15)));
});

test("an offer email from two days ago does not", () => {
  const p = proposal({ offerReminderSentAt: dec(12, "19:00").toISOString() });
  assert.equal(decide(p, dueRow, dec(14)).action, "send");
});

console.log("\nWhose name is on it");

const users = [
  { id: "u-override", name: "Darby Jones", email: "darby@lickyourphone.com" },
  { id: "u-rep", name: "Rita Marino", email: "rita@lickyourphone.com" },
  { id: "u-creator", name: "Toby Smith", email: "toby@lickyourphone.com" },
  { id: "u-noname", name: null, email: "nobody@lickyourphone.com" },
  { id: "u-blank", name: "   ", email: "blank@lickyourphone.com" },
];

test("the override on the chase wins", () => {
  const r = resolveRep({ override: "u-override", salesRep: "u-rep", creator: "u-creator" }, users);
  assert.equal(r.source, "override");
  assert.equal(r.firstName, "Darby");
  assert.equal(r.name, "Darby Jones");
});

test("then the proposal's sales rep", () => {
  const r = resolveRep({ override: null, salesRep: "u-rep", creator: "u-creator" }, users);
  assert.equal(r.source, "sales_rep");
  assert.equal(r.firstName, "Rita");
});

test("then whoever created it", () => {
  const r = resolveRep({ salesRep: null, creator: "u-creator" }, users);
  assert.equal(r.source, "creator");
  assert.equal(r.firstName, "Toby");
});

test("somebody with no name on file is passed over", () => {
  const r = resolveRep({ override: "u-noname", salesRep: "u-blank", creator: "u-creator" }, users);
  assert.equal(r.source, "creator");
});

test("an id that is not in the users table is passed over", () => {
  const r = resolveRep({ salesRep: "u-gone", creator: "u-rep" }, users);
  assert.equal(r.source, "creator");
  assert.equal(r.firstName, "Rita");
});

test("nobody with a name means the default, used whole", () => {
  const r = resolveRep({ salesRep: "u-noname" }, users, "");
  assert.equal(r.source, "default");
  assert.equal(r.firstName, "The LickYourPhone team");
  assert.equal(r.email, null);
  const custom = resolveRep({}, users, "The team at LYP");
  assert.equal(custom.firstName, "The team at LYP");
});

console.log("\nThe emails render clean, or not at all");

// The three templates as they stand in the database on the day this was
// written, so a change to the merge fields shows up here first.
const FOOTER =
  '<p style="margin-top:28px;font-size:12px;color:#888">If you would rather not get these reminders, <a href="{{unsubscribe_url}}" style="color:#888">stop them here</a>.</p>';
const live = [
  {
    key: "followup_1",
    enabled: true,
    subject: "Just one step left, {{first_name}}",
    body_html: `<div><p>Hi {{first_name}},</p><p>You are almost set up with LickYourPhone. Just {{outstanding_step}} to go.</p><p><a href="{{portal_url}}">Continue onboarding</a></p><p>Cheers,<br>{{rep_name}}</p>${FOOTER}</div>`,
  },
  {
    key: "followup_2",
    enabled: true,
    subject: "Need a hand?",
    body_html: `<div><p>Hi {{first_name}},</p><p>We are still waiting on {{outstanding_step}}.</p><p><a href="{{portal_url}}">Finish onboarding</a></p><p>Cheers,<br>{{rep_name}}</p>${FOOTER}</div>`,
  },
  {
    key: "followup_3",
    enabled: true,
    subject: "Ready to get started?",
    body_html: `<div><p>Hi {{first_name}},</p><p>We are ready to start on {{business_name}} as soon as we have {{outstanding_step}}.</p><p><a href="{{portal_url}}">Complete onboarding</a></p><p>Cheers,<br>{{rep_name}}</p>${FOOTER}</div>`,
  },
];

test("all three templates pass the check", () => {
  assert.deepEqual(checkFollowUpTemplates(live), []);
});

test("the values land where they should", () => {
  const out = renderFollowUpEmail(live[0], {
    ...SAMPLE_MERGE_VALUES,
    first_name: "Jane",
    outstanding_step: "your onboarding form",
    rep_name: "Darby",
    portal_url: "https://app.example/portal/abc",
    unsubscribe_url: "https://app.example/followups/unsubscribe/abc",
  });
  assert.equal(out.subject, "Just one step left, Jane");
  assert.match(out.html, /Hi Jane,/);
  assert.match(out.html, /Just your onboarding form to go\./);
  assert.match(out.html, /href="https:\/\/app\.example\/portal\/abc"/);
  assert.match(out.html, /href="https:\/\/app\.example\/followups\/unsubscribe\/abc"/);
  assert.match(out.html, /Cheers,<br>Darby/);
  assert.deepEqual(unresolvedPlaceholders(out.html), []);
});

test("portal_link works as well as portal_url", () => {
  const t = { subject: "Hello", body_html: '<p><a href="{{portal_link}}">Open</a> {{first_name}}</p>' };
  const out = renderFollowUpEmail(t, SAMPLE_MERGE_VALUES);
  assert.match(out.html, /href="https:\/\/example\.com\/portal\/example"/);
});

test("a placeholder the chase cannot fill refuses the whole run", () => {
  const broken = live.map((t) =>
    t.key === "followup_2"
      ? { ...t, body_html: t.body_html + "<p>{{intake_url}}</p>" }
      : t,
  );
  const problems = checkFollowUpTemplates(broken);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /followup_2/);
  assert.match(problems[0], /\{\{intake_url\}\}/);
});

test("a typo in a placeholder is caught", () => {
  const t = { subject: "Hi {{ first name }}", body_html: "<p>Hello</p>" };
  assert.throws(() => renderFollowUpEmail(t, SAMPLE_MERGE_VALUES), /first name/);
});

test("a missing or switched-off template is a problem", () => {
  const problems = checkFollowUpTemplates([live[0], { ...live[1], enabled: false }]);
  assert.deepEqual(problems, ["followup_2 is switched off.", "followup_3 is missing."]);
});

test("a client with no first name is not emailed Hi comma", () => {
  assert.throws(
    () => renderFollowUpEmail(live[0], { ...SAMPLE_MERGE_VALUES, first_name: " " }),
    /first_name/,
  );
});

test("an ampersand in a business name survives the HTML", () => {
  const out = renderFollowUpEmail(live[2], {
    ...SAMPLE_MERGE_VALUES,
    business_name: "Fox & Hound <Bar>",
  });
  assert.match(out.html, /Fox &amp; Hound &lt;Bar&gt;/);
});

test("the subject line stays plain text", () => {
  const t = { subject: "Hello {{business_name}}", body_html: "<p>Hi {{first_name}}</p>" };
  const out = renderFollowUpEmail(t, { ...SAMPLE_MERGE_VALUES, business_name: "Fox & Hound" });
  assert.equal(out.subject, "Hello Fox & Hound");
});

console.log("\nThe rep's task");

test("the title is the agency's wording", () => {
  assert.equal(
    alertTaskTitle("Jane", "The Example Hotel", "awaiting_onboarding"),
    "Call Jane at The Example Hotel - onboarding incomplete (your onboarding form)",
  );
  assert.equal(
    alertTaskTitle("Jane", "The Example Hotel", "unsigned"),
    "Call Jane at The Example Hotel - onboarding incomplete (your agreement)",
  );
});

test("the task is due the next business day", () => {
  assert.equal(alertDueDate(dec(14)), "2026-12-15");
  assert.equal(alertDueDate(dec(18)), "2026-12-21"); // Friday to Monday
  assert.equal(alertDueDate(dec(24)), "2026-12-29"); // over Christmas
});

console.log("\nThe switch on the Email Templates page");

test("with nothing said about the switch, the rules behave as if it were on", () => {
  assert.equal(enrolmentHold(proposal()), null);
  assert.equal(decide(proposal(), null, dec(10, "10:05")).action, "enrol");
});

test("switched off: a sent proposal is not started on a chase", () => {
  const d = decide(proposal({ remindersOn: false }), null, dec(10, "10:05"));
  assert.deepEqual(d, { action: "skip", why: "reminders_off" });
});

test("switched on: a proposal sent before the switch-on is left alone", () => {
  const p = proposal({
    sentAt: dec(8, "10:00").toISOString(),
    remindersOn: true,
    remindersFrom: dec(9, "12:00").toISOString(),
  });
  assert.deepEqual(decide(p, null, dec(14)), { action: "skip", why: "before_switch_on" });
});

test("switched on: a proposal sent after the switch-on is enrolled", () => {
  const p = proposal({
    sentAt: dec(9, "12:01").toISOString(),
    remindersOn: true,
    remindersFrom: dec(9, "12:00").toISOString(),
  });
  assert.equal(decide(p, null, dec(10)).action, "enrol");
});

test("a proposal sent at the very moment of the switch-on counts as new", () => {
  const at = dec(9, "12:00").toISOString();
  const p = proposal({ sentAt: at, remindersOn: true, remindersFrom: at });
  assert.equal(decide(p, null, dec(10)).action, "enrol");
});

test("signed, but sent before the switch-on: not started on the form reminders", () => {
  const p = proposal({
    status: "signed",
    sentAt: dec(1, "10:00").toISOString(),
    signedAt: dec(10, "10:00").toISOString(),
    remindersOn: true,
    remindersFrom: dec(9, "12:00").toISOString(),
  });
  assert.deepEqual(decide(p, null, dec(14)), { action: "skip", why: "before_switch_on" });
});

test("signed with no sent date on record: treated as old, and left alone", () => {
  const p = proposal({
    status: "signed",
    sentAt: null,
    signedAt: dec(10, "10:00").toISOString(),
    remindersOn: true,
    remindersFrom: dec(9, "12:00").toISOString(),
  });
  assert.deepEqual(decide(p, null, dec(14)), { action: "skip", why: "before_switch_on" });
});

test("a finished client is still reported as finished, not as too old", () => {
  const p = proposal({
    status: "intake_complete",
    sentAt: dec(1, "10:00").toISOString(),
    remindersOn: true,
    remindersFrom: dec(9, "12:00").toISOString(),
  });
  assert.deepEqual(decide(p, null, dec(14)), { action: "skip", why: "completed" });
});

test("a chase already running carries on after an off and on", () => {
  // Sent on the 8th and enrolled. The switch went off and back on on the
  // 9th, which moves the line for new proposals but not for this one.
  const p = proposal({
    sentAt: dec(8, "10:00").toISOString(),
    remindersOn: true,
    remindersFrom: dec(9, "12:00").toISOString(),
  });
  const d = decide(
    p,
    row({ anchorAt: dec(8, "10:00").toISOString(), nextDueAt: dec(10).toISOString() }),
    dec(10),
  );
  assert.equal(d.action, "send");
});

test("a client who finishes while the switch is off is still closed off", () => {
  const p = proposal({ status: "intake_complete", remindersOn: false });
  const d = decide(p, row({ stage: "awaiting_onboarding", step: 1 }), dec(14));
  assert.deepEqual(d, { action: "stop", reason: "completed" });
});

console.log("\nDates in words");

test("a due date reads as a Sydney morning", () => {
  assert.equal(formatSydney("2026-11-26T22:30:00.000Z"), "Friday 27 November, 9:30am");
  assert.equal(formatSydney(dec(14)), "Monday 14 December, 9:30am");
  // Winter, when Sydney is an hour closer to UTC.
  assert.equal(formatSydney("2026-06-08T23:30:00.000Z"), "Tuesday 9 June, 9:30am");
});

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
