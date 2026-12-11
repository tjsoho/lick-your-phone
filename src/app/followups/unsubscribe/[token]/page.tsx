import type { Metadata } from "next";
import Link from "next/link";
import { createAdminClient } from "@/utils/server";
import PortalBackground from "@/components/portal/PortalBackground";
import { unsubscribeFromFollowUps } from "@/server-actions/followup-unsubscribe";
import UnsubscribeButton from "./UnsubscribeButton";

/**
 * WHERE THE "STOP THESE REMINDERS" LINK IN A CHASE EMAIL LANDS.
 *
 * Two screens on one address. The first asks. The second, shown once the
 * button has been pressed, confirms. Opening this page changes nothing,
 * however many times a mail scanner does it: only the button does, and the
 * button is a form POST.
 *
 * Which screen shows is read from the database, not from the address. A
 * `?done=1` on the end would let anybody be shown "all stopped" when
 * nothing had been.
 *
 * It looks like the portal because it is the same client on the same link.
 * One group of content, centred in the height of the screen, that never
 * scrolls. No images at all, so there is nothing to frame.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Reminders | LickYourPhone",
  robots: { index: false, follow: false },
};

interface Props {
  params: Promise<{ token: string }>;
}

function Screen({
  title,
  body,
  children,
}: {
  title: string;
  body: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="relative h-dvh overflow-hidden bg-[#050203]">
      <PortalBackground />
      <main className="relative z-10 flex h-full flex-col items-center justify-center px-6 text-center">
        <h1
          className="portal-reveal mb-4 font-heading text-3xl text-lyp-white md:text-5xl"
          style={{ animationDelay: "60ms" }}
        >
          {title}
        </h1>
        <p
          className="portal-reveal max-w-md font-body text-sm leading-relaxed text-lyp-white/60"
          style={{ animationDelay: "140ms" }}
        >
          {body}
        </p>
        {children && (
          <div
            className="portal-reveal mt-8 flex w-full max-w-xs flex-col items-center gap-4"
            style={{ animationDelay: "220ms" }}
          >
            {children}
          </div>
        )}
      </main>
    </div>
  );
}

const QUIET_LINK =
  "font-body text-xs text-lyp-white/50 underline underline-offset-4 transition-colors duration-300 ease-brand hover:text-lyp-white/80";

export default async function UnsubscribePage({ params }: Props) {
  const { token } = await params;

  // Service role: the follow-up row is closed to everybody else, and this
  // page only ever reads whether the reminders are already off.
  const admin = await createAdminClient();
  const { data: proposal } = token.startsWith("team-")
    ? { data: null }
    : await admin
        .from("proposals")
        .select("id, token, client:clients!client_id ( followups_unsubscribed_at )")
        .eq("token", token)
        .maybeSingle();

  if (!proposal) {
    return (
      <Screen
        title="This link is not valid"
        body="We could not find reminders for this link. If you would like them stopped, reply to any of our emails and we will sort it."
      />
    );
  }

  const client = proposal.client as unknown as {
    followups_unsubscribed_at: string | null;
  } | null;

  let stopped = Boolean(client?.followups_unsubscribed_at);
  if (!stopped) {
    // A proposal with no client record has nowhere to carry the stamp, so
    // its own chase row is the record.
    const { data: row } = await admin
      .from("proposal_followups")
      .select("stop_reason")
      .eq("proposal_id", proposal.id)
      .maybeSingle();
    stopped = row?.stop_reason === "unsubscribed";
  }

  if (stopped) {
    return (
      <Screen
        title="Reminders stopped"
        body="You will not get any more reminder emails from us. Your proposal is still there whenever you are ready."
      >
        <Link href={`/portal/${proposal.token}`} className={QUIET_LINK}>
          Open my proposal
        </Link>
      </Screen>
    );
  }

  return (
    <Screen
      title="Stop these reminders?"
      body="We will stop sending you reminder emails. Nothing else changes, and your proposal link will still work."
    >
      <form action={unsubscribeFromFollowUps} className="w-full">
        <input type="hidden" name="token" value={proposal.token} />
        <UnsubscribeButton />
      </form>
      <Link href={`/portal/${proposal.token}`} className={QUIET_LINK}>
        Keep them and go back to my proposal
      </Link>
    </Screen>
  );
}
