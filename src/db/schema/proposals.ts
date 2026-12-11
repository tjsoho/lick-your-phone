import { pgTable, uuid, text, timestamp, integer, real, boolean, unique, pgEnum } from 'drizzle-orm/pg-core'
import { relations } from 'drizzle-orm'
import { users } from './auth'
import { clients, venues } from './clients'
import { services, serviceTiers } from './services'
import { pages } from './content'
import { intakeResponses } from './intake'
import { documents } from './documents'
import { payments } from './payments'
import { integrationJobs } from './integrations'

export const proposalStatusEnum = pgEnum('proposal_status', ['draft', 'sent', 'signed', 'superseded'])

export const proposals = pgTable('proposals', {
  id: uuid('id').primaryKey().defaultRandom(),
  clientId: uuid('client_id').references(() => clients.id),
  venueId: uuid('venue_id').references(() => venues.id),
  createdBy: uuid('created_by').references(() => users.id),
  /**
   * Who looks after this proposal. Chosen from the team when it is created,
   * and not the same thing as createdBy, which is whoever pressed the button.
   */
  salesRepId: uuid('sales_rep_id'),
  status: proposalStatusEnum('status'),
  token: text('token').unique().notNull(),
  discountExpiresAt: timestamp('discount_expires_at', { withTimezone: true }),
  // Whether the client sees a countdown to discount_expires_at in the portal.
  discountTimerActive: boolean('discount_timer_active').default(false).notNull(),
  signedAt: timestamp('signed_at', { withTimezone: true }),
  signerEmail: text('signer_email'),
  signerIp: text('signer_ip'),
  signerUserAgent: text('signer_user_agent'),
  documentHash: text('document_hash'),
  totalSnapshotCents: integer('total_snapshot_cents'),
  /**
   * The proposal this one replaces, and where it sits in that chain. The list
   * shows only the newest of a chain, with "v2" beside it, so a re-issued
   * proposal doesn't double up in the pipeline.
   */
  supersedesId: uuid('supersedes_id'),
  version: integer('version').default(1).notNull(),
  /** When the discount should switch itself on, for a timer set in advance. */
  discountStartsAt: timestamp('discount_starts_at', { withTimezone: true }),
  /** When the client first and last opened the portal, and how far they read. */
  firstViewedAt: timestamp('first_viewed_at', { withTimezone: true }),
  lastViewedAt: timestamp('last_viewed_at', { withTimezone: true }),
  furthestPage: integer('furthest_page'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const proposalsRelations = relations(proposals, ({ one, many }) => ({
  client: one(clients, { fields: [proposals.clientId], references: [clients.id] }),
  venue: one(venues, { fields: [proposals.venueId], references: [venues.id] }),
  createdByUser: one(users, { fields: [proposals.createdBy], references: [users.id] }),
  lineItems: many(proposalLineItems),
  internalNotes: many(internalNotes),
  intakeResponses: many(intakeResponses),
  documents: many(documents),
  payments: many(payments),
  integrationJobs: many(integrationJobs),
}))

export const proposalLineItems = pgTable('proposal_line_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  proposalId: uuid('proposal_id').references(() => proposals.id).notNull(),
  serviceId: uuid('service_id').references(() => services.id).notNull(),
  serviceTierId: uuid('service_tier_id').references(() => serviceTiers.id),
  priceSnapshotCents: integer('price_snapshot_cents').notNull(),
  billing: text('billing').notNull(),
  term: text('term'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

export const proposalLineItemsRelations = relations(proposalLineItems, ({ one }) => ({
  proposal: one(proposals, { fields: [proposalLineItems.proposalId], references: [proposals.id] }),
  service: one(services, { fields: [proposalLineItems.serviceId], references: [services.id] }),
  serviceTier: one(serviceTiers, { fields: [proposalLineItems.serviceTierId], references: [serviceTiers.id] }),
}))

export const internalNotes = pgTable('internal_notes', {
  id: uuid('id').primaryKey().defaultRandom(),
  proposalId: uuid('proposal_id').references(() => proposals.id).notNull(),
  authorId: uuid('author_id').references(() => users.id).notNull(),
  content: text('content').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

export const internalNotesRelations = relations(internalNotes, ({ one }) => ({
  proposal: one(proposals, { fields: [internalNotes.proposalId], references: [proposals.id] }),
  author: one(users, { fields: [internalNotes.authorId], references: [users.id] }),
}))

/**
 * Per-proposal tailoring of the presentation.
 *
 * One row per page a proposal deviates on. A null column means "inherit the
 * global setting", so a row that only overrides the discount leaves visibility
 * following Content Pages, and a proposal with no rows renders exactly as the
 * global deck does.
 */
export const proposalPageSettings = pgTable('proposal_page_settings', {
  id: uuid('id').primaryKey().defaultRandom(),
  proposalId: uuid('proposal_id').references(() => proposals.id).notNull(),
  pageId: uuid('page_id').references(() => pages.id).notNull(),
  visible: boolean('visible'),
  // Same unit as services.discount_pct: a fraction, so 0.2 is 20% off.
  discountPct: real('discount_pct'),
  /**
   * Given away on this proposal, whatever the discount is doing.
   *
   * A 100% discount also makes a service free, but only while the offer
   * countdown is running: switch the timer off and the client is quoted full
   * price again. That is right for a discount and wrong for a gift, so the
   * two are separate. This one does not look at the timer at all.
   *
   * Null means no override, the same as `visible`, so a row with nothing set
   * is still deleted rather than left behind.
   */
  complimentary: boolean('complimentary'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  proposalPageUnique: unique('proposal_page_settings_proposal_id_page_id_key').on(t.proposalId, t.pageId),
}))

export const proposalPageSettingsRelations = relations(proposalPageSettings, ({ one }) => ({
  proposal: one(proposals, { fields: [proposalPageSettings.proposalId], references: [proposals.id] }),
  page: one(pages, { fields: [proposalPageSettings.pageId], references: [pages.id] }),
}))
