CREATE TABLE "crm_note_imports" (
  "workspace_id" uuid NOT NULL REFERENCES "crm_workspaces" ("id") ON DELETE CASCADE,
  "source_note_id" varchar(200) NOT NULL,
  "target_type" varchar(20) NOT NULL,
  "target_id" integer NOT NULL,
  "fingerprint" varchar(64) NOT NULL,
  "note_id" integer REFERENCES "notes" ("id") ON DELETE SET NULL,
  PRIMARY KEY ("workspace_id", "source_note_id", "target_type", "target_id")
);
--> statement-breakpoint
CREATE INDEX "crm_note_imports_note_idx" ON "crm_note_imports" ("note_id");
