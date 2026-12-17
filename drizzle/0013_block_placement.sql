-- "When editing a page, how can I add the text on top of the inclusions?"
--
-- On a service slide every text block was drawn under what's included, with
-- no way to move it. Each block can now say where it goes.
--
-- NULL means below, which is where every block already sits, so no page that
-- exists today changes until somebody picks "Above what's included".
ALTER TABLE "public"."content_blocks" ADD COLUMN IF NOT EXISTS "placement" text;--> statement-breakpoint
ALTER TABLE "public"."content_blocks" DROP CONSTRAINT IF EXISTS "content_blocks_placement_check";--> statement-breakpoint
ALTER TABLE "public"."content_blocks" ADD CONSTRAINT "content_blocks_placement_check" CHECK ("placement" IS NULL OR "placement" IN ('above', 'below'));
