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
GRANT SELECT,INSERT,UPDATE,DELETE ON fleet_private.mailboxes TO fleet_app;
COMMIT;
