ALTER TABLE "companies" ADD COLUMN "intake_restricted" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "intake_restricted" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "intake_restricted" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- The original intake wrote the deal, reminder and any new company or person
-- in one transaction. Their DEFAULT now() values share its timestamp.
-- Follow merge chains as the survivor may contain data from the intake.
WITH RECURSIVE records AS (
  SELECT 'company' AS type, workspace_id, id, created_at, merged_into_id FROM companies
  UNION ALL
  SELECT 'person', workspace_id, id, created_at, merged_into_id FROM people
  UNION ALL
  SELECT 'deal', workspace_id, id, created_at, merged_into_id FROM deals
), restricted AS (
  SELECT r.type, r.workspace_id, r.id, r.merged_into_id
  FROM crm_lead_intakes i
  JOIN deals d ON d.id = i.deal_id AND d.workspace_id = i.workspace_id
  LEFT JOIN tasks t ON t.id = i.task_id AND t.workspace_id = i.workspace_id
  JOIN records r ON r.workspace_id = i.workspace_id
    AND (r.created_at = COALESCE(t.created_at, d.created_at) OR (r.type = 'deal' AND r.id = d.id))
  UNION
  SELECT r.type, r.workspace_id, r.id, r.merged_into_id
  FROM restricted s
  JOIN records r ON r.type = s.type AND r.workspace_id = s.workspace_id AND r.id = s.merged_into_id
), restricted_companies AS (
  UPDATE companies SET intake_restricted = true
  WHERE id IN (SELECT id FROM restricted WHERE type = 'company')
), restricted_people AS (
  UPDATE people SET intake_restricted = true
  WHERE id IN (SELECT id FROM restricted WHERE type = 'person')
)
UPDATE deals SET intake_restricted = true
WHERE id IN (SELECT id FROM restricted WHERE type = 'deal');
