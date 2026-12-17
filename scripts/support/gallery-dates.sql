-- This is applied only to the disposable gallery database after migration.
-- Keep session and OAuth expiry on their normal clocks.
CREATE FUNCTION folio_gallery_followup_date() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  due date;
BEGIN
  NEW.created_at := TIMESTAMPTZ '2026-12-09 02:06:13+00';
  SELECT (NEW.created_at AT TIME ZONE time_zone)::date + offset_days
    INTO STRICT due FROM crm_followup_rules WHERE id = NEW.rule_id;
  NEW.snapshot := jsonb_set(NEW.snapshot, '{dueDate}', to_jsonb(due));
  UPDATE tasks SET due_date = due WHERE id = NEW.task_id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER folio_gallery_followup_date BEFORE INSERT ON crm_followup_executions
  FOR EACH ROW EXECUTE FUNCTION folio_gallery_followup_date();

CREATE FUNCTION folio_gallery_mail_date() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.last_completed_at IS NOT NULL THEN
    NEW.last_completed_at := TIMESTAMPTZ '2026-12-09 02:06:17+00';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER folio_gallery_mail_date BEFORE UPDATE OF last_completed_at ON crm_mail_connections
  FOR EACH ROW EXECUTE FUNCTION folio_gallery_mail_date();
