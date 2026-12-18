/**
 * WHAT CAN BE DELETED, AND WHAT THE SCREEN SAYS WHEN IT CANNOT.
 *
 * The agency deletes proposals and clients to clear out test records. The
 * rule that matters is that a real contract can never go: anything signed,
 * paid, or onboarded stays, and so does any client tied to Pinch or Xero.
 *
 * These checks decide what the buttons offer. The server action runs them
 * again on fresh data, and the database functions in
 * drizzle/0014_admin_delete_records.sql run them a third time inside the
 * delete itself, so a stale page can never get past them.
 *
 * Pure functions with no server imports, so the browser can use them too.
 */

/** Statuses that have never been signed. "superseded" is an older version. */
const UNSIGNED_STATUSES = new Set(["draft", "sent", "superseded"]);

export type ProposalDeleteFacts = {
  status: string | null | undefined;
  signedAt: string | null | undefined;
  hasPayment: boolean;
  hasDocument: boolean;
  hasIntake: boolean;
};

export const PROPOSAL_LOCKED_REASON =
  "This proposal cannot be deleted. It holds the signed contract.";

export const CLIENT_SIGNED_REASON =
  "This client cannot be deleted. They have a signed proposal.";

export const CLIENT_LINKED_REASON =
  "This client cannot be deleted. They are linked to Pinch or Xero.";

export const CLIENT_VENUE_IN_USE_REASON =
  "This client cannot be deleted. One of their venues is used on another client's proposal.";

/** Null when the proposal can be deleted, otherwise the one line to show. */
export function proposalDeleteBlock(p: ProposalDeleteFacts): string | null {
  const unsigned =
    UNSIGNED_STATUSES.has(p.status ?? "") &&
    !p.signedAt &&
    !p.hasPayment &&
    !p.hasDocument &&
    !p.hasIntake;
  return unsigned ? null : PROPOSAL_LOCKED_REASON;
}

export type ClientDeleteFacts = {
  pinchPayerId: string | null | undefined;
  xeroContactId: string | null | undefined;
  xeroRequestToken?: string | null | undefined;
  proposals: ProposalDeleteFacts[];
};

function present(value: string | null | undefined): boolean {
  return Boolean(value && value.trim());
}

/** Null when the client can be deleted, otherwise the one line to show. */
export function clientDeleteBlock(c: ClientDeleteFacts): string | null {
  if (
    present(c.pinchPayerId) ||
    present(c.xeroContactId) ||
    present(c.xeroRequestToken)
  ) {
    return CLIENT_LINKED_REASON;
  }
  if (c.proposals.some((p) => proposalDeleteBlock(p) !== null)) {
    return CLIENT_SIGNED_REASON;
  }
  return null;
}

/** "1 venue", "2 venues". */
export function countOf(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Joins a list the way a person would: "a, b and c". */
export function andList(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/**
 * The sentence in the client confirm box, naming everything that goes:
 * "This deletes Acme, their 2 unsigned proposals and 1 venue."
 */
export function clientDeleteSummary(
  name: string,
  counts: { proposals: number; venues: number; contacts: number },
): string {
  const parts: string[] = [];
  if (counts.proposals > 0) {
    parts.push(
      `their ${countOf(counts.proposals, "unsigned proposal", "unsigned proposals")}`,
    );
  }
  if (counts.venues > 0) parts.push(countOf(counts.venues, "venue", "venues"));
  if (counts.contacts > 0) {
    parts.push(countOf(counts.contacts, "contact", "contacts"));
  }
  return parts.length
    ? `This deletes ${name}, ${andList(parts)}.`
    : `This deletes ${name}.`;
}
