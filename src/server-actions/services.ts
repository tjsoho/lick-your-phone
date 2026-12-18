"use server";

import { createClient } from "@/utils/server";
import { revalidatePath } from "next/cache";

export async function getServices<T = ServiceWithTiers>(
  selectQuery = "*, service_tiers(*)",
): Promise<{
  data: T[];
  error: string | null;
}> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("services")
      .select(selectQuery)
      .order("sequence");

    if (error) throw error;
    return { data: data as T[], error: null };
  } catch (error) {
    return { data: [], error: (error as Error).message };
  }
}

export async function getService(slug: string) {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("services")
      .select(
        "*, service_tiers(*), service_inclusions(*), service_client_obligations(*), service_disclaimers(*), pages(id, visible)",
      )
      .eq("slug", slug)
      .single();

    if (error) throw error;
    return { data, error: null };
  } catch (error) {
    return { data: null, error: (error as Error).message };
  }
}

/**
 * Just the client-facing text of a service — name, term and its three lists —
 * for editors that sit outside the service record and leave pricing alone.
 */
export async function getServiceText(slug: string) {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("services")
      .select(
        `id, slug, name, term,
         service_inclusions ( id, text, sequence ),
         service_client_obligations ( id, text, sequence ),
         service_disclaimers ( id, text, sequence )`,
      )
      .eq("slug", slug)
      .single();

    if (error) throw error;
    return {
      data: data as {
        id: string;
        slug: string;
        name: string;
        term: string | null;
        service_inclusions: ServiceInclusion[];
        service_client_obligations: ServiceObligation[];
        service_disclaimers: ServiceDisclaimer[];
      },
      error: null,
    };
  } catch (error) {
    return { data: null, error: (error as Error).message };
  }
}

export async function createService(data: {
  slug: string;
  name: string;
  template?: string;
  billing: "one_off" | "recurring_monthly" | "in_kind";
  term?: string;
  target_price_cents?: number;
  discount_pct?: number;
  discount_window_hours?: number;
  price_display_period?: string;
  requires_other_service?: boolean;
  required_service_ids?: string[] | null;
  sequence?: number;
}) {
  try {
    const supabase = await createClient();
    const { data: result, error } = await supabase
      .from("services")
      .insert(data)
      .select()
      .single();

    if (error) throw error;
    revalidatePath("/admin");
    return { data: result, error: null };
  } catch (error) {
    return { data: null, error: (error as Error).message };
  }
}

export async function updateService(
  id: string,
  data: {
    slug?: string;
    name?: string;
    template?: string;
    billing?: "one_off" | "recurring_monthly" | "in_kind";
    // null clears it; undefined leaves it as it is.
    term?: string | null;
    target_price_cents?: number;
    discount_pct?: number;
    discount_window_hours?: number;
    price_display_period?: string;
    requires_other_service?: boolean;
    required_service_ids?: string[] | null;
    sequence?: number;
  },
) {
  try {
    const supabase = await createClient();
    const { data: result, error } = await supabase
      .from("services")
      // updated_at has no trigger behind it, so it is only right if it is
      // written here. Without it a service edited today still read July.
      .update({ ...data, updated_at: new Date().toISOString() })
      .eq("id", id)
      .select()
      .single();

    if (error) throw error;
    revalidatePath("/admin");
    return { data: result, error: null };
  } catch (error) {
    return { data: null, error: (error as Error).message };
  }
}

/**
 * What stands in the way of deleting a service, worked out before anyone is
 * asked to confirm, so the question on screen is the right one.
 *
 * - `unsignedProposalCount`: draft or sent proposals with it on them. Those
 *   block the delete too; if they are tests they can be deleted first.
 * - `proposalCount`: signed proposals with this service on them. Those are
 *   records of what a client agreed to, so the service can't be deleted, only
 *   hidden from new proposals.
 * - `intakeQuestions`: onboarding questions that only show to clients who buy
 *   this service. Deleting it would leave them pointing at nothing.
 */
export async function getServiceDeleteCheck(id: string) {
  try {
    const supabase = await createClient();

    const { data: lineItems, error: lineError } = await supabase
      .from("proposal_line_items")
      .select("proposal_id, proposals!proposal_id ( status, signed_at )")
      .eq("service_id", id);
    if (lineError) throw lineError;

    const { data: conditions, error: condError } = await supabase
      .from("intake_conditions")
      .select("intake_questions!question_id ( field_label )")
      .eq("condition_service_id", id);
    if (condError) throw condError;

    const signedIds = new Set<string>();
    const unsignedIds = new Set<string>();
    for (const row of lineItems ?? []) {
      const p = row.proposals as unknown as
        | { status: string | null; signed_at: string | null }
        | null;
      const unsigned =
        !!p &&
        !p.signed_at &&
        ["draft", "sent", "superseded"].includes(p.status ?? "");
      (unsigned ? unsignedIds : signedIds).add(row.proposal_id as string);
    }
    const proposalCount = signedIds.size;
    const unsignedProposalCount = unsignedIds.size;
    const intakeQuestions = Array.from(
      new Set(
        (conditions ?? [])
          .map(
            (row) =>
              (row.intake_questions as unknown as { field_label: string } | null)
                ?.field_label,
          )
          .filter((label): label is string => !!label),
      ),
    );

    return {
      data: { proposalCount, unsignedProposalCount, intakeQuestions },
      error: null,
    };
  } catch (error) {
    return { data: null, error: (error as Error).message };
  }
}

