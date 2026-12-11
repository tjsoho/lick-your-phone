import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { followUpWebhooksConfigured } from "@/lib/make-webhook";
import { runFollowUps } from "@/lib/followup-run";
import { loadFollowUpSettings, type FollowUpSettings } from "@/lib/followup-store";
import { createAdminClient } from "@/utils/server";

/**
 * THE CHASE EMAILS, ONCE AN HOUR AT HALF PAST.
 *
 * "Email 1 two business days after last portal activity. Email 2 two
 * business days after Email 1. Email 3 three business days after Email 2.
 * Send at 9:30am Sydney time."
 *
 * Hourly rather than daily because of daylight saving. 9:30am in Sydney is
 * 23:30 UTC in winter and 22:30 UTC in summer, and a run at half past every
 * hour lands on both without anybody remembering to change a schedule in
 * April and October. The other twenty-three runs find nothing due.
 *
 * THREE LOCKS, AND ALL THREE ARE SHUT UNTIL SOMEBODY OPENS THEM.
 *
 * The secret. The offer reminder beside this has none, so anybody who knows
 * its address can run it. Here that would let a stranger burn through a
 * client's three emails in three requests. Vercel sends the header on its
 * own once CRON_SECRET is set. With no secret set, nothing gets in at all.
 *
 * The switch. Nothing is sent or written unless FOLLOWUPS_ENABLED is
 * exactly "true", for the same reason the payment job has its own flag: the
 * day this is turned on should be a day somebody chose.
 *
 * The webhooks. With either Make address missing, no row is claimed or
 * moved. A chase marked as sent that never left would be skipped for good.
 *
 * `?dry=1` goes through every step and writes nothing, switch or no switch.
 * It is how the first week should be run: read what it would have sent,
 * then turn it on. `&at=` with a date lets a dry run answer "what would go
 * on Monday morning".
 *
 * `?only=<proposal id>` keeps a pass to the proposals named, comma
 * separated. A real run takes `&at=` only together with `only`: that is how
 * a test proposal is walked through its emails in an afternoon instead of
 * a fortnight, and it is why a made-up clock can never touch a real
 * client's chase. On a real run with no `only`, `at` is ignored.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const maxDuration = 60;
export const dynamic = "force-dynamic";

function authorised(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const wanted = Buffer.from(`Bearer ${secret}`);
  // Compared in constant time, so the answer says nothing about how close
  // a guess was.
  return given.length === wanted.length && crypto.timingSafeEqual(given, wanted);
}

export async function GET(request: NextRequest) {
  if (!authorised(request)) {
    return NextResponse.json({ error: "Unauthorised." }, { status: 401 });
  }

  const params = request.nextUrl.searchParams;
  const dry = params.get("dry") === "1";
  const enabled = process.env.FOLLOWUPS_ENABLED === "true";

  if (!enabled && !dry) {
    return NextResponse.json({
      message:
        "Follow-ups are switched off, so nothing was sent or written. Set " +
        "FOLLOWUPS_ENABLED=true to turn them on, after reading a dry run.",
      sent: 0,
    });
  }

  // The team's own switch, on the Email Templates page. Read after the
  // deployment's switch, so a deployment that is off never touches the
  // database at all.
  let settings: FollowUpSettings;
  try {
    settings = await loadFollowUpSettings(await createAdminClient());
  } catch (error) {
    console.error("[followups] could not read the reminder switch:", error);
    return NextResponse.json(
      { error: "Could not read the reminder switch, so nothing was sent." },
      { status: 500 },
    );
  }
  if (!settings.enabled && !dry) {
    return NextResponse.json({
      message:
        "Reminders are switched off on the Email Templates page, so nothing " +
        "was sent or written.",
      enabled,
      switchedOnInPortal: false,
      sent: 0,
    });
  }

  const hooks = followUpWebhooksConfigured();
  const missing = [
    ...(hooks.email ? [] : ["MAKE_FOLLOWUP_WEBHOOK_URL"]),
    ...(hooks.alert ? [] : ["MAKE_FOLLOWUP_ALERT_WEBHOOK_URL"]),
  ];
  const webhooks = missing.length === 0 ? "configured" : "not configured";

  if (!dry && missing.length > 0) {
    return NextResponse.json({
      message:
        "Follow-ups are not configured, so nothing was sent or written. " +
        `Missing: ${missing.join(", ")}.`,
      webhooks,
      missing,
      sent: 0,
    });
  }

  const onlyParam = params.get("only");
  const only = onlyParam
    ? onlyParam.split(",").map((id) => id.trim()).filter(Boolean)
    : [];
  if (only.some((id) => !UUID.test(id))) {
    return NextResponse.json(
      { error: "only= takes proposal ids, separated by commas." },
      { status: 400 },
    );
  }

  let now = new Date();
  if (dry || only.length > 0) {
    const at = params.get("at");
    const asked = at ? new Date(at) : null;
    if (asked && Number.isFinite(asked.getTime())) now = asked;
  }

  try {
    const report = await runFollowUps({ dry, now, only });
    return NextResponse.json(
      {
        enabled,
        switchedOnInPortal: settings.enabled,
        appliesFrom: settings.appliesFrom,
        webhooks,
        missing,
        only,
        ...report,
      },
      {
        // A real run that had to be refused should look like a failure in
        // the cron log, not like a quiet morning.
        status: report.refused && !dry ? 500 : 200,
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error) {
    console.error("[followups] run failed:", error);
    return NextResponse.json(
      { error: (error as Error).message },
      { status: 500 },
    );
  }
}
