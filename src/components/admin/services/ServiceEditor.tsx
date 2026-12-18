"use client";

import { useState, type ComponentProps } from "react";
import ServiceForm from "@/components/admin/ServiceForm";
import ServiceTiersSection from "./ServiceTiersSection";
import type { PricingContext } from "./ClientPricePreview";

type ServiceFormService = NonNullable<
  ComponentProps<typeof ServiceForm>["service"]
>;

/**
 * The service form and its pricing tiers side by side, sharing what the
 * client-price previews need: the discount, billing and cadence as they are
 * typed on the form, so a tier says the right figure before anything saves.
 */
export default function ServiceEditor({
  service,
  otherServices,
}: {
  service: ServiceFormService;
  otherServices: { id: string; name: string; hidden?: boolean }[];
}) {
  const [pricing, setPricing] = useState<PricingContext>({
    discountPct: service.discount_pct ?? null,
    billing: service.billing ?? null,
    pricePeriod: service.price_display_period ?? null,
  });
  const [tierCount, setTierCount] = useState(0);

  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3">
      <div
        className="animate-rise lg:col-span-2"
        style={{ animationDelay: "80ms" }}
      >
        <ServiceForm
          service={service}
          otherServices={otherServices}
          onPricingChange={setPricing}
          tierCount={tierCount}
        />
      </div>
      <div
        className="animate-rise lg:col-span-1"
        style={{ animationDelay: "140ms" }}
      >
        <ServiceTiersSection
          serviceId={service.id}
          pricing={pricing}
          onTierCountChange={setTierCount}
        />
      </div>
    </div>
  );
}
