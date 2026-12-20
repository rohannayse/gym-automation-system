# Backup & Restore — Gym Automation System

Customer data (members, payments, reminders) is the gym's business.
Back it up like it matters, and test restores before you need them.

## In-app backup (works today, Muse-hosted and self-hosted)

1. Sign in with the **owner** PIN → Production / Deployment tab.
2. **Download backup (JSON)** — exports this gym's settings (no PINs),
   members, payments and reminders. File name:
   gym-backup-<gym-code>-<date>.json
3. Store copies in two places (e.g. Google Drive + your laptop).
   Recommended rhythm: weekly, and before any big change or handover.
4. **Restore**: Production tab → choose the backup file → type RESTORE →
   Restore. This replaces that gym's members/payments/reminders only;
   other gyms and PINs are untouched. Export a fresh backup first if the
   current data might still be needed.

Also available: **Export members CSV** and **Export payments CSV** for
Excel / Google Sheets / the gym's accountant.

## Database-level backup (self-hosted SQLite)

The compose file includes a backup service: nightly online backup via
sqlite3 ".backup" into /data/backups with 30-day retention.

Manual backup:
~~~bash
docker compose exec backup sh -c \
  'sqlite3 /data/gym.db ".backup /data/backups/manual-$(date +%F).db"'
~~~

Copy backups off the VPS (rclone to Cloudflare R2 / Backblaze B2 / S3,
or scp to your machine) — a backup on the same disk is not a backup.

Restore the whole database:
~~~bash
docker compose stop app
cp /data/backups/gym-YYYYMMDD-HHMMSS.db /data/gym.db
docker compose start app
~~~

## Postgres (if you migrate off SQLite)

~~~bash
pg_dump "$DATABASE_URL" | gzip > backup-$(date +%F).sql.gz
gunzip -c backup-YYYY-MM-DD.sql.gz | psql "$DATABASE_URL"
~~~

## Schema and migrations

- Source of truth: server/src/schema.ts (Drizzle)
- Migrations: drizzle/0001…0005_*.sql, applied in order on boot/build
- Consolidated reference schema: db/schema.sql in this package
- Rule: never edit an applied migration; add a new one. Back up first.

## Restore drill (do this once per gym handover)

1. Export a JSON backup. 2. Load demo members. 3. Restore the backup.
4. Confirm member count, pending fees and reminder queue match.
5. Note the date in the audit log review. If the drill fails, fix the
   process before selling the next setup.
