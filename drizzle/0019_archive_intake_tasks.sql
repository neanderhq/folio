ALTER TABLE tasks
  ADD COLUMN archived_at timestamp with time zone,
  ADD COLUMN archived_by uuid REFERENCES crm_users(id),
  ADD CONSTRAINT tasks_archive_pair CHECK ((archived_at IS NULL) = (archived_by IS NULL));
