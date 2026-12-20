CREATE TABLE gyms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  gym_id INTEGER NOT NULL DEFAULT 1,
  actor_role TEXT NOT NULL DEFAULT 'system',
  event TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE join_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  gym_id INTEGER NOT NULL DEFAULT 1,
  phone TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
ALTER TABLE settings ADD COLUMN gym_id INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE settings ADD COLUMN staff_pin TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE members ADD COLUMN gym_id INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN gym_id INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE reminders ADD COLUMN gym_id INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE owner_sessions ADD COLUMN gym_id INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE owner_sessions ADD COLUMN role TEXT NOT NULL DEFAULT 'owner';
--> statement-breakpoint
DELETE FROM owner_sessions;
--> statement-breakpoint
CREATE INDEX idx_members_gym_phone ON members (gym_id, phone);
--> statement-breakpoint
CREATE INDEX idx_members_gym_expiry ON members (gym_id, expiry_date);
--> statement-breakpoint
CREATE INDEX idx_payments_gym_member ON payments (gym_id, member_id);
--> statement-breakpoint
CREATE INDEX idx_reminders_gym_status_due ON reminders (gym_id, status, due_date);
--> statement-breakpoint
CREATE INDEX idx_audit_gym_created ON audit_log (gym_id, created_at);
--> statement-breakpoint
CREATE INDEX idx_join_attempts_gym_phone ON join_attempts (gym_id, phone, created_at);
