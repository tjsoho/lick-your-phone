"use client";

import { discountedCents, fullPriceCents } from "@/lib/pricing";
import { servicePeriod } from "@/lib/selection-pricing";
import { cn } from "@/lib/utils";

/**
 * WHAT THE CLIENT WILL ACTUALLY SEE, NEXT TO THE BOX YOU TYPE IN.
 *
 * A price is stored as the OFFER price whenever the service has a standing
 * discount, and the client is shown the full price worked out from it unless
 * the proposal's offer timer is running. Nothing on the form said so. Sofia
 * typed $486.25 for Meta Digital Ads at 20% off and the slide read $608:
 * "We have changed tiered pricing services, but it seems to not be reflected
 * in the proposal." The sums were right. The screen just never told her.
 *
 * So every price box now says, live as it is typed, the figure the slide
 * shows and the figure it shows while the offer runs. It uses the same
 * functions the portal prices with, and rounds to whole dollars the way the
 * slide does, so the two cannot disagree.
 */

export type PricingContext = {
  /** The service's standing discount as a fraction (0.2 is 20%), or null. */
  discountPct: number | null;
  billing: "one_off" | "recurring_monthly" | "in_kind" | null;
  /** "week", or anything else for monthly. */
  pricePeriod: string | null;
};

const wholeDollars = (cents: number) =>
  new Intl.NumberFormat("en-AU", {
    style: "currency",
    currency: "AUD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(cents / 100);

/** True when the standing discount actually changes what clients see. */
export function hasStandingDiscount(pct: number | null | undefined) {
  return pct != null && pct > 0 && pct < 1;
}

/** "Offer price" when a discount is set, otherwise just "Price". */
export function priceFieldLabel(pct: number | null | undefined) {
  return hasStandingDiscount(pct)
    ? "Offer price (AUD, before GST)"
    : "Price (AUD, before GST)";
}

function cadence(pricing: PricingContext) {
  const period = servicePeriod({
    billing: pricing.billing,
    price_display_period: pricing.pricePeriod,
  });
  if (period === "week") return " + GST per week";
  if (period === "month") return " + GST per month";
  return " + GST, paid once";
}

/** The two figures in one short line, for a table cell. */
export function clientPriceShort(cents: number, pricing: PricingContext) {
  if (pricing.billing === "in_kind") return "Complimentary";
  const full = fullPriceCents(cents, pricing.discountPct);
  return wholeDollars(full);
}

export default function ClientPricePreview({
  cents,
  pricing,
  className,
}: {
  /** What is in the box, in cents. Null while the box can't be read. */
  cents: number | null;
  pricing: PricingContext;
  className?: string;
}) {
  const boxClasses = cn(
    "mt-2 rounded-xl border border-[#EFE6E6] bg-[#FBF8F8] px-3.5 py-2.5 font-body text-[12px] leading-relaxed text-[#6B5A5A]",
    className,
  );

  if (pricing.billing === "in_kind") {
    return (
      <p className={boxClasses}>
        Clients see <strong className="text-lyp-black">Complimentary</strong>.
        They are not charged, whatever price is entered here.
      </p>
    );
  }

  if (cents == null || !Number.isFinite(cents)) {
    return <p className={boxClasses}>Type a price to see what clients see.</p>;
  }

  const pct = pricing.discountPct;
  const full = fullPriceCents(cents, pct);
  const per = cadence(pricing);

  if (hasStandingDiscount(pct)) {
    const offer = discountedCents(full, pct);
    const pctText = Math.round((pct as number) * 100);
    return (
      <div className={boxClasses}>
        <p>
          Clients see{" "}
          <strong className="text-lyp-black">
            {wholeDollars(full)}
            {per}
          </strong>
          .
        </p>
        <p className="mt-1">
          While the proposal&rsquo;s offer timer is running they see{" "}
          <strong className="text-lyp-black">{wholeDollars(offer)}</strong> (
          {pctText}% off).
        </p>
        <p className="mt-1 text-[11px] text-[#867474]">
          Because this service has a {pctText}% discount, the price you type is
          the offer price. The full price is worked out from it. To type the
          full price instead, set the discount to 0.
        </p>
      </div>
    );
  }

  return (
    <div className={boxClasses}>
      <p>
        Clients see{" "}
        <strong className="text-lyp-black">
          {wholeDollars(full)}
          {per}
        </strong>
        .
      </p>
      <p className="mt-1 text-[11px] text-[#867474]">
        {pct != null && pct >= 1
          ? "A discount of 100% or more is ignored here, so this is the price everyone sees. To give a service away, mark it complimentary on that proposal."
          : "This service has no discount, so this is the price everyone sees. A proposal can still give its own discount while its offer timer runs."}
      </p>
    </div>
  );
}
