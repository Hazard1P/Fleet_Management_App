# Towing control center

See [Install on phones and enable background Gmail](BACKGROUND.md).

**Hosting** · [Deploy on Vercel with Supabase](DEPLOY.md) for persistent account sync across devices.
Use Node.js 24. Run `npm ci`, `npm test`, then `npm start` and open `http://localhost:8000/`. Local development defaults to temporary storage on a new install. See [local encryption and persistence](SECURITY_SETUP.md#local-development). The Node server uses the configured Tonks Towing public Google client ID by default. Set GOOGLE_CLIENT_ID to override it or explicitly set it to an empty string for local-only testing. Follow [Google sign-in and deployment](GOOGLE_SETUP.md) to enable private accounts, sync and history import.

## Driver workspace

The dashboard prioritizes a running call, then active pickups. **Active calls** lists only open assignments. Billing & delivery shows a count on Home. Open it to review individual items in Shift. The live timer measures the current interval. **Call totals** accumulates all intervals, including earlier standby and recovery periods.

The sticky navigation shows the call phase, saved photo count, selected charge count and draft total. **Take photo** opens the first missing shot. Drivers can also use any tile in any order. The highlighted corner is shown from the driver's seat with the front facing up. Photo progress is informational and does not block billing.

Invoice progress follows completion, saving and email. **Sent** reflects a recorded Gmail send for the saved version. Manually marking an invoice invoiced or paid does not send email. Open **Saved invoice and CSV** to review or export the saved version.

## From Gmail to invoice

1. Import supported calls from Gmail. Verify the sender, references and provider before billing.
2. In Operator or Office, open Active, Completed, Invoiced or Imported. Paid calls stay under Invoiced. Select a call to edit its details and notes or correct the recorded timestamps. Time edits clear copied time charges. Review and update the invoice before sending again.
3. Tap **En route**, then **On scene**. Switch between Standby, Recovery and On scene as needed. Scene time includes standby and recovery. Stop ends timing. Delivered ends timing. The time log survives reloads and uses the device clock.
4. Review the draft in **Charges**. Automatic time uses eligible intervals when service stops, the vehicle is picked up or the call closes. The live estimate previews those charges. Choose **Standard vehicle** only after checking the class and coverage. Enter distance from the provider’s required origin before included kilometres. The app deducts the allowance. For special vehicles choose your own rates and enter only excess kilometres in the rate table.
5. Mark the call **Delivered** or confirm completion and applicable rates for historical calls. **Save invoice** captures the call fields, timing and amounts. Export saved CSV uses that snapshot. Wait for account sync. Choose **Review and email invoice**, check the original sender and itemized CAD total, and authorize Gmail sending from the signed-in account. Successful sends mark the call Invoiced. Missing or ambiguous senders block invoice email. Updating a saved invoice requires confirmation and returns it to Draft.

### Editing a draft

**Gmail checks** — If a history scan stops, retry the current call, skip it, or review the completed portion. Incomplete calls are excluded from that preview. Before emailing invoices, the app verifies each original thread. A prior sent Tonks invoice for the same call in that thread is skipped in batches. An individual resend requires explicit confirmation. Check other threads and external billing records separately.

**Autofill from Gmail** under Shift → History scans all matching pages using the operator’s Gmail connection. Leave filters empty for all past calls. Compare the proposed fields and uncheck any exceptions before applying. The scan uses anchored dispatch fields, explicit Tonks references in sent replies, and recorded service intervals under the configured billing mode. Verify the service-date rates. Missing timestamps, unlabelled payments and ambiguous records require manual review. Existing saved invoices are comparison only. The scan does not send email.

**Bulk invoices** — Filter the history, then choose **Review matching invoices**. The selection spans every matching page. Uncheck exceptions, verify service-date prices, and save new drafts. Review the remaining saved invoices and original senders before confirming email. Keep the screen open until sending finishes. After interruption, check Gmail Sent before retrying any uncertain delivery. Prior billing, audit flags, unresolved assignments, duplicate invoice numbers and unconfirmed imports require individual review.

**Shift → History** shows 25 calls per page, newest first. Search by call, invoice, customer, vehicle, location or charge. Filter by provider, status, Pacific receipt dates or flagged items. Invoiced includes paid calls. Imported emails without completion evidence are listed separately. The total sums saved invoices across all matching pages, including drafts, and does not represent collected payments.

**Shift → History** checks the signed-in operator’s saved invoices and completed calls, including sent and paid work. Open **Invoice → Saved invoice review** to compare timestamps, work notes and billed quantities. Review flags are prompts, not proof of an amount owed. The current sheet may differ from the rate in effect on the service date. Verify coverage and any prior payments before editing. Supported missing time charges can be added to an unchanged unsent draft after confirmation. The review never sends email.

When a rate sheet is missing, **Charges → Manual charges** opens automatically. Enter each description and its approved CAD total, including applicable surcharges, and tap **Add charge**. Confirm a zero amount only for a no-charge item. Remove and re-add a line to correct it before saving.

Change a quantity, uncheck a charge, or tap a unit price and record a reason for the change. These choices apply to the selected call and take priority over automatic charges. **Reset** removes that manual choice and recalculates eligible charges. **Manual** keeps current quantities and pauses automatic billing. **Clear draft** switches to manual and clears selections. Imported historical calls use manual billing. Review any warnings and save an updated invoice to replace an earlier snapshot.

## RCMP impoundments · September 1, 2024

Select the approved gross vehicle weight band or motorcycle under Charges. The sheet overlaps at 9,073 kg, so confirm the class there. Enter every billable kilometre and storage day. Hook up and dollies are separate selections. Dollies appear only through 6,300 kg. Check the motorcycle storage amount against the original before saving.

Automatic time uses completed half hours of standby and recovery after timing stops. Review partial intervals and add clean up or load and secure manually. The printed half-hour price applies to the remaining half hour after whole hours. A manual hourly price override uses half the overridden price. Changing class clears selected charges after confirmation. Unpriced RCMP calls remain on hold at shift review. Jon’s rates remain separate.

## ICBC · August 2024 sheet

Under Charges choose Category I (1–2,999 kg) or II (3,000–6,300 kg), day (7 am–6 pm) or night (6 pm–7 am), then the approved whole-kilometre distance from 6 through 46. The table stops at 46 km. Verify the applicable period and distance manually. Tap the tow price to record an authorized override. Changing the distance or band restores the published price.

Use the category filters for standby, recovery, clean up and load and secure. Add approved half hours or hours manually. Storage quantities are approved units. The optional fuel field expects the eligible dollar amount before the 25% surcharge. No surcharge is added by default. Verify eligibility and any handwritten exceptions before issuing an invoice. ICBC calls without charges stay on hold in Shift until priced.

## Rate assumptions to confirm before issuing invoices

- BCAA follows PDF page 3 Schedule A (Richmond including Sea Island, effective November 1, 2026). RE suggests complete quarter hours of recorded recovery after minute 30 on scene. Confirm partial blocks manually. No BCAA standalone standby rate is listed.
- PDG standby starts after 15 minutes on scene. PDG recovery excludes 20 minutes of recovery. Sykes requires winching confirmation and excludes the first 15 minutes of recovery. Automatic hourly charges use completed half hours. PDG per-minute rates prorate seconds. AXA requires a class choice. Rusty’s service price requires manual review. Override quantities if contract rules differ.
- Prices come from the supplied sheet. Blank prices, variable fuel and ambiguous Post Garage rules are excluded. Verify the handwritten annotation on Rusty's printed $75 service before use. Cash calls, membership overages, taxes, eligibility and mileage require separate operator review. Totals sum selected lines only. Old attached invoices are retained. Unattached selections from the old shared calculator are cleared.

### BCAA arrival bonus

For new unsaved BCAA calls in an automatic billing mode, the BO bonus adds exactly CAD $5.00 once when the first recorded **On scene** time is within 45 minutes (inclusive) of the original recorded assignment/receipt. It never starts from En route or a newer email revision. Missing or out-of-order timestamps, unresolved/released assignments and historical imports do not qualify automatically. Corrections recalculate an automatic unsaved bonus; explicit manual choices and existing saved invoices remain unchanged. The original printed $5.50 sheet rate remains available for historical/manual invoice reconciliation, with a review warning when a new manually selected amount differs from the requested $5.00.

## Accounts and Gmail

Each Google account has a private set of calls. Sign in with the same account on each device. The operator and office views share that account’s calls, messages and invoices. They do not grant access to other operators’ data. Existing browser-only records stay separate to avoid uploading customer information to the wrong account. The server uses Google's verified persistent subject identifier, not an email address, call number or browser profile, as the account key. Calls (including saved invoices), photos, shifts, schedules, Gmail grants and Help feedback are isolated by that key, encrypted with account-bound context, and restored only to the matching authenticated account. An old tab cannot read the identity of a replacement session. Android push endpoints are bound to one active account/session at a time. The shared private database provides logical separation rather than a separate database per operator; the restricted backend service performs the account checks.

On Android, enable **Background Gmail sync** once to scan previous mail on launch and check recent mail on resume. **Connect Gmail** also allows a manual full scan using the signed-in account. The app searches received and archived messages containing “Pickup at”, excluding sent mail, drafts, spam and trash. It automatically adds recognized calls, newest first. While the page is visible and authorized it checks every minute. The manual connection expires on page changes. Background sync continues independently.

Once background Gmail sync is connected, the scheduler imports older calls even while the app is closed. History opens on All, newest first. Large mailboxes can take multiple scheduler runs. To repeat it, expand **Background Gmail sync → Rescan all Gmail history**. Wait for the new and updated counts and account sync to finish. For a one-time scan without background access, use **My call → Switch call → Connect Gmail**. The picker opens automatically when there are no jobs.

New calls received within 24 hours start as Received. Look under **History → Imported** for older calls. Check service-date rates and enter actual quantities. Existing records retain their work status, timing, drafts, saved invoices and original invoice source. Matching mail can fill blanks and link more messages. Conflicting providers, VINs, customers or dates are skipped. Unlinked records need the same call number and provider, a matching customer, VIN or numeric reference, and a receipt within seven days.

Open **My call → Emails** or **History → Call emails** to see received and sent messages. Expand a message to read it. The panel refreshes every minute while open and visible. Use **More messages** for older threads. Replies without a number must be in a verified, unambiguous call thread. Separate threads need a precise call reference, a known sender or recipient, and a date within seven days. Check Gmail for attachments, long messages and ambiguous replies. **Review reply** verifies the original call, shows the recipient and requests confirmation. A call reply does not mark an invoice sent.

In **Office → Dispatch messages**, connect the signed-in Gmail account. Read Received and Sent messages, reply in the same thread or compose a new email. The recipient is fixed to Dispatch@rustystowingltd.com. Mail refreshes each minute while visible. Operator invoices still reply to the original call email.

## Vehicle photos

Run [photos.sql](photos.sql) once in Supabase SQL Editor as the project administrator. The script adds a private table linked to existing calls. Keep the current encryption key backed up. Local SQLite is for development with synthetic images only.

Open a synced call in Operator or Office. Use Camera or Gallery for the front left, front right, rear left, rear right, odometer, VIN and keys. Left and right are from the driver's seat. Wait for Saved before switching calls. Tap a thumbnail for a larger view, and use Refresh to see changes from another device. Retaking or removing a photo requires confirmation. The counter shows saved photos. Photos are optional and excluded from invoices. Enter start and end truck odometer readings in kilometres per call. Total distance is separate from billable kilometres. Use the Distance filter to select the correct provider rate. Save the odometer photo and choose Send to dispatch to confirm a separate email to dispatch@rustystowingltd.com with only that JPEG and the call mileage. Retry upload retains a failed photo in memory until the view is replaced. For missing photo storage or permissions, reapply photos.sql.

Android needs an internet connection to save photos. The app converts supported images to JPEG up to 2048 pixels on the longest side and strips embedded location metadata. Supabase stores encrypted photos and thumbnails separately from call records. Monitor database storage and include photos in your backup and retention plans.

## Operator shift

On arrival choose **On location · Start service**. Fleet attempts one automatic arrival reply to the original call thread. Use **Email update** only for a confirmed extra update or retry. Check Gmail Sent first if delivery is uncertain. At the scene, select the applicable rate and review extras. For towing, **Vehicle picked up** ends scene time. Choose **Delivered** after drop-off. For roadside work use **Complete service · No tow**. Save each invoice. Review and confirm the final invoice individually or in shift review.

**Review shift invoices** groups newly completed work for the signed-in operator until invoiced, including unfinished billing across restarts. Historical imports stay separate. Confirm the itemized totals and recipient list to send one invoice per original sender and thread. If a send is uncertain, check Gmail Sent before retrying. Mark an already sent invoice invoiced in History.

## My schedule

Signed-in drivers can use **My schedule → Plan or edit a shift** on the dashboard. Choose a start date and Vancouver start and end times. An earlier end means the next day. Each account can save one shift per start date. Adjacent shifts are allowed. Shifts describe planned hours only and do not start timers, limit access to calls or trigger invoice sending. The schedule uses the existing encrypted sync store with a separate account namespace. No database migration is required.

Under **Paste multiple days**, enter one start date per line using Vancouver time in 24-hour format. Use `YYYY-MM-DD 17:00 03:00` for an overnight shift, `YYYY-MM-DD off` for a day with no shift starting, or `YYYY-MM-DD 17:00 open` when the release time is unknown. Append ` | Early release possible` for notes. Review the account and dates before saving. Unlisted dates stay unchanged. To confirm an open shift’s end, select Scheduled hours and enter the end time.

### Google Calendar in My schedule

Enable **Google Calendar API** in the same Google Cloud project as the app’s OAuth web client. In **Google Auth Platform → Data Access**, add `https://www.googleapis.com/auth/calendar.events.readonly`. Include operators as test users if the app is in testing. Google may require verification for a public rollout.

Select **Connect Google Calendar** using the signed-in Fleet account. The primary calendar appears for the seven days starting on the chosen date. Calendar access is read-only, separate from background Gmail access and held in this page only. Refresh manually or return to the page to refresh while authorized. Reconnect after reloading. Calendar events never change billing or saved shifts. Schedule import links contain the dates and notes in the URL fragment. Keep these links private and check the account and replacement dates before saving.

### Closing a call

Home shows active assignments only. Completed calls move immediately to History, with separate billing and delivery review links in Shift. Direct links still open the requested call. After delivery or service completion, review Photos, continue to Charges, review the invoice and save to reach Shift. Open the next active call from there or review the shift before sending invoices.

**Review & send** emails the saved, unsent photo versions only to dispatch@rustystowingltd.com. Vehicle photos and odometer photos use separate messages. Each subject includes the call number and vehicle. The body includes the provider, pickup and destination when available. The odometer message also includes recorded truck mileage. A saved photo is not yet emailed. A successful Gmail send records a message ID for each included version. Check Gmail Sent before retrying an uncertain delivery. Invoice replies stay separate on the original sender’s thread.

## Actual shift clock

Clock in from Home or Shift using a truck number. The server records the actual start and end. A matching planned shift is saved at clock-in, including overnight work. Use notes for early release or truck issues. Optional pre-trip and post-trip checks are reminders only. Entering an opening odometer requires a closing reading at least as high.

Use **Finish shift & clock out** on Home or Shift → Clock. The app shows the signed-in account and checks call sync before confirmation. The reminder for a scheduled end runs while the page is open. Open calls and timers continue until handled by the operator. After the server confirms clock-out, the report selects the closed shift and opens a review of that shift’s pending invoices when synced. Reopen this review under Shift → Reports by selecting a recorded closed shift. Saving drafts, sending individual invoices and emailing the accounting summary each require operator action.

The signed-in driver's clock and last ten shifts use separate account-scoped storage. Calls are attributed by work start, falling back to the first time log or receipt time. Imported history is excluded. Invoiced and paid totals are separate from saved drafts. Totals reflect current records, so later invoicing updates past shift totals. Sending outstanding invoices is independent of clock-out. Clock operations require connectivity.

### Check every operator’s background Gmail sync

In a trusted server environment with the production database URL, data key, allowed emails and any configured CA already available, run `npm run check-operators` with Node 24. Keep these settings private. The read-only check numbers unique addresses in `FLEET_ALLOWED_EMAILS` order, starting at 1. It reads mailbox metadata using the app's existing encryption settings. It never contacts Gmail or reads messages.

A recent check indicates a successful scheduled poll within five minutes. Pending history can take several polls. For missing or expired connections, the affected operator can tap Gmail on Home and connect their own account. For stale checks across operators, verify Supabase Cron job `fleet-gmail-minute` and Vercel's `/api/mail-sync` responses. Review unlisted connections against staff changes. Unreadable records warrant checking the configured data key before making changes. Exit status 1 indicates incomplete verification or a failed check. This report does not test interactive sign-in or email delivery.

### Quick import review
Home → Review imported calls opens a newest-first queue of Gmail-linked calls regardless of current work or invoice status. Filter Needs review, Missing details, All imported, or Reviewed and search all matching calls. Open individual calls to check the dispatch. Mark reviewed records only the reviewed Gmail references; a new message returns the call to Needs review. Reviewing does not start a timer, accept an assignment, save charges, or send an invoice.

Invoice association: each imported call links directly to its own invoice screen. Check Gmail for existing invoice verifies the explicit call number, original sender and original thread; a single matching sent invoice may be linked as evidence after confirmation. If a new Gmail check matches the saved invoice reference, original call and thread, and unchanged total, the operator may explicitly confirm it was previously invoiced. That confirmation removes the call from pending billing without another email, changing charges or marking it paid. Mismatches and uncertain sends stay held for review. When an unchanged saved invoice has already been submitted outside Fleet or the match is unavailable, the operator can use **Clear call** (already billed; removed from pending, kept in History) on the shift row or Invoice screen. Confirm the exact call, invoice number, and amount. Fleet stores a distinct operator attestation (not a Gmail receipt or payment confirmation), preserves the saved invoice, and blocks it from all invoice send pathways. A conflicting number, changed saved invoice, active timer, or unresolved send must be reviewed instead. Keep Fleet open until the change syncs. Historical autofill can link verified evidence in bulk for unbilled calls. Evidence retains the sent message reference, amount and optional invoice number, never the email body. It holds new billing until reviewed and removed; it does not create revenue, mark a call paid, alter a saved invoice, or send mail. Conflicting amounts or duplicate invoice references require manual review.

### Help improvement feedback
Open Help → Improve Fleet. The on-device classifier turns an optional general usability description into a reviewable screen, issue category and impact; the text is discarded. Reply ratings also require an explicit click. The authenticated feedback endpoint saves only validated categorical signals in the separate encrypted account namespace, deduplicates retries, limits submissions and caps retained events (200; entries older than 90 days are omitted/pruned on new writes). A 30-day heuristic ranks recurring friction with recent and blocking feedback weighted more highly. Help shows prioritized suggestions, relevant local guides and an exportable coding brief with candidate files and synthetic acceptance tests. No backend self-modification, code execution, GitHub writes, AI-provider transmission or deployment is performed by feedback. The operator can clear the feedback store independently of calls and invoices.

### ChatGPT scheduled review connection
The operator can explicitly pair a private reader from Help → Improve Fleet → Connect ChatGPT scheduled review. The reviewing assistant locally generates a random 32-byte token as 64 lowercase hexadecimal characters and passes the operator only `FLEET-<sha256(token)>` (a public fingerprint, not the reader credential). Fleet stores the fingerprint-to-account binding in encrypted storage, checks that the fingerprint is not bound to another account, and expires the opt-in after 90 days; the operator can revoke it immediately. The assistant uses `GET /api/improvement-feed` with the private bearer token; this endpoint exposes only the same aggregate report and coding brief for the paired account, supports ETag/304 for unchanged revisions, and has no write or deployment capability. The reader never receives raw feedback, emails, photos, call records, payment details, account IDs or credentials. Scheduled work should use the report revision to avoid repeated AI/code work; validate proposed edits with synthetic tests and release only through the existing approved GitHub/Vercel workflow. No additional paid AI API is needed for the review.

### End-of-shift accounting

Choose **Shift reports** on Home or **Shift → Reports** in My call. Select a recorded shift (including overnight shifts) or a manual Vancouver-time window if the clock was not used. The report lists current call, separately recorded job, and invoice numbers, provider, call and invoice status, saved CAD amounts and review flags. Calls are assigned by first work time, or original receipt if unavailable, using start-inclusive/end-exclusive timestamps; imported historical receipt-only calls are flagged for verification. Job numbers can be entered in View or edit call details and explicitly labelled job numbers can be imported from dispatch; the app record ID is not treated as a separate accounting job number. Paid, invoiced, saved drafts and prior invoice evidence are separate; unresolved financial rows are excluded from totals. Copy the summary or download CSV, importing reference columns as text to preserve leading zeros. This does not send mail, change payment records or save invoices. Reports reflect current records, not a frozen clock-out snapshot.

For a completed shift or past manual window, choose **Review & email summary**. Review the From address, fixed photo recipient (`dispatch@rustystowingltd.com`), subject, full summary and CSV attachment before **Send summary and CSV**. The app verifies the signed-in Gmail account, syncs calls, checks for changes and searches Gmail Sent for matching prior summaries before sending. A duplicate or uncertain attempt requires an explicit additional confirmation. No photo attachments, customer contact details or individual invoice emails are included; clock-out alone never sends this email.

Use the Accounting shift summary shortcut on Home or Shift to jump straight to the report. Filter the on-screen calls by missing references or review flags and search by call, job or invoice number. All export and email actions still include the entire selected shift. The same reference search is supported in imported-call review and the existing call/history search.

### Tax-time CSVs (Canada)

Open **Operator statistics → Tax records · TurboTax Canada**, or use the annual tax records shortcut in Accounting shift summary. Choose the applicable reporting period (defaults to the current calendar year). Call reconciliation exports one record per call touching the period, including cross-period or undated exceptions for review, current saved call charges and prior Gmail evidence separately. An invoice marked paid is not proof of the operator's personal pay or its payment date. The user fills the blank verified business revenue, GST/HST or actual pay fields from their own records; do not add prior evidence to current charges or treat Fleet company invoices as personal income. Shift/pay log includes completed recorded shifts, clock hours and odometers, with blank verified pay/date/reference columns; do not add overlapping call and shift mileage. The blank expense template contains only column headings to populate from actual receipts. TurboTax Canada documents spreadsheet expense upload but not an exact public CSV schema; these are supporting records and a blank preparation template, not a guaranteed direct import. Employees reconcile against T4 and pay statements; self-employed operators reconcile their own eligible income and expenses for T2125. Confirm tax treatment and expenses with your accountant. See [TurboTax Canada 2026 expense spreadsheet guidance](https://turbotax.intuit.ca/tips/turbotax-for-current-tax-year-is-now-available) and [CRA business records](https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/sole-proprietorships-partnerships/business-records.html).

The primary **Download daily revenue CSV** groups current verified-in-app billed charges into one row per recorded service day (completion date preferred, then first work or original dispatch receipt), with paid/outstanding, drafts, prior evidence and unresolved amounts separate. Dates use Vancouver time. No personal earnings or cash receipt amounts are inferred. Reference conflicts, unconfirmed sends, replacements and other unresolved billing are excluded from the primary daily billed total and appear as review amounts. Cross-period and undated records remain available in the detailed reconciliation; never count the same call or prior evidence twice. Days with no recorded calls are not represented as zero-income days.

### My profile

The **Profile** shortcut on Home and the Fleet navigation opens `/profile.html` (the legacy `/statistics.html` route serves the same page and preserves tax-record links). It shows the authenticated Google account only: clocked shift history and totals for the selected Vancouver reporting period, the active shift, recorded shift distance, planned roster and next shift, call/provider statistics, daily billed revenue using the same service-date logic as the daily CSV, call breakdown, and all existing accounting and tax exports. Select a completed shift to open that individual accounting report. Existing clock and roster editing remain available; the profile uses the existing per-account API and never stores a second copy of call, clock, or schedule records. Hours/odometer and company invoiced revenue are operational records, not payroll or verified personal taxable income.

### Google account lifecycle

Profile → **Google account & data** provides explicit, reversible account deactivation. Normal sign-out ends only that device session and retains the account's separately authorized background Gmail connection; it does not transfer or delete any records. Deactivation pauses that verified Google subject across all devices, revokes its sessions, suspends the existing encrypted Gmail grant/checkpoint and blocks its paired read-only feedback feed until reactivation. A fresh verified Google sign-in with the same immutable subject reactivates only that account and restores access to its own calls, invoices, photos, shift clock, schedule, statistics and saved feedback. Existing active accounts need no migration. Other Google accounts are unaffected; no data is copied or deleted. Foreground Gmail sends revalidate the current Fleet session before sending. To permanently disconnect Gmail rather than pause it, use Disconnect Gmail. Administrator allowlist checks still apply.

### Public front page and copyright

The Home page shows the public Tonks Fleet introduction only after the session check confirms the Google account is signed out. No calls, account information, revenue, photos, shift records or operational links are rendered in the public showcase; authenticated users retain the existing driver dashboard. If Google sign-in is unavailable, Home stays closed to private records and does not hydrate legacy local drafts. All served pages, including the profile alias, legal notices and cached offline notice, display **Copyright © 2026 Central Synaptic Intelligence Systems** for application design and branding. Existing legal terms and third-party ownership are unchanged.

The signed-out landing also contains a benefits section and three static WebP screenshots of the actual dispatch, invoice and profile interfaces with explicitly labelled fictional demo data, synthetic provider/charges, and no live customer records, account details, rates or credentials. The images are generated from a network-isolated browser fixture using `scripts/render-demo-previews.py`; build the app first (`npm run build`) and run the script with a local Chromium executable (Python Playwright and Pillow required). The gallery is part of the signed-out panel only and does not request any private API.

## Release history

Add the newest entry first for each update. Use a YYYY-MM-DD date, distinguish candidates from confirmed releases, summarize visible changes, and record the commands, results and any verification gaps. Add a production revision and date only after confirming deployment.

### 2027-01-01 — Consolidated shift billing review (candidate)

Open Home → Shift reports. The selected Vancouver window shows each provider dispatch number, internal job, invoice and saved CAD charge. Paid plus invoiced excludes drafts, prior evidence and financial review rows. Filter for repeated references, missing fields, unbilled jobs, uncertain sends or excluded rows. Counts can overlap. CSV totals appear once in separate columns on the first data row. Downloads and email previews include the full window even when filtered.

Within a window, repeated Fleet IDs, internal jobs or dispatch numbers for the same provider hold all affected rows for review. Invoice conflicts across shifts still block counting. A missing internal job number alone remains a warning. The report does not change saved invoices or clock totals.

Based on fbc8d9610f9db62cf2370838e6e95191b94d1e35. Node 24.22.3, npm ci --offline --ignore-scripts --no-audit --no-fund with cached dependencies, npm test (238 passed), npm run build and synthetic Chromium at 375 × 900 and 1440 × 900 passed. Checked corrected and manual overnight windows, filters, downloaded CSV and cancelled email review. No real devices, accounts, mail or deployment tested.

### 2027-01-01 — Clear stale invoice selection (review candidate)

- Fresh operator entry, reload and background call updates select active assignments only. Explicit Shift/History links still intentionally open completed records. No record, invoice status, charge, email receipt or payment is altered by navigation.
- The prior-invoice association check is always accessible but collapsed by default for ordinary imported drafts; linked evidence and uncertain deliveries stay prominent. Show the last check result through ordinary rerenders, invalidate on a changed call or reference. Return Home without modifying the saved invoice.
- 237 Node tests and build passed; synthetic Chromium verified default selection, explicit review, collapsed association, stable check result, offline and return Home. Live signed-in device/mailbox remains unverified.

### 2027-01-01 — Aggregate Home review (candidate)

Home lists active assignments only. Billing & delivery counts each outstanding call once and opens Shift, including pending charges and unconfirmed invoice or photo deliveries. Open Shift reports to see detailed accounting. Clock-out on Home no longer opens individual invoices. No email is sent by navigation. The home build passed npm run build, npm test (233 tests), and synthetic Chromium checks with six closed jobs and one active job. No production data or live mail was used.

### 2027-01-01 — Active calls on Home (review candidate)

Home now separates active work from completed calls needing billing or delivery review. Synthetic Chromium reproduced four paid rows with zero active calls and verified immediate completion, overnight calls, offline rendering and reconnect after the fix. No stored calls or shift dates change. The isolated home stage passed npm test (232 tests), npm run build and the synthetic Home browser check.

### 2026-12-28 — Same-page Gmail authorization candidate

- Reuse a verified read/send grant in memory for call updates, replies, invoices, photos, dispatch and shift summaries. Recheck the Fleet session and Gmail profile. The read-only importer shares simultaneous refreshes for the same grant and handler.
- Reload, expiry or sign-out can require Google again. No persistent send permission added. Rebased on ca6aaeb with corrected shift review intact.
- Node 24 npm test passed 232/232 and npm run build passed. Mocked Chromium call replies at widths 390 and 1366 shared one request across two sends, then requested access after reload. No live mail, Google consent or production verification.

### 2026-12-28 — Active shift correction candidate

On base `3d36005370ef22d1c79655c98775bfdcbeb1857f`, clock in first, then use **Shift clock → Correct shift start** while on duty. Enter the actual Vancouver date and time, including the previous date for overnight work. Review and confirm. You can revise the start up to the original clock-in, without overlapping a closed shift. Ambiguous and nonexistent times are rejected.

The original clock-in, checks, notes, plan and correction history stay with the shift. Hours and reports use the revised start up to but excluding clock-out. Existing call timing rules still apply. No calls, invoices or checks are created by correcting the clock. Closed shifts remain unchanged. **Accounting shift summary → Manual time window** remains available for separate reporting.

### 2026-12-28 — Mobile orientation and shift review candidate (local only)

- Rebased the mobile layout on verified production main `3d36005370ef22d1c79655c98775bfdcbeb1857f` after its successful Vercel deployment. Preserved the new Profile stylesheet and accounting logic. Compact landscape navigation leaves room for Help. Safe-area padding, keyboard resizing and focused-field scrolling support rotation.
- Long rows now wrap in the expanded CSV preview without changing the attachment. Synthetic Home → Shift reports → closed shift → review checks found 2,030–2,352 px of horizontal dialog overflow before wrapping and zero afterward at five phone sizes. Both action centers were reachable at the bottom. The test cancelled without sending.
- Node 24.22.3 with the existing lockfile passed `npm test` (227 tests) and `npm run build`. With Python Playwright, Pillow and Chromium, `python scripts/check-mobile.py screenshots` checked 320×640, 360×800, 390×844, 800×360, 844×390 and 1366×768. No document overflow or uncaught page errors. Help and message drafts retained focus and values during rotation and a simulated 800×210 keyboard resize.
- Supplemental checks preserved the custom Profile date and focus on rotation. Across 60 phone layout checks, Help could overlap scrolling portrait content but cleared controls at scroll end and did not intercept tested focused centers. Physical Android, installed PWA, real keyboard and cutouts, camera, live sign-in and email delivery remain unverified. No candidate deployment.

### 2026-12-28 — Shift accounting and summary email candidate

Home → Shift reports shows paid plus invoiced, explains differences from the clock, and flags repeated call or job numbers, changed timers and saved item discrepancies. These flags prompt review without changing financial categories. The report, copy and CSV show saved standby, recovery and clean-up time alongside the invoice statement’s billed detail when available. The CSV adds one trailing column. Inspect the CSV inside the email review before sending. A tab remembers attempts per account and period across reloads. Check Gmail Sent before approving any additional copy, especially after a missing confirmation. Clock-out, job invoices, photos and arrival notices remain separate.

Verified on Node 24 with `npm test` (227 passed), `npm run build` and a synthetic Chromium Home → Shift reports walkthrough with intercepted email. Live Google delivery, concurrent devices and integration with the pending permission and dispatch changes remain unverified. No deployment.

### 2026-12-28 — Profile and Statistics review candidate

Profile now pairs shift and daily history cards on wide screens and stacks them on phones. Statistics repeats the selected dates and call count beside the totals, identifies excluded drafts, and labels the call status filter. Reporting, account and export logic is unchanged.

Verified on Node 24 with `npm test` (225 passed), `npm run build` and synthetic Chromium checks from Home through Profile and the legacy Statistics route at widths from 320 to 1280 px. Checked filters, shift report access, daily CSV download, loading, error, retry, empty and signed-out states. No live accounts, physical devices or production deployment tested.

### 2026-12-27 — Call email candidate

Only first arrival triggers an automatic status reply. Travel, service changes, pickup and completion remain recorded without automatic replies. Final invoices still require review and confirmation. Dispatch release notices, manual updates, photos and shift summaries remain separate.

Verified with Node 24, `npm ci --ignore-scripts --no-audit --no-fund`, `npm test` (225 passed), `npm run build` and a synthetic Chromium My call walkthrough (one arrival and one confirmed invoice). No live Gmail, device or deployment verification.

### 2026-12-27 — UI polish candidate

- Added a signed-out benefits section and three labelled fictional previews, WebP serving, a synthetic capture script and gallery and typography tests.
- Unified the font stack across controls, legal pages and offline help. Aligned Profile account controls with Office and My Call, standardized form labels, input contrast, sizing and keyboard focus, and removed repeated captions above workspace headings.
- Node 24 local verification passed with `npm ci` (workspace cache), `npm run build` and `npm test` (225 passed). Chromium checks at 320, 360 and 1440 CSS pixels found no document-level horizontal overflow across public pages and synthetic workspaces. The signed-out home requested only the session API. Live Google authentication and production were not tested.