/**
 * Deletes a service no proposal uses, with its tiers, lists, slide and
 * that slide's per-proposal settings, all in one database transaction
 * (`delete_unused_service`). It refuses, and changes nothing, if the service
 * turns out to be in use.
 */
export async function deleteService(id: string) {
  try {
    const supabase = await createClient();
    const { error } = await supabase.rpc("delete_unused_service", {
      p_service_id: id,
    });

    if (error) {
      if (error.message.includes("service_in_use")) {
        return {
          data: null,
          error:
            "This service is on a proposal, so it can't be deleted. Delete any test proposals that use it first, or hide it from proposals instead.",
        };
      }
      if (error.message.includes("service_has_intake_conditions")) {
        return {
          data: null,
          error:
            "Some onboarding questions only show to clients who buy this service. Change those questions first, or hide the service instead.",
        };
      }
      throw error;
    }

    revalidatePath("/admin");
    return { data: true, error: null };
  } catch (error) {
    return { data: null, error: (error as Error).message };
  }
}

/**
 * Takes a service out of proposals, or puts it back, without deleting
 * anything. It switches the service's slide off for every proposal, the same
 * switch as on the Pages screen. Signed proposals keep their record of it.
 */
export async function setServiceHidden(id: string, hidden: boolean) {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("pages")
      .update({ visible: !hidden, updated_at: new Date().toISOString() })
      .eq("service_id", id)
      .select("id, visible");

    if (error) throw error;
    if (!data || data.length === 0) {
      return {
        data: null,
        error: "This service has no slide in the proposal, so there is nothing to hide.",
      };
    }

    revalidatePath("/admin");
    return { data, error: null };
  } catch (error) {
    return { data: null, error: (error as Error).message };
  }
}

export async function updateServiceInclusions(
  serviceId: string,
  inclusions: { text: string; sequence: number }[],
) {
  try {
    const supabase = await createClient();

    const { error: deleteError } = await supabase
      .from("service_inclusions")
      .delete()
      .eq("service_id", serviceId);

    if (deleteError) throw deleteError;

    if (inclusions.length > 0) {
      const { error: insertError } = await supabase
        .from("service_inclusions")
        .insert(
          inclusions.map((i) => ({
            service_id: serviceId,
            text: i.text,
            sequence: i.sequence,
          })),
        );

      if (insertError) throw insertError;
    }

    revalidatePath("/admin");
    return { data: true, error: null };
  } catch (error) {
    return { data: null, error: (error as Error).message };
  }
}

export async function updateServiceObligations(
  serviceId: string,
  obligations: { text: string; sequence: number }[],
) {
  try {
    const supabase = await createClient();

    const { error: deleteError } = await supabase
      .from("service_client_obligations")
      .delete()
      .eq("service_id", serviceId);

    if (deleteError) throw deleteError;

    if (obligations.length > 0) {
      const { error: insertError } = await supabase
        .from("service_client_obligations")
        .insert(
          obligations.map((o) => ({
            service_id: serviceId,
            text: o.text,
            sequence: o.sequence,
          })),
        );

      if (insertError) throw insertError;
    }

    revalidatePath("/admin");
    return { data: true, error: null };
  } catch (error) {
    return { data: null, error: (error as Error).message };
  }
}

export async function updateServiceDisclaimers(
  serviceId: string,
  disclaimers: { text: string; sequence: number }[],
) {
  try {
    const supabase = await createClient();

    const { error: deleteError } = await supabase
      .from("service_disclaimers")
      .delete()
      .eq("service_id", serviceId);

    if (deleteError) throw deleteError;

    if (disclaimers.length > 0) {
      const { error: insertError } = await supabase
        .from("service_disclaimers")
        .insert(
          disclaimers.map((d) => ({
            service_id: serviceId,
            text: d.text,
            sequence: d.sequence,
          })),
        );

      if (insertError) throw insertError;
    }

    revalidatePath("/admin");
    return { data: true, error: null };
  } catch (error) {
    return { data: null, error: (error as Error).message };
  }
}
