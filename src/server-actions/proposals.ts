"use server";

import { createClient } from "@/utils/server";
import { revalidatePath } from "next/cache";
import crypto from "crypto";
import { dispatchNotification } from "@/lib/notification-service";
import { sendProposalEmailToMake } from "@/lib/make-webhook";
import { salesRepForProposal } from "@/lib/sales-rep";
import { logAuditEvent } from "@/lib/audit-service";
import { getAppUrl } from "@/lib/app-url";
import { resolveSalesRepId } from "@/server-actions/team";
import { syncFollowUp } from "@/lib/followup-store";

export async function getProposals() {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("proposals")
      .select(
        `
        *,
        clients(id, name),
        venues(name),
        payments(status),
        intake_responses(id)
      `,
      )
      .order("created_at", { ascending: false });

    if (error) throw error;
    return { data, error: null };
  } catch (error) {
    return { data: null, error: (error as Error).message };
  }
}

export async function getProposal(id: string) {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("proposals")
      .select(
        "*, clients(*), venues(*), proposal_line_items(*, services(name), service_tiers(name)), internal_notes(*), payments(*, payment_schedules(*))",
      )
      .eq("id", id)
      .single();

    if (error) throw error;
    return { data, error: null };
  } catch (error) {
    return { data: null, error: (error as Error).message };
  }
}

export async function createProposal(data: {
  client_id: string;
  venue_id?: string;
  notes?: string;
  /** Who looks after this proposal. Defaults to whoever is creating it. */
  sales_rep_id?: string;
}) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    let authorId = user?.id;
    console.log("createProposal authorId:", authorId); // Log the authorId for debugging
    if (!authorId) {
      const { data: dbUsers } = await supabase
        .from("users")
        .select("id")
        .limit(1);
      if (dbUsers && dbUsers.length > 0) {
        authorId = dbUsers[0].id;
      }
    }

    const { data: result, error } = await supabase
      .from("proposals")
      .insert({
        client_id: data.client_id,
        venue_id: data.venue_id || null,
        status: "draft",
        token: crypto.randomUUID(),
        created_by: authorId || null,
        // The person chosen on the form, as long as they are a real member
        // of the team. Otherwise whoever is signed in.
        sales_rep_id:
          (await resolveSalesRepId(data.sales_rep_id)) ?? user?.id ?? null,
      })
      .select()
      .single();

    if (error) throw error;

    if (data.notes?.trim() && authorId) {
      await supabase.from("internal_notes").insert({
        proposal_id: result.id,
        author_id: authorId,
        content: data.notes.trim(),
      });
    }

    revalidatePath("/admin");
    return { data: result, error: null };
  } catch (error) {
    console.error("Error creating proposal:", error);
    return { data: null, error: (error as Error).message };
  }
}

export async function updateProposal(
  id: string,
  data: {
    client_id?: string;
    venue_id?: string;
    status?: "draft" | "sent" | "signed" | "superseded" | "intake_complete";
    discount_expires_at?: string;
    signed_at?: string;
    signer_email?: string;
    signer_ip?: string;
    signer_user_agent?: string;
    document_hash?: string;
    total_snapshot_cents?: number;
    notes?: string;
    /** Reassign the proposal to somebody else on the team. */
    sales_rep_id?: string;
  },
) {
  try {
    const supabase = await createClient();

    // Extract notes if present, as it goes to internal_notes rather than proposals
    const { notes, sales_rep_id, ...rest } = data;
    const proposalData: Record<string, unknown> = { ...rest };

    // Only ever written when it names a real member of the team. A bad id
    // leaves the proposal with whoever it already belongs to.
    if (sales_rep_id !== undefined) {
      const repId = await resolveSalesRepId(sales_rep_id);
      if (repId) proposalData.sales_rep_id = repId;
    }

    const { data: result, error } = await supabase
      .from("proposals")
      .update(proposalData)
      .eq("id", id)
      .select(`*, clients(id, name, email), venues(name, address)`)
      .single();

    if (error) throw error;

    if (notes !== undefined) {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      let authorId = user?.id;
      if (!authorId) {
        const { data: dbUsers } = await supabase
          .from("users")
          .select("id")
          .limit(1);
        if (dbUsers && dbUsers.length > 0) {
          authorId = dbUsers[0].id;
        }
      }

      if (authorId) {
        // Check if there is an existing internal note for this proposal
        const { data: existingNotes } = await supabase
          .from("internal_notes")
          .select("id")
          .eq("proposal_id", id)
          .order("created_at", { ascending: true })
          .limit(1);

        if (existingNotes && existingNotes.length > 0) {
          await supabase
            .from("internal_notes")
            .update({ content: notes.trim() })
            .eq("id", existingNotes[0].id);
        } else if (notes.trim()) {
          await supabase.from("internal_notes").insert({
            proposal_id: id,
            author_id: authorId,
            content: notes.trim(),
          });
        }
      }
    }

    // Only dispatch notification for status changes (not draft edits)
    if (data.status === "sent") {
      const appUrl = await getAppUrl();
      const payload = {
        clientEmail: result.clients?.email,
        clientName: result.clients?.name,
        venueName: result.venues?.name,
        venueAddress: result.venues?.address,
        portalUrl: `${appUrl}/portal/${result.token}`,
      };
      await Promise.allSettled([
        dispatchNotification("PROPOSAL_SENT", payload),
        logAuditEvent(id, "PROPOSAL_SENT", payload),
      ]);
    }

    revalidatePath("/admin");
    return { data: result, error: null };
  } catch (error) {
    return { data: null, error: (error as Error).message };
  }
}

