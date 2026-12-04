-- Who at Studio Bagno and Ocriam receives the buyers' details: ticked on the partner, nobody until the office ticks them.
ALTER TABLE "partners" ADD COLUMN IF NOT EXISTS "gets_client_details" boolean DEFAULT false NOT NULL;
