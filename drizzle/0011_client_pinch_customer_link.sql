ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "pinch_payer_id" text;
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "pinch_payer_mode" text;
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "xero_contact_id" text;
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "pinch_linked_at" timestamp with time zone;
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "pinch_linked_by" text;
