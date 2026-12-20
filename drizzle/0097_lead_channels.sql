-- Where each lead came from, in two questions: how they contacted us, and where they found us. With who introduced them, the website's source, the developments and apartments they asked about, budget, purpose, the stages to a sale and the reason a lead stops.
ALTER TYPE "public"."lead_status" ADD VALUE IF NOT EXISTS 'NOT_QUALIFIED';--> statement-breakpoint
ALTER TYPE "public"."lead_status" ADD VALUE IF NOT EXISTS 'VIEWING_BOOKED';--> statement-breakpoint
ALTER TYPE "public"."lead_status" ADD VALUE IF NOT EXISTS 'VIEWING_DONE';--> statement-breakpoint
ALTER TYPE "public"."lead_status" ADD VALUE IF NOT EXISTS 'RESERVATION';--> statement-breakpoint
ALTER TYPE "public"."lead_status" ADD VALUE IF NOT EXISTS 'SALE';--> statement-breakpoint
ALTER TYPE "public"."lead_status" ADD VALUE IF NOT EXISTS 'LOST';--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "contact_method" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "contact_other" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "found_us" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "found_us_other" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "introducer_name" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "introducer_phone" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "introducer_client_id" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "web_source" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "web_campaign" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "web_ad" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "purpose" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "stop_reason" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "stop_comment" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "first_contact_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "leads" ADD CONSTRAINT "leads_introducer_client_id_clients_id_fk" FOREIGN KEY ("introducer_client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lead_interests" (
	"id" text PRIMARY KEY NOT NULL,
	"lead_id" text NOT NULL,
	"project_id" text NOT NULL,
	"unit_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "lead_interests" ADD CONSTRAINT "lead_interests_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "lead_interests" ADD CONSTRAINT "lead_interests_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "lead_interests" ADD CONSTRAINT "lead_interests_unit_id_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."units"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lead_interests_lead_idx" ON "lead_interests" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lead_interests_project_idx" ON "lead_interests" USING btree ("project_id");--> statement-breakpoint
-- How they contacted us, from the old "Came from": the ways of getting in touch move across as they are.
UPDATE "leads" SET "contact_method" = CASE "source_kind"::text
  WHEN 'WEBSITE' THEN 'WEBSITE'
  WHEN 'PHONE' THEN 'PHONE'
  WHEN 'WHATSAPP' THEN 'WHATSAPP'
  WHEN 'EMAIL' THEN 'EMAIL'
  WHEN 'AGENT' THEN 'AGENT'
  WHEN 'OTHER' THEN 'OTHER'
  ELSE NULL END
WHERE "contact_method" IS NULL;--> statement-breakpoint
UPDATE "leads" SET "contact_other" = "source" WHERE "contact_method" = 'OTHER' AND "contact_other" IS NULL AND "source" IS NOT NULL AND lower("source") NOT IN ('other', 'qr code');--> statement-breakpoint
-- The QR code page is a way of contacting us of its own.
UPDATE "leads" SET "contact_method" = 'QR_CODE', "contact_other" = NULL WHERE "source" = 'QR code' OR "form_name" LIKE '%QR code%';--> statement-breakpoint
-- Where they found us: Instagram, Facebook and a referral were that, not a way of contacting us.
UPDATE "leads" SET "found_us" = CASE "source_kind"::text
  WHEN 'INSTAGRAM' THEN 'INSTAGRAM'
  WHEN 'FACEBOOK' THEN 'FACEBOOK'
  WHEN 'REFERRAL' THEN 'REFERRAL'
  WHEN 'AGENT' THEN 'AGENT'
  ELSE NULL END
WHERE "found_us" IS NULL;--> statement-breakpoint
-- The development each lead was about, as the first line of what it asked about.
INSERT INTO "lead_interests" ("id", "lead_id", "project_id")
SELECT 'li_' || "id", "id", "project_id" FROM "leads" l
WHERE "project_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "lead_interests" i WHERE i."lead_id" = l."id");--> statement-breakpoint
-- The first contact: the first time anybody moved the lead on from New.
UPDATE "leads" l SET "first_contact_at" = a.first
FROM (SELECT "entity_id", min("created_at") AS first FROM "audit_logs" WHERE "action" = 'lead.status' AND "entity" = 'lead' GROUP BY "entity_id") a
WHERE a."entity_id" = l."id" AND l."first_contact_at" IS NULL;
