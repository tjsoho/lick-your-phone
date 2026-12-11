"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import {
  Check,
  ChevronDown,
  Clock,
  Copy,
  KeyRound,
  Loader2,
  Mail,
  ShieldCheck,
  UserPlus,
} from "lucide-react";
import AdminLink from "@/components/admin/AdminLink";
import ProposalStageBadges from "@/components/admin/ProposalStageBadges";
import { cn } from "@/lib/utils";
import {
  addSalesRep,
  issueTemporaryPassword,
  type IssuedLogin,
  type SalesRepRow,
} from "@/server-actions/sales-reps";

const EASE = "ease-brand";

const inputClasses = `w-full rounded-2xl border border-[#EFE6E6] bg-[#FBF8F8] px-4 py-3 font-body text-[14px] text-lyp-black outline-none transition-all duration-500 ${EASE} placeholder:text-[#9C8C8C] hover:border-[#E2D2D2] focus:border-lyp-cherry/40 focus:bg-lyp-white focus-visible:ring-2 focus-visible:ring-lyp-cherry/20 disabled:opacity-50`;

const labelClasses =
  "mb-2 block font-body text-[10px] font-medium uppercase tracking-[0.22em] text-[#867474]";

const EMAIL_SUBJECT = "Your LickYourPhone dashboard login";

/**
 * The email whoever added the rep sends on, word for word.
 *
 * Plain text, so it pastes cleanly into any mail app. The password is on a
 * line of its own so it can be selected without picking up a full stop.
 */
function emailBody(login: IssuedLogin): string {
  const firstName = login.name.trim().split(/\s+/)[0];
  return [
    firstName ? `Hi ${firstName},` : "Hi,",
    "",
    "You have been added to the LickYourPhone proposal dashboard.",
    "",
    "Sign in here:",
    login.loginUrl,
    "",
    "Email:",
    login.email,
    "",
    "Temporary password:",
    login.password,
    "",
    "You will be asked to choose your own password the first time you sign in. After that the temporary one stops working.",
    "",
    "Thanks,",
    "LickYourPhone",
  ].join("\n");
}

/**
 * THE ONLY TIME THE PASSWORD IS EVER SHOWN.
 *
 * It is not kept anywhere it can be read back, so this panel is the one
 * chance to pass it on. It stays on screen until the page is left.
 */
