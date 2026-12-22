-- Which papers an invoice we received is expected to have: BOTH (their invoice and their receipt), RECEIPT_ONLY, INVOICE_ONLY or NONE, with the reason for NONE.
ALTER TABLE "expenses" ADD COLUMN IF NOT EXISTS "papers_expected" text DEFAULT 'BOTH' NOT NULL;
--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN IF NOT EXISTS "no_papers_reason" text;
--> statement-breakpoint
-- A salary has neither an invoice nor a receipt, as before; now said on the invoice itself.
UPDATE "expenses" SET "papers_expected" = 'NONE', "no_papers_reason" = 'Salary' WHERE "category"::text = 'SALARY' AND "direction"::text = 'IN';
--> statement-breakpoint
-- Their receipts for a payment, as many as there are, each a file of its own.
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "expense_payment_id" text;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "documents" ADD CONSTRAINT "documents_expense_payment_id_expense_payments_id_fk" FOREIGN KEY ("expense_payment_id") REFERENCES "public"."expense_payments"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "documents_expense_payment_idx" ON "documents" USING btree ("expense_payment_id");
--> statement-breakpoint
-- The receipt each payment already has is the first of its list.
UPDATE "documents" d SET "expense_payment_id" = ep."id"
FROM "expense_payments" ep
WHERE ep."receipt_document_id" = d."id" AND d."expense_payment_id" IS NULL;
