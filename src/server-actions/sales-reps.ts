"use server";

import { randomInt } from "node:crypto";
import { revalidatePath } from "next/cache";
import { createAdminClient, createClient } from "@/utils/server";
import { getAppUrl } from "@/lib/app-url";
import { listTeamMembers } from "@/server-actions/team";

/**
 * THE SALES REPS PAGE: WHO OWNS WHICH PROPOSALS, AND HOW A NEW REP GETS IN.
 *
 * A sales rep is anybody who can sign in. That is the same list the Users
 * page and the Sales Rep dropdown read, on purpose: one list cannot drift.
 *
 * HOW A NEW REP GETS A PASSWORD WITHOUT THE APP SENDING ANY EMAIL.
 *
 * The app has no way to send mail to staff, so whoever adds the rep has to
 * pass the login on by hand. A one-time link is the safest thing to pass on,
 * but it dies within the day and works once, so a rep who opens it the next
 * morning is locked out before they start.
 *
 * So a rep is given a temporary password instead. Two rules keep that safe:
 *
 *   1. It is shown once, to the person who added them, and stored nowhere
 *      readable. Supabase keeps only a hash, like any other password.
 *   2. It is only good for getting through the door. The account is marked
 *      `must_change_password`, and the middleware sends that person to the
 *      set-password screen until they have chosen their own. The password
 *      that sat in an email stops working the moment they do.
 */

export interface RepProposal {
  id: string;
  clientName: string;
  venueName: string | null;
  version: number;
  status: string | null;
  signedAt: string | null;
  paymentStatus: string | null;
  createdAt: string;
}

export interface SalesRepRow {
  /** Null for the "nobody assigned" row. */
  id: string | null;
  name: string | null;
  email: string;
  hasSignedIn: boolean;
  /** True while they are still on a temporary password. */
  mustChangePassword: boolean;
  proposals: RepProposal[];
}

export interface IssuedLogin {
  name: string;
  email: string;
  password: string;
  loginUrl: string;
}

async function requireUser() {
  const session = await createClient();
  const {
    data: { user },
  } = await session.auth.getUser();
  return user;
}

/* Letters and digits that cannot be mistaken for each other when somebody
   reads the password off an email and types it: no 0/O, no 1/l/I. */
const LOWER = "abcdefghjkmnpqrstuvwxyz";
const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const DIGITS = "23456789";
const ALL = LOWER + UPPER + DIGITS;

/**
 * Sixteen random characters in four groups, e.g. `Kf7m-Pq2x-Wn8d-Ht4v`.
 *
 * Drawn from the system's secure random source. Always carries a lower case
 * letter, an upper case letter, a digit and a symbol, so it passes whatever
 * password rules the auth project has switched on.
 */
function generatePassword(): string {
  for (;;) {
    let raw = "";
    for (let i = 0; i < 16; i += 1) raw += ALL[randomInt(ALL.length)];
    if (/[a-z]/.test(raw) && /[A-Z]/.test(raw) && /[2-9]/.test(raw)) {
      return raw.match(/.{4}/g)!.join("-");
    }
  }
}

type ProposalJoin = {
  id: string;
  status: string | null;
  version: number | null;
  created_at: string;
  signed_at: string | null;
  sales_rep_id: string | null;
  clients: { name: string | null } | { name: string | null }[] | null;
  venues: { name: string | null } | { name: string | null }[] | null;
  payments: { status: string | null }[] | null;
};

const one = <T,>(v: T | T[] | null | undefined): T | null =>
  Array.isArray(v) ? (v[0] ?? null) : (v ?? null);

/**
 * Every rep, with the proposals assigned to them, newest first.
 *
 * A proposal whose rep has since been removed has no owner, so it is listed
 * under "Nobody assigned" instead of quietly dropping out of every count.
 */
export async function listSalesRepsWithProposals(): Promise<{
  data: SalesRepRow[];
  currentUserId: string | null;
  error: string | null;
}> {
  try {
    const actor = await requireUser();
    if (!actor) return { data: [], currentUserId: null, error: "Not signed in." };

    const admin = await createAdminClient();
    const [team, proposalsRes, authList] = await Promise.all([
      listTeamMembers(),
      admin
        .from("proposals")
        .select(
          "id, status, version, created_at, signed_at, sales_rep_id, clients(name), venues(name), payments(status)",
        )
        .order("created_at", { ascending: false }),
      admin.auth.admin.listUsers({ perPage: 1000 }),
    ]);

    if (team.error) throw new Error(team.error);
    if (proposalsRes.error) throw new Error(proposalsRes.error.message);

    const mustChange = new Set(
      (authList.data?.users ?? [])
        .filter((u) => u.app_metadata?.must_change_password === true)
        .map((u) => u.id),
    );

    const byRep = new Map<string | null, RepProposal[]>();
    const known = new Set(team.data.map((m) => m.id));
    for (const p of (proposalsRes.data ?? []) as unknown as ProposalJoin[]) {
      const key = p.sales_rep_id && known.has(p.sales_rep_id) ? p.sales_rep_id : null;
      const list = byRep.get(key) ?? [];
      list.push({
        id: p.id,
        clientName: one(p.clients)?.name ?? "No client",
        venueName: one(p.venues)?.name ?? null,
        version: p.version ?? 1,
        status: p.status,
        signedAt: p.signed_at,
        paymentStatus: p.payments?.[0]?.status ?? null,
        createdAt: p.created_at,
      });
      byRep.set(key, list);
    }

    const rows: SalesRepRow[] = team.data
      .map((m) => ({
        id: m.id as string | null,
        name: m.name?.trim() || null,
        email: m.email,
        hasSignedIn: m.hasSignedIn,
        mustChangePassword: mustChange.has(m.id),
        proposals: byRep.get(m.id) ?? [],
      }))
      .sort((a, b) =>
        (a.name ?? a.email).localeCompare(b.name ?? b.email),
      );

    const orphans = byRep.get(null) ?? [];
    if (orphans.length > 0) {
      rows.push({
        id: null,
        name: "Nobody assigned",
        email: "",
        hasSignedIn: false,
        mustChangePassword: false,
        proposals: orphans,
      });
    }

    return { data: rows, currentUserId: actor.id, error: null };
  } catch (err) {
    return { data: [], currentUserId: null, error: (err as Error).message };
  }
}

