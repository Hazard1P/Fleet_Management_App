# Towing control center

Run `python3 -m http.server 8000 --bind 127.0.0.1` in this directory and open `http://localhost:8000/`. No build is required. Run `npm test` with Node 20+.

## From intake to invoice

1. In **Office**, create a call or review a dispatch in **Dispatch inbox & email invoices**. Verify the sender, call number, addresses and provider. Assign a truck. Incoming mail uses Gmail receipt time. Manual calls and pasted text use creation time.
2. In **Operator**, select the call. Check **Call details** and edit fields as needed. Each field saves when you leave it. Post free-text updates in **Call messages**. Office can also review and forward text that does not fit a field. Messages stay with the selected call and are excluded from invoices.
3. Tap **En route**, then **On scene**. Switch between Standby, Recovery and On scene as needed. Scene time includes standby and recovery. Stop ends timing. Delivered ends timing and releases the truck. The time log survives reloads and uses the device clock.
4. Copy applicable time into the draft after stopping. Resuming clears copied quantities. Choose base service, extras and billable km beyond the included allowance. Review class, coverage, premiums and quantities before saving. The call selector controls the provider, draft and invoice together.
5. **Save invoice** captures the call fields, timing and amounts. Export saved CSV uses that snapshot. Review and save changes before the office sends an invoice or marks it invoiced or paid. Updating a saved invoice requires confirmation and returns it to Draft.

## Rate assumptions to confirm before issuing invoices

- BCAA follows PDF page 3 Schedule A (Richmond including Sea Island, effective November 1, 2026). RE suggests complete quarter hours of recorded recovery after minute 30 on scene. Confirm partial blocks manually. No BCAA standalone standby rate is listed.
- PDG standby starts after 15 minutes on scene. PDG recovery excludes 20 minutes of recovery. Sykes assumes recovery is winching and excludes its first 15 minutes. Hourly and per-minute suggestions prorate seconds. Override quantities if contract rules differ.
- Prices come from the supplied sheet. Blank prices, variable fuel, ICBC and ambiguous Post Garage rules are excluded. Verify the handwritten annotation on Rusty's printed $75 service before use. Cash calls, membership overages, taxes, eligibility and mileage require separate operator review. Totals sum selected lines only. Old attached invoices are retained. Unattached selections from the old shared calculator are cleared.

## Google account setup

Enable the Gmail API in Google Cloud, configure OAuth consent and authorized test users, and create a Web application OAuth client. Register the exact JavaScript origin (for example `http://localhost:8000` or your HTTPS production origin). Google may require verification for external distribution with restricted Gmail scopes.

Enter the **public client ID** in Office. Never enter a client secret. Click Connect Gmail to load Google Identity Services, then click again to authorize Gmail read-only and send access. While Office is visible, Gmail checks the latest 20 inbox matches for “Pickup at” on connection, every minute and when the tab becomes visible. Use Load older dispatches for earlier pages or a burst of more than 20 messages. The session list retains previously fetched messages until disconnect. No checks run with the page closed.

Use Open call on a dispatch card. The operator page provides phone and Maps links. In Office, Review newest opens the latest matching email for the active call. Verify the sender and changes before saving. The app matches the exact second number (including zeros) and provider, rejects conflicting VINs and blocks duplicate or older imported messages. Blank fields preserve existing values. Updates keep the assigned truck, original receipt time, timers and charges. Review any mileage or invoice changes separately. Messages with multiple dispatch headers require manual separation. The source mailbox remains unchanged. Reconnect after token expiry. Disconnect drops the in-memory token. Revoke consent through your Google account if needed.

The browser stores the client ID and call data including personal details in local storage. Use a trusted device. Office and operator tabs on the same browser profile and origin can share updates. Avoid simultaneous edits. Workspace choices are navigation, not access controls. There is no shared backend, cross-device synchronization or app access control. Disconnecting Gmail does not erase imported jobs.
