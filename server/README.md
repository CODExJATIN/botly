# Botly API

Use Node 24 and run `npm ci` here. Create server/src/.env (ignored by Git).
Generate a private key with `openssl rand -hex 48` and store its output as JWT_SECRET.
Never reuse a development key in production.

```dotenv
JWT_SECRET=
CORS_ORIGIN=http://localhost:3000
MONGODB_URL=mongodb://127.0.0.1:27017/botly
GOOGLE_CLIENT_ID=
PORT=8001
```

Run `npm run preview` for an isolated local database that disappears on exit.
The first run downloads MongoDB. Use `npm start` with MONGODB_URL for durable data.
Run `npm test` for integration tests with a separate temporary database.
Configure the relevant AI provider keys for real chat.

For Google sign-in create a Web application OAuth client in Google Cloud,
register the exact browser origin (including port) under Authorized JavaScript
origins, and set GOOGLE_CLIENT_ID to the public client ID. Restart the API.
The Google Identity Services button sends an ID token for server verification.
No Google client secret is needed. Google accounts are identified by subject.
Matching an email alone never links accounts. Password sign-up does not verify mailbox ownership.

Use HTTPS and NODE_ENV=production in deployment for Secure cookies.
Set CORS_ORIGIN to the exact comma-separated frontend origins without trailing
slashes. Keep the API behind a trusted reverse proxy. Configure client IP
forwarding for your topology and shared rate limiting for multiple instances.
JWTs last eight hours. Logout invalidates all sessions for that account.
Changing JWT_SECRET invalidates all sessions across the installation.

## Existing databases

Back up the database and pause writes. Run `npm run migrate` before enabling
registrations. It checks normalized emails for conflicts, normalizes addresses,
drops the obsolete unique external identity index and creates current indexes.
Original user IDs and bot ownership remain unchanged. Review any reported duplicates.
The migration is unnecessary on a new database.

Old passwords are unavailable. For each account, independently verify the
owner before provisioning a password. Supply a new private 12–128 character
password via stdin from a secure channel to
`node scripts/migrate-users.js user@example.com`. The tool refuses to overwrite
existing credentials. Existing accounts cannot be claimed through Google or
registration. No automatic recovery emails are sent.
