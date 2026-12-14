"use client";

import { useState } from "react";
import toast from "react-hot-toast";
import { Landmark, Link2, Loader2, Search, Unlink } from "lucide-react";
import {
  linkClientToPinchCustomer,
  searchPinchCustomers,
  unlinkClientFromPinchCustomer,
} from "@/server-actions/pinch-link";
import type { PinchCustomerSummary } from "@/lib/pinch";

const EASE = "ease-brand";

const sectionHeading =
  "font-heading text-[16px] font-bold tracking-[-0.02em] text-lyp-black";

const fieldClasses = `w-full rounded-2xl border border-[#EFE6E6] bg-[#FBF8F8] px-4 py-2.5 font-body text-[13px] text-lyp-black outline-none transition-all duration-500 ${EASE} placeholder:text-[#9C8C8C] focus:border-lyp-cherry/30 focus:bg-lyp-white focus:shadow-[0_0_0_4px_rgba(178,38,38,0.07)]`;

const smallPill = `inline-flex flex-shrink-0 items-center gap-2 rounded-full border border-[#EFE6E6] bg-lyp-white px-4 py-1.5 font-body text-[12px] font-semibold text-[#6B5A5A] transition-all duration-500 ${EASE} hover:border-lyp-cherry/25 hover:text-lyp-cherry active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-40`;

/**
 * WHICH PINCH CUSTOMER THIS CLIENT'S BANK DETAILS GO TO.
 *
 * Three states, said plainly, because the difference decides whether the
 * client ends up with one record in Pinch and Xero or two:
 *
 * - linked to the customer they already have;
 * - a customer the portal made when they saved their details;
 * - nothing yet, in which case the portal will make one unless staff link
 *   them first.
 *
 * Nothing on this card shows or touches a bank account.
 */
