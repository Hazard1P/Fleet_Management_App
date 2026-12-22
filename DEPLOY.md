# Host Tonks Towing with Render and Supabase

Use one Render **Web Service** for the site and its Node API. Supabase provides PostgreSQL. Google Identity Services handles operator sign-in directly. You do not need Supabase Auth, a Supabase API key, a Google client secret or a separate website. Use synthetic data for initial testing.

## 1. Create the database

1. Sign in at [Supabase](https://supabase.com/dashboard) with a company-controlled account. Create a new project, choose a suitable region and store the administrator database password in a password manager. Wait for the project to be ready.
2. Open **SQL Editor → New query**. Copy the whole [supabase.sql](supabase.sql) file from this branch and run it **once**. It creates a private schema, calls and sessions tables, and a restricted login named fleet_app. Leave fleet_private outside the exposed Data API schemas.
3. Save the generated **fleet_app_password** from Results in your password manager. Never post it in chat, code, screenshots or support tickets. If you lose it, reset the fleet_app role password as database administrator and update Render. Do not drop the schema.
4. In Supabase click **Connect** and choose the **Session pooler** connection string on port **5432**. Copy its exact host and project reference. Use the username **fleet_app.PROJECT_REF** in place of postgres.PROJECT_REF and insert the generated fleet_app password. Keep the database name postgres. Use this format without brackets, spaces or query parameters.

```text
postgresql://fleet_app.PROJECT_REF:GENERATED_PASSWORD@SESSION_POOLER_HOST:5432/postgres
```

The generated password is hexadecimal. The server verifies TLS certificates. If the pooler requires an additional trusted certificate, get the official root certificate for that endpoint from Supabase and set PG_CA_CERT on Render to its PEM contents. Never turn certificate verification off.

## 2. Create the web service

1. Sign in to [Render](https://dashboard.render.com/) and connect GitHub. Grant access to Hazard1P/Fleet_Management_App.
2. Choose **New → Blueprint**. Select this repository and branch **codex/call-billing-gmail** with **render.yaml** in its root. Choose a unique service name if necessary. The blueprint selects the free web plan for initial testing. Check prices and limits before confirming.
3. Enter the two requested environment settings. **DATABASE_URL** is the private connection string from step 1. **FLEET_ALLOWED_EMAILS** is a comma-separated list of approved Google addresses, including yours. Keep the database URL in Render's environment settings only. No quotes around either value.
4. Apply the blueprint and wait for the service to become Live. Open its assigned HTTPS address. Render supplies PORT and RENDER_EXTERNAL_URL automatically. No persistent Render disk is needed.
5. Visit the same address with `/api/health` appended. Expect `{"ok":true}`. This confirms the service can read both tables. If it fails, check username, password, host, port, permissions and the Supabase project status. Do not share connection strings in logs.

**Manual alternative** if the blueprint isn't visible on the default branch: choose **New → Web Service**, the same GitHub repository and feature branch, and Node runtime. Leave the root directory blank. Build with `npm ci --omit=dev`, start with `npm start`, and use health check path `/api/health`. Set NODE_VERSION to 24, HOST to 0.0.0.0 and both settings from step 3. Disable automatic deploys during testing. Pick a region close to the database. For future changes use Manual Deploy → Deploy latest commit. If you later merge to main, update the service branch accordingly.

## 3. Register the live Google origin

1. Open [Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients) in the project that owns the supplied web client. Edit the existing Web application client ending in **337k2dp.apps.googleusercontent.com**.
2. Under **Authorized JavaScript origins**, add your exact Render address, for example `https://your-service.onrender.com`. Use the actual assigned hostname without a path or trailing slash. Keep localhost if you need local development. Save. No redirect URL is required for the popup flow.
3. Enable the [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com). Under Audience, add each operator as a test user for an External app in Testing. For an eligible Workspace-only organization, check Internal access with your admin. Confirm the permissions in [Google setup](GOOGLE_SETUP.md).
4. If using a custom domain later, configure it on Render, verify HTTPS, set APP_ORIGIN to the new HTTPS origin and add that same origin to the Google client. Use one canonical hostname on every device.

## 4. Acceptance test and go-live

- Sign in with an approved account. In Office create a test call. Open Operator on a different device with the same Google account. Verify the call appears and changes sync. Test another approved account and verify it has its own calls. Office and Operator are views within each account. There is no shared team inbox.
- In Operator choose Build calls from Gmail history. Connect the matching mailbox. Start with a narrow date range and a known sender. Check archived messages, compare the preview to source email, and import only selected calls. Confirm actual rates, distance and time before saving an invoice. Existing browser or SQLite records are not migrated automatically.
- The free plan can sleep or pause. Before field use select hosting and database plans that meet uptime, retention and backup requirements. Test restores, restrict administrator access and document customer data retention. Review Google's restricted Gmail scope requirements, including verification and any security assessment, before production. Do not use the testing audience as a permanent rollout.