export const sendProposal = async (proposalId: string) => {
  try {
    const supabase = await createClient();
    const { data: proposal, error: proposalErr } = await supabase
      .from("proposals")
      .select("id, token, status, clients(email, name), venues(name, address)")
      .eq("id", proposalId)
      .single();

    if (proposalErr || !proposal) {
      throw new Error(proposalErr?.message || "Proposal not found");
    }

    const proposalData = proposal;

    const appUrl = await getAppUrl();
    const clientData = Array.isArray(proposalData.clients)
      ? proposalData.clients[0]
      : proposalData.clients;
    const venueData = Array.isArray(proposalData.venues)
      ? proposalData.venues[0]
      : proposalData.venues;

    const portalUrl = `${appUrl}/portal/${proposal.token}`;
    const payload = {
      clientEmail: clientData?.email,
      clientName: clientData?.name,
      venueName: venueData?.name,
      venueAddress: venueData?.address,
      portalUrl,
    };

    // THE EMAIL ITSELF, AND IT HAS TO BE HEARD.
    //
    // This is the one notification the team waits on, so it is sent first
    // and its failure is returned rather than logged. The old path went to
    // n8n through `dispatchNotification`, which swallows everything: the
    // webhook had been answering 404 for weeks and the button still said
    // "Proposal sent".
    await sendProposalEmailToMake({
      proposalId,
      businessName: venueData?.name ?? clientData?.name ?? "",
      clientName: clientData?.name ?? "",
      clientEmail: clientData?.email ?? "",
      portalUrl,
      // A draft going out for the first time was flipped to "sent" above.
      isResend: proposalData.status !== "draft",
      // "For all of emails please always cc the sales rep."
      salesRep: await salesRepForProposal(proposalId),
    });

    // Only now is a draft a sent proposal. It used to flip before the send,
    // so a failed send still left the pipeline reading "sent".
    if (proposalData.status === "draft") {
      const { error: updateErr } = await supabase
        .from("proposals")
        .update({ status: "sent" })
        .eq("id", proposalId);
      if (updateErr) throw updateErr;
    }

    // The chase emails count from this moment. Stamps when the link first
    // went out and opens the follow-up row, or, on a resend, gives the
    // client two clear business days before the first reminder. It cannot
    // fail the send: anything that goes wrong in there is logged and the
    // hourly job picks the proposal up instead.
    await syncFollowUp(proposalId, { linkSent: true });

    // Kept alongside it, so anything still listening on the old path carries
    // on working. Neither of these can fail the send.
    await Promise.allSettled([
      dispatchNotification("PROPOSAL_SENT", payload),
      logAuditEvent(proposalId, "PROPOSAL_SENT", payload),
    ]);

    revalidatePath("/admin");
    return { data: proposal, error: null };
  } catch (error) {
    return { data: null, error: (error as Error).message };
  }
};

export async function addInternalNote(proposalId: string, content: string) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    let authorId = user?.id;
    if (!authorId) {
      const { data: dbUsers } = await supabase
        .from("users")
        .select("id")
        .limit(1);
      if (dbUsers && dbUsers.length > 0) {
        authorId = dbUsers[0].id;
      }
    }

    if (!authorId) throw new Error("No user found");

    const { data, error } = await supabase
      .from("internal_notes")
      .insert({
        proposal_id: proposalId,
        author_id: authorId,
        content: content.trim(),
      })
      .select()
      .single();

    if (error) throw error;

    revalidatePath("/admin");
    return { data, error: null };
  } catch (error) {
    console.error("Error adding internal note:", error);
    return { data: null, error: (error as Error).message };
  }
}

/**
 * Creates the next version of a proposal — what the agency calls "create new
 * version" and the database still calls superseding.
 *
 * The old proposal is closed off, and the new draft records both where it sits
 * in the chain (`version`) and which proposal it replaces (`supersedes_id`),
 * so the list can show one row per deal with its version beside it.
 */
