CREATE TABLE "agent_health_environments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_health_findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"series_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"code" text NOT NULL,
	"severity" text NOT NULL,
	"client" text NOT NULL,
	"component" text NOT NULL,
	"baseline" boolean NOT NULL,
	"opened_at" timestamp NOT NULL,
	"resolved_at" timestamp,
	"alerted_by" uuid[] DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_health_scans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"environment_id" uuid NOT NULL,
	"series_id" uuid NOT NULL,
	"scan_id" uuid NOT NULL,
	"content_hash" text NOT NULL,
	"scanned_at" timestamp NOT NULL,
	"received_at" timestamp DEFAULT now() NOT NULL,
	"scanner_version" text NOT NULL,
	"complete" boolean NOT NULL,
	"checked" integer NOT NULL,
	"critical" integer NOT NULL,
	"errors" integer NOT NULL,
	"warnings" integer NOT NULL,
	"info" integer NOT NULL,
	"coverage" jsonb NOT NULL,
	"findings" jsonb NOT NULL,
	"changes" jsonb NOT NULL,
	"changed_findings" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_health_series" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"environment_id" uuid NOT NULL,
	"scope_id" text NOT NULL,
	"areas" text NOT NULL,
	"baseline_at" timestamp,
	"last_scan_id" uuid,
	"last_scanned_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "agent_health_environments" ADD CONSTRAINT "agent_health_environments_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_health_findings" ADD CONSTRAINT "agent_health_findings_series_id_agent_health_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."agent_health_series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_health_scans" ADD CONSTRAINT "agent_health_scans_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_health_scans" ADD CONSTRAINT "agent_health_scans_environment_id_agent_health_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."agent_health_environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_health_scans" ADD CONSTRAINT "agent_health_scans_series_id_agent_health_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."agent_health_series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_health_series" ADD CONSTRAINT "agent_health_series_environment_id_agent_health_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."agent_health_environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_health_environments_name_idx" ON "agent_health_environments" USING btree ("project_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_health_findings_key_idx" ON "agent_health_findings" USING btree ("series_id","fingerprint");--> statement-breakpoint
CREATE INDEX "agent_health_findings_resolved_idx" ON "agent_health_findings" USING btree ("resolved_at");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_health_scans_scan_idx" ON "agent_health_scans" USING btree ("project_id","scan_id");--> statement-breakpoint
CREATE INDEX "agent_health_scans_environment_time_idx" ON "agent_health_scans" USING btree ("environment_id","scanned_at");--> statement-breakpoint
CREATE INDEX "agent_health_scans_time_idx" ON "agent_health_scans" USING btree ("scanned_at");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_health_series_key_idx" ON "agent_health_series" USING btree ("environment_id","scope_id","areas");