function LoginPanel({ login }: { login: IssuedLogin }) {
  const [copied, setCopied] = useState<null | "email" | "password">(null);
  const body = emailBody(login);

  async function copy(what: "email" | "password") {
    try {
      await navigator.clipboard.writeText(
        what === "email" ? `Subject: ${EMAIL_SUBJECT}\n\n${body}` : login.password,
      );
      setCopied(what);
      toast.success(what === "email" ? "Email copied" : "Password copied");
      setTimeout(() => setCopied(null), 2500);
    } catch {
      toast.error("Could not copy. Select the text and copy it by hand.");
    }
  }

  return (
    <div
      className="mt-5 rounded-2xl border border-[#CFE3D5] bg-[#F3F9F4] px-4 py-4"
      data-testid="issued-login"
    >
      <div className="flex items-center gap-2.5">
        <Check strokeWidth={1.75} className="h-4 w-4 flex-shrink-0 text-[#4A7A5C]" />
        <p className="font-body text-[13px] font-semibold text-[#2F5A3E]">
          {login.email} can now sign in
        </p>
      </div>

      <p className="mt-2 font-body text-[12px] leading-relaxed text-[#3F6B4E]">
        Send them the email below. The temporary password is shown this once
        and cannot be looked up later, so copy it now. They choose their own
        the first time they sign in.
      </p>

      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
        <input
          readOnly
          aria-label="Temporary password"
          value={login.password}
          onFocus={(e) => e.currentTarget.select()}
          className="w-full flex-1 rounded-xl border border-[#CFE3D5] bg-lyp-white px-3.5 py-2.5 font-mono text-[13px] tracking-wide text-[#2F5A3E] outline-none"
        />
        <button
          type="button"
          onClick={() => copy("password")}
          title="Copy just the temporary password"
          className={`inline-flex flex-shrink-0 items-center justify-center gap-2 rounded-full border border-[#CFE3D5] bg-lyp-white px-5 py-2.5 font-body text-[12.5px] font-semibold text-[#2F5A3E] transition-all duration-500 ${EASE} hover:border-[#2F5A3E]/40 active:scale-[0.985]`}
        >
          {copied === "password" ? (
            <Check strokeWidth={2} className="h-3.5 w-3.5" />
          ) : (
            <Copy strokeWidth={1.75} className="h-3.5 w-3.5" />
          )}
          {copied === "password" ? "Copied" : "Copy password"}
        </button>
      </div>

      <p className="mt-4 font-body text-[10px] font-medium uppercase tracking-[0.22em] text-[#5E8A6C]">
        Email to send
      </p>
      <textarea
        readOnly
        aria-label="Email to send"
        value={`Subject: ${EMAIL_SUBJECT}\n\n${body}`}
        rows={21}
        onFocus={(e) => e.currentTarget.select()}
        className="mt-2 w-full resize-none rounded-xl border border-[#CFE3D5] bg-lyp-white px-3.5 py-3 font-body text-[12.5px] leading-relaxed text-[#2F5A3E] outline-none"
      />

      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-3">
        <button
          type="button"
          onClick={() => copy("email")}
          title="Copy the whole email, ready to paste"
          className={`inline-flex items-center justify-center gap-2 rounded-full bg-[#2F5A3E] px-5 py-2.5 font-body text-[12.5px] font-semibold text-lyp-white transition-all duration-500 ${EASE} hover:bg-[#25492F] active:scale-[0.985]`}
        >
          {copied === "email" ? (
            <Check strokeWidth={2} className="h-3.5 w-3.5" />
          ) : (
            <Copy strokeWidth={1.75} className="h-3.5 w-3.5" />
          )}
          {copied === "email" ? "Copied" : "Copy email"}
        </button>

        <a
          href={`mailto:${encodeURIComponent(login.email)}?subject=${encodeURIComponent(
            EMAIL_SUBJECT,
          )}&body=${encodeURIComponent(body)}`}
          className={`inline-flex items-center gap-2 font-body text-[12px] font-semibold text-[#2F5A3E] underline underline-offset-4 transition-colors duration-500 ${EASE} hover:text-[#1D3B26]`}
        >
          <Mail strokeWidth={1.75} className="h-3.5 w-3.5" />
          Open it in your mail app, ready to send
        </a>
      </div>
    </div>
  );
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-AU", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Australia/Sydney",
  });

