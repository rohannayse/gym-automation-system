# Gym Automation System

A production-ready gym member automation system built to sell to local gyms
in India (₹15,000 one-time setup): QR sign-up, member CRM, pending-fees
dashboard, quick cash logging, WhatsApp welcome + renewal reminders with
1-tap UPI payment links, owner/staff PIN access, and per-gym data isolation.

## Features

- **QR sign-up poster** — members join in 30 seconds with 5 fields
  (name, WhatsApp number, plan, start date, fee). Rate-limited,
  honeypot-checked, duplicate-checked; an expired member re-joining is
  renewed instead of duplicated. The QR is active out of the box: with no
  custom sign-up link or owner WhatsApp number configured, it points at
  this site's own join form (`/?gym=<code>&join=1`); Dashboard settings
  can override it with a custom link or an owner WhatsApp chat.
- **Member CRM** — plan, expiry date, fee paid/pending for every member,
  with search and filters (pending / expiring / expired / paid).
- **Pending-fees dashboard** — total to collect, expiring this week,
  collected this month (IST), recent payments.
- **Quick cash log** — type "paid Rahul 1500" at the desk; ambiguous names
  are rejected with a prompt instead of logging the wrong member.
- **WhatsApp reminder queue** — welcome + reminders 7, 3 and 1 day before
  expiry, each with a pre-filled UPI renewal link (exact amount). Sending is
  one tap via wa.me; connect the WhatsApp Business API (see .env.example)
  to make sending fully automatic.
- **Role-based access** — owner PIN (full access) and staff PIN (front desk:
  view CRM, log payments, send reminders; cannot change settings, delete
  members, or export/restore backups). PINs are stored as salted hashes;
  5 wrong attempts lock the gym for 15 minutes; sessions last 8 hours and
  are revoked when a PIN changes.
- **Multi-gym isolation** — each gym is a tenant with its own code
  (sign-in + QR link "?gym=<code>"), PINs, members, payments and reminders.
  Every server query is scoped to the session's gym.
- **Audit log + backup/restore** — logins, payments, settings changes and
  backup/restore events are recorded; owners can export a JSON backup and
  restore it (see BACKUP.md).
- **Pitch tab** — ₹15,000 offer, ROI calculator and a 2-minute demo script
  with clearly-labelled demo members (call/WhatsApp disabled for demo rows).
- **Deploy tab (owner-only)** — complete source ZIP download and deployment
  file viewer (including SECURITY.md and the readiness report) require an
  owner session, enforced on the server; the package snapshot is not part
  of the public client bundle, so public/staff visitors cannot fetch it.

## Tech stack

- React 19 + TypeScript client (Tailwind CSS v4, TanStack Query, lucide-react)
- TypeScript server actions with Zod validation on every input
- SQLite via Drizzle ORM (schema in server/src/schema.ts, SQL migrations
  in drizzle/, consolidated schema in db/schema.sql)
- Hosted as a Muse web artifact (zero-ops production path), or self-hosted
  with Docker on a VPS — standalone/server.ts serves the same action
  handlers over HTTP (see DEPLOYMENT.md). READINESS-REPORT.md lists what
  was tested for this package and the remaining limitations.

## Installation (Muse-hosted, recommended)

No installation: the app is already deployed as a Muse Space. Open it,
create the owner PIN on first run **before sharing the sign-up link**, then
configure gym name, owner WhatsApp number and UPI ID in Dashboard settings.

## Installation (self-hosted from the deployment ZIP)

This package contains the complete source code — React frontend
(client/src/), server actions (server/src/), the standalone VPS server
(standalone/), Drizzle schema + migrations (server/src/schema.ts,
drizzle/), tests (tests/), and Docker/Caddy deployment files.

Prerequisites: Bun 1.3+ (https://bun.sh) for a bare-metal run, or
Docker + Docker Compose for the recommended VPS deployment.

~~~bash
unzip gym-automation-system.zip
cd gym-automation-system
cp .env.example .env        # optional; defaults work. Never commit .env
bun install --frozen-lockfile
bun run typecheck           # strict TypeScript check (client + server + standalone)
bun run build               # -> server/dist/standalone.js + client/dist/
bun run test                # functional tests against a scratch database
bun run start               # serves http://localhost:3000 (DB: ./data/gym.db)
~~~

Then open http://localhost:3000 and create the owner PIN immediately.

For production on a VPS (Docker, custom domain, HTTPS via Caddy,
backups, costs in ₹) follow DEPLOYMENT.md step by step. The short
version: edit the domain in Caddyfile, point DNS at the VPS, then
`docker compose up -d --build`.

## Configuration

All configuration is via environment variables — see .env.example for the
full annotated list. The important ones:

| Variable | Purpose |
| --- | --- |
| APP_ENV | production / development |
| APP_PORT / APP_HOST | Listen port / bind address (default 3000 / 0.0.0.0) |
| DATABASE_URL | SQLite file, e.g. file:/data/gym.db (Postgres URLs are rejected — SQLite single-VPS design) |
| CLIENT_DIST / MIGRATIONS_DIR | Optional path overrides (defaults ./client/dist, ./drizzle) |
| APP_BASE_URL | Public https URL (informational; QR defaults to this site's join form, overridable per gym in the app) |
| WHATSAPP_* | Future WhatsApp Business API placeholders — not wired up yet; wa.me one-tap sending works today |
| BACKUP_DIR / BACKUP_RETENTION_DAYS | Backup location and retention (compose backup service) |

Per-gym settings (gym name, UPI ID, message templates, PINs) are configured
in the app itself under Dashboard → Gym settings, not in env vars.

## First-run checklist for a new gym

1. Open the app and create the owner PIN (4–8 digits) before sharing links.
2. Dashboard → Gym settings: gym name, owner WhatsApp, UPI ID + payee name.
3. Set a separate staff PIN for the front desk.
4. Join + QR tab: screenshot/print the QR poster for the desk and mirror.
5. Add 2–3 real members, send the WhatsApp welcome, verify the UPI link
   opens your UPI app with the right amount and payee name.
6. Deploy tab (owner PIN): download a backup and store it safely (BACKUP.md).
7. Remove demo members before handing over to the gym.

## Security summary

Salted-hash PINs, hashed session tokens, brute-force lockout, role-based
authorization on every action, per-gym tenant isolation, strict input
validation (Indian mobile numbers, real calendar dates, amount caps,
paid ≤ fee), rate-limited public sign-up, append-only audit log, structured
JSON server logs. Full audit findings and fixes: SECURITY.md.

## License / ownership

Private commercial project. Do not redistribute without permission.
