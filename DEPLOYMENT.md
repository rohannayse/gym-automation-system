# Deployment Guide — Gym Automation System

There are two production paths. Path A is live today and recommended for
selling to local gyms. Path B is for when you want your own domain/server.

## Path A — Muse-hosted (current production, zero ops)

- The app runs as a Muse web artifact: hosting, HTTPS, database and
  backups of the Space are managed for you. Nothing to install.
- Share the Space link with the gym owner. On this Muse-hosted path, set
  that shared link as the "Public sign-up link" in Dashboard → Gym
  settings so the QR poster opens the join form directly. (On
  self-hosted/Render deployments no setting is needed: with no custom
  link or owner WhatsApp number, the QR defaults to the site's own
  `/?gym=<gym-code>&join=1` join form.) For an additional gym, create it
  in the Deploy tab (owner PIN) and use a sign-up link ending in
  "?gym=<gym-code>".
- Custom domain / HTTPS: not applicable on this path — the Muse share
  link is already HTTPS. Use Path B if a gym insists on its own domain.
- Cost: ₹0 extra beyond your Muse plan. WhatsApp sending is one-tap wa.me.

## Path B — Self-hosted on a VPS with Docker (custom domain + HTTPS)

### What you need

1. A VPS (2 GB RAM is plenty): Hetzner, DigitalOcean, Hostinger, Contabo…
2. A domain, e.g. yourdomain.in (Cloudflare / Porkbun / Hostinger).
3. The deployment ZIP (gym-automation-system.zip), Docker + Docker
   Compose on the VPS.
4. Optional: WhatsApp Business API via Meta Cloud API or a BSP
   (Interakt, AiSensy, Twilio) for fully automatic sending.

### How the self-hosted build works

The Muse-hosted build runs server actions through the Muse runtime.
For a VPS, standalone/server.ts exposes the exact same handlers
(server/src/actions.ts — no forked business logic) over HTTP:
`bun run build` produces server/dist/standalone.js + client/dist/;
standalone.js serves the React client, applies drizzle/*.sql migrations
on boot, routes POST /actions {action, args} to the handlers with the
same Zod validation, and answers GET /health. The only Muse-specific
imports (@hatch/space-sdk) are aliased at build time to the small shims
in standalone/shims/. READINESS-REPORT.md records the tests run against
this package.

### Steps

1. **Provision the VPS** (Ubuntu 24.04). Create a non-root sudo user,
   enable the firewall (allow 22, 80, 443), install Docker:
   ~~~bash
   curl -fsSL https://get.docker.com | sh
   sudo usermod -aG docker $USER
   ~~~
2. **Point DNS**: add an A record  gym.yourdomain.in → VPS IPv4
   (and AAAA if you use IPv6). In Cloudflare, keep proxy ON for DDoS
   protection, SSL mode "Full (strict)".
3. **Unzip and configure**:
   ~~~bash
   unzip gym-automation-system.zip
   cd gym-automation-system
   cp .env.example .env   # optional; compose defaults work as-is
   ~~~
4. **Caddyfile** (automatic HTTPS via Let's Encrypt): the package
   already contains a Caddyfile — edit its first line, replacing
   gym.yourdomain.in with your real domain. docker-compose.yml mounts
   it into the Caddy service; no other change is needed.
5. **Launch**:
   ~~~bash
   docker compose up -d --build
   docker compose logs -f app     # watch migrations + startup
   curl https://gym.yourdomain.in/health
   ~~~
6. **First run**: open https://gym.yourdomain.in, create the owner PIN
   immediately, configure gym settings + staff PIN, print the QR poster
   with APP_BASE_URL as the sign-up link.
7. **Updates**: unzip the new package over the old folder (keep .env),
   then docker compose up -d --build.
   Migrations run on boot; take a backup first (BACKUP.md).
8. **Monitoring**: docker compose logs (JSON lines, rotated), an uptime
   check (UptimeRobot free tier), and disk alerts for /data.

### Custom domain + HTTPS checklist

- [ ] A/AAAA records point to the VPS; propagation done (dig gym.yourdomain.in)
- [ ] Ports 80 + 443 open (Caddy needs 80 for the ACME challenge)
- [ ] Caddyfile domain matches DNS exactly; certificate issued (logs)
- [ ] APP_BASE_URL updated to the https URL; QR poster reprinted
- [ ] HTTP redirects to HTTPS; test sign-up + PIN login on mobile data

## WhatsApp: wa.me today, Business API when ready

Today every welcome/reminder opens in WhatsApp with the message ready —
one tap to send, zero API cost, no template approval. To automate:
create a Meta Business account + WhatsApp sender (or sign up with a BSP),
get utility templates approved (welcome, renewal reminder), fill the
WHATSAPP_* variables in .env, and run a worker that polls due reminders
and marks them sent. Budget per-conversation fees (below).

## Required services, dependencies and realistic costs (India, ₹)

Estimates as of Dec 2026 — verify current pricing before quoting a gym.

| Item | Needed for | Typical cost |
| --- | --- | --- |
| Muse hosting (Path A) | App + DB + HTTPS | ₹0 extra |
| VPS 2 GB RAM (Path B) | Self-hosting | ₹400–₹900 / month |
| Domain .in | Custom domain | ₹600–₹1,000 / year |
| Cloudflare DNS + proxy | DNS, DDoS, caching | ₹0 (free plan) |
| HTTPS certificate | Caddy + Let's Encrypt | ₹0 |
| Backups (VPS disk + R2/B2) | Off-site copies | ₹0–₹150 / month |
| Uptime monitoring | Alerts | ₹0 (free tier) |
| WhatsApp wa.me sending | Reminders today | ₹0 |
| WhatsApp Business API | Automatic sending | BSP platform ₹1,000–₹2,500/mo + ~₹0.35–₹0.90 per utility conversation (Meta India pricing varies) |
| Transactional email (optional) | Alerts/receipts | ₹0–₹500 / month |

Software dependencies (all open source, no licence fees): React,
TanStack Query, Tailwind CSS, lucide-react, react-qr-code, Drizzle ORM,
Zod, Bun runtime, SQLite, Caddy, Docker.

**Selling maths**: at ₹15,000 setup per gym on Path A your marginal cost
per gym is ~₹0. On Path B one ₹600/month VPS comfortably hosts many gyms
as isolated tenants. Offer ₹999/month support + WhatsApp API automation
as the recurring add-on; pass BSP/conversation costs through transparently.

## Production settings checklist

- [ ] APP_ENV=production (compose sets it), .env never committed/shared
- [ ] Owner PIN created before sharing any link; staff PIN separate
- [ ] UPI ID verified with a ₹1 test payment to the right payee name
- [ ] Backups running + one restore tested (BACKUP.md)
- [ ] Demo members removed; audit log reviewed after handover week
- [ ] Firewall: only 22/80/443; SSH keys only, password login disabled
