-- Run in the existing Supabase project as postgres.
BEGIN;
CREATE TABLE IF NOT EXISTS fleet_private.mailboxes (
  owner text PRIMARY KEY,
  grant_data text NOT NULL,
  checkpoint bigint NOT NULL,
  checked_at timestamptz,
  issue text,
  lease uuid,
  available_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON fleet_private.mailboxes FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA fleet_private TO fleet_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON fleet_private.mailboxes TO fleet_app;
-- Server-only role processes all linked mailboxes for the scheduled task.
-- Keep row security in place on projects that enable it automatically.
DROP POLICY IF EXISTS fleet_mailbox_service ON fleet_private.mailboxes;
CREATE POLICY fleet_mailbox_service ON fleet_private.mailboxes
  FOR ALL TO fleet_app USING (true) WITH CHECK (true);
COMMIT;

SELECT
  has_schema_privilege('fleet_app','fleet_private','USAGE') AS schema_access,
  has_table_privilege('fleet_app','fleet_private.mailboxes','SELECT') AS can_read,
  has_table_privilege('fleet_app','fleet_private.mailboxes','INSERT') AS can_connect,
  has_table_privilege('fleet_app','fleet_private.mailboxes','UPDATE') AS can_sync,
  has_table_privilege('fleet_app','fleet_private.mailboxes','DELETE') AS can_disconnect;