export default function PinchCustomerCard({
  clientId,
  clientName,
  linkedBy,
  linkedAt,
  hasXeroContact,
  customer,
  unreadable,
  mode,
  onChanged,
}: {
  clientId: string;
  clientName: string;
  linkedBy: string | null;
  linkedAt: string | null;
  hasXeroContact: boolean;
  customer: PinchCustomerSummary | null;
  unreadable: boolean;
  mode: "live" | "test";
  onChanged: () => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PinchCustomerSummary[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [unlinking, setUnlinking] = useState(false);

  const linked = Boolean(customer) || unreadable;
  const madeByPortal = linked && linkedBy === "portal" && !hasXeroContact;

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (query.trim().length < 2) return;
    setSearching(true);
    const { data, error } = await searchPinchCustomers(query);
    setSearching(false);
    if (error || !data) {
      toast.error(error ?? "Pinch could not be searched.");
      return;
    }
    setResults(data);
  }

  async function handleLink(payerId: string) {
    setBusyId(payerId);
    const { error } = await linkClientToPinchCustomer(clientId, payerId);
    setBusyId(null);
    if (error) {
      toast.error(error);
      return;
    }
    toast.success("Linked.");
    setResults(null);
    setQuery("");
    onChanged();
  }

  async function handleUnlink() {
    setUnlinking(true);
    const { error } = await unlinkClientFromPinchCustomer(clientId);
    setUnlinking(false);
    if (error) {
      toast.error(error);
      return;
    }
    toast.success("Link removed.");
    onChanged();
  }

  const linkedOn = linkedAt
    ? new Date(linkedAt).toLocaleDateString("en-AU", {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : null;

  return (
    <section className="animate-rise mt-8" style={{ animationDelay: "60ms" }}>
      <div className="mb-3.5">
        <h2 className={sectionHeading}>
          Pinch customer
          {mode === "test" && (
            <span className="ml-2 font-body text-[12px] font-medium text-[#867474]">
              test mode
            </span>
          )}
        </h2>
        <p className="mt-1 font-body text-[12px] text-[#867474]">
          Where {clientName}&apos;s bank details are saved when they fill in the
          payment step.
        </p>
      </div>

      <div className="rounded-2xl border border-[#EFE6E6] bg-lyp-white px-5 py-4">
        {linked ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-lyp-cherry/[0.08]">
                <Landmark strokeWidth={1.25} className="h-4 w-4 text-lyp-cherry" />
              </span>
              <div className="min-w-0">
                <p className="font-body text-[13px] font-semibold text-lyp-black">
                  {customer
                    ? [customer.name, customer.companyName]
                        .filter(
                          (part, i, all) => part && all.indexOf(part) === i,
                        )
                        .join(" · ")
                    : "Linked"}
                </p>
                {customer?.emailAddress && (
                  <p className="mt-0.5 font-body text-[12px] text-[#6B5A5A]">
                    {customer.emailAddress}
                  </p>
                )}
                <p className="mt-0.5 font-body text-[11px] text-[#867474]">
                  {unreadable
                    ? "Pinch could not be read just now. The link is still in place."
                    : madeByPortal
                      ? `Made by the portal when the client saved their bank details${linkedOn ? ` on ${linkedOn}` : ""}. Not tied to a Xero contact.`
                      : hasXeroContact
                        ? `Their existing Pinch customer, tied to a Xero contact. Linked${linkedBy ? ` by ${linkedBy}` : ""}${linkedOn ? ` on ${linkedOn}` : ""}.`
                        : `Linked${linkedBy ? ` by ${linkedBy}` : ""}${linkedOn ? ` on ${linkedOn}` : ""}.`}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleUnlink}
              disabled={unlinking}
              title="Remove the link. Nothing in Pinch is changed."
              className={smallPill}
            >
              {unlinking ? (
                <Loader2 strokeWidth={1.5} className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Unlink strokeWidth={1.5} className="h-3.5 w-3.5" />
              )}
              Unlink
            </button>
          </div>
        ) : (
          <>
            <p className="font-body text-[12.5px] leading-relaxed text-[#6B5A5A]">
              Not linked. If this client is already in Pinch, link them here
              before they reach the payment step. If they are not linked, the
              portal makes them a new Pinch customer when they save their bank
              details.
            </p>

            <form onSubmit={handleSearch} className="mt-3.5 flex flex-wrap gap-2">
              <div className="min-w-[14rem] flex-1">
                <label htmlFor="pinch-customer-search" className="sr-only">
                  Search Pinch by name or email
                </label>
                <input
                  id="pinch-customer-search"
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search Pinch by name or email"
                  className={fieldClasses}
                  autoComplete="off"
                />
              </div>
              <button
                type="submit"
                disabled={searching || query.trim().length < 2}
                className={smallPill}
              >
                {searching ? (
                  <Loader2 strokeWidth={1.5} className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search strokeWidth={1.5} className="h-3.5 w-3.5" />
                )}
                Search
              </button>
            </form>

            {results && results.length === 0 && (
              <p className="mt-3 font-body text-[12px] text-[#867474]">
                Nothing in Pinch matches that.
              </p>
            )}

            {results && results.length > 0 && (
              <ul className="mt-3 divide-y divide-[#F1E8E8] overflow-hidden rounded-2xl border border-[#EFE6E6]">
                {results.map((row) => {
                  const canLink = mode === "test" || Boolean(row.xeroContactId);
                  return (
                    <li
                      key={row.id}
                      className="flex flex-wrap items-center justify-between gap-3 bg-[#FCFAFA] px-4 py-3"
                    >
                      <div className="min-w-0">
                        <p className="font-body text-[13px] font-semibold text-lyp-black">
                          {[row.name, row.companyName]
                            .filter(
                              (part, i, all) => part && all.indexOf(part) === i,
                            )
                            .join(" · ")}
                        </p>
                        <p className="mt-0.5 font-body text-[12px] text-[#6B5A5A]">
                          {row.emailAddress ?? "No email"}
                          {" · "}
                          {row.xeroContactId
                            ? "Tied to a Xero contact"
                            : "No Xero contact"}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleLink(row.id)}
                        disabled={!canLink || busyId !== null}
                        title={
                          canLink
                            ? `Save ${clientName}'s bank details to this Pinch customer`
                            : "A Pinch customer with no Xero contact cannot be linked"
                        }
                        className={smallPill}
                      >
                        {busyId === row.id ? (
                          <Loader2
                            strokeWidth={1.5}
                            className="h-3.5 w-3.5 animate-spin"
                          />
                        ) : (
                          <Link2 strokeWidth={1.5} className="h-3.5 w-3.5" />
                        )}
                        Link
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  );
}
