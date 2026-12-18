"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import {
  Check,
  ChevronDown,
  ChevronUp,
  EyeOff,
  Loader2,
  Plus,
  Trash2,
} from "lucide-react";
import {
  createService,
  updateService,
  deleteService,
  getServiceDeleteCheck,
  setServiceHidden,
  updateServiceInclusions,
  updateServiceObligations,
  updateServiceDisclaimers,
} from "@/server-actions/services";
import { createSlug } from "@/utils/create-slug";
import { useAutosave } from "@/hooks/use-autosave";
import SaveStatusBadge from "@/components/admin/SaveStatusBadge";
import { cn } from "@/lib/utils";
import ClientPricePreview, {
  hasStandingDiscount,
  priceFieldLabel,
  type PricingContext,
} from "@/components/admin/services/ClientPricePreview";

interface ListItem {
  text: string;
  sequence: number;
}

interface ServiceFormData {
  name: string;
  slug: string;
  billing: "one_off" | "recurring_monthly" | "in_kind";
  term: string;
  target_price_dollars: number;
  discount_pct_display: number;
  discount_window_hours: number;
  price_display_period: string;
  sequence: number;
  requires_other_service: boolean;
}

interface ServiceFormProps {
  service?: {
    id: string;
    slug: string;
    name: string;
    billing: "one_off" | "recurring_monthly" | "in_kind";
    term?: string;
    target_price_cents?: number;
    discount_pct?: number;
    discount_window_hours?: number;
    price_display_period?: string;
    requires_other_service?: boolean;
    required_service_ids?: string[] | null;
    sequence?: number;
    /** The service's slide, if it has one. Hidden means not in proposals. */
    pages?: { id: string; visible: boolean | null }[];
    service_inclusions?: { text: string; sequence: number }[];
    service_client_obligations?: { text: string; sequence: number }[];
    service_disclaimers?: { text: string; sequence: number }[];
  };
  /**
   * Every other service, for "which service does this one need". `hidden` is
   * true when its slide is hidden, the same rule as the services list badge.
   */
  otherServices?: { id: string; name: string; hidden?: boolean }[];
  /** Told whenever the discount, billing or cadence changes, for the tiers. */
  onPricingChange?: (pricing: PricingContext) => void;
  /** How many terms (tiers) the service has. Their prices replace this one. */
  tierCount?: number;
}

/** What stands in the way of a delete, once it has been checked. */
type DeleteCheck = {
  proposalCount: number;
  unsignedProposalCount: number;
  intakeQuestions: string[];
};

const EASE = "ease-brand";

const inputClasses = `w-full rounded-2xl border border-[#EFE6E6] bg-[#FBF8F8] px-4 py-2.5 font-body text-[13px] text-lyp-black outline-none transition-all duration-500 ${EASE} placeholder:text-[#9C8C8C] focus:border-lyp-cherry/30 focus:bg-lyp-white focus:shadow-[0_0_0_4px_rgba(178,38,38,0.07)]`;

const labelClasses =
  "block font-body text-[10px] font-medium uppercase tracking-[0.22em] text-[#867474]";

const errorClasses = "mt-1.5 font-body text-[11px] text-lyp-cherry";

const cardClasses = "rounded-2xl border border-[#EFE6E6] bg-lyp-white p-6";

const sectionTitleClasses =
  "font-heading text-[16px] font-bold tracking-[-0.02em] text-lyp-black";