export default function SalesRepsPanel({
  reps,
  loadError,
  currentUserId,
}: {
  reps: SalesRepRow[];
  loadError: string | null;
  /** So nobody is offered a button that resets their own password. */
  currentUserId: string | null;
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [saving, setSaving] = useState(false);
  const [issued, setIssued] = useState<IssuedLogin | null>(null);
  const [resetting, setResetting] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setIssued(null);
    const res = await addSalesRep({ name, email });
    if (res.error || !res.data) {
      toast.error(res.error ?? "That did not work.");
    } else {
      setIssued(res.data);
      setName("");
      setEmail("");
      router.refresh();
    }
    setSaving(false);
  }

  /**
   * Asked for first, because it locks the rep out of the password they have
   * now. A stray click should not be able to do that to somebody.
   */
  async function handleReset(rep: SalesRepRow) {
    if (!rep.id) return;
    const ok = window.confirm(
      `Give ${rep.name ?? rep.email} a new temporary password?\n\nThe password they use now stops working straight away.`,
    );
    if (!ok) return;

    setResetting(rep.id);
    const res = await issueTemporaryPassword(rep.id);
    if (res.error || !res.data) {
      toast.error(res.error ?? "That did not work.");
    } else {
      setIssued(res.data);
      window.scrollTo({ top: 0, behavior: "smooth" });
      router.refresh();
    }
    setResetting(null);
  }

  return (
    <div className="space-y-6">
      {/* ─────────────── Add a rep ─────────────── */}
      <section className="rounded-3xl border border-[#EFE6E6] bg-lyp-white p-6">
        <div className="flex items-center gap-2.5">
          <UserPlus strokeWidth={1.75} className="h-4 w-4 text-lyp-cherry" />
          <h2 className="font-body text-[13px] font-semibold text-lyp-black">
            Add a sales rep
          </h2>
        </div>

        <form onSubmit={handleAdd} className="mt-5 space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="rep-name" className={labelClasses}>
                Name
              </label>
              <input
                id="rep-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Jane Doe"
                autoComplete="off"
                className={inputClasses}
              />
            </div>
            <div>
              <label htmlFor="rep-email" className={labelClasses}>
                Email
              </label>
              <input
                id="rep-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="jane@lickyourphone.com"
                autoComplete="off"
                className={inputClasses}
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={saving || !name.trim() || !email.trim()}
            title="Create their login and a temporary password"
            className={`inline-flex items-center gap-2.5 rounded-full bg-lyp-cherry px-6 py-3 font-body text-[13px] font-semibold tracking-wide text-lyp-white shadow-[0_10px_30px_-10px_rgba(178,38,38,0.5)] transition-all duration-500 ${EASE} hover:bg-[#c22e2e] active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none`}
          >
            {saving ? (
              <Loader2 strokeWidth={1.75} className="h-4 w-4 animate-spin" />
            ) : (
              <UserPlus strokeWidth={1.75} className="h-4 w-4" />
            )}
            {saving ? "Adding" : "Add sales rep"}
          </button>
        </form>

        {issued && <LoginPanel login={issued} />}

        <p className="mt-5 flex items-start gap-2 border-t border-[#F3ECEC] pt-4 font-body text-[11px] leading-relaxed text-[#867474]">
          <ShieldCheck
            strokeWidth={1.75}
            className="mt-px h-3.5 w-3.5 flex-shrink-0 text-[#BFADAD]"
          />
          <span>
            A sales rep can open every page of this dashboard, including
            clients, proposals and bank details. There are no limited accounts
            yet, so only add people who should see all of it.
          </span>
        </p>
      </section>

      {/* ─────────────── Who has what ─────────────── */}
      <section className="rounded-3xl border border-[#EFE6E6] bg-lyp-white p-6">
        <h2 className="font-body text-[13px] font-semibold text-lyp-black">
          Sales reps and their proposals
        </h2>

        {loadError ? (
          <p className="mt-4 font-body text-[13px] text-lyp-cherry">{loadError}</p>
        ) : reps.length === 0 ? (
          <p className="mt-4 font-body text-[13px] text-[#867474]">Nobody yet.</p>
        ) : (
          <ul className="mt-4 divide-y divide-[#F3ECEC]">
            {reps.map((rep) => {
              const key = rep.id ?? "unassigned";
              const count = rep.proposals.length;
              const isOpen = open === key;
              return (
                <li key={key} className="py-3.5" data-rep={rep.email || "unassigned"}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-body text-[13.5px] font-semibold text-lyp-black">
                        {rep.name || "No name on file"}
                      </p>
                      {rep.email && (
                        <p className="truncate font-body text-[12px] text-[#6B5A5A]">
                          {rep.email}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      {rep.id &&
                        (rep.mustChangePassword ? (
                          <span
                            className="inline-flex items-center gap-1.5 rounded-full bg-[#FDF8EE] px-3 py-1.5 font-body text-[11px] font-semibold text-[#8A6E2A]"
                            title="They have not chosen their own password yet"
                          >
                            <Clock strokeWidth={2} className="h-3 w-3" />
                            Temporary password
                          </span>
                        ) : rep.hasSignedIn ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#F3F9F4] px-3 py-1.5 font-body text-[11px] font-semibold text-[#2F5A3E]">
                            <Check strokeWidth={2} className="h-3 w-3" />
                            Signed in
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FDF8EE] px-3 py-1.5 font-body text-[11px] font-semibold text-[#8A6E2A]">
                            <Clock strokeWidth={2} className="h-3 w-3" />
                            Not signed in yet
                          </span>
                        ))}

                      <button
                        type="button"
                        onClick={() => setOpen(isOpen ? null : key)}
                        disabled={count === 0}
                        aria-expanded={isOpen}
                        aria-label={`${count} ${count === 1 ? "proposal" : "proposals"} for ${rep.name ?? rep.email}`}
                        title={
                          count === 0
                            ? "No proposals are assigned to them yet"
                            : isOpen
                              ? "Hide their proposals"
                              : "Show which proposals these are"
                        }
                        className={cn(
                          `inline-flex min-w-[8.5rem] items-center justify-center gap-2 rounded-full border px-4 py-2 font-body text-[12px] font-semibold transition-all duration-500 ${EASE} active:scale-[0.985] disabled:cursor-default disabled:active:scale-100`,
                          count === 0
                            ? "border-[#F3ECEC] bg-[#FBF8F8] text-[#9C8C8C]"
                            : isOpen
                              ? "border-lyp-cherry/30 bg-lyp-cherry/[0.05] text-lyp-cherry"
                              : "border-[#EFE6E6] bg-lyp-white text-lyp-black hover:border-lyp-cherry/25 hover:text-lyp-cherry",
                        )}
                      >
                        {count} {count === 1 ? "proposal" : "proposals"}
                        {count > 0 && (
                          <ChevronDown
                            strokeWidth={1.75}
                            className={cn(
                              `h-3.5 w-3.5 transition-transform duration-500 ${EASE}`,
                              isOpen && "rotate-180",
                            )}
                          />
                        )}
                      </button>

                      {rep.id && rep.id !== currentUserId ? (
                        <button
                          type="button"
                          onClick={() => handleReset(rep)}
                          disabled={resetting === rep.id}
                          aria-label={`New password for ${rep.name ?? rep.email}`}
                          title="Give them a new temporary password and an email to send"
                          className={`inline-flex items-center gap-2 rounded-full border border-[#EFE6E6] bg-lyp-white px-4 py-2 font-body text-[12px] font-semibold text-lyp-black transition-all duration-500 ${EASE} hover:border-lyp-cherry/25 hover:text-lyp-cherry active:scale-[0.985] disabled:opacity-50`}
                        >
                          {resetting === rep.id ? (
                            <Loader2 strokeWidth={1.75} className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <KeyRound strokeWidth={1.75} className="h-3.5 w-3.5" />
                          )}
                          New password
                        </button>
                      ) : rep.id ? (
                        <span className="inline-flex h-9 items-center px-2 font-body text-[11px] text-[#BFADAD]">
                          You
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {isOpen && count > 0 && (
                    <ul className="mt-3 divide-y divide-[#F3ECEC] rounded-2xl border border-[#F3ECEC] bg-[#FBF8F8] px-4">
                      {rep.proposals.map((p) => (
                        <li key={p.id}>
                          <AdminLink
                            href={`/admin/proposals/${p.id}`}
                            title="Open this proposal"
                            className={`group flex flex-wrap items-center justify-between gap-3 py-3 transition-colors duration-500 ${EASE}`}
                          >
                            <div className="min-w-0">
                              <p className="truncate font-body text-[13px] font-semibold text-lyp-black transition-colors duration-500 group-hover:text-lyp-cherry">
                                {p.clientName}
                                <span className="ml-2 font-normal text-[#9C8C8C]">
                                  v{p.version}
                                </span>
                              </p>
                              <p className="truncate font-body text-[11.5px] text-[#867474]">
                                {p.venueName ? `${p.venueName} · ` : ""}
                                Created {day(p.createdAt)}
                              </p>
                            </div>
                            <ProposalStageBadges
                              status={p.status}
                              signedAt={p.signedAt}
                              paymentStatus={p.paymentStatus}
                            />
                          </AdminLink>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
