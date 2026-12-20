-- Gym Automation System — consolidated database schema (SQLite)
-- Source of truth: server/src/schema.ts; applied via drizzle/*.sql migrations
-- (0001-0005, in order, on server boot). This file is the consolidated
-- result of those migrations for reference — do not apply it directly
-- on top of a migrated database.
-- Every tenant-owned table carries gym_id; queries are always gym-scoped.

CREATE TABLE gyms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,          -- public gym code, e.g. 'main'
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL         -- epoch ms
);

CREATE TABLE settings (
  id INTEGER PRIMARY KEY,
  gym_id INTEGER NOT NULL DEFAULT 1,
  gym_name TEXT NOT NULL DEFAULT 'Iron Paradise Gym',
  owner_phone TEXT NOT NULL DEFAULT '',
  upi_id TEXT NOT NULL DEFAULT '',
  upi_name TEXT NOT NULL DEFAULT '',
  signup_url TEXT NOT NULL DEFAULT '',
  pin TEXT NOT NULL DEFAULT '',       -- salted SHA-256 hash, never plaintext
  staff_pin TEXT NOT NULL DEFAULT '', -- salted SHA-256 hash
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  welcome_template TEXT NOT NULL DEFAULT '',
  reminder_template TEXT NOT NULL DEFAULT ''
);

CREATE TABLE members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  gym_id INTEGER NOT NULL DEFAULT 1,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,                -- 10-digit Indian mobile
  plan_name TEXT NOT NULL,
  plan_months INTEGER NOT NULL DEFAULT 1,
  joined_date TEXT NOT NULL,          -- YYYY-MM-DD
  cycle_start TEXT NOT NULL,
  expiry_date TEXT NOT NULL,
  fee_amount INTEGER NOT NULL DEFAULT 0,   -- rupees, integer
  amount_paid INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  gym_id INTEGER NOT NULL DEFAULT 1,
  member_id INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  method TEXT NOT NULL DEFAULT 'cash',     -- cash | upi | other
  note TEXT NOT NULL DEFAULT '',
  paid_at INTEGER NOT NULL
);

CREATE TABLE reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  gym_id INTEGER NOT NULL DEFAULT 1,
  member_id INTEGER NOT NULL,
  kind TEXT NOT NULL,   -- welcome | reminder_7d | reminder_3d | reminder_1d
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | sent | dismissed
  sent_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE owner_sessions (
  token TEXT PRIMARY KEY,  -- SHA-256 hash of the bearer token
  gym_id INTEGER NOT NULL DEFAULT 1,
  role TEXT NOT NULL DEFAULT 'owner',      -- owner | staff
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  gym_id INTEGER NOT NULL DEFAULT 1,
  actor_role TEXT NOT NULL DEFAULT 'system',
  event TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE join_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  gym_id INTEGER NOT NULL DEFAULT 1,
  phone TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_members_gym_phone ON members (gym_id, phone);
CREATE INDEX idx_members_gym_expiry ON members (gym_id, expiry_date);
CREATE INDEX idx_payments_gym_member ON payments (gym_id, member_id);
CREATE INDEX idx_reminders_gym_status_due ON reminders (gym_id, status, due_date);
CREATE INDEX idx_audit_gym_created ON audit_log (gym_id, created_at);
CREATE INDEX idx_join_attempts_gym_phone ON join_attempts (gym_id, phone, created_at);
