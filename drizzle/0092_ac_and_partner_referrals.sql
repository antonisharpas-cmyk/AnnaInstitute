-- Air conditioning, per apartment sold: whether its price includes it, and the buyer's answer when it does not.
ALTER TABLE "contracts" ADD COLUMN IF NOT EXISTS "ac_included" text;
--> statement-breakpoint
ALTER TABLE "contracts" ADD COLUMN IF NOT EXISTS "ac_wanted" text;
--> statement-breakpoint
ALTER TABLE "contracts" ADD COLUMN IF NOT EXISTS "ac_asked_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "contracts" ADD COLUMN IF NOT EXISTS "ac_answered_at" timestamp with time zone;
--> statement-breakpoint
-- A client's answer about air conditioning, typed so far on the client, goes on each of their sales.
UPDATE "contracts" c SET "ac_wanted" = cl."wants_air_condition"
FROM "clients" cl
WHERE c."client_id" = cl."id" AND cl."wants_air_condition" IS NOT NULL AND c."ac_wanted" IS NULL
  AND c."kind" = 'SALE' AND c."status" <> 'CANCELLED';
--> statement-breakpoint
-- A client's details sent to Studio Bagno or Ocriam: when, to whom, and whether the client was told.
CREATE TABLE IF NOT EXISTS "partner_referrals" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"showroom" text NOT NULL,
	"partner_emails" text,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_by_email" text,
	"client_emailed_at" timestamp with time zone,
	"error" text
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "partner_referrals" ADD CONSTRAINT "partner_referrals_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "partner_referrals_client_idx" ON "partner_referrals" USING btree ("client_id");
