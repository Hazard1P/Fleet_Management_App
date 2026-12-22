# Towing control center

See [Install on phones and enable background Gmail](BACKGROUND.md).

**Hosting** · [Deploy on Vercel with Supabase](DEPLOY.md) for persistent account sync across devices.
Use Node.js 24. Run `npm ci`, `npm test`, then `npm start` and open `http://localhost:8000/`. The Node server uses the configured Tonks Towing public Google client ID by default. Set GOOGLE_CLIENT_ID to override it or explicitly set it to an empty string for local-only testing. Follow [Google sign-in and deployment](GOOGLE_SETUP.md) to enable private accounts, sync and history import.

## From intake to invoice

1. In **Office**, create a call or review an incoming call in **Review updates or paste a call**. Verify the sender, call number, addresses and provider. Incoming mail uses Gmail receipt time. Manual calls and pasted text use creation time.
2. In **Operator**, select the call. Check **Call details** and edit fields as needed. Each field saves when you leave it. Post free-text updates in **Call messages**. Office can also review and forward text that does not fit a field. Messages stay with the selected call and are excluded from invoices.
3. Tap **En route**, then **On scene**. Switch between Standby, Recovery and On scene as needed. Scene time includes standby and recovery. Stop ends timing. Delivered ends timing. The time log survives reloads and uses the device clock.
4. Copy applicable time into the draft after stopping. Resuming clears copied quantities. Choose base service, extras and billable km beyond the included allowance. Review class, coverage, premiums and quantities before saving. The call selector controls the provider, draft and invoice together.
5. Mark the call **Delivered** or confirm completion and applicable rates for historical calls. **Save invoice** captures the call fields, timing and amounts. Export saved CSV uses that snapshot. Wait for account sync. Choose **Review and email invoice**, check the original sender and itemized CAD total, and authorize Gmail sending from the signed-in account. Successful sends mark the call Invoiced. Missing or ambiguous senders block invoice email. Updating a saved invoice requires confirmation and returns it to Draft.

## Rate assumptions to confirm before issuing invoices

- BCAA follows PDF page 3 Schedule A (Richmond including Sea Island, effective November 1, 2026). RE suggests complete quarter hours of recorded recovery after minute 30 on scene. Confirm partial blocks manually. No BCAA standalone standby rate is listed.
- PDG standby starts after 15 minutes on scene. PDG recovery excludes 20 minutes of recovery. Sykes assumes recovery is winching and excludes its first 15 minutes. Hourly and per-minute suggestions prorate seconds. Override quantities if contract rules differ.
- Prices come from the supplied sheet. Blank prices, variable fuel, ICBC and ambiguous Post Garage rules are excluded. Verify the handwritten annotation on Rusty's printed $75 service before use. Cash calls, membership overages, taxes, eligibility and mileage require separate operator review. Totals sum selected lines only. Old attached invoices are retained. Unattached selections from the old shared calculator are cleared.

## Accounts and Gmail

Each Google account has a private set of calls. Sign in with the same account on each device. The operator and office views share that account’s calls, messages and invoices. They do not grant access to other operators’ data. Fleet roster edits remain on the current browser. Existing browser-only records stay separate to avoid uploading customer information to the wrong account.

On Android, enable **Background Gmail sync** once to scan previous mail on launch and check recent mail on resume. **Connect Gmail** also allows a manual full scan using the signed-in account. The app searches received and archived messages containing “Pickup at”, excluding sent mail, drafts, spam and trash. It automatically adds recognized calls, newest first. While the page is visible and authorized it checks every minute. The manual connection expires on page changes. Background sync continues independently.

Messages with the same call number are grouped. Existing calls stay intact. Use **Office → Review updates or paste a call** to check updates and ambiguous messages. Verify senders and details before billing. Calls received within 24 hours start as Received. Older calls are Historical. Check the rates in effect on the service date and enter actual quantities.

In **Office → Communication**, review the recipient and send a message, call update or saved invoice. Standalone messages default to Dispatch@rustystowingltd.com. Call updates and invoices reply in the original Gmail thread, using the first linked message and its Reply-To address or From address. Verify the final address and subject in the preview. Missing or mismatched source messages block sending. Review the preview before confirming.

## Vehicle photos

Run [photos.sql](photos.sql) once in Supabase SQL Editor as the project administrator. The script adds a private table linked to existing calls. Keep the current encryption key backed up. Local SQLite is for development with synthetic images only.

Open a synced call in Operator or Office. Use Camera or Gallery for the front left, front right, rear left, rear right, odometer, VIN and keys. Left and right are from the driver's seat. Wait for Saved before switching calls. Tap a thumbnail for a larger view, and use Refresh to see changes from another device. Retaking or removing a photo requires confirmation. The counter shows saved photos. Photos remain optional for invoicing and are excluded from outgoing emails.

Android needs an internet connection to save photos. The app converts supported images to JPEG up to 2048 pixels on the longest side and strips embedded location metadata. Supabase stores encrypted photos and thumbnails separately from call records. Monitor database storage and include photos in your backup and retention plans.
