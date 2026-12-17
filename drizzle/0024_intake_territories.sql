CREATE TABLE "crm_intake_territories" (
  "workspace_id" uuid NOT NULL REFERENCES "crm_workspaces" ("id") ON DELETE CASCADE,
  "territory_key" text NOT NULL,
  "name" varchar(80) NOT NULL,
  "member_ids" uuid[] NOT NULL,
  "next_index" integer NOT NULL DEFAULT 0,
  "version" uuid NOT NULL DEFAULT gen_random_uuid(),
  PRIMARY KEY ("workspace_id", "territory_key"),
  CHECK (cardinality("member_ids") BETWEEN 1 AND 20),
  CHECK ("next_index" >= 0 AND "next_index" < cardinality("member_ids"))
);
--> statement-breakpoint
ALTER TABLE "crm_lead_intakes"
  ADD COLUMN "assigned_owner_id" uuid REFERENCES "crm_users" ("id") ON DELETE SET NULL,
  ADD COLUMN "routing_reason" varchar(160);
