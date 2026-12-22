-- Run once in a new project's Supabase SQL Editor as postgres.
-- Save the generated password directly in your hosting provider's secret settings.
BEGIN;
CREATE SCHEMA fleet_private;
REVOKE ALL ON SCHEMA fleet_private FROM PUBLIC;
CREATE TABLE fleet_private.calls (
  owner text NOT NULL, id text NOT NULL, version bigint NOT NULL, body text NOT NULL,
  PRIMARY KEY(owner,id), UNIQUE(owner,version)
);
CREATE TABLE fleet_private.sessions (
  token text PRIMARY KEY, owner text NOT NULL, email text NOT NULL, expires bigint NOT NULL
);
CREATE INDEX ON fleet_private.sessions(expires);
REVOKE ALL ON ALL TABLES IN SCHEMA fleet_private FROM PUBLIC;
DO $$
DECLARE
  password_text text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
BEGIN
  EXECUTE format('CREATE ROLE fleet_app LOGIN NOINHERIT PASSWORD %L', password_text);
  PERFORM set_config('fleet.initial_password', password_text, false);
END $$;
GRANT USAGE ON SCHEMA fleet_private TO fleet_app;
GRANT SELECT, INSERT, UPDATE ON fleet_private.calls TO fleet_app;
GRANT SELECT, INSERT, DELETE ON fleet_private.sessions TO fleet_app;
COMMIT;
SELECT current_setting('fleet.initial_password') AS fleet_app_password;
