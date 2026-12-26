# Phone installation and background Gmail

## One-time production setup

1. Open [Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients). Edit the **existing web client** used for sign-in. Add the exact authorized redirect URI below and save. Keep the JavaScript origin. Confirm the Gmail API and gmail.readonly scope are enabled. Save the client secret privately. If it cannot be viewed, add a new secret to this client.

   `https://fleetmanagementapp-ruddy.vercel.app/api/gmail-callback`

2. In the existing [Supabase project](https://supabase.com/dashboard), run [background.sql](background.sql) in SQL Editor as postgres. This adds a separate table. Leave the existing calls and sessions alone.
3. Enable **Cron** and **pg_net** under Supabase Integrations or Database Extensions. Verify the production domain in [schedule.sql](schedule.sql), then run that file in SQL Editor as postgres. It schedules a minute-by-minute check and returns a secret from Vault. Keep the result private. The endpoint rejects requests until step 4 is complete.
4. In Vercel → Project → Settings → Environment Variables, add **Production** sensitive values for `GOOGLE_CLIENT_SECRET` from step 1 and `CRON_SECRET` from step 3. Keep the existing database URL, encryption key, approved emails and HTTPS app origin. Redeploy production. Never place either secret in browser code or screenshots.
5. Each operator signs in, expands **Background Gmail sync** and chooses **Enable background sync**. Approve read-only Gmail access for that same account. Check for a recent **Last checked** timestamp after a minute or two. Close the app, then verify a new supported test call appears after reopening. Check Cron run history and the Vercel function status for /api/mail-sync if the timestamp stalls. Cron queues HTTP requests, so a successful Cron job alone does not confirm imports.

Google external apps in Testing typically expire Gmail refresh tokens after seven days. Complete Google's applicable verification requirements for ongoing production access. A revoked grant requires reconnecting. Supabase must stay active. Budget for around 43,200 scheduled requests per 30 days plus database and Gmail usage.

## What sync does

The scheduler checks up to eight due accounts per invocation, processing up to 20 recent messages and 20 older messages per account. Larger fleets and backlogs can take multiple minutes. The scheduler starts with recent calls and automatically works through older archived mail on successive runs, including previously connected accounts. Its progress is stored in the encrypted mailbox grant. History opens on All, newest first. The app reads saved calls immediately and can also scan history while the background import is pending. Subsequent launches and resumes check recent mail with an overlap. Use **Rescan all Gmail history** inside the background settings for another full scan. The scheduler and foreground importer use the same matching rules. They fill missing details and add Gmail links to corroborated calls while protecting operator edits and saved invoices. Older recognized jobs appear under **History → Imported**.

**Call emails** reads related received and sent messages from the connected account on demand. The background grant remains read-only. The app requests interactive permission and a separate confirmation to send a reply. Conversation bodies are excluded from call storage. This update uses the existing call records and mailbox table without a schema change.

Background grants are encrypted with FLEET_DATA_KEY. Signing out leaves sync running. **Disconnect background sync** removes the stored grant and stops imports without deleting calls. To revoke Google permissions completely, also remove access under Google Account → Security → Third-party connections. Pause Supabase Cron and wait for running sync requests to finish before rotating FLEET_DATA_KEY. Follow SECURITY_SETUP.md. The migration re-encrypts linked mailbox grants together with calls and photos. Resume Cron after all instances use the matching key.

## Install on phones

Open [Tonks Fleet](https://fleetmanagementapp-ruddy.vercel.app/operations.html) in a normal browser tab. On Android use Chrome → ⋮ → Add to Home screen → Install. Sign in from the home screen icon. This is an installable web app. Live calls and invoices require an internet connection. Only a generic offline screen is cached.

For local PostgreSQL integration tests apply background.sql after supabase.sql. On plain PostgreSQL omit the Supabase-specific anon and authenticated roles from the REVOKE statement if those roles are absent.

## Audible dispatch alerts

While signed in, expand **Dispatch sound** and tap **Enable sound**. Test sound plays a short three-pulse signal using the phone's media volume. Keep Fleet visible and focused; the browser may require a tap after reopening. A newly observed recent Gmail dispatch (within 15 minutes) or revised dispatch sounds once per new message batch; initial history, old replays, paid/closed calls and repeated syncs do not alert. The sound preference is local to this browser/account, and the message deduplication list is memory-only.

For closed-app sound, enable **Dispatch notifications**, keep background Gmail connected, and allow audible Chrome/site notifications in Android settings. The device controls the notification tone, volume, and Do Not Disturb; the web app cannot guarantee custom sound while closed. When Fleet is visible and focused, the notification worker asks the armed page to play the in-app sound. Only a confirmed response makes the required web notification silent. Otherwise Android receives the normal audible notification. The page and worker suppress a redundant refresh signal; if the page has already sounded for a recent import, the next push can claim that signal once. A completely powered-off phone cannot receive or play an alert until it turns on and reconnects; expired push messages may not arrive. Test the in-app sound and server notification separately while safely parked. Existing phone notification registrations created before endpoint-account binding need one explicit **Enable notifications** again after this security upgrade. This does not change Android's existing site permission, in-app sound preference, Gmail grants, or saved calls. Reusing an endpoint for another Google account invalidates delivery to the previous account.

On first signed-in launch, the **Enable dispatch alerts** popup provides separate opt-ins for phone notifications and foreground sound. The native Android/Chrome notification request appears only when Enable notifications is tapped; Not now / Done leaves permissions unchanged and avoids repeated prompts on later page loads. Reopen the popup from **Dispatch permissions**. A denied browser permission must be changed in Chrome site settings. The popup never requests Gmail, camera, location, or microphone access.
