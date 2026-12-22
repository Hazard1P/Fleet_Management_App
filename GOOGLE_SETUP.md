# Google sign-in, private call sync and email history

## 1. Create one Google Cloud project for the company

1. Sign in at [Google Cloud Console](https://console.cloud.google.com/) with a company-controlled administrator account. Open the project selector, choose **New project**, name it **Tonks Towing Fleet** and select it.
2. In **APIs & Services → Library**, find [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) and click **Enable**.
3. In [Google Auth Platform](https://console.cloud.google.com/auth/overview), select **Get started**. Enter the application name, support email and developer contact. Complete the initial setup.
4. Under **Audience**, choose **Internal** only if every operator belongs to the same eligible Google Workspace organization. For personal Gmail or mixed accounts choose **External**. Keep the app in Testing and add each operator's Google address under **Test users**. Test access is for evaluation. Check Google's verification requirements before production use.
5. Under **Data Access → Add or remove scopes**, select `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile` and `https://www.googleapis.com/auth/gmail.readonly`. Add `https://www.googleapis.com/auth/gmail.send` if using the Office email feature. Save. The operator importer requests read-only Gmail access. Sign-in alone does not grant mailbox access.
6. Under [Clients](https://console.cloud.google.com/auth/clients), click **Create client → Web application**. Name it **Fleet web**. Add `http://localhost:8000` under **Authorized JavaScript origins**. Do not add a path. This popup flow needs no redirect URI. Click **Create**. Copy the public client ID ending in `.apps.googleusercontent.com`. No client secret or password is used by this app.

## 2. Test on one computer

Install [Node.js 24](https://nodejs.org/) and open a terminal in the repository. Run `npm ci` and `npm test`. Create a file named `.env` beside package.json using the following format. Replace both example values with your public client ID and authorized email addresses.

```dotenv
GOOGLE_CLIENT_ID=YOUR_CLIENT_ID.apps.googleusercontent.com
FLEET_ALLOWED_EMAILS=operator1@example.com,operator2@example.com
APP_ORIGIN=http://localhost:8000
PORT=8000
```

Run `node --env-file=.env server.js`. Open **http://localhost:8000/** in Chrome. Use that exact hostname. A public domain is unnecessary for this test. If Google reports origin_mismatch, compare protocol, host and port to the registered JavaScript origin. Allow a few minutes for configuration changes.

Sign in with an allowed test account. Confirm that the email at the top matches the operator. Without an allowlist, any Google account accepted by your OAuth configuration can create a private workspace. Set the allowlist before hosting. Never commit .env or database files.

## 3. Rebuild historical calls

1. Choose **Operator → Build calls from Gmail history**. Start with a short date range and a known towing provider's sender address. Leave dates blank to search all available years. The end date is exclusive. Gmail interprets calendar search dates at Pacific midnight.
2. Click **Connect Gmail and find calls** and grant read access using the same account. The app checks the authorized mailbox. No Gmail password is required by the app.
3. The search finds up to 100 received messages containing “Pickup at” per page, including archived mail. It excludes sent mail, drafts, spam and trash. Use **Check next 100 emails** until the desired period is covered, before importing. Review the sender, pickup, provider and date. Only check calls you recognize.
4. Click **Import selected calls** and confirm the account and count. The app groups recognized messages by the second call number, keeps leading zeros, uses the earliest receipt in the scanned results and takes the latest nonempty fields. It skips existing call IDs, previously imported messages, unrecognized formats, missing required fields, conflicting providers, customers or VINs, and groups spanning more than seven days. Reused IDs or ambiguous messages need manual review in Office. Loading more mail after saving will not replace existing records.
5. Open each **Historical** call. Confirm the vehicle, customer, address and bill-to details. Review the actual rates in force on the service date before selecting charges. The app has the current sheet only. It does not infer time worked, distance, delivery or payment from email timestamps. Save the invoice only when the amounts are correct.
6. Wait for **Calls synced**. Sign in on another browser using the same account to verify the call and invoice. A different account should see its own calls only.

## 4. Make it available on phones

Use one Node web service with a persistent disk, HTTPS and a stable domain. Static hosting such as GitHub Pages cannot run the sync server. For example, on a Node hosting provider:

1. Connect the repository and select the branch containing these changes. Choose Node 24, build command `npm ci --omit=dev` and start command `npm start`. Use one instance. A persistent disk may require a paid plan.
2. Mount a persistent disk at `/var/data`. Set `FLEET_DATA_DIR=/var/data`, `HOST=0.0.0.0`, `GOOGLE_CLIENT_ID` and `FLEET_ALLOWED_EMAILS` in the host's environment settings. Use the host's assigned PORT. Keep the service private until configured.
3. Set `APP_ORIGIN` to the exact HTTPS origin provided by your host, for example `https://fleet.example.com`. Register that same origin under **Google Auth Platform → Clients → Fleet web → Authorized JavaScript origins**. Restart and open the HTTPS address. Every operator uses this same URL. Do not use localhost on the phone.
4. Configure encrypted storage, access controls, backups and retention for customer records. Use SQLite-aware backups. Use the Node server exclusively. Never serve the repository or database directory with a general static file server.
5. Before production, review [Google's Gmail scope requirements](https://developers.google.com/workspace/gmail/api/auth/scopes) and [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy). Gmail read access is restricted. External production use may require verification, a privacy policy, a verified domain and a security assessment for server-stored Gmail-derived data. Consult the organization's Workspace administrator as needed.

## Data and sync behavior

The server checks Google ID tokens and stores a 24-hour session in an HttpOnly cookie. Calls, invoice drafts, saved invoices, notes, timers, messages and imported email references are stored in SQLite under the Google account's stable ID. Gmail access tokens stay in browser memory. The importer sends parsed fields and message references to the server, never the entire mailbox. Explicitly forwarded text also becomes part of the call.

Edits save after a short delay. Other devices check every ten seconds and when the tab becomes visible. Resolve simultaneous changes to the same call before leaving. Keep the page open during network failures until saving resumes. Account mode requires connectivity. Old local-only calls are separate and are not automatically uploaded. Workspaces do not share calls between different Google users. Office and Operator are views within each account, not separate permission levels.
