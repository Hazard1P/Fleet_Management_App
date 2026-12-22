# Towing control center

Run `python3 -m http.server 8000 --bind 127.0.0.1` in this directory and open Ticketing at `http://localhost:8000/operations.html`. No build is required. Run `npm test` with Node 20+.

## Operator workflow

1. Create a call in Ticketing or Dispatch, or open **Dispatch inbox & email invoices**. Paste a dispatch or connect Gmail. Verify the sender, references, addresses and billing provider. The second header number is the call ID by default. Review carefully before updating an existing ID. Incoming mail uses Gmail receipt time. Manual calls and pasted dispatches use creation time.
2. Select the call and tap **En route**, then **On scene**. Switch between Standby, Recovery and On scene as needed. Scene time includes standby and recovery. Stop ends timing. Delivering also stops the clock. The time log survives reloads. Device clock and time zone determine displayed times.
3. Copy applicable time into the draft after stopping. Resuming clears copied quantities. Choose base service, extras and billable km beyond the included allowance. Review class, coverage, premiums and quantities before applying charges. Each call has its own draft. Applying snapshots the amounts and times. Reapplying replaces that snapshot after confirmation. Changes to a draft alone do not update an attached invoice.
4. Export CSV or choose a status update or itemized invoice in the email panel. Confirm the recipient and content. Invoices use applied charges. Mark invoiced and paid separately.

## Rate assumptions to confirm before issuing invoices

- BCAA follows PDF page 3 Schedule A (Richmond including Sea Island, effective November 1, 2026). RE suggests complete quarter hours of recorded recovery after minute 30 on scene. Confirm partial blocks manually. No BCAA standalone standby rate is listed.
- PDG standby starts after 15 minutes on scene. PDG recovery excludes 20 minutes of recovery. Sykes assumes recovery is winching and excludes its first 15 minutes. Hourly and per-minute suggestions prorate seconds. Override quantities if contract rules differ.
- Prices come from the supplied sheet. Blank prices, variable fuel, ICBC and ambiguous Post Garage rules are excluded. Verify the handwritten annotation on Rusty's printed $75 service before use. Cash calls, membership overages, taxes, eligibility and mileage require separate operator review. Totals sum selected lines only. Old attached invoices are retained. Unattached selections from the old shared calculator are cleared.

## Google account setup

Enable the Gmail API in Google Cloud, configure OAuth consent and authorized test users, and create a Web application OAuth client. Register the exact JavaScript origin (for example `http://localhost:8000` or your HTTPS production origin). Google may require verification for external distribution with restricted Gmail scopes.

Enter the **public client ID** in Ticketing. Never enter a client secret. Click Connect Gmail to load Google Identity Services, then click again to authorize Gmail read-only and send access. Refresh retrieves the latest ten inbox matches for “Pickup at”. Select a message and review before saving. This updates the local dispatch and leaves source mail unchanged. No background polling. Reconnect after token expiry. Disconnect drops the in-memory token. Revoke consent through your Google account if needed.

The browser stores the client ID and call data including personal details in local storage. Use a trusted device and one editing tab. There is no shared backend, cross-device synchronization or app access control. Disconnecting Gmail does not erase imported jobs.
