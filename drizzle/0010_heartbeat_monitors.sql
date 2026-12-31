ALTER TABLE "uptime_monitors" ADD COLUMN "heartbeat_token_hash" text;--> statement-breakpoint
ALTER TABLE "uptime_monitors" ADD COLUMN "heartbeat_grace_seconds" integer;--> statement-breakpoint
ALTER TABLE "uptime_monitors" ADD COLUMN "last_heartbeat_at" timestamp;--> statement-breakpoint
CREATE UNIQUE INDEX "uptime_monitors_heartbeat_token_hash_idx" ON "uptime_monitors" USING btree ("heartbeat_token_hash");
