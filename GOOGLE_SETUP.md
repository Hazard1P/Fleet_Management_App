# Google sign-in, private call sync and email history

The Tonks Towing public web client ID is already configured. For this project, verify the Gmail API, audience and authorized origins in the existing Google Cloud project. Skip client creation. Run `npm ci` and `npm start` for a local test at `http://localhost:8000`. Only set GOOGLE_CLIENT_ID when changing clients.

## 1. Create one Google Cloud project for the company

1. Sign in at [Google Cloud Console](https://console.cloud.google.com/) with a company-controlled administrator account. Open the project selector, choose **New project**, name it **Tonks Towing Fleet** and select it.
2. In **APIs & Services → Library**, find [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) and click **Enable**.
3. In [Google Auth Platform](https://console.cloud.google.com/auth/overview), select **Get started**. Enter the application name, support email and developer contact. Complete the initial setup.
4. Under **Audience**, choose **Internal** only if every operator belongs to the same eligible Google Workspace organization. For personal Gmail or mixed accounts choose **External**. Keep the app in Testing and add each operator's Google address under **Test users**. Test access is for evaluation. Check Google's verification requirements before production use.
5. Under **Data Access → Add or remove scopes**, select `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile` and `https://www.googleapis.com/auth/gmail.readonly`. Add `https://www.googleapis.com/auth/gmail.send` if using the Office email feature. Save. The operator importer requests read-only Gmail access. Sign-in alone does not grant mailbox access.
6. Under [Clients](https://console.cloud.google.com/auth/clients), click **Create client → Web application**. Name it **Fleet web**. Add `http://localhost:8000` under **Authorized JavaScript origins**. Do not add a path. This popup flow needs no redirect URI. Click **Create**. Copy the public client ID ending in `.apps.googleusercontent.com`. Background imports require the additional [server setup](BACKGROUND.md).

## 2. Test on one computer

Install [Node.js 24](https://nodejs.org/) and open a terminal in the repository. Run `npm ci` and `npm test`. Create a file named `.env` beside package.json using the following format. Set the authorized email addresses. Uncomment the client ID line only for a different client.

```dotenv
# GOOGLE_CLIENT_ID=YOUR_CLIENT_ID.apps.googleusercontent.com
FLEET_ALLOWED_EMAILS=operator1@example.com,operator2@example.com
APP_ORIGIN=http://localhost:8000
PORT=8000
```

Run `node --env-file=.env server.js`. Open **http://localhost:8000/** in Chrome. Use that exact hostname. A public domain is unnecessary for this test. If Google reports origin_mismatch, compare protocol, host and port to the registered JavaScript origin. Allow a few minutes for configuration changes.

Sign in with an allowed test account. Confirm that the email at the top matches the operator. Without an allowlist, any Google account accepted by your OAuth configuration can create a private workspace. Set the allowlist before hosting. Never commit .env or database files.

## 3. Connect Gmail and review calls

On Android, enable **Background Gmail sync** once to scan previous mail on launch and check recent mail on resume. **Connect Gmail** also allows a manual full scan using the signed-in account. The app searches received and archived messages containing “Pickup at”, excluding sent mail, drafts, spam and trash. It automatically adds recognized calls, newest first. While the page is visible and authorized it checks every minute. The manual connection expires on page changes. Background sync continues independently.

Messages with the same call number are grouped. Existing calls stay intact. Use **Office → Review updates or paste a call** to check updates and ambiguous messages. Verify senders and details before billing. Calls received within 24 hours start as Received. Older calls are Historical. Check the rates in effect on the service date and enter actual quantities.

In **Office → Communication**, review the recipient and send a message, call update or saved invoice. Standalone messages default to Dispatch@rustystowingltd.com. Call updates and invoices reply in the original Gmail thread, using the first linked message and its Reply-To address or From address. Verify the final address and subject in the preview. Missing or mismatched source messages block sending. Review the preview before confirming.

## 4. Make it available on phones

Follow [Deploy on Vercel with Supabase](DEPLOY.md). The public Google client ID is already configured. Register the Vercel HTTPS origin on the existing client.

Before production, review [Google's Gmail scope requirements](https://developers.google.com/workspace/gmail/api/auth/scopes) and [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy). Gmail read access is restricted. External production use may require verification, a privacy policy, a verified domain and a security assessment for server-stored Gmail-derived data. Consult the organization's Workspace administrator as needed.

## Data and sync behavior

The server checks Google ID tokens and stores a 24-hour session in an HttpOnly cookie. Calls, invoice drafts, saved invoices, notes, timers, messages and imported email references are stored in Supabase Postgres when hosted, or SQLite for local testing, under the Google account's stable ID. Interactive Gmail tokens stay in browser memory. Optional background sync stores an encrypted refresh token and processes matching messages on the server. The importer sends parsed fields and message references to the server, never the entire mailbox. Explicitly forwarded text also becomes part of the call.

Edits save after a short delay. Other devices check every ten seconds and when the tab becomes visible. Resolve simultaneous changes to the same call before leaving. Keep the page open during network failures until saving resumes. Account mode requires connectivity. Old local-only calls are separate and are not automatically uploaded. Workspaces do not share calls between different Google users. Office and Operator are views within each account, not separate permission levels.
