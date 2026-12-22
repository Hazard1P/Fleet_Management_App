-- Enable Cron and pg_net first. Run as postgres. Only the new scheduler key is returned.
CREATE EXTENSION IF NOT EXISTS pg_net;
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM vault.secrets WHERE name='fleet_cron') THEN
    PERFORM vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text,'-',''),'fleet_cron');
  END IF;
END $$;
SELECT cron.schedule('fleet-gmail-minute','* * * * *',$job$
  SELECT net.http_get(
    url := 'https://fleetmanagementapp-ruddy.vercel.app/api/mail-sync',
    headers := jsonb_build_object('Authorization','Bearer ' ||
      (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='fleet_cron')),
    timeout_milliseconds := 55000
  );
$job$);
SELECT decrypted_secret AS "CRON_SECRET" FROM vault.decrypted_secrets WHERE name='fleet_cron';
