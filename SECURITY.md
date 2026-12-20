# Security Audit — findings and fixes (Dec 2026 review)

Scope: full source review of the Gym Automation System before production
sale to local gyms. Status column reflects this release.

## Critical / high — fixed

| # | Finding | Fix |
| --- | --- | --- |
| 1 | Owner PIN stored in plaintext | Salted SHA-256 hashes; legacy PINs re-hashed on next sign-in |
| 2 | Session tokens stored in plaintext, 12 h, never revoked | Only token hashes stored; 8 h sliding sessions; PIN change revokes sessions; logout deletes server-side |
| 3 | Single shared PIN — no staff role | Owner vs staff RBAC enforced server-side on every action; staff cannot change settings, delete members, demo, backup/restore, audit, create gyms |
| 4 | Single-tenant: one gym's data model for all customers | gyms tenant table + gym_id on every row; every query scoped to the session gym; public sign-up scoped by gym code |
| 5 | Public sign-up unauthenticated with no abuse controls; arbitrary fee/paid; duplicates created freely | Rate limits (5/phone/hour, 40/gym/hour), honeypot field, Indian-mobile validation, real-date + range checks, paid ≤ fee, amount caps, duplicate-active rejection, expired re-join becomes renewal |
| 6 | Demo members used realistic phone numbers — pitch could WhatsApp strangers | Demo numbers moved to 90000000xx block and call/WhatsApp actions disabled for demo members in UI |

## Medium — fixed

| # | Finding | Fix |
| --- | --- | --- |
| 7 | Date regex accepted 2026-13-40 | Real calendar-date validation everywhere |
| 8 | Payments could exceed pending fee / overpay silently | Non-renewal payments capped at pending; clear error messages |
| 9 | Renewal kept old plan name (Quarterly member renewing Monthly) | Renewal updates plan name + months + fee together |
| 10 | "Collected this month" used UTC month and only last 200 payments | Computed server-side over all payments in IST |
| 11 | Quick cash log silently picked first name match | Ambiguous matches rejected with candidate names |
| 12 | UPI ID / owner phone / sign-up URL weakly validated | UPI format check, Indian-mobile check, https-only sign-up link |
| 13 | Public state leaked member count + demo presence | Removed; public state is settings + gym codes only |
| 14 | No audit trail, no backup/restore, no CSV export | Audit log (logins, payments, settings, backup/restore…), JSON backup/restore, CSV exports |
| 15 | Settings form could show stale values after refetch | Form syncs from server when closed; notice auto-dismisses |
| 16 | Deploy tab publicly exposed the full source ZIP, SECURITY.md and readiness report with no PIN (snapshot was bundled into the public client JS) | Package snapshot moved server-side (`server/src/deploymentPackage.ts`); served only by the owner-only `getDeploymentPackage` action (audited), never bundled into the client. Public and staff sessions are rejected by the server and see a locked panel; a regression test asserts the docs/source markers are absent from the public client bundle |

## Hardening already present (kept)

PIN lockout after 5 failures (15 min, now per gym + audited), Zod schema
validation on every action input, React output escaping (no raw HTML),
wa.me/UPI links built with encodeURIComponent/URLSearchParams.

## Known limitations / roadmap

- PINs are 4–8 digits by design for front-desk usability; hashing +
  lockout + audit mitigate guessing. Offer 6–8 digit PINs to owners.
- WhatsApp sending is one-tap wa.me until a Business API sender is
  configured (env vars documented in .env.example).
- Member list is unpaginated; fine for a single gym (hundreds–low
  thousands). Add cursor pagination before very large chains.
- Self-hosting needs the standalone HTTP entrypoint described in
  DEPLOYMENT.md; Muse-hosted production needs none of it.
- Consider DPDP Act basics when selling: tell members why their number
  is collected, honour opt-outs, and keep backups access-controlled.
