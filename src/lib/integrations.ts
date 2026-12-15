import { dispatchNotification } from "./notification-service";
import {
  sendContractToMake,
  sendOnboardingSubmittedToMake,
  agreementUrlForMake,
  sendOnboardingToMake,
} from "./make-webhook";
import { logAuditEvent } from "./audit-service";
import { getAppUrl } from "./app-url";
import { prepareXeroRequest } from "./xero-contact";
import { salesRepForProposal } from "./sales-rep";

interface IntegrationContext {
  proposalId: string;
  /** Whose Xero contact to ask Make for. Absent only on very old callers. */
  clientId?: string | null;
  clientName: string;
  clientSlug: string;
  venueName: string;
  venueAddress: string;
  /** Set on the client record by the team. Empty until somebody fills it in. */
  abn?: string | null;
  signerEmail: string;
  totalCents: number;
  lineItems: Array<{
    serviceName: string;
    priceCents: number;
    billing: string;
  }>;
  documentUrl: string;
  documentHash: string;
}

export async function onProposalSigned(ctx: IntegrationContext) {
  const appUrl = await getAppUrl();
  const payload = {
    client: {
      clientName: ctx.clientName,
      clientEmail: ctx.signerEmail,
      portalUrl: `${appUrl}/portal/${ctx.proposalId}`,
      venueName: ctx.venueName,
      venueAddress: ctx.venueAddress,
    },
    proposalId: ctx.proposalId,
    contractUrl: ctx.documentUrl,
    totalAmount: ctx.totalCents,
    intakeUrl: `${appUrl}/portal/${ctx.proposalId}`,
    services: ctx.lineItems.map((li) => ({
      name: li.serviceName,
      billing: li.billing,
      term: null,
    })),
    signerEmail: ctx.signerEmail,
  };

  // A new client gets their Xero contact made now, at signing, so Pinch has
  // pulled it in as a customer by the time they reach the bank details form.
  // Null for a client who already has one. Never throws.
  const xero = await prepareXeroRequest(ctx.clientId, {
    signerEmail: ctx.signerEmail,
  });

  // Copied in on the "client has signed" email. Never throws.
  const salesRep = await salesRepForProposal(ctx.proposalId);

  await Promise.allSettled([
    dispatchNotification("PROPOSAL_SIGNED", payload),
    logAuditEvent(ctx.proposalId, "PROPOSAL_SIGNED", payload),
    // Make's contract scenario, which can no longer read PandaDoc and so
    // needs the whole signed picture handed to it.
    sendContractToMake({
      proposalId: ctx.proposalId,
      clientName: ctx.clientName,
      venueName: ctx.venueName,
      venueAddress: ctx.venueAddress,
      abn: ctx.abn,
      signerEmail: ctx.signerEmail,
      totalCents: ctx.totalCents,
      signedAt: new Date().toISOString(),
      contractUrl: ctx.documentUrl,
      intakeUrl: `${appUrl}/portal/${ctx.proposalId}`,
      lineItems: ctx.lineItems,
      xero,
      salesRep,
    }),
  ]);
}

export async function onIntakeCompleted(params: {
  proposalId: string;
  proposalToken: string;
  clientName: string;
  clientEmail: string;
  venueAddress: string;
  venueName: string;
  isEdit: boolean;
  assets: string[];
  /** The signed PDF itself, where one is on file, for attaching to the email. */
  agreementFileUrl?: string | null;
}) {
  const appUrl = await getAppUrl();
  const payload = {
    client: {
      clientName: params.clientName,
      clientEmail: params.clientEmail,
      portalUrl: `${appUrl}/portal/${params.proposalToken}`,
      venueName: params.venueName,
      venueAddress: params.venueAddress,
    },
    intakeUrl: `${appUrl}/admin/proposals/${params.proposalId}/intake`,
    // The client's own two copies, by token — the same addresses the All
    // Done screen hands them, so the email and the screen can never disagree
    // about what they were given.
    agreementUrl: `${appUrl}/api/contract/by-token/${params.proposalToken}`,
    agreementFileUrl: params.agreementFileUrl ?? null,
    responsesUrl: `${appUrl}/api/intake/${params.proposalToken}`,
    proposalId: params.proposalId,
    isEdit: params.isEdit,
    assets: params.assets,
  };

  // Copied in on the welcome, payment and sign-off emails. Never throws.
  const salesRep = await salesRepForProposal(params.proposalId);

  await Promise.allSettled([
    dispatchNotification("INTAKE_COMPLETED", payload),
    logAuditEvent(params.proposalId, "INTAKE_COMPLETED", payload),
    // THE CLIENT'S TWO EMAILS, AND NOTHING ELSE.
    //
    // Drive, ClickUp and the Slack post used to go at the same moment,
    // which told the team a client was finished before anyone had read
    // their answers. Those now wait for sign-off; see `onProposalSignedOff`.
    sendOnboardingSubmittedToMake({
      proposalId: params.proposalId,
      businessName: params.venueName,
      clientName: params.clientName,
      clientEmail: params.clientEmail,
      venueAddress: params.venueAddress,
      agreementUrl: agreementUrlForMake(
        appUrl,
        params.proposalToken,
        params.agreementFileUrl,
      ),
      responsesUrl: payload.responsesUrl,
      intakeUrl: `${appUrl}/portal/${params.proposalToken}`,
      assets: params.assets,
      isEdit: params.isEdit,
      signOffUrl: `${appUrl}/admin/proposals/${params.proposalId}`,
      salesRep,
    }),
  ]);
}

/**
 * SALES HAS READ THE FORM AND SIGNED IT OFF.
 *
 * Everything internal happens here rather than on submission: the Drive
 * upload, the ClickUp tasks and their statuses, and the Slack post that
 * tells the team there is a new client. Their notes ride along with it, so
 * the marketing team opens a task that already says what the deal is.
 */
export async function onProposalSignedOff(params: {
  proposalId: string;
  proposalToken: string;
  clientName: string;
  clientEmail: string;
  venueAddress: string;
  venueName: string;
  assets: string[];
  agreementFileUrl?: string | null;
  /** What sales wants the marketing team to know. May be empty. */
  notes: string;
}) {
  const appUrl = await getAppUrl();
  /**
   * `allow_empty` because the team can now sign a client off before their
   * onboarding form comes back. Make fetches this as a file before it does
   * anything else, so a 404 here would stop the whole run. With the flag it
   * gets a one-line document saying the form is still outstanding, and the
   * rest of the automation carries on. The client's own copy, sent from
   * `onIntakeCompleted`, never carries it.
   */
  const responsesUrl = `${appUrl}/api/intake/${params.proposalToken}?allow_empty=1`;
  const salesRep = await salesRepForProposal(params.proposalId);

  await Promise.allSettled([
    logAuditEvent(params.proposalId, "PROPOSAL_SIGNED_OFF", {
      notes: params.notes,
    }),
    sendOnboardingToMake({
      proposalId: params.proposalId,
      businessName: params.venueName,
      clientName: params.clientName,
      clientEmail: params.clientEmail,
      venueAddress: params.venueAddress,
      agreementUrl: agreementUrlForMake(
        appUrl,
        params.proposalToken,
        params.agreementFileUrl,
      ),
      responsesUrl,
      intakeUrl: `${appUrl}/portal/${params.proposalToken}`,
      assets: params.assets,
      isEdit: false,
      notes: params.notes,
      salesRep,
    }),
  ]);
}
