# Host Tonks Towing with Vercel and Supabase

Use Vercel static hosting and a Node.js 24 Function for the API. Supabase provides PostgreSQL. Google Identity Services handles operator sign-in directly. You do not need Supabase Auth, a Supabase API key or a separate website. Use synthetic data for initial testing.
See [Phone installation and background Gmail](BACKGROUND.md) for the additional production configuration.

## 1. Create the database

1. Sign in at [Supabase](https://supabase.com/dashboard) with a company-controlled account. Create a new project, choose a suitable region and store the administrator database password in a password manager. Wait for the project to be ready.
2. Open **SQL Editor → New query**. Copy the whole [supabase.sql](supabase.sql) file from this branch and run it **once**. It creates a private schema, calls and sessions tables, and a restricted login named fleet_app. Leave fleet_private outside the exposed Data API schemas.
3. Save the generated **fleet_app_password** from Results in your password manager. Never post it in chat, code, screenshots or support tickets. If you lose it, reset the fleet_app role password as database administrator and update Vercel. Do not drop the schema.
4. In Supabase click **Connect** and choose the **Transaction pooler** connection string on port **6543**. Copy its exact host and project reference. Use the username **fleet_app.PROJECT_REF** in place of postgres.PROJECT_REF and insert the generated fleet_app password. Keep the database name postgres. Use this format without brackets, spaces or query parameters.

```text
postgresql://fleet_app.PROJECT_REF:GENERATED_PASSWORD@TRANSACTION_POOLER_HOST:6543/postgres
```

The generated password is hexadecimal. The server verifies TLS certificates. If the pooler requires an additional trusted certificate, get the official root certificate for that endpoint from Supabase and set PG_CA_CERT on Vercel to its PEM contents. Never turn certificate verification off.

Before deploying, follow [the certificate, encryption and migration guide](SECURITY_SETUP.md).

## 2. Deploy the GitHub project to Vercel

1. Sign in at [Vercel](https://vercel.com/new) and connect GitHub. Use a company team on a plan that permits commercial use. Vercel Hobby is for personal, non-commercial projects.
2. Import **Hazard1P/Fleet_Management_App** and set **Project Settings → Environments → Production → Branch Tracking** to **main**. Verify the latest successful production deployment matches the intended commit. Keep production database credentials out of unrelated previews.
3. Choose **Other** as the framework preset, leave the root at the repository root and select Node.js 24.x. The included vercel.json sets the build command to `npm run build` and output directory to `dist`. The api directory is deployed as a Node Function. Do not start a long-running server or upload the dist folder alone.
4. Under **Environment Variables**, set these for **Production** only. Mark the database URL sensitive. Do not include quotation marks.

| Variable | Value |
| --- | --- |
| FLEET_DATA_KEY | Required sensitive 64-character hexadecimal encryption key. Back it up first. |
| PG_CA_CERT | Leave unset for Supabase. Invalid extra certificates are ignored only for Supabase hosts. The bundled CA and system roots still verify the server. |
| DATABASE_URL | Private transaction pooler URI from step 1 using the fleet_app role |
| FLEET_ALLOWED_EMAILS | Comma-separated approved Google addresses including yours |
| APP_ORIGIN | Optional for the default Vercel domain. For a custom domain use its exact HTTPS origin without a trailing slash. |

5. Deploy. Open the stable production address under **Settings → Domains**. The API uses VERCEL_PROJECT_PRODUCTION_URL by default. If your domain differs or system environment variables are disabled, set APP_ORIGIN explicitly. Redeploy after any environment variable change. Choose a Function region near the database where possible.
6. Visit `/api/health` on the production domain. Expect `{"ok":true}`. A 503 indicates missing configuration, an invalid key or certificate, or an invalid connection string. A 500 can indicate a database connection, TLS or permission issue. Check the Supabase project and restricted role. Do not share credentials in diagnostics. A 404 usually means the wrong branch or project root was built.
7. If you already ran the database setup, keep your existing tables and fleet_app credentials. Use the transaction pooler hostname and port shown in Supabase Connect. Do not rerun supabase.sql.

## 3. Register the live Google origin

1. Open [Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients) in the project that owns the supplied web client. Edit the existing Web application client ending in **337k2dp.apps.googleusercontent.com**.
2. Under **Authorized JavaScript origins**, add your exact Vercel address, for example `https://your-service.vercel.app`. Use the actual assigned hostname without a path or trailing slash. Keep localhost if you need local development. Save. No redirect URL is required for the popup flow.
3. Enable the [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com). Under Audience, add each operator as a test user for an External app in Testing. For an eligible Workspace-only organization, check Internal access with your admin. Confirm the permissions in [Google setup](GOOGLE_SETUP.md).
4. If using a custom domain later, configure it on Vercel, verify HTTPS, set APP_ORIGIN to the new HTTPS origin and add that same origin to the Google client. Use one canonical hostname on every device.

## 4. Acceptance test and go-live

- Sign in with an approved account. In Office create a test call. Open Operator on a different device with the same Google account. Verify the call appears and changes sync. Test another approved account and verify it has its own calls. Office and Operator are views within each account. There is no shared team inbox.
- Connect Gmail in Operator and verify automatic imports against source messages. Review quantities and rates before billing. See [Google setup](GOOGLE_SETUP.md).
- Supabase free projects can pause during inactivity. Before field use select hosting and database plans that meet uptime, retention and backup requirements. Test restores, restrict administrator access and document customer data retention. Review Google's restricted Gmail scope requirements, including verification and any security assessment, before production. Do not use the testing audience as a permanent rollout.

For call photos, run [photos.sql](photos.sql) once in Supabase SQL Editor after the initial schema setup. Existing installations only need the photo script for this feature.

### Operator alerts and optional Gemini help

Gemini uses Google’s official JavaScript SDK (`@google/genai`) on the server. The normal dependency install includes it. Existing deployments use the same environment variables.

Dispatch alerts cover active calls updated in the last 24 hours. The app recognizes direct instructions from dispatch@rustystowingltd.com such as **Cancel call #123**, **Call #123 reassigned** and **Call #123 re-dispatched** for an existing emailed call within seven days. Put the replacement in the normal structured format on the following line or send it separately. A new call by itself leaves previous assignments active. Review the change when parked and confirm with dispatch. **Got it** dismisses the alert only. **Keep assignment** preserves the current timer. **Release call** stops an active timer after confirmation and keeps the record under **Released** for review or restoration.

1. Create a project key in [Google AI Studio](https://aistudio.google.com/apikey). Restrict it to the Generative Language API and configure project quotas. Confirm the fleet account allowlist before enabling paid access.
2. In Vercel project settings → Environment Variables add sensitive server variable `GEMINI_API_KEY` for Production. Optionally set `GEMINI_MODEL` to an available Gemini text model (default `gemini-2.5-flash`). Redeploy.
3. Sign in and tap the floating **Gemini help** sparkle in the lower right. Ask “How do I check a changed call?” Verify a reply labelled **Gemini**. A **Fleet guide** reply verifies only the local guides. No extra Google account permissions are needed.

Operators share the project quota. Each server instance limits each signed-in operator to six requests per minute. For cloud replies Google receives the typed question, the current workflow screen name when available, and fixed app guidance after the operator confirms each question. Chat stays in page memory until cleared, closed, locked or reloaded. Guide searches run locally. Keep customer and incident data out of questions. Fleet does not save chat history. Review Google's data terms for the chosen project.

Ask **Is Gmail syncing?** in the assistant. Compare the last successful call save check, the scheduled Gmail check and the in-app scan separately. A successful in-app scan can coexist with a stalled scheduler. Choose **Open Gmail sync settings** to inspect the connection. See [background Gmail](BACKGROUND.md) for scheduler checks.

In Gemini help, expand **Review** to check the selected job on My call or the queue’s priority call elsewhere. Reopen the review to refresh it. The app reads saved photo slot names and versions from the signed-in account. It calculates draft totals and checks on the device, separately from chat. No review data is appended to Google requests. Follow the links to verify items before changing charges or sending an invoice.

### Gemini cost controls

Routine questions such as “How do I send an invoice?” use built-in Fleet guides. “Review my call” opens the local checklist. These paths make no Gemini requests. Operators can explicitly ask Gemini for more detail on a guide. Cloud questions require confirmation. The browser and API screen for common identifiers before Google access. These checks cannot recognize every name, confidential detail or combination of facts. Do not paste dispatch messages. Closing chat cannot recall a request already sent.

The default fleet allowance is 100 provider attempts per UTC day per database. Set `GEMINI_DAILY_LIMIT` in Vercel to a nonnegative integer and redeploy to change it. Zero disables cloud replies while keeping guides and review available. Attempts count even on failure. A single encrypted counter uses existing storage under a separate namespace across instances. No SQL migration is needed. Separate databases and other applications using the same Google key have independent usage.

Every question is independent. The server ignores prior exchanges and extra fields. Generation is capped at 1,024 tokens. Thinking is disabled on the default Gemini 2.5 Flash model. The allowance limits requests, not dollars. Check Google project usage, quotas and billing alerts against your budget.

### Android dispatch notifications

1. After deployment, open Home in Chrome on Android or the installed app over HTTPS. Sign in. Under the account, expand **Dispatch notifications** and tap **Enable notifications**. Allow the Chrome prompt. Repeat on each device and after a new sign-in.
2. Tap **Test on this phone** to request a server push to this phone. Wait for **Test received**. Acceptance alone does not confirm delivery. One test per account per minute is allowed. If blocked, check both Android notification settings and Chrome site permissions.
3. For closed-app delivery, complete the Gmail background connection and scheduler in BACKGROUND.md. Confirm the latest background check is recent. With the app closed, verify the next authorized dispatch arrives after a scheduled sync. The push test alone does not verify Gmail import.
4. Tap the notification to open My call or resume the existing call screen. Use **Review** for a single assignment or **View all** to inspect multiple updates in newest-first order. **Turn off notifications** stops this device's alerts. Signing out or session expiry stops future sends for that session.

The server generates Web Push keys and saves them and device subscriptions in existing encrypted storage. No new SQL migration, Firebase project or Gemini request is required. Up to eight sessions per account are retained. Only Android Chrome FCM endpoints are supported. The notification contains no call details. Multiple arrivals may share one alert. Alerts are best effort, expire after 15 minutes in transit and may be delayed by the scheduler, device settings or connectivity. Check the in-app queue if an alert is missed.