/**
 * Add a rep and hand back a temporary password to pass on to them.
 *
 * The account is made already confirmed, since nobody is going to click a
 * confirmation email that the app cannot send.
 */
export async function addSalesRep(input: {
  name: string;
  email: string;
}): Promise<{ data: IssuedLogin | null; error: string | null }> {
  try {
    if (!(await requireUser())) return { data: null, error: "Not signed in." };

    const name = input.name.trim();
    const email = input.email.trim().toLowerCase();

    if (name.length < 2) return { data: null, error: "Enter their name." };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { data: null, error: "That does not look like an email address." };
    }

    const admin = await createAdminClient();
    const password = generatePassword();

    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { name },
      app_metadata: { must_change_password: true },
    });

    if (error || !data?.user) {
      const message = error?.message?.toLowerCase() ?? "";
      if (message.includes("already") || message.includes("registered")) {
        return {
          data: null,
          error:
            "Somebody is already using that email address. Use New password beside their name instead.",
        };
      }
      return {
        data: null,
        error: error?.message ?? "The sales rep could not be added.",
      };
    }

    // Same id on both, or the rest of the app cannot put a name to them.
    const { error: rowErr } = await admin.from("users").upsert(
      { id: data.user.id, email, name, role: "admin" },
      { onConflict: "id" },
    );
    if (rowErr) {
      // Do not leave an account that can sign in but has no name anywhere.
      await admin.auth.admin.deleteUser(data.user.id);
      throw new Error(rowErr.message);
    }

    revalidatePath("/admin/sales-reps");
    revalidatePath("/admin/users");

    return {
      data: {
        name,
        email,
        password,
        loginUrl: `${await getAppUrl()}/admin/login`,
      },
      error: null,
    };
  } catch (err) {
    return { data: null, error: (err as Error).message };
  }
}

/**
 * A fresh temporary password for a rep who is already on the list.
 *
 * For the rep who never got the first one, or has forgotten theirs. Their old
 * password stops working at once and they are asked to choose a new one on
 * their next sign in.
 *
 * Refuses to do it to whoever is asking. Anyone signed in can change their
 * own password without throwing it away first.
 */
export async function issueTemporaryPassword(
  userId: string,
): Promise<{ data: IssuedLogin | null; error: string | null }> {
  try {
    const actor = await requireUser();
    if (!actor) return { data: null, error: "Not signed in." };
    if (!/^[0-9a-f-]{36}$/i.test(userId)) {
      return { data: null, error: "That sales rep could not be found." };
    }
    if (actor.id === userId) {
      return { data: null, error: "You cannot reset your own password here." };
    }

    const admin = await createAdminClient();
    const { data: found, error: findErr } =
      await admin.auth.admin.getUserById(userId);
    if (findErr || !found?.user?.email) {
      return { data: null, error: "That sales rep could not be found." };
    }

    const password = generatePassword();
    const { error } = await admin.auth.admin.updateUserById(userId, {
      password,
      email_confirm: true,
      app_metadata: {
        ...(found.user.app_metadata ?? {}),
        must_change_password: true,
      },
    });
    if (error) return { data: null, error: error.message };

    const { data: row } = await admin
      .from("users")
      .select("name")
      .eq("id", userId)
      .maybeSingle();

    revalidatePath("/admin/sales-reps");

    return {
      data: {
        name:
          row?.name?.trim() ||
          (found.user.user_metadata?.name as string | undefined)?.trim() ||
          "",
        email: found.user.email,
        password,
        loginUrl: `${await getAppUrl()}/admin/login`,
      },
      error: null,
    };
  } catch (err) {
    return { data: null, error: (err as Error).message };
  }
}

/**
 * Called once somebody has saved a password of their own.
 *
 * Lifts the `must_change_password` mark off whoever is signed in, which is
 * what lets the middleware stop sending them back to the set-password
 * screen. Says whether there was a mark to lift, so the screen knows whether
 * to offer the dashboard or the sign in page next.
 */
export async function finishPasswordChange(): Promise<{ forced: boolean }> {
  try {
    const user = await requireUser();
    if (!user || user.app_metadata?.must_change_password !== true) {
      return { forced: false };
    }

    const admin = await createAdminClient();
    const { error } = await admin.auth.admin.updateUserById(user.id, {
      app_metadata: { ...(user.app_metadata ?? {}), must_change_password: false },
    });
    if (error) throw new Error(error.message);

    return { forced: true };
  } catch (err) {
    console.error("finishPasswordChange:", (err as Error).message);
    return { forced: false };
  }
}
