# Google sign-in, private call sync and email history

The Tonks Towing public web client ID is already configured. For this project, verify the Gmail API, audience and authorized origins in the existing Google Cloud project. Skip client creation. Run `npm ci` and `npm start` for a local test at `http://localhost:8000`. Only set GOOGLE_CLIENT_ID when changing clients.

## 1. Create one Google Cloud project for the company

1. Sign in at [Google Cloud Console](https://console.cloud.google.com/) with a company-controlled administrator account. Open the project selector, choose **New project**, name it **Tonks Towing Fleet** and select it.
2. In **APIs & Services → Library**, find [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) and click **Enable**.
3. In [Google Auth Platform](https://console.cloud.google.com/auth/overview), select **Get started**. Enter the application name, support email and developer contact. Complete the initial setup.
4. Under **Audience**, choose **Internal** only if every operator belongs to the same eligible Google Workspace organization. For personal Gmail or mixed accounts choose **External**. Keep the app in Testing and add each operator's Google address under **Test users**. Test access is for evaluation. Check Google's verification requirements before production use.
5. Under **Data Access → Add or remove scopes**, select `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile` and `https://www.googleapis.com/auth/gmail.readonly`. Add `https://www.googleapis.com/auth/gmail.send` to send dispatch messages, call replies or invoices. Save. The operator importer requests read-only Gmail access. Sign-in alone does not grant mailbox access.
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

Once background Gmail sync is connected, the scheduler imports older calls even while the app is closed. History opens on All, newest first. Large mailboxes can take multiple scheduler runs. To repeat it, expand **Background Gmail sync → Rescan all Gmail history**. Wait for the new and updated counts and account sync to finish. For a one-time scan without background access, use **My call → Switch call → Connect Gmail**. The picker opens automatically when there are no jobs.

New calls received within 24 hours start as Received. Look under **History → Imported** for older calls. Check service-date rates and enter actual quantities. Existing records retain their work status, timing, drafts, saved invoices and original invoice source. Matching mail can fill blanks and link more messages. Conflicting providers, VINs, customers or dates are skipped. Unlinked records need the same call number and provider, a matching customer, VIN or numeric reference, and a receipt within seven days.

Open **My call → Emails** or **History → Call emails** to see received and sent messages. Expand a message to read it. The panel refreshes every minute while open and visible. Use **More messages** for older threads. Replies without a number must be in a verified, unambiguous call thread. Separate threads need a precise call reference, a known sender or recipient, and a date within seven days. Check Gmail for attachments, long messages and ambiguous replies. **Review reply** verifies the original call, shows the recipient and requests confirmation. A call reply does not mark an invoice sent.

In **Office → Dispatch messages**, a linked background mailbox loads received and sent dispatch messages automatically. Connect Gmail interactively for sending. Read Received and Sent messages, reply in the same thread or compose a new email. The recipient is fixed to Dispatch@rustystowingltd.com. Mail refreshes each minute while visible. Operator invoices still reply to the original call email.

## 4. Make it available on phones

Follow [Deploy on Vercel with Supabase](DEPLOY.md). The public Google client ID is already configured. Register the Vercel HTTPS origin on the existing client.

Before production, review [Google's Gmail scope requirements](https://developers.google.com/workspace/gmail/api/auth/scopes) and [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy). Gmail read access is restricted. External production use may require verification, a privacy policy, a verified domain and a security assessment for server-stored Gmail-derived data. Consult the organization's Workspace administrator as needed.

## Data and sync behavior

The server checks Google ID tokens and uses an HttpOnly session cookie across all screens. New sign-ins last 30 days by default or 24 hours when Stay signed in is unchecked. Sign out on shared devices. Existing sessions keep their original expiry. Calls, invoice drafts, saved invoices, notes, timers and imported email references are stored in Supabase Postgres when hosted, or SQLite for local testing, under the Google account's stable ID. Interactive Gmail tokens stay in browser memory. Optional background sync stores an encrypted refresh token and processes matching messages on the server. The importer saves parsed fields and Gmail message and thread IDs. Conversation text is retrieved from Gmail for the selected call and kept in memory. It is not stored in the call record.

Edits save after a short delay. Other devices check every ten seconds and when the tab becomes visible. Resolve simultaneous changes to the same call before leaving. Keep the page open during network failures until saving resumes. Account mode requires connectivity. Old local-only calls are separate and are not automatically uploaded. Workspaces do not share calls between different Google users. Office and Operator are views within each account, not separate permission levels.
