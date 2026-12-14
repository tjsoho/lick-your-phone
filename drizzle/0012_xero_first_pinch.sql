-- A new client is made in Xero first, and Pinch pulls them in as a customer.
-- The portal asks Make for the Xero contact and Make answers with its id.
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "xero_request_token" text;
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "xero_requested_at" timestamp with time zone;

-- A bank account whose Pinch customer has not arrived yet is held as Pinch's
-- one-off code, encrypted, and added by a job that runs every minute.
-- Never a BSB or an account number.
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "pinch_attach_status" text;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "pinch_attach_mode" text;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "pinch_pending_token" text;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "pinch_attach_attempts" integer DEFAULT 0 NOT NULL;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "pinch_attach_last_error" text;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "pinch_attach_claimed_at" timestamp with time zone;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "pinch_attach_alerted_at" timestamp with time zone;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "pinch_attached_at" timestamp with time zone;
CREATE INDEX IF NOT EXISTS "payments_pinch_attach_pending_idx" ON "payments" ("created_at") WHERE "pinch_attach_status" = 'pending';
