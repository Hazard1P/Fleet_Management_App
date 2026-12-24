# Protect hosted calls

## Resolve database certificate errors

The server bundles the project-supplied Supabase Root 2021 CA for Supabase pooler and direct database hostnames. It expires April 26, 2031. SHA-256 fingerprint `80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA`. Leave PG_CA_CERT unset unless the endpoint needs a different official CA. A configured CA supplements the bundled certificate. Use these steps only for certificate changes or troubleshooting.

1. Open [Supabase Database Settings](https://supabase.com/dashboard/project/_/database/settings) as the project administrator. Select the project. In the dashboard sidebar open **Database → Settings** and find **SSL Configuration**. Use **Download certificate**. If unavailable, consult the [Supabase SSL guide](https://supabase.com/docs/guides/platform/ssl-enforcement) or ask the project owner for the official CA certificate for your endpoint.
2. In Supabase **Connect**, confirm the exact transaction pooler host and port match DATABASE_URL. Use the DNS name from Supabase. Omit query parameters. Do not use IP addresses or disable TLS verification.
3. Open the public CA .crt file in a text editor. In your Vercel project, under **Settings → Environment Variables → Production**, set PG_CA_CERT to the complete PEM including the BEGIN CERTIFICATE and END CERTIFICATE lines. Do not include quotes. Escaped newlines and base64-encoded PEM also work. Never paste a private key or an unverified server certificate.
4. The Node server supplements its trusted roots with this CA only for database connections. TLS 1.2 or later, certificate verification and hostname verification remain enabled. DB_CA_INVALID means the supplied certificate is malformed, expired or not a CA. If DB_TLS_ISSUER persists, confirm the exact pooler hostname and matching CA with Supabase.

## Set up encryption before deployment

Generate a 32-byte random key on a trusted computer with Node.js installed. Run this command once in a private terminal.

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Store the 64 hexadecimal characters in a company password manager with recovery access and in Vercel as the sensitive Production variable FLEET_DATA_KEY. Use the same key for all production instances. Do not send this key through chat or store it in Git, logs, Supabase or browser code. Losing it makes encrypted records unrecoverable. Never generate a new key for an existing encrypted database without a rotation plan.

An empty database needs no migration. Redeploy after setting the encryption key and any necessary certificate override. Sign in again because old session cookies no longer authenticate. Check /api/health for {"ok":true}, then use a synthetic call to verify a full save, sign out, sign in and reload. The health check verifies database access only.

## Existing PostgreSQL records and rotation

If the database already has calls, take a tested backup, stop application writes and disable older deployments that can write plaintext. Use a trusted administrator workstation with the same project code, Node 24 and dependencies installed. Supply DATABASE_URL, PG_CA_CERT and FLEET_DATA_KEY securely as environment variables. For a rotation only, set FLEET_PREVIOUS_KEY to the existing key and FLEET_DATA_KEY to the new one. Retain old keys securely with the corresponding backups.

Pause Supabase Cron and drain in-flight requests before starting. Run `node encrypt-existing.js` once during maintenance. The transaction also rotates Gmail grants, photos and thumbnails when those tables exist. This reads all calls in a transaction, validates record IDs, encrypts each record and deletes all active sessions. If verification fails, the transaction rolls back. The tool is intended for databases small enough to fit in memory. Set the matching key on Vercel, redeploy and verify the records before restoring access and resuming Cron. Retire any old plaintext backups according to your retention policy. Do not roll back to a build that expects plaintext.

## Scope and limits

Hosted PostgreSQL call bodies and session emails use AES-256-GCM with fresh random nonces. Record context binds each call to the account, call ID and version. Session identifiers are stored as SHA-256 digests. Account IDs, call IDs, versions and expiration timestamps remain visible for database lookups. This is server-side encryption. The running application and authorized operators can read the data. Local SQLite uses the same record encryption. Browser-local data, downloaded files and email are outside this encryption layer.

Use MFA for Google, GitHub, Vercel and Supabase. Restrict production access and FLEET_ALLOWED_EMAILS. Keep preview deployments separate. Restrict access to the database role and backups. Review Google permissions and test recovery periodically.

## macOS troubleshooting

In Terminal, open the repository folder on the deployed branch with Node 24 installed. Run `npm ci`. If you already have the connection string in your private .env file, run `npm run check-db`. This checks verified TLS and access to the two tables without reading customer records. It does not require the encryption key.

To supply DATABASE_URL temporarily without writing a file, use the default macOS zsh shell:

```zsh
read -rs 'DATABASE_URL?Paste database URL (hidden): '
echo
export DATABASE_URL
npm run check-db
unset DATABASE_URL
```

Use the same connection string and CA settings as Production. Share only the error code if needed. Installing a certificate in your Mac's Keychain does not configure Vercel. Do not disable certificate verification.

For a **new** installation only, run `openssl rand -hex 32 | pbcopy` in Terminal. Save the clipboard value in a password manager and as FLEET_DATA_KEY in Vercel. Clear the clipboard with `pbcopy < /dev/null`. Never replace an existing key without following the migration steps.

### Local development

Use synthetic data. Without a database URL, a fresh local server uses encrypted in-memory SQLite unless a dedicated local FLEET_DATA_KEY is set. Restarting clears in-memory data. For persistence, generate a separate random 32-byte key as 64 hexadecimal characters, store it outside the repository and supply it at startup. Never reuse the production key.

For an existing local SQLite database, stop the server and back up the database and journal files securely. Set the local key and run `FLEET_MIGRATE_SQLITE=1 npm start` once. This converts legacy calls, schedules, time records and photos and invalidates local sessions. Restart normally with the same key. Treat prior backups, filesystem remnants and exports as sensitive. Use full-disk encryption.

Encryption covers sensitive record contents. Routing metadata including owner IDs, call IDs, photo slots, versions and timestamps remains readable to the database. Local unsigned browser testing uses unencrypted browser storage. Ordinary Gmail messages and exported files are outside database encryption.
