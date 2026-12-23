-- Run once in Supabase SQL Editor on the existing fleet database.
BEGIN;
CREATE TABLE IF NOT EXISTS fleet_private.photos (
  owner text NOT NULL, id text NOT NULL,
  slot text NOT NULL CHECK (slot IN ('frontLeft','frontRight','rearLeft','rearRight','odometer','vin','keys')),
  version text NOT NULL, thumb text NOT NULL, image text NOT NULL,
  PRIMARY KEY(owner,id,slot),
  FOREIGN KEY(owner,id) REFERENCES fleet_private.calls(owner,id) ON DELETE CASCADE
);
REVOKE ALL ON fleet_private.photos FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON fleet_private.photos TO fleet_app;
DROP POLICY IF EXISTS fleet_photo_service ON fleet_private.photos;
CREATE POLICY fleet_photo_service ON fleet_private.photos FOR ALL TO fleet_app USING (true) WITH CHECK (true);
COMMIT;