export async function supersedeProposal(
  oldProposalId: string,
  data: {
    client_id: string;
    venue_id?: string;
    notes?: string;
    /** Who looks after the new version. Defaults to whoever had the old one. */
    sales_rep_id?: string;
  },
) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    let authorId = user?.id;
    if (!authorId) {
      const { data: dbUsers } = await supabase
        .from("users")
        .select("id")
        .limit(1);
      if (dbUsers && dbUsers.length > 0) {
        authorId = dbUsers[0].id;
      }
    }

    // Mark old proposal as superseded
    const { error: updateError } = await supabase
      .from("proposals")
      .update({ status: "superseded" })
      .eq("id", oldProposalId);

    if (updateError) throw updateError;

    // A replaced proposal must not go on being chased. The hourly job would
    // stop it too, but not before it might have sent one more reminder for
    // a deal the client has been told is out of date. Never throws.
    await syncFollowUp(oldProposalId);

    // Cancel pending payment schedules for the old proposal
    const { data: oldPayments } = await supabase
      .from("payments")
      .select("id")
      .eq("proposal_id", oldProposalId);

    if (oldPayments && oldPayments.length > 0) {
      const paymentIds = oldPayments.map((p: { id: string }) => p.id);
      await supabase
        .from("payment_schedules")
        .update({ status: "cancelled" })
        .in("payment_id", paymentIds)
        .in("status", ["pending", "scheduled"]);
    }

    // The countdown belongs to the deal too, so a replacement keeps the window.
    // The version comes from the same read: the new proposal is the next one
    // in the chain, and points back at the one it replaces.
    const { data: previous } = await supabase
      .from("proposals")
      .select(
        "discount_timer_active, discount_starts_at, discount_expires_at, version, sales_rep_id",
      )
      .eq("id", oldProposalId)
      .single();

    // Proposals written before versions existed have no number of their own,
    // so they count as v1 and their replacement becomes v2.
    const previousVersion = Number(previous?.version);
    const version =
      Number.isFinite(previousVersion) && previousVersion >= 1
        ? previousVersion + 1
        : 2;

    // Create new draft proposal
    const { data: result, error: insertError } = await supabase
      .from("proposals")
      .insert({
        client_id: data.client_id,
        venue_id: data.venue_id || null,
        status: "draft",
        token: crypto.randomUUID(),
        created_by: authorId || null,
        // A new version stays with the same person unless the form says
        // otherwise.
        sales_rep_id:
          (await resolveSalesRepId(data.sales_rep_id)) ??
          previous?.sales_rep_id ??
          user?.id ??
          null,
        supersedes_id: oldProposalId,
        version,
        discount_timer_active: previous?.discount_timer_active ?? false,
        discount_starts_at: previous?.discount_starts_at ?? null,
        discount_expires_at: previous?.discount_expires_at ?? null,
      })
      .select()
      .single();

    if (insertError) throw insertError;

    if (data.notes?.trim() && authorId) {
      await supabase.from("internal_notes").insert({
        proposal_id: result.id,
        author_id: authorId,
        content: data.notes.trim(),
      });
    } else {
      // Notes are written after signing now, so carry the old version's
      // across rather than losing them when a proposal is superseded.
      const { data: oldNotes } = await supabase
        .from("internal_notes")
        .select("author_id, content")
        .eq("proposal_id", oldProposalId);

      if (oldNotes && oldNotes.length > 0) {
        await supabase.from("internal_notes").insert(
          oldNotes.map((note: { author_id: string; content: string }) => ({
            proposal_id: result.id,
            author_id: note.author_id,
            content: note.content,
          })),
        );
      }
    }

    // Tailoring belongs to the deal, not the version: carry hidden sections
    // and custom discounts across so replacing a proposal doesn't reset them.
    const { data: oldSettings, error: readSettingsError } = await supabase
      .from("proposal_page_settings")
      .select("page_id, visible, discount_pct")
      .eq("proposal_id", oldProposalId);

    if (readSettingsError) throw readSettingsError;

    if (oldSettings && oldSettings.length > 0) {
      const { error: settingsError } = await supabase
        .from("proposal_page_settings")
        .insert(
          oldSettings.map(
            (setting: {
              page_id: string;
              visible: boolean | null;
              discount_pct: number | null;
            }) => ({
              proposal_id: result.id,
              page_id: setting.page_id,
              visible: setting.visible,
              discount_pct: setting.discount_pct,
            }),
          ),
        );
      if (settingsError) throw settingsError;
    }

    revalidatePath("/admin");
    return { data: result, error: null };
  } catch (error) {
    return { data: null, error: (error as Error).message };
  }
}

export async function getProposalLineItems<T extends ProposalLineItem>(
  proposalId: string,
  selectQuery = "*",
): Promise<{
  data: T[];
  error: string | null;
}> {
  try {
    const supabase = await createClient();
    const { data: proposalLineItems, error } = await supabase
      .from("proposal_line_items")
      .select(selectQuery)
      .eq("proposal_id", proposalId);

    if (error) throw error;

    return { data: proposalLineItems as unknown as T[], error: null };
  } catch (error) {
    return { data: [], error: (error as Error).message };
  }
}
