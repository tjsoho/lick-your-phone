import { createClient } from "@/utils/server";
import IntakePage from "@/components/portal/pages/IntakePage";
import { ProposalProvider } from "@/components/portal/ProposalContext";
import type { ProposalData } from "@/components/portal/ProposalContext";
import { getIntakeQuestions } from "@/server-actions/intake";
import { getIntakePageTitles } from "@/server-actions/intake-questions";
import { resolveTermsTarget } from "@/lib/terms";
import { getServices } from "@/server-actions/services";
import { getProposalLineItems } from "@/server-actions/proposals";
import PortalBackground from "@/components/portal/PortalBackground";
import { getAgreementSettings } from "@/server-actions/agreement-settings";
import { resolveCopy, type CopyOverrides } from "@/lib/portal-copy";

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ token: string }>;
}

export default async function IntakeRoutePage({ params }: Props) {
  const { token } = await params;
  const supabase = await createClient();

  // Wording first: the error screens below are client-facing too. The
  // onboarding page's own, plus the workspace-wide set.
  const [{ data: intakePage }, agreementSettings] = await Promise.all([
    supabase.from("pages").select("copy").eq("slug", "intake").maybeSingle(),
    getAgreementSettings(),
  ]);
  const intakeCopy = (intakePage?.copy as CopyOverrides | null) ?? {};

  // 1. Validate token
  const { data: proposal, error: proposalError } = await supabase
    .from("proposals")
    .select(
      `
      id,
      token,
      status,
      discount_expires_at,
      discount_starts_at,
      discount_timer_active,
      signed_at,
      signer_email,
      client:clients!client_id ( id, name, contact_name, email ),
      venue:venues!venue_id ( id, name, state_id )
    `,
    )
    .eq("token", token)
    .single();

  // Guard: the form opens once the client has got through the steps before it
  // — the card, or, for a proposal made entirely of complimentary services,
  // the signature alone. A complimentary client never reaches a payment row,
  // and requiring one shut them out of onboarding altogether.
  const { data: payments } = await supabase
    .from("payments")
    .select("status")
    .eq("proposal_id", proposal?.id ?? "");

  const paymentCaptured = (payments ?? []).some(
    (p) => p.status === "details_captured",
  );

  const { data: payableLines } = await supabase
    .from("proposal_line_items")
    .select("id, service:services!service_id ( billing )")
    .eq("proposal_id", proposal?.id ?? "");

  const nothingPayable = (payableLines ?? []).every(
    (line) =>
      (line.service as unknown as { billing?: string } | null)?.billing ===
      "in_kind",
  );

  const signed =
    proposal?.status === "signed" || proposal?.status === "intake_complete";

  if (
    proposalError ||
    !proposal ||
    !(paymentCaptured || (signed && nothingPayable))
  ) {
    console.error(
      "Error loading proposal:",
      proposalError,
      proposal,
      paymentCaptured,
    );
    return (
      <div className="flex h-dvh flex-col items-center justify-center bg-lyp-black px-6 text-center">
        <h1 className="font-heading text-4xl text-lyp-cherry mb-4">
          {resolveCopy("intake", "linkNotFoundTitle", intakeCopy)}
        </h1>
        <p className="font-body text-lyp-white/60 max-w-sm">
          {resolveCopy("intake", "linkNotFoundBody", intakeCopy)}
        </p>
      </div>
    );
  }

  const clientObj = proposal.client as unknown as {
    id: string;
    name: string;
    email: string | null;
  } | null;
  const venueObj = proposal.venue as unknown as {
    id: string;
    name: string;
    state_id: string;
  } | null;

  const proposalData: ProposalData = {
    id: proposal.id,
    token: proposal.token,
    status: proposal.status,
    discountExpiresAt: proposal.discount_expires_at,
    discountStartsAt:
      (proposal as { discount_starts_at?: string | null }).discount_starts_at ??
      null,
    discountTimerActive: proposal.discount_timer_active ?? false,
    signedAt: proposal.signed_at ?? null,
    // Onboarding has its own resume, on the form's own steps.
        lastPage: null,
        furthestPage: null,
    clientName: clientObj?.name ?? "Client",
    // The person. `contact_name` is legacy: records made before the client
    // record became the person still carry them there.
    contactName:
      (clientObj as { contact_name?: string | null } | null)?.contact_name ??
      clientObj?.name ??
      null,
    // What the onboarding form fills its email questions with. The signer's
    // address wins: by this point they have signed, and that is the address
    // they chose to be reached on.
    clientEmail:
      (proposal as { signer_email?: string | null }).signer_email ??
      clientObj?.email ??
      null,
    venueName: venueObj?.name ?? "Venue",
  };

  const { data: signedSelections } = await getProposalLineItems(proposal.id);

  const selections = (signedSelections ?? []).map((s) => ({
    serviceId: s.service_id,
    tierId: s.service_tier_id,
  }));

  // 3. Fetch services (needed for condition evaluation)
  const { data: services, error: servicesError } =
    await getServices<ServiceWithTiersWithInclusionsWithObligationsWithDisclaimers>(
      `id, slug, name, billing, term, target_price_cents,
       discount_pct, discount_window_hours, price_display_period,
       requires_other_service, required_service_ids, sequence, billing_cycle_months,
       service_tiers ( id, slug, name, target_price_cents, sequence, billing_cycle_months ),
       service_inclusions ( id, text, sequence ),
       service_client_obligations ( id, text, sequence ),
       service_disclaimers ( id, text, sequence )`,
    );

  if (servicesError || !services || services.length === 0) {
    console.error("Error loading services:", servicesError);
    return (
      <div className="flex h-dvh flex-col items-center justify-center bg-lyp-black px-6 text-center">
        <h1 className="font-heading text-4xl text-lyp-cherry mb-4">
          {resolveCopy("intake", "servicesErrorTitle", intakeCopy)}
        </h1>
        <p className="font-body text-lyp-white/60 max-w-sm">
          {resolveCopy("intake", "servicesErrorBody", intakeCopy)}
        </p>
      </div>
    );
  }

  // 4. Fetch intake questions with conditions
  const { data: intakeQuestions } = await getIntakeQuestions();
  const { data: intakePageTitles } = await getIntakePageTitles();
  // 5. Fetch providers
  let providersQuery = supabase
    .from("providers")
    .select(
      "id, name, type, description, portfolio_url, price_cents, image_url, provider_states!inner(state_id, code, name)",
    )
    .order("name");

  if (venueObj?.state_id) {
    providersQuery = providersQuery.eq(
      "provider_states.state_id",
      venueObj.state_id,
    );
  }

  const { data: providersRaw } = await providersQuery;

  const intakeProviders: Provider[] = (providersRaw ?? []).map((p) => ({
    id: p.id,
    name: p.name,
    type: p.type,
    description: p.description,
    portfolio_url: p.portfolio_url,
    price_cents: p.price_cents ?? 0,
    image_url: p.image_url,
    provider_states: p.provider_states.map((ps) => ({
      states: {
        id: ps.state_id,
        code: ps.code,
        name: ps.name,
      },
    })),
  }));

  // 6. Fetch existing intake responses
  const { data: responsesRaw } = await supabase
    .from("intake_responses")
    .select("question_id, value")
    .eq("proposal_id", proposal.id);

  const intakeResponses: Record<string, unknown> = {};
  for (const r of responsesRaw ?? []) {
    intakeResponses[r.question_id] = r.value;
  }

  // 7. Is there a signed agreement to hand back at the end? Resolved the same
  // way `/api/contract/by-token` resolves it — latest contract document for
  // this proposal — so the finished screen only offers a link that works.
  const { data: contractDoc } = await supabase
    .from("documents")
    .select("file_url")
    .eq("proposal_id", proposal.id)
    .eq("type", "contract")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  // ponytail: ProposalProvider used here to give IntakePage access to selections for condition eval.
  // If intake grows, extract a lighter context.
  return (
    <div className="relative h-dvh bg-[#050203]">
      <PortalBackground />
      <div className="relative z-10 h-full">
      <ProposalProvider
        proposal={proposalData}
        pages={[]}
        services={services}
        initialSelections={selections}
        // The tracker in the bar below reads this: without it the payment
        // stage would sit open on the one screen that proves it is closed.
        paymentCaptured={paymentCaptured || nothingPayable}
        pageCopy={{ intake: intakeCopy }}
        agreement={{
          termsClauses: [],
          postSignatureText: agreementSettings.postSignatureText,
          portalCopy: agreementSettings.portalCopy,
          // The end-of-journey screen offers the full terms, so it needs the
          // same answer the signing page got: a file to save, or a page to
          // open. `termsClauses` is empty here on purpose — this screen never
          // lists them — so the clause count comes from the settings.
          termsKind: resolveTermsTarget({
            termsDocumentUrl: agreementSettings.termsDocumentUrl,
            termsDocumentName: agreementSettings.termsDocumentName,
            termsUrl: agreementSettings.termsUrl,
            clauseCount: agreementSettings.termsAndConditions
              .split("\n")
              .filter((line: string) => line.trim()).length,
          }).kind,
        }}
      >
        {/* The onboarding form leaves the deck behind, so the tracker comes
            with it: the client asked for the last stage, and a client who has
            just been carried here by two automatic jumps should be able to
            see that this is the end of it.

            It used to hang in a bar across the top of this shell, and the
            agency wanted one answer for all of them — "either all on the top
            margin or bottom, but consistent" — which in the deck is the bar
            along the bottom. So the form carries it there itself, in a bar it
            shares with its own Back and Continue, and this route is left to
            hand it the full height. */}
        <IntakePage
          questions={intakeQuestions}
          providers={intakeProviders}
          existingResponses={intakeResponses}
          pageTitles={intakePageTitles}
          hasContract={!!contractDoc?.file_url}
        />
      </ProposalProvider>
      </div>
    </div>
  );
}
