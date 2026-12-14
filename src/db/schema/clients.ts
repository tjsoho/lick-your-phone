import { pgTable, uuid, text, timestamp, boolean } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { proposals } from "./proposals";

export const states = pgTable("states", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").unique().notNull(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const statesRelations = relations(states, ({ many }) => ({
  venues: many(venues),
  providerStates: many(providerStates),
}));

export const clients = pgTable("clients", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").unique().notNull(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  contactName: text("contact_name"),
  abn: text("abn"),
  entityName: text("entity_name"),
  /** The client's own logo, shown on their proposal cover. */
  logoUrl: text("logo_url"),
  /** The Pinch customer this client's bank details are saved to. */
  pinchPayerId: text("pinch_payer_id"),
  /** "live" or "test". An id from one is never used against the other. */
  pinchPayerMode: text("pinch_payer_mode"),
  /** The Xero contact id the linked Pinch customer carries. */
  xeroContactId: text("xero_contact_id"),
  pinchLinkedAt: timestamp("pinch_linked_at", { withTimezone: true }),
  /** A staff email, or "portal" when a client submission made the customer. */
  pinchLinkedBy: text("pinch_linked_by"),
  /**
   * The one-off word sent to Make with a request for this client's Xero
   * contact. Make sends it back with the contact's id, which is how the
   * answer is known to be an answer.
   */
  xeroRequestToken: text("xero_request_token"),
  xeroRequestedAt: timestamp("xero_requested_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const clientsRelations = relations(clients, ({ many }) => ({
  venues: many(venues),
  contacts: many(contacts),
  proposals: many(proposals),
}));

export const venues = pgTable("venues", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: uuid("client_id").references(() => clients.id),
  name: text("name").notNull(),
  address: text("address"),
  /** This venue's own logo, which the proposal cover prefers over the client's. */
  logoUrl: text("logo_url"),
  stateId: uuid("state_id").references(() => states.id),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const venuesRelations = relations(venues, ({ one, many }) => ({
  client: one(clients, { fields: [venues.clientId], references: [clients.id] }),
  state: one(states, { fields: [venues.stateId], references: [states.id] }),
  proposals: many(proposals),
}));

export const contacts = pgTable("contacts", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: uuid("client_id").references(() => clients.id),
  firstName: text("first_name"),
  lastName: text("last_name"),
  email: text("email"),
  phone: text("phone"),
  role: text("role"),
  isPrimary: boolean("is_primary").default(false),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const contactsRelations = relations(contacts, ({ one }) => ({
  client: one(clients, {
    fields: [contacts.clientId],
    references: [clients.id],
  }),
}));

// Forward-referenced in statesRelations
import { providerStates } from "./providers";