export default function ServiceForm({
  service,
  otherServices = [],
  onPricingChange,
  tierCount = 0,
}: ServiceFormProps) {
  const router = useRouter();
  const isEditing = !!service;
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // The in-app delete panel: closed, checking, or showing what it found.
  const [deletePanel, setDeletePanel] = useState<
    null | "checking" | DeleteCheck
  >(null);
  const [hidden, setHidden] = useState(
    () =>
      (service?.pages?.length ?? 0) > 0 &&
      service!.pages!.every((page) => page.visible === false),
  );
  const hasSlide = (service?.pages?.length ?? 0) > 0;
  const [changingHidden, setChangingHidden] = useState(false);

  // Which services this one needs. Only used while the box is ticked.
  const [requiredIds, setRequiredIds] = useState<string[]>(
    service?.required_service_ids ?? [],
  );

  const [inclusions, setInclusions] = useState<ListItem[]>(
    service?.service_inclusions?.sort((a, b) => a.sequence - b.sequence) ?? []
  );
  const [obligations, setObligations] = useState<ListItem[]>(
    service?.service_client_obligations?.sort((a, b) => a.sequence - b.sequence) ?? []
  );
  const [disclaimers, setDisclaimers] = useState<ListItem[]>(
    service?.service_disclaimers?.sort((a, b) => a.sequence - b.sequence) ?? []
  );

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    formState: { errors },
  } = useForm<ServiceFormData>({
    defaultValues: {
      name: service?.name ?? "",
      slug: service?.slug ?? "",
      billing: service?.billing ?? "one_off",
      term: service?.term ?? "",
      target_price_dollars: service?.target_price_cents
        ? service.target_price_cents / 100
        : 0,
      discount_pct_display: service?.discount_pct
        ? Math.round(service.discount_pct * 100)
        : 0,
      discount_window_hours: service?.discount_window_hours ?? 0,
      // A new service is weekly, because that is how the agency sells
      // subscriptions now. An existing one keeps whatever it was set to.
      price_display_period: service
        ? (service.price_display_period ?? "")
        : "week",
      sequence: service?.sequence ?? 0,
      requires_other_service: service?.requires_other_service ?? false,
    },
  });

  watch("name");
  const formValues = watch();

  // Editing saves itself as you type. Creating still needs the button,
  // because there is nothing to save into until the service exists.
  const savedSlugRef = useRef(service?.slug ?? "");
  const { status: autosaveStatus } = useAutosave(
    { values: formValues, inclusions, obligations, disclaimers, requiredIds },
    async ({
      values,
      inclusions: incl,
      obligations: obl,
      disclaimers: disc,
      requiredIds: needs,
    }) => {
      if (!service) return { error: null };
      const { error } = await updateService(service.id, {
        name: values.name,
        slug: values.slug,
        billing: values.billing,
        term: values.term || null,
        target_price_cents: Math.round(Number(values.target_price_dollars) * 100),
        discount_pct: Number(values.discount_pct_display) / 100,
        discount_window_hours: Number(values.discount_window_hours) || undefined,
        price_display_period: values.price_display_period || undefined,
        requires_other_service: values.requires_other_service,
        required_service_ids: needs.length > 0 ? needs : null,
        sequence: Number(values.sequence),
      });
      if (error) return { error };

      // A row that has just been added is still empty; don't save blanks.
      const { error: inclError } = await updateServiceInclusions(
        service.id,
        incl
          .filter((item) => item.text.trim())
          .map((item, i) => ({ text: item.text, sequence: i })),
      );
      if (inclError) return { error: inclError };

      const { error: oblError } = await updateServiceObligations(
        service.id,
        obl
          .filter((item) => item.text.trim())
          .map((item, i) => ({ text: item.text, sequence: i })),
      );
      if (oblError) return { error: oblError };

      const { error: discError } = await updateServiceDisclaimers(
        service.id,
        disc
          .filter((item) => item.text.trim())
          .map((item, i) => ({ text: item.text, sequence: i })),
      );
      if (discError) return { error: discError };

      // The slug is this page's own address, so follow it when it changes.
      if (values.slug && values.slug !== savedSlugRef.current) {
        savedSlugRef.current = values.slug;
        router.replace(`/admin/services/${values.slug}`);
      }
      return { error: null };
    },
    {
      enabled:
        isEditing && !!formValues.name?.trim() && !!formValues.slug?.trim(),
    },
  );

  // What the client sees depends on these three, so the price boxes on this
  // page (and the tiers beside it) are told as they change.
  const discountFraction = Number.isFinite(Number(formValues.discount_pct_display))
    ? Number(formValues.discount_pct_display) / 100
    : null;
  const pricing: PricingContext = {
    discountPct: discountFraction,
    billing: formValues.billing ?? null,
    pricePeriod: formValues.price_display_period ?? null,
  };
  const pricingKey = JSON.stringify(pricing);
  const onPricingChangeRef = useRef(onPricingChange);
  onPricingChangeRef.current = onPricingChange;
  useEffect(() => {
    onPricingChangeRef.current?.(JSON.parse(pricingKey) as PricingContext);
  }, [pricingKey]);

  const targetPriceNumber = Number(formValues.target_price_dollars);
  const targetPriceCents = Number.isFinite(targetPriceNumber)
    ? Math.round(targetPriceNumber * 100)
    : null;

  function toggleRequired(id: string) {
    setRequiredIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }

  function handleNameChange(e: React.ChangeEvent<HTMLInputElement>) {
    const name = e.target.value;
    setValue("name", name);
    if (!isEditing) {
      setValue("slug", createSlug(name));
    }
  }

  async function onSubmit(data: ServiceFormData) {
    setSaving(true);
    try {
      const payload = {
        name: data.name,
        slug: data.slug,
        billing: data.billing,
        term: data.term || undefined,
        target_price_cents: Math.round(data.target_price_dollars * 100),
        discount_pct: data.discount_pct_display / 100,
        discount_window_hours: data.discount_window_hours || undefined,
        price_display_period: data.price_display_period || undefined,
        requires_other_service: data.requires_other_service,
        required_service_ids: requiredIds.length > 0 ? requiredIds : null,
        sequence: data.sequence,
      };

      if (isEditing) {
        const { error } = await updateService(service.id, payload);
        if (error) throw new Error(error);

        const { error: inclError } = await updateServiceInclusions(
          service.id,
          inclusions.map((item, i) => ({ text: item.text, sequence: i }))
        );
        if (inclError) throw new Error(inclError);

        const { error: oblError } = await updateServiceObligations(
          service.id,
          obligations.map((item, i) => ({ text: item.text, sequence: i }))
        );
        if (oblError) throw new Error(oblError);

        const { error: discError } = await updateServiceDisclaimers(
          service.id,
          disclaimers.map((item, i) => ({ text: item.text, sequence: i }))
        );
        if (discError) throw new Error(discError);

        toast.success("Service updated");
      } else {
        const { data: created, error } = await createService(payload);
        if (error) throw new Error(error);

        if (created?.id) {
          await updateServiceInclusions(
            created.id,
            inclusions.map((item, i) => ({ text: item.text, sequence: i }))
          );
          await updateServiceObligations(
            created.id,
            obligations.map((item, i) => ({ text: item.text, sequence: i }))
          );
          await updateServiceDisclaimers(
            created.id,
            disclaimers
              .filter((item) => item.text.trim())
              .map((item, i) => ({ text: item.text, sequence: i }))
          );
        }

        toast.success("Service created");
      }

      if (!isEditing) router.push("/admin/services");
    } catch (err) {
      toast.error((err as Error).message || "Something went wrong");
    } finally {
      setSaving(false);
    }
  }

  // Step one of deleting: find out what is in the way, then ask the right
  // question in the panel. Nothing is deleted until she presses the button
  // in that panel.
  async function handleDelete() {
    if (!service) return;
    setDeletePanel("checking");
    const { data, error } = await getServiceDeleteCheck(service.id);
    if (error || !data) {
      setDeletePanel(null);
      toast.error(error || "Could not check whether this service is in use");
      return;
    }
    setDeletePanel(data);
  }

  async function confirmDelete() {
    if (!service) return;
    setDeleting(true);
    try {
      const { error } = await deleteService(service.id);
      if (error) throw new Error(error);
      toast.success(`${service.name} deleted`);
      setDeletePanel(null);
      router.push("/admin/services");
    } catch (err) {
      toast.error((err as Error).message || "Failed to delete");
    } finally {
      setDeleting(false);
    }
  }

  async function changeHidden(next: boolean) {
    if (!service) return;
    setChangingHidden(true);
    const { error } = await setServiceHidden(service.id, next);
    setChangingHidden(false);
    if (error) {
      toast.error(error);
      return;
    }
    setHidden(next);
    setDeletePanel(null);
    toast.success(
      next
        ? `${service.name} is hidden from proposals`
        : `${service.name} shows in proposals again`,
    );
  }

  // List helpers
  function addItem(
    list: ListItem[],
    setList: React.Dispatch<React.SetStateAction<ListItem[]>>
  ) {
    setList([...list, { text: "", sequence: list.length }]);
  }

  function removeItem(
    index: number,
    list: ListItem[],
    setList: React.Dispatch<React.SetStateAction<ListItem[]>>
  ) {
    setList(list.filter((_, i) => i !== index));
  }

  function updateItemText(
    index: number,
    text: string,
    list: ListItem[],
    setList: React.Dispatch<React.SetStateAction<ListItem[]>>
  ) {
    const updated = [...list];
    updated[index] = { ...updated[index], text };
    setList(updated);
  }

  function moveItem(
    index: number,
    direction: "up" | "down",
    list: ListItem[],
    setList: React.Dispatch<React.SetStateAction<ListItem[]>>
  ) {
    const newIndex = direction === "up" ? index - 1 : index + 1;
    if (newIndex < 0 || newIndex >= list.length) return;
    const updated = [...list];
    [updated[index], updated[newIndex]] = [updated[newIndex], updated[index]];
    setList(updated);
  }

  function renderListSection(
    title: string,
    items: ListItem[],
    setItems: React.Dispatch<React.SetStateAction<ListItem[]>>
  ) {
    return (
      <div className={cardClasses}>
        <div className="flex items-center justify-between gap-4">
          <h2 className={sectionTitleClasses}>{title}</h2>
          <button
            title={`Add an item to ${title}`}
            type="button"
            onClick={() => addItem(items, setItems)}
            className={`group inline-flex items-center gap-1.5 font-body text-[12px] font-semibold tracking-wide text-lyp-cherry transition-opacity duration-500 ${EASE} hover:opacity-70`}
          >
            <Plus strokeWidth={1.5} className="h-3.5 w-3.5" />
            Add Item
          </button>
        </div>

        {items.length === 0 ? (
          <p className="mt-4 font-body text-[13px] text-[#6B5A5A]">
            No items yet.
          </p>
        ) : (
          <div className="mt-4 space-y-2">
            {items.map((item, index) => (
              <div key={index} className="flex items-center gap-2">
                <div className="flex flex-col">
                  <button
                    title={`Move ${title} item ${index + 1} up`}
                    type="button"
                    onClick={() => moveItem(index, "up", items, setItems)}
                    disabled={index === 0}
                    aria-label={`Move ${title} item ${index + 1} up`}
                    className={cn(
                      `rounded-full p-1 transition-colors duration-500 ${EASE}`,
                      index === 0
                        ? "cursor-not-allowed text-[#E4D8D8]"
                        : "text-[#867474] hover:text-lyp-cherry"
                    )}
                  >
                    <ChevronUp strokeWidth={1.5} className="h-3.5 w-3.5" />
                  </button>
                  <button
                    title={`Move ${title} item ${index + 1} down`}
                    type="button"
                    onClick={() => moveItem(index, "down", items, setItems)}
                    disabled={index === items.length - 1}
                    aria-label={`Move ${title} item ${index + 1} down`}
                    className={cn(
                      `rounded-full p-1 transition-colors duration-500 ${EASE}`,
                      index === items.length - 1
                        ? "cursor-not-allowed text-[#E4D8D8]"
                        : "text-[#867474] hover:text-lyp-cherry"
                    )}
                  >
                    <ChevronDown strokeWidth={1.5} className="h-3.5 w-3.5" />
                  </button>
                </div>
                <input
                  type="text"
                  value={item.text}
                  onChange={(e) => updateItemText(index, e.target.value, items, setItems)}
                  className={cn(inputClasses, "flex-1")}
                  placeholder="Item text"
                  aria-label={`${title} item ${index + 1}`}
                />
                <button
                  title={`Remove ${title} item ${index + 1}`}
                  type="button"
                  onClick={() => removeItem(index, items, setItems)}
                  aria-label={`Remove ${title} item ${index + 1}`}
                  className={`flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full border border-transparent text-[#867474] transition-all duration-500 ${EASE} hover:border-lyp-cherry/15 hover:bg-lyp-cherry/[0.04] hover:text-lyp-cherry`}
                >
                  <Trash2 strokeWidth={1.5} className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="max-w-2xl space-y-5">
      {/* Main fields */}
      <div className={cn(cardClasses, "space-y-5")}>
        <div>
          <label htmlFor="name" className={labelClasses}>
            Name
          </label>
          <input
            id="name"
            type="text"
            {...register("name", { required: "Name is required" })}
            onChange={handleNameChange}
            className={cn(inputClasses, "mt-2")}
          />
          {errors.name && <p className={errorClasses}>{errors.name.message}</p>}
        </div>

        <div>
          <label htmlFor="slug" className={labelClasses}>
            Slug
          </label>
          <input
            id="slug"
            type="text"
            {...register("slug", { required: "Slug is required" })}
            className={cn(
              inputClasses,
              "mt-2 font-mono",
              isEditing && "text-[#6B5A5A]"
            )}
            readOnly={isEditing}
          />
          {errors.slug && <p className={errorClasses}>{errors.slug.message}</p>}
        </div>

        <div>
          <label htmlFor="billing" className={labelClasses}>
            Billing
          </label>
          <select
            id="billing"
            {...register("billing", { required: "Billing is required" })}
            className={cn(inputClasses, "mt-2")}
          >
            <option value="one_off">One-off</option>
            <option value="recurring_monthly">Monthly</option>
            <option value="in_kind">In Kind</option>
          </select>
        </div>

        <div>
          <label htmlFor="term" className={labelClasses}>
            Term
          </label>
          <input
            id="term"
            type="text"
            {...register("term")}
            className={cn(inputClasses, "mt-2")}
          />
        </div>

        <div>
          <label htmlFor="target_price_dollars" className={labelClasses}>
            {priceFieldLabel(discountFraction)}
          </label>
          <input
            id="target_price_dollars"
            type="number"
            step="0.01"
            {...register("target_price_dollars", { valueAsNumber: true })}
            className={cn(inputClasses, "mt-2 tabular-nums")}
          />
          {tierCount > 0 && formValues.billing !== "in_kind" ? (
            <p className="mt-2 rounded-xl border border-[#EFE6E6] bg-[#FBF8F8] px-3.5 py-2.5 font-body text-[12px] leading-relaxed text-[#6B5A5A]">
              This service has {tierCount}{" "}
              {tierCount === 1 ? "term" : "terms"}, so clients see the term
              prices in Service Pricing Tiers instead of this one. Each term
              shows what clients see.
            </p>
          ) : (
            <ClientPricePreview cents={targetPriceCents} pricing={pricing} />
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="discount_pct_display" className={labelClasses}>
              Discount (%)
            </label>
            <input
              id="discount_pct_display"
              type="number"
              min="0"
              max="100"
              {...register("discount_pct_display", { valueAsNumber: true })}
              className={cn(inputClasses, "mt-2 tabular-nums")}
            />
            <p className="mt-1.5 font-body text-[11px] text-[#9C8C8C]">
              {hasStandingDiscount(discountFraction)
                ? "With a discount set, every price on this page is the offer price. Clients see the higher full price until a proposal's offer timer runs."
                : "Leave at 0 to type full prices. Set a discount and the prices you type become offer prices."}
            </p>
          </div>
          <div>
            <label htmlFor="discount_window_hours" className={labelClasses}>
              Discount Window (hours)
            </label>
            <input
              id="discount_window_hours"
              type="number"
              {...register("discount_window_hours", { valueAsNumber: true })}
              className={cn(inputClasses, "mt-2 tabular-nums")}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="price_display_period" className={labelClasses}>
              Price Shown As
            </label>
            {/* Two choices, not free text. A subscription is quoted by the
                week across the whole deck; the videography subscription and
                community management are the two the agency still quotes by
                the month. This used to be a text box, where anything other
                than the exact word "week" silently fell back to monthly. */}
            <select
              id="price_display_period"
              {...register("price_display_period")}
              className={cn(inputClasses, "mt-2")}
            >
              <option value="week">Per week</option>
              <option value="">Per month</option>
            </select>
            <p className="mt-1.5 font-body text-[11px] text-[#9C8C8C]">
              Ignored on a one-off service, which is shown as a single
              payment with no weekly or monthly figure.
            </p>
          </div>
          <div>
            <label htmlFor="sequence" className={labelClasses}>
              Sequence
            </label>
            <input
              id="sequence"
              type="number"
              {...register("sequence", { valueAsNumber: true })}
              className={cn(inputClasses, "mt-2 tabular-nums")}
            />
          </div>
        </div>

        <div className="rounded-2xl border border-[#EFE6E6] bg-[#FBF8F8] px-4 py-3">
          <div className="flex items-center gap-2.5">
            <input
              id="requires_other_service"
              type="checkbox"
              {...register("requires_other_service")}
              className={`h-4 w-4 rounded border-[#E4D8D8] text-lyp-cherry transition-all duration-500 ${EASE} focus:ring-2 focus:ring-lyp-cherry/30 focus:ring-offset-0`}
            />
            <label
              htmlFor="requires_other_service"
              className="font-body text-[13px] text-lyp-black"
            >
              Requires other service
            </label>
          </div>

          {formValues.requires_other_service && (
            <fieldset className="mt-3 border-t border-[#EFE6E6] pt-3">
              <legend className="font-body text-[12.5px] leading-relaxed text-[#6B5A5A]">
                Clients can only choose this service if they also choose at
                least one of the services you tick here.
              </legend>
              {otherServices.length === 0 ? (
                <p className="mt-2 font-body text-[12px] text-[#9C8C8C]">
                  There are no other services to pick from yet.
                </p>
              ) : (
                <div className="mt-2.5 grid gap-1.5 sm:grid-cols-2">
                  {otherServices.map((other) => (
                    <label
                      key={other.id}
                      className="flex cursor-pointer items-center gap-2.5 rounded-xl px-2 py-1.5 font-body text-[13px] text-lyp-black transition-colors duration-500 hover:bg-lyp-white"
                    >
                      <input
                        type="checkbox"
                        checked={requiredIds.includes(other.id)}
                        onChange={() => toggleRequired(other.id)}
                        className={`h-4 w-4 rounded border-[#E4D8D8] text-lyp-cherry transition-all duration-500 ${EASE} focus:ring-2 focus:ring-lyp-cherry/30 focus:ring-offset-0`}
                      />
                      {other.name}
                      {other.hidden && (
                        <span className="inline-block rounded-full bg-[#F2EDED] px-2 py-0.5 text-[10px] font-medium uppercase tracking-[0.14em] text-[#867474]">
                          Hidden
                        </span>
                      )}
                    </label>
                  ))}
                </div>
              )}
              <p className="mt-2.5 font-body text-[11px] text-[#9C8C8C]">
                {requiredIds.length === 0
                  ? "Nothing ticked yet, so any other service will do."
                  : "On the proposal, this service stays locked until one of these is added, with a note telling the client which."}
              </p>
            </fieldset>
          )}
        </div>
      </div>

      {/* Inclusions */}
      {renderListSection("Inclusions", inclusions, setInclusions)}

      {/* Client Obligations */}
      {renderListSection("Client Obligations", obligations, setObligations)}

      {/* Disclaimers — the small print under the slide's inclusions */}
      {renderListSection("Disclaimers", disclaimers, setDisclaimers)}

      {/* Actions */}
      <div className="flex flex-wrap items-center gap-3">
        <button
          title={isEditing ? "Save changes to this service" : "Create this service"}
          type="submit"
          disabled={saving}
          className={cn(
            `group inline-flex items-center gap-3 rounded-full bg-lyp-cherry py-1.5 pl-6 pr-1.5 font-body text-[13px] font-semibold tracking-wide text-lyp-white shadow-[0_10px_30px_-10px_rgba(178,38,38,0.5)] transition-all duration-500 ${EASE} hover:bg-[#c22e2e] active:scale-[0.985]`,
            saving && "cursor-not-allowed opacity-50",
            isEditing && "hidden"
          )}
        >
          {saving ? "Saving..." : isEditing ? "Update Service" : "Create Service"}
          <span
            className={`flex h-8 w-8 items-center justify-center rounded-full bg-lyp-white/15 transition-transform duration-500 ${EASE} group-hover:scale-105`}
          >
            {isEditing ? (
              <Check strokeWidth={1.5} className="h-4 w-4" />
            ) : (
              <Plus strokeWidth={1.5} className="h-4 w-4" />
            )}
          </span>
        </button>

        {isEditing && <SaveStatusBadge status={autosaveStatus} />}

        {isEditing && (
          <button
            title={`Delete ${service?.name ?? "this service"}. You are asked to confirm first.`}
            type="button"
            onClick={handleDelete}
            disabled={deleting || deletePanel === "checking"}
            className={cn(
              `group inline-flex items-center gap-3 rounded-full border border-lyp-cherry/15 bg-lyp-cherry/[0.04] py-1.5 pl-6 pr-1.5 font-body text-[13px] font-semibold tracking-wide text-lyp-cherry transition-all duration-500 ${EASE} hover:border-lyp-cherry/30 active:scale-[0.985]`,
              (deleting || deletePanel === "checking") &&
                "cursor-not-allowed opacity-50"
            )}
          >
            {deletePanel === "checking"
              ? "Checking..."
              : deleting
                ? "Deleting..."
                : "Delete Service"}
            <span
              className={`flex h-8 w-8 items-center justify-center rounded-full bg-lyp-cherry/[0.07] transition-transform duration-500 ${EASE} group-hover:scale-105`}
            >
              <Trash2 strokeWidth={1.5} className="h-4 w-4" />
            </span>
          </button>
        )}
      </div>

      {/* Whether the service is in proposals at all. Hiding is the safe
          alternative to deleting: nothing is lost and it can be undone. */}
      {isEditing && hasSlide && (
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3",
            hidden
              ? "border-lyp-cherry/15 bg-lyp-cherry/[0.04]"
              : "border-[#EFE6E6] bg-lyp-white"
          )}
        >
          <p className="font-body text-[12.5px] leading-relaxed text-[#6B5A5A]">
            {hidden
              ? "Hidden. It no longer appears in new proposals. A proposal that has switched it on itself still shows it."
              : "Shown in proposals."}
          </p>
          <button
            type="button"
            onClick={() => changeHidden(!hidden)}
            disabled={changingHidden}
            title={
              hidden
                ? "Put this service back into proposals"
                : "Stop this service appearing in proposals, without deleting it"
            }
            className={cn(
              `inline-flex items-center gap-1.5 font-body text-[12px] font-semibold tracking-wide text-lyp-cherry transition-opacity duration-500 ${EASE} hover:opacity-70`,
              changingHidden && "cursor-not-allowed opacity-50"
            )}
          >
            {changingHidden ? (
              <Loader2 strokeWidth={1.5} className="h-3.5 w-3.5 animate-spin" />
            ) : (
              !hidden && <EyeOff strokeWidth={1.5} className="h-3.5 w-3.5" />
            )}
            {hidden ? "Show it again" : "Hide from proposals"}
          </button>
        </div>
      )}

      {/* The delete question, asked in the app rather than a browser pop-up,
          and asked differently depending on what the check found. */}
      {service && deletePanel && deletePanel !== "checking" && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-service-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-lyp-black/40 p-4 backdrop-blur-[2px]"
        >
          <div className="w-full max-w-md rounded-3xl border border-[#EFE6E6] bg-lyp-white p-6 shadow-[0_24px_60px_-24px_rgba(61,11,17,0.35)]">
            <div className="flex items-center gap-3">
              <span className="h-px w-7 bg-lyp-cherry/30" />
              <span className="font-body text-[10px] font-medium uppercase tracking-[0.32em] text-lyp-cherry/70">
                Delete Service
              </span>
            </div>

            {deletePanel.proposalCount > 0 ||
            deletePanel.unsignedProposalCount > 0 ||
            deletePanel.intakeQuestions.length > 0 ? (
              <>
                <h3
                  id="delete-service-title"
                  className="mt-3 font-heading text-[20px] font-bold leading-[1.1] tracking-[-0.02em] text-lyp-black"
                >
                  {service.name} can&rsquo;t be deleted
                </h3>
                <div className="mt-3 space-y-2.5 font-body text-[13px] leading-relaxed text-[#6B5A5A]">
                  {deletePanel.proposalCount > 0 && (
                    <p>
                      It is on {deletePanel.proposalCount} signed{" "}
                      {deletePanel.proposalCount === 1
                        ? "proposal"
                        : "proposals"}
                      . Signed proposals keep a record of what the client
                      agreed to, so the service has to stay.
                    </p>
                  )}
                  {deletePanel.unsignedProposalCount > 0 && (
                    <p>
                      It is on {deletePanel.unsignedProposalCount}{" "}
                      {deletePanel.unsignedProposalCount === 1
                        ? "proposal that is"
                        : "proposals that are"}{" "}
                      not signed yet. If{" "}
                      {deletePanel.unsignedProposalCount === 1 ? "it is a test" : "they are tests"},
                      delete {deletePanel.unsignedProposalCount === 1 ? "it" : "them"} first in{" "}
                      <Link
                        href="/admin/proposals"
                        className="font-semibold text-lyp-cherry hover:opacity-70"
                      >
                        Proposals
                      </Link>
                      , then delete the service.
                    </p>
                  )}
                  {deletePanel.intakeQuestions.length > 0 && (
                    <div>
                      <p>
                        {deletePanel.intakeQuestions.length === 1
                          ? "This onboarding question only shows"
                          : `These ${deletePanel.intakeQuestions.length} onboarding questions only show`}{" "}
                        to clients who buy this service:
                      </p>
                      <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-lyp-black">
                        {deletePanel.intakeQuestions.map((label) => (
                          <li key={label}>{label}</li>
                        ))}
                      </ul>
                      {/* Only when nothing else stands in the way: with a
                          proposal still on it, changing the questions would
                          not be enough to let the delete through. */}
                      {deletePanel.proposalCount === 0 &&
                        deletePanel.unsignedProposalCount === 0 && (
                      <p className="mt-1.5">
                        Change{" "}
                        {deletePanel.intakeQuestions.length === 1
                          ? "it"
                          : "them"}{" "}
                        in{" "}
                        <Link
                          href="/admin/intake-questions"
                          className="font-semibold text-lyp-cherry hover:opacity-70"
                        >
                          Onboarding questions
                        </Link>{" "}
                        first if you still want to delete the service.
                      </p>
                        )}
                    </div>
                  )}
                  <p>
                    {!hasSlide
                      ? "It has no slide, so it does not appear in proposals anyway."
                      : hidden
                      ? "It is already hidden, so it does not appear in new proposals."
                      : "You can hide it instead. It stops appearing in proposals that are not signed yet, and signed proposals keep their record of it. You can show it again at any time."}
                  </p>
                </div>
                <div className="mt-5 flex flex-wrap items-center justify-end gap-2.5">
                  <button
                    type="button"
                    onClick={() => setDeletePanel(null)}
                    title="Close this and keep the service as it is"
                    className={`inline-flex items-center rounded-full border border-[#EFE6E6] bg-lyp-white px-5 py-2 font-body text-[13px] font-semibold tracking-wide text-lyp-black transition-all duration-500 ${EASE} hover:border-lyp-cherry/25 hover:text-lyp-cherry active:scale-[0.985]`}
                  >
                    {hidden || !hasSlide ? "Close" : "Cancel"}
                  </button>
                  {!hidden && hasSlide && (
                    <button
                      type="button"
                      onClick={() => changeHidden(true)}
                      disabled={changingHidden}
                      title="Stop this service appearing in proposals, without deleting it"
                      className={cn(
                        `inline-flex items-center gap-2 rounded-full bg-lyp-cherry px-5 py-2 font-body text-[13px] font-semibold tracking-wide text-lyp-white shadow-[0_10px_30px_-10px_rgba(178,38,38,0.5)] transition-all duration-500 ${EASE} hover:bg-[#c22e2e] active:scale-[0.985]`,
                        changingHidden && "cursor-not-allowed opacity-50"
                      )}
                    >
                      <EyeOff strokeWidth={1.5} className="h-4 w-4" />
                      {changingHidden ? "Hiding..." : "Hide from proposals"}
                    </button>
                  )}
                </div>
              </>
            ) : (
              <>
                <h3
                  id="delete-service-title"
                  className="mt-3 font-heading text-[20px] font-bold leading-[1.1] tracking-[-0.02em] text-lyp-black"
                >
                  Delete {service.name}?
                </h3>
                <p className="mt-3 font-body text-[13px] leading-relaxed text-[#6B5A5A]">
                  No proposal uses it. Its terms, its lists and its
                  slide are deleted with it. This cannot be undone.
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-end gap-2.5">
                  <button
                    type="button"
                    onClick={() => setDeletePanel(null)}
                    disabled={deleting}
                    title="Close this and keep the service"
                    className={`inline-flex items-center rounded-full border border-[#EFE6E6] bg-lyp-white px-5 py-2 font-body text-[13px] font-semibold tracking-wide text-lyp-black transition-all duration-500 ${EASE} hover:border-lyp-cherry/25 hover:text-lyp-cherry active:scale-[0.985]`}
                  >
                    Keep it
                  </button>
                  <button
                    type="button"
                    onClick={confirmDelete}
                    disabled={deleting}
                    title={`Delete ${service.name} for good`}
                    className={cn(
                      `inline-flex items-center gap-2 rounded-full bg-lyp-cherry px-5 py-2 font-body text-[13px] font-semibold tracking-wide text-lyp-white shadow-[0_10px_30px_-10px_rgba(178,38,38,0.5)] transition-all duration-500 ${EASE} hover:bg-[#c22e2e] active:scale-[0.985]`,
                      deleting && "cursor-not-allowed opacity-50"
                    )}
                  >
                    <Trash2 strokeWidth={1.5} className="h-4 w-4" />
                    {deleting ? "Deleting..." : "Delete service"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </form>
  );
}
