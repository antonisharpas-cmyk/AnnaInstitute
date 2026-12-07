-- Notes on a day of the calendar, or on several: an office closed, somebody on leave, a call to make, an order to place. Everyone sees them, with who wrote them.
CREATE TABLE IF NOT EXISTS "calendar_notes" (
	"id" text PRIMARY KEY NOT NULL,
	"text" text NOT NULL,
	"details" text,
	"start_day" text NOT NULL,
	"end_day" text,
	"time" text,
	"yearly" boolean DEFAULT false NOT NULL,
	"done_at" timestamp with time zone,
	"done_by_name" text,
	"created_by_id" text,
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "calendar_notes" ADD CONSTRAINT "calendar_notes_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_notes_start_idx" ON "calendar_notes" USING btree ("start_day");
