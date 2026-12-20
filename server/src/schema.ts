import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** One row per gym tenant. `code` is the public gym code used at sign-in
 *  and on the QR sign-up link (?gym=<code>). Every tenant-owned row below
 *  carries gym_id and every query is scoped by the session's gym. */
export const gyms = sqliteTable("gyms", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/** Per-gym settings. `pin` / `staffPin` hold salted SHA-256 hashes
 *  ("sha256$<salt>$<hash>"), never plaintext. Empty pin = first-run setup. */
export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  gymId: integer("gym_id").notNull().default(1),
  gymName: text("gym_name").notNull().default("Iron Paradise Gym"),
  ownerPhone: text("owner_phone").notNull().default(""),
  upiId: text("upi_id").notNull().default(""),
  upiName: text("upi_name").notNull().default(""),
  signupUrl: text("signup_url").notNull().default(""),
  pin: text("pin").notNull().default(""),
  staffPin: text("staff_pin").notNull().default(""),
  failedAttempts: integer("failed_attempts").notNull().default(0),
  lockedUntil: integer("locked_until").notNull().default(0),
  welcomeTemplate: text("welcome_template").notNull().default(""),
  reminderTemplate: text("reminder_template").notNull().default(""),
});

export const members = sqliteTable("members", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  gymId: integer("gym_id").notNull().default(1),
  name: text("name").notNull(),
  phone: text("phone").notNull(),
  planName: text("plan_name").notNull(),
  planMonths: integer("plan_months").notNull().default(1),
  joinedDate: text("joined_date").notNull(),
  cycleStart: text("cycle_start").notNull(),
  expiryDate: text("expiry_date").notNull(),
  feeAmount: integer("fee_amount").notNull().default(0),
  amountPaid: integer("amount_paid").notNull().default(0),
  notes: text("notes").notNull().default(""),
  isDemo: integer("is_demo").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const payments = sqliteTable("payments", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  gymId: integer("gym_id").notNull().default(1),
  memberId: integer("member_id").notNull(),
  amount: integer("amount").notNull(),
  method: text("method", { enum: ["cash", "upi", "other"] }).notNull().default("cash"),
  note: text("note").notNull().default(""),
  paidAt: integer("paid_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const reminders = sqliteTable("reminders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  gymId: integer("gym_id").notNull().default(1),
  memberId: integer("member_id").notNull(),
  kind: text("kind", { enum: ["welcome", "reminder_7d", "reminder_3d", "reminder_1d"] }).notNull(),
  dueDate: text("due_date").notNull(),
  status: text("status", { enum: ["pending", "sent", "dismissed"] }).notNull().default("pending"),
  sentAt: integer("sent_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/** Sessions: only the SHA-256 hash of the bearer token is stored, with the
 *  gym and role it was issued for. 8-hour expiry, revoked on PIN change. */
export const ownerSessions = sqliteTable("owner_sessions", {
  token: text("token").primaryKey(),
  gymId: integer("gym_id").notNull().default(1),
  role: text("role", { enum: ["owner", "staff"] }).notNull().default("owner"),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/** Append-only audit trail (logins, payments, settings, backup/restore...). */
export const auditLog = sqliteTable("audit_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  gymId: integer("gym_id").notNull().default(1),
  actorRole: text("actor_role").notNull().default("system"),
  event: text("event").notNull(),
  detail: text("detail").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/** Public sign-up attempts, for rate limiting the unauthenticated join form. */
export const joinAttempts = sqliteTable("join_attempts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  gymId: integer("gym_id").notNull().default(1),
  phone: text("phone").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
