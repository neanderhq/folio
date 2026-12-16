ALTER TABLE "tasks" ADD COLUMN "cancelled_at" timestamp with time zone;
--> statement-breakpoint
CREATE TABLE "crm_lead_intakes" (
  "workspace_id" uuid NOT NULL REFERENCES "crm_workspaces" ("id"),
  "submitted_by" uuid NOT NULL REFERENCES "crm_users" ("id"),
  "request_id" uuid NOT NULL,
  "fingerprint" varchar(64) NOT NULL,
  "deal_id" integer NOT NULL UNIQUE REFERENCES "deals" ("id") ON DELETE CASCADE,
  "task_id" integer UNIQUE REFERENCES "tasks" ("id") ON DELETE SET NULL,
  "outcome" varchar(12),
  "reason" varchar(500),
  "resolved_by" uuid REFERENCES "crm_users" ("id"),
  "resolved_at" timestamp with time zone,
  PRIMARY KEY ("workspace_id", "submitted_by", "request_id")
);
