import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, desc, eq, and, ne, gte } from "drizzle-orm";
import * as schema from "./schema";
import { DEPLOY_FILES, SOURCE_FILES, SOURCE_GENERATED_AT } from "./deploymentPackage";

/* ============================================================================
   Gym Automation System — production server actions
   Security model
   - Multi-tenant: every row carries gym_id; every authenticated query is
     scoped to the gym on the session, so one gym can never read or mutate
     another gym's members, payments or reminders.
   - Roles: "owner" (full access incl. settings, delete, demo, backup,
     restore, audit log, creating gyms, and the deployment package —
     source ZIP + SECURITY/readiness docs, served only by the owner-only
     getDeploymentPackage action and never bundled into the client) and
     "staff" (front-desk: view CRM,
     log payments, send/dismiss reminders). Public sign-up is unauthenticated
     but rate-limited, honeypot-checked and duplicate-checked.
   - PINs are stored as salted SHA-256 hashes; session tokens are stored
     only as SHA-256 hashes. 5 failed PIN attempts lock that gym for
     15 minutes. Changing a PIN revokes existing sessions for that role.
   - Every security-relevant event is written to audit_log and emitted as a
     structured JSON log line.
   ============================================================================ */

const DEFAULT_WELCOME =
  "Namaste {name}! Welcome to {gym}. Your {plan} membership is active till {expiry}. Show this message at the desk on your first visit. Train hard!";
const DEFAULT_REMINDER =
  "Hi {name}, your {gym} membership ({plan}) expires on {expiry} ({days}). Renew in 1 tap via UPI: {upi_link} Amount: Rs.{amount}. Reply here if you have already paid. Thank you!";

const SESSION_HOURS = 8;
const MAX_FAILED_PIN_ATTEMPTS = 5;
const PIN_LOCKOUT_MS = 15 * 60 * 1000;
const JOIN_LIMIT_PER_PHONE_PER_HOUR = 5;
const JOIN_LIMIT_PER_GYM_PER_HOUR = 40;
const MAX_FEE = 200000;

/* ---------- structured logging ---------- */
function log(level: "info" | "warn" | "error", event: string, detail: Record<string, unknown> = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...detail });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

type Db = ReturnType<Ctx["db"]>;
type Role = "owner" | "staff";

async function audit(db: Db, gymId: number, actorRole: string, event: string, detail = "") {
  try {
    await db.insert(schema.auditLog).values({ gymId, actorRole, event, detail: detail.slice(0, 500) });
  } catch (e) {
    log("error", "audit_write_failed", { gymId, event, error: e instanceof Error ? e.message : String(e) });
  }
  log(event.includes("fail") || event.includes("lock") ? "warn" : "info", event, { gymId, actorRole, detail });
}

/* ---------- date helpers (plain YYYY-MM-DD strings, IST "today") ---------- */
function todayIST(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
}
function monthIST(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit" })
    .format(d)
    .slice(0, 7);
}
function parseDate(s: string): Date {
  return new Date(`${s}T00:00:00Z`);
}
function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = parseDate(s);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
function fmtDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}
function addDays(s: string, days: number): string {
  const d = parseDate(s);
  d.setUTCDate(d.getUTCDate() + days);
  return fmtDate(d);
}
function addMonths(s: string, months: number): string {
  const d = parseDate(s);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return fmtDate(d);
}

/* ---------- validation helpers ---------- */
function normalizePhone(raw: string): string {
  let digits = raw.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  return digits;
}
function requireIndianMobile(raw: string): string {
  const phone = normalizePhone(raw);
  if (!/^[6-9]\d{9}$/.test(phone)) {
    throw new Error("Enter a valid 10-digit Indian WhatsApp number (starting with 6, 7, 8 or 9).");
  }
  return phone;
}
function requireRealDate(s: string, label: string): string {
  if (!isRealDate(s)) throw new Error(`${label} is not a real calendar date.`);
  return s;
}
const UPI_RE = /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z]{2,32}$/;
const GYM_CODE_RE = /^[a-z0-9][a-z0-9-]{1,30}$/;

/* ---------- PIN + session crypto (salted SHA-256; tokens hashed at rest) ---------- */
async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function hashPin(pin: string): Promise<string> {
  const salt = crypto.randomUUID().replaceAll("-", "");
  return `sha256$${salt}$${await sha256Hex(`${salt}:${pin}`)}`;
}
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
/** Returns true on match. `legacy` flags a pre-hardening plaintext PIN so the
 *  caller can transparently re-hash it after a successful sign-in. */
async function checkPin(stored: string, pin: string): Promise<{ ok: boolean; legacy: boolean }> {
  if (!stored) return { ok: false, legacy: false };
  if (stored.startsWith("sha256$")) {
    const [, salt = "", hash = ""] = stored.split("$");
    return { ok: constantTimeEqual(await sha256Hex(`${salt}:${pin}`), hash), legacy: false };
  }
  return { ok: constantTimeEqual(stored, pin), legacy: true };
}
async function issueSession(db: Db, gymId: number, role: Role): Promise<string> {
  const token = crypto.randomUUID() + crypto.randomUUID();
  await db.insert(schema.ownerSessions).values({
    token: await sha256Hex(token),
    gymId,
    role,
    expiresAt: new Date(Date.now() + SESSION_HOURS * 60 * 60 * 1000),
  });
  return token;
}
async function requireSession(db: Db, token: string): Promise<{ gymId: number; role: Role; tokenHash: string }> {
  const tokenHash = await sha256Hex(token);
  const rows = await db.select().from(schema.ownerSessions).where(eq(schema.ownerSessions.token, tokenHash));
  const session = rows[0];
  if (!session || session.expiresAt.getTime() < Date.now()) {
    if (session) await db.delete(schema.ownerSessions).where(eq(schema.ownerSessions.token, tokenHash));
    throw new Error("Session expired. Unlock the dashboard with your PIN again.");
  }
  // Sliding renewal: extend when under 2 hours remain.
  if (session.expiresAt.getTime() - Date.now() < 2 * 60 * 60 * 1000) {
    await db
      .update(schema.ownerSessions)
      .set({ expiresAt: new Date(Date.now() + SESSION_HOURS * 60 * 60 * 1000) })
      .where(eq(schema.ownerSessions.token, tokenHash));
  }
  return { gymId: session.gymId, role: session.role, tokenHash };
}
async function requireOwner(db: Db, token: string) {
  const session = await requireSession(db, token);
  if (session.role !== "owner") {
    throw new Error("Owner access required. Staff PINs cannot change settings, delete members, or use backup/restore.");
  }
  return session;
}

/* ---------- tenant bootstrap ---------- */
async function ensureSettingsForGym(db: Db, gymId: number, gymName: string) {
  const rows = await db.select().from(schema.settings).where(eq(schema.settings.gymId, gymId));
  const existing = rows[0];
  if (existing) return existing;
  const [created] = await db
    .insert(schema.settings)
    .values({ gymId, gymName, welcomeTemplate: DEFAULT_WELCOME, reminderTemplate: DEFAULT_REMINDER })
    .returning();
  if (!created) throw new Error("Could not create gym settings");
  return created;
}
/** Creates the default "main" gym on first run and adopts any pre-existing
 *  single-gym data (settings/members already carry gym_id = 1 by migration). */
async function ensureDefaultGym(db: Db) {
  const gymRows = await db.select().from(schema.gyms).orderBy(asc(schema.gyms.id));
  const first = gymRows[0];
  if (first) {
    await ensureSettingsForGym(db, first.id, first.name);
    return first;
  }
  const legacy = await db.select().from(schema.settings).where(eq(schema.settings.gymId, 1));
  const name = legacy[0]?.gymName || "Iron Paradise Gym";
  const [gym] = await db.insert(schema.gyms).values({ id: 1, code: "main", name }).returning();
  if (!gym) throw new Error("Could not create default gym");
  await ensureSettingsForGym(db, gym.id, name);
  log("info", "default_gym_created", { gymId: gym.id, code: gym.code });
  return gym;
}
async function gymByCode(db: Db, rawCode: string) {
  await ensureDefaultGym(db);
  const code = (rawCode || "main").trim().toLowerCase();
  const rows = await db.select().from(schema.gyms).where(eq(schema.gyms.code, code));
  const gym = rows[0];
  if (!gym) throw new Error(`No gym found with code "${code}". Check the gym code and try again.`);
  return gym;
}
async function settingsFor(db: Db, gymId: number) {
  const gymRows = await db.select().from(schema.gyms).where(eq(schema.gyms.id, gymId));
  return ensureSettingsForGym(db, gymId, gymRows[0]?.name ?? "Gym");
}

/* ---------- members / reminders ---------- */
async function createRenewalReminders(db: Db, gymId: number, memberId: number, expiryDate: string) {
  await db.insert(schema.reminders).values([
    { gymId, memberId, kind: "reminder_7d" as const, dueDate: addDays(expiryDate, -7) },
    { gymId, memberId, kind: "reminder_3d" as const, dueDate: addDays(expiryDate, -3) },
    { gymId, memberId, kind: "reminder_1d" as const, dueDate: addDays(expiryDate, -1) },
  ]);
}
async function clearPendingRenewalReminders(db: Db, gymId: number, memberId: number) {
  await db
    .delete(schema.reminders)
    .where(
      and(
        eq(schema.reminders.gymId, gymId),
        eq(schema.reminders.memberId, memberId),
        eq(schema.reminders.status, "pending"),
        ne(schema.reminders.kind, "welcome"),
      ),
    );
}

type MemberInput = {
  name: string;
  phone: string;
  planName: string;
  planMonths: number;
  startDate: string;
  feeAmount: number;
  amountPaid: number;
  method: "cash" | "upi" | "other";
  notes: string;
  isDemo: number;
  expiryOverride?: string;
};
async function insertMember(db: Db, gymId: number, input: MemberInput) {
  const expiryDate = input.expiryOverride ?? addDays(addMonths(input.startDate, input.planMonths), -1);
  const [member] = await db
    .insert(schema.members)
    .values({
      gymId,
      name: input.name,
      phone: input.phone,
      planName: input.planName,
      planMonths: input.planMonths,
      joinedDate: input.startDate,
      cycleStart: input.startDate,
      expiryDate,
      feeAmount: input.feeAmount,
      amountPaid: input.amountPaid,
      notes: input.notes,
      isDemo: input.isDemo,
    })
    .returning();
  if (!member) throw new Error("Could not add member");
  await db.insert(schema.reminders).values({
    gymId,
    memberId: member.id,
    kind: "welcome" as const,
    dueDate: input.startDate,
  });
  await createRenewalReminders(db, gymId, member.id, expiryDate);
  if (input.amountPaid > 0) {
    await db.insert(schema.payments).values({
      gymId,
      memberId: member.id,
      amount: input.amountPaid,
      method: input.method,
      note: "Joining payment",
      paidAt: new Date(`${input.startDate}T10:00:00Z`),
    });
  }
  return member;
}
async function memberInGym(db: Db, gymId: number, id: number) {
  const rows = await db
    .select()
    .from(schema.members)
    .where(and(eq(schema.members.id, id), eq(schema.members.gymId, gymId)));
  const member = rows[0];
  if (!member) throw new Error("Member not found in this gym.");
  return member;
}

/* ---------- shared shapes ---------- */
const memberShape = z.object({
  id: z.number(),
  name: z.string(),
  phone: z.string(),
  planName: z.string(),
  planMonths: z.number(),
  joinedDate: z.string(),
  cycleStart: z.string(),
  expiryDate: z.string(),
  feeAmount: z.number(),
  amountPaid: z.number(),
  notes: z.string(),
  isDemo: z.boolean(),
});
const settingsShape = z.object({
  gymName: z.string(),
  ownerPhone: z.string(),
  upiId: z.string(),
  upiName: z.string(),
  signupUrl: z.string(),
  welcomeTemplate: z.string(),
  reminderTemplate: z.string(),
});
function settingsOut(s: typeof schema.settings.$inferSelect) {
  return {
    gymName: s.gymName,
    ownerPhone: s.ownerPhone,
    upiId: s.upiId,
    upiName: s.upiName,
    signupUrl: s.signupUrl,
    welcomeTemplate: s.welcomeTemplate || DEFAULT_WELCOME,
    reminderTemplate: s.reminderTemplate || DEFAULT_REMINDER,
  };
}
function memberOut(m: typeof schema.members.$inferSelect) {
  return {
    id: m.id,
    name: m.name,
    phone: m.phone,
    planName: m.planName,
    planMonths: m.planMonths,
    joinedDate: m.joinedDate,
    cycleStart: m.cycleStart,
    expiryDate: m.expiryDate,
    feeAmount: m.feeAmount,
    amountPaid: m.amountPaid,
    notes: m.notes,
    isDemo: m.isDemo === 1,
  };
}
const pinField = z.string().regex(/^\d{4,8}$/, "PIN must be 4 to 8 digits.");
const gymCodeField = z.string().trim().max(32).default("main");

export const Actions = {
  getPublicState: defineAction({
    description: "Returns public settings for one gym's sign-up form (by gym code) plus the list of gym codes; no member data.",
    request: z.object({ gymCode: gymCodeField }),
    response: z.object({
      today: z.string(),
      gymCode: z.string(),
      settings: settingsShape,
      pinSet: z.boolean(),
      gyms: z.array(z.object({ code: z.string(), name: z.string() })),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const gym = await gymByCode(db, args.gymCode);
      const s = await settingsFor(db, gym.id);
      const allGyms = await db.select().from(schema.gyms).orderBy(asc(schema.gyms.id));
      return {
        today: todayIST(),
        gymCode: gym.code,
        settings: settingsOut(s),
        pinSet: s.pin.length > 0,
        gyms: allGyms.map((g) => ({ code: g.code, name: g.name })),
      };
    },
  }),

  getState: defineAction({
    description: "Signed-in owner/staff only: returns this gym's settings, members, recent payments, reminder queue and role.",
    request: z.object({ pinToken: z.string().min(1) }),
    response: z.object({
      today: z.string(),
      gymCode: z.string(),
      role: z.enum(["owner", "staff"]),
      staffPinSet: z.boolean(),
      hasDemo: z.boolean(),
      collectedThisMonth: z.number(),
      settings: settingsShape,
      members: z.array(memberShape),
      payments: z.array(
        z.object({
          id: z.number(),
          memberId: z.number(),
          amount: z.number(),
          method: z.string(),
          note: z.string(),
          paidAt: z.string(),
        }),
      ),
      reminders: z.array(
        z.object({
          id: z.number(),
          memberId: z.number(),
          kind: z.string(),
          dueDate: z.string(),
          status: z.string(),
          sentAt: z.string().nullable(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const session = await requireSession(db, args.pinToken);
      const gymRows = await db.select().from(schema.gyms).where(eq(schema.gyms.id, session.gymId));
      const s = await settingsFor(db, session.gymId);
      const members = await db
        .select()
        .from(schema.members)
        .where(eq(schema.members.gymId, session.gymId))
        .orderBy(asc(schema.members.expiryDate));
      const payments = await db
        .select()
        .from(schema.payments)
        .where(eq(schema.payments.gymId, session.gymId))
        .orderBy(desc(schema.payments.id))
        .limit(200);
      const allPayments = await db
        .select({ amount: schema.payments.amount, paidAt: schema.payments.paidAt })
        .from(schema.payments)
        .where(eq(schema.payments.gymId, session.gymId));
      const thisMonth = monthIST(new Date());
      const collectedThisMonth = allPayments
        .filter((p) => monthIST(p.paidAt) === thisMonth)
        .reduce((sum, p) => sum + p.amount, 0);
      const reminders = await db
        .select()
        .from(schema.reminders)
        .where(eq(schema.reminders.gymId, session.gymId))
        .orderBy(asc(schema.reminders.dueDate), asc(schema.reminders.id));
      return {
        today: todayIST(),
        gymCode: gymRows[0]?.code ?? "main",
        role: session.role,
        staffPinSet: s.staffPin.length > 0,
        hasDemo: members.some((m) => m.isDemo === 1),
        collectedThisMonth,
        settings: settingsOut(s),
        members: members.map(memberOut),
        payments: payments.map((p) => ({
          id: p.id,
          memberId: p.memberId,
          amount: p.amount,
          method: p.method,
          note: p.note,
          paidAt: p.paidAt.toISOString(),
        })),
        reminders: reminders.map((r) => ({
          id: r.id,
          memberId: r.memberId,
          kind: r.kind,
          dueDate: r.dueDate,
          status: r.status,
          sentAt: r.sentAt ? r.sentAt.toISOString() : null,
        })),
      };
    },
  }),

  verifyPin: defineAction({
    description: "Checks owner or staff PIN for a gym (lockout after 5 failures) and issues an 8-hour session token with its role.",
    request: z.object({ gymCode: gymCodeField, pin: z.string().min(4).max(8) }),
    response: z.object({
      ok: z.boolean(),
      token: z.string().nullable(),
      role: z.enum(["owner", "staff"]).nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const gym = await gymByCode(db, args.gymCode);
      const s = await settingsFor(db, gym.id);
      if (!s.pin) throw new Error("No owner PIN yet for this gym. Create one to set up the dashboard.");
      if (s.lockedUntil > Date.now()) {
        const mins = Math.max(1, Math.ceil((s.lockedUntil - Date.now()) / 60000));
        throw new Error(`Too many wrong PIN attempts. Dashboard is locked for about ${mins} more minute${mins === 1 ? "" : "s"}.`);
      }
      const ownerCheck = await checkPin(s.pin, args.pin);
      const staffCheck = s.staffPin ? await checkPin(s.staffPin, args.pin) : { ok: false, legacy: false };
      const role: Role | null = ownerCheck.ok ? "owner" : staffCheck.ok ? "staff" : null;
      if (!role) {
        const attempts = s.failedAttempts + 1;
        const locked = attempts >= MAX_FAILED_PIN_ATTEMPTS;
        await db
          .update(schema.settings)
          .set({
            failedAttempts: locked ? 0 : attempts,
            lockedUntil: locked ? Date.now() + PIN_LOCKOUT_MS : 0,
          })
          .where(eq(schema.settings.id, s.id));
        await audit(db, gym.id, "anonymous", locked ? "login_lockout" : "login_failed", `attempt ${attempts}`);
        return { ok: false, token: null, role: null };
      }
      // Transparently upgrade any legacy plaintext PIN to a salted hash.
      const upgrades: Partial<typeof schema.settings.$inferInsert> = { failedAttempts: 0, lockedUntil: 0 };
      if (role === "owner" && ownerCheck.legacy) upgrades.pin = await hashPin(args.pin);
      if (role === "staff" && staffCheck.legacy) upgrades.staffPin = await hashPin(args.pin);
      await db.update(schema.settings).set(upgrades).where(eq(schema.settings.id, s.id));
      const token = await issueSession(db, gym.id, role);
      await audit(db, gym.id, role, "login_success", `gym ${gym.code}`);
      return { ok: true, token, role };
    },
  }),

  setInitialPin: defineAction({
    description: "First-run setup: creates the owner PIN for a gym (only before one exists) and issues an owner session.",
    request: z.object({ gymCode: gymCodeField, pin: pinField }),
    response: z.object({ ok: z.boolean(), token: z.string().nullable(), role: z.enum(["owner", "staff"]).nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const gym = await gymByCode(db, args.gymCode);
      const s = await settingsFor(db, gym.id);
      if (s.pin) throw new Error("An owner PIN already exists for this gym. Unlock with it instead.");
      await db
        .update(schema.settings)
        .set({ pin: await hashPin(args.pin), failedAttempts: 0, lockedUntil: 0 })
        .where(eq(schema.settings.id, s.id));
      const token = await issueSession(db, gym.id, "owner");
      await audit(db, gym.id, "owner", "owner_pin_created", `gym ${gym.code}`);
      ctx.invalidateQueries();
      return { ok: true, token, role: "owner" as const };
    },
  }),

  logout: defineAction({
    description: "Ends the current session server-side (locks the dashboard).",
    request: z.object({ pinToken: z.string().min(1) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const tokenHash = await sha256Hex(args.pinToken);
      const rows = await db.select().from(schema.ownerSessions).where(eq(schema.ownerSessions.token, tokenHash));
      await db.delete(schema.ownerSessions).where(eq(schema.ownerSessions.token, tokenHash));
      if (rows[0]) await audit(db, rows[0].gymId, rows[0].role, "logout", "");
      return { ok: true };
    },
  }),

  updateSettings: defineAction({
    description: "Owner only: updates gym name, UPI details, sign-up link, templates, and owner/staff PINs (PIN changes revoke sessions).",
    request: z.object({
      pinToken: z.string().min(1),
      gymName: z.string().trim().min(1).max(80),
      ownerPhone: z.string().trim().max(15),
      upiId: z.string().trim().max(80),
      upiName: z.string().trim().max(80),
      signupUrl: z.string().trim().max(500),
      welcomeTemplate: z.string().trim().min(1).max(1000),
      reminderTemplate: z.string().trim().min(1).max(1000),
      newPin: z.string().trim().max(8).default(""),
      newStaffPin: z.string().trim().max(8).default(""),
      clearStaffPin: z.boolean().default(false),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const session = await requireOwner(db, args.pinToken);
      const s = await settingsFor(db, session.gymId);
      if (args.newPin && !/^\d{4,8}$/.test(args.newPin)) throw new Error("Owner PIN must be 4 to 8 digits.");
      if (args.newStaffPin && !/^\d{4,8}$/.test(args.newStaffPin)) throw new Error("Staff PIN must be 4 to 8 digits.");
      if (args.newPin && args.newStaffPin && args.newPin === args.newStaffPin) {
        throw new Error("Owner and staff PINs must be different.");
      }
      if (args.signupUrl && !/^https:\/\//i.test(args.signupUrl)) {
        throw new Error("Sign-up link must start with https://");
      }
      if (args.upiId && !UPI_RE.test(args.upiId)) {
        throw new Error("That UPI ID does not look valid. Example: yourgym@okhdfcbank");
      }
      const ownerPhone = args.ownerPhone ? requireIndianMobile(args.ownerPhone) : "";
      await db
        .update(schema.settings)
        .set({
          gymName: args.gymName,
          ownerPhone,
          upiId: args.upiId,
          upiName: args.upiName,
          signupUrl: args.signupUrl,
          welcomeTemplate: args.welcomeTemplate,
          reminderTemplate: args.reminderTemplate,
          ...(args.newPin ? { pin: await hashPin(args.newPin) } : {}),
          ...(args.clearStaffPin ? { staffPin: "" } : args.newStaffPin ? { staffPin: await hashPin(args.newStaffPin) } : {}),
        })
        .where(eq(schema.settings.id, s.id));
      await db.update(schema.gyms).set({ name: args.gymName }).where(eq(schema.gyms.id, session.gymId));
      if (args.newPin) {
        // Revoke every other owner session for this gym.
        await db
          .delete(schema.ownerSessions)
          .where(
            and(
              eq(schema.ownerSessions.gymId, session.gymId),
              eq(schema.ownerSessions.role, "owner"),
              ne(schema.ownerSessions.token, session.tokenHash),
            ),
          );
      }
      if (args.newStaffPin || args.clearStaffPin) {
        await db
          .delete(schema.ownerSessions)
          .where(and(eq(schema.ownerSessions.gymId, session.gymId), eq(schema.ownerSessions.role, "staff")));
      }
      await audit(
        db,
        session.gymId,
        "owner",
        "settings_updated",
        [args.newPin ? "owner PIN changed" : "", args.newStaffPin ? "staff PIN changed" : "", args.clearStaffPin ? "staff PIN cleared" : ""]
          .filter(Boolean)
          .join("; "),
      );
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  addMember: defineAction({
    description: "Public sign-up for one gym: rate-limited and duplicate-checked; queues WhatsApp welcome plus 3 renewal reminders. An expired member re-joining is renewed instead of duplicated.",
    request: z.object({
      gymCode: gymCodeField,
      name: z.string().trim().min(2).max(80),
      phone: z.string().trim().min(10).max(15),
      planName: z.string().trim().min(1).max(60),
      planMonths: z.number().int().min(1).max(24),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      feeAmount: z.number().int().min(0).max(MAX_FEE),
      amountPaid: z.number().int().min(0).max(MAX_FEE),
      method: z.enum(["cash", "upi", "other"]).default("cash"),
      notes: z.string().trim().max(300).default(""),
      website: z.string().max(200).default(""),
    }),
    response: z.object({ member: memberShape, renewed: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (args.website) throw new Error("Could not add the member. Please try again."); // honeypot
      const gym = await gymByCode(db, args.gymCode);
      const phone = requireIndianMobile(args.phone);
      requireRealDate(args.startDate, "Start date");
      const today = todayIST();
      if (args.startDate < addDays(today, -90) || args.startDate > addDays(today, 30)) {
        throw new Error("Start date must be within the last 90 days or the next 30 days.");
      }
      if (args.amountPaid > args.feeAmount) {
        throw new Error("Amount paid cannot be more than the fee. Check both amounts.");
      }
      // Rate limit the unauthenticated form (per phone and per gym, per hour).
      const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
      const attempts = await db
        .select()
        .from(schema.joinAttempts)
        .where(and(eq(schema.joinAttempts.gymId, gym.id), gte(schema.joinAttempts.createdAt, hourAgo)));
      const phoneAttempts = attempts.filter((a) => a.phone === phone).length;
      if (phoneAttempts >= JOIN_LIMIT_PER_PHONE_PER_HOUR || attempts.length >= JOIN_LIMIT_PER_GYM_PER_HOUR) {
        await audit(db, gym.id, "public", "join_rate_limited", `phone ending ${phone.slice(-4)}`);
        throw new Error("Too many sign-up attempts in the last hour. Please wait a bit or ask at the front desk.");
      }
      await db.insert(schema.joinAttempts).values({ gymId: gym.id, phone });

      const existingRows = await db
        .select()
        .from(schema.members)
        .where(and(eq(schema.members.gymId, gym.id), eq(schema.members.phone, phone), eq(schema.members.isDemo, 0)));
      const existing = existingRows[0];
      if (existing && existing.expiryDate >= today) {
        throw new Error(
          `${existing.name} is already a member of this gym (active till ${existing.expiryDate}). Ask the front desk to log a renewal instead of joining again.`,
        );
      }
      if (existing) {
        // Expired member re-joining: renew the same CRM record.
        const expiryDate = addDays(addMonths(args.startDate, args.planMonths), -1);
        await db
          .update(schema.members)
          .set({
            name: args.name,
            planName: args.planName,
            planMonths: args.planMonths,
            cycleStart: args.startDate,
            expiryDate,
            feeAmount: args.feeAmount,
            amountPaid: args.amountPaid,
            notes: args.notes || existing.notes,
          })
          .where(eq(schema.members.id, existing.id));
        await clearPendingRenewalReminders(db, gym.id, existing.id);
        await createRenewalReminders(db, gym.id, existing.id, expiryDate);
        await db.insert(schema.reminders).values({ gymId: gym.id, memberId: existing.id, kind: "welcome" as const, dueDate: args.startDate });
        if (args.amountPaid > 0) {
          await db.insert(schema.payments).values({
            gymId: gym.id,
            memberId: existing.id,
            amount: args.amountPaid,
            method: args.method,
            note: "Re-join payment",
          });
        }
        await audit(db, gym.id, "public", "member_rejoined", `${args.name} (${args.planName})`);
        const updated = await memberInGym(db, gym.id, existing.id);
        ctx.invalidateQueries();
        return { member: memberOut(updated), renewed: true };
      }
      const member = await insertMember(db, gym.id, { ...args, phone, isDemo: 0 });
      await audit(db, gym.id, "public", "member_joined", `${args.name} (${args.planName})`);
      ctx.invalidateQueries();
      return { member: memberOut(member), renewed: false };
    },
  }),

  updateMember: defineAction({
    description: "Owner only: edits a member in this gym; pending renewal reminders are re-queued when expiry changes.",
    request: z.object({
      pinToken: z.string().min(1),
      id: z.number().int().positive(),
      name: z.string().trim().min(2).max(80),
      phone: z.string().trim().min(10).max(15),
      planName: z.string().trim().min(1).max(60),
      planMonths: z.number().int().min(1).max(24),
      expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      feeAmount: z.number().int().min(0).max(MAX_FEE),
      amountPaid: z.number().int().min(0).max(MAX_FEE),
      notes: z.string().trim().max(300).default(""),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const session = await requireOwner(db, args.pinToken);
      const phone = requireIndianMobile(args.phone);
      requireRealDate(args.expiryDate, "Expiry date");
      if (args.amountPaid > args.feeAmount) throw new Error("Paid so far cannot be more than the fee.");
      const existing = await memberInGym(db, session.gymId, args.id);
      const dup = await db
        .select()
        .from(schema.members)
        .where(
          and(
            eq(schema.members.gymId, session.gymId),
            eq(schema.members.phone, phone),
            ne(schema.members.id, args.id),
            eq(schema.members.isDemo, 0),
          ),
        );
      if (dup[0] && existing.isDemo === 0) {
        throw new Error(`That WhatsApp number already belongs to ${dup[0].name} in this gym.`);
      }
      await db
        .update(schema.members)
        .set({
          name: args.name,
          phone,
          planName: args.planName,
          planMonths: args.planMonths,
          expiryDate: args.expiryDate,
          feeAmount: args.feeAmount,
          amountPaid: args.amountPaid,
          notes: args.notes,
        })
        .where(and(eq(schema.members.id, args.id), eq(schema.members.gymId, session.gymId)));
      if (existing.expiryDate !== args.expiryDate) {
        await clearPendingRenewalReminders(db, session.gymId, args.id);
        await createRenewalReminders(db, session.gymId, args.id, args.expiryDate);
      }
      await audit(db, session.gymId, "owner", "member_updated", args.name);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteMember: defineAction({
    description: "Owner only: deletes a member of this gym along with their payments and reminders.",
    request: z.object({ pinToken: z.string().min(1), id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const session = await requireOwner(db, args.pinToken);
      const existing = await memberInGym(db, session.gymId, args.id);
      await db.batch([
        db.delete(schema.reminders).where(and(eq(schema.reminders.memberId, args.id), eq(schema.reminders.gymId, session.gymId))),
        db.delete(schema.payments).where(and(eq(schema.payments.memberId, args.id), eq(schema.payments.gymId, session.gymId))),
        db.delete(schema.members).where(and(eq(schema.members.id, args.id), eq(schema.members.gymId, session.gymId))),
      ]);
      await audit(db, session.gymId, "owner", "member_deleted", existing.name);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  logPayment: defineAction({
    description: "Owner/staff: logs a payment for a member of this gym; with renewMonths it starts a new cycle and re-queues reminders.",
    request: z.object({
      pinToken: z.string().min(1),
      memberId: z.number().int().positive(),
      amount: z.number().int().min(1).max(MAX_FEE),
      method: z.enum(["cash", "upi", "other"]).default("cash"),
      note: z.string().trim().max(200).default(""),
      renewMonths: z.number().int().min(0).max(24).default(0),
      renewFee: z.number().int().min(0).max(MAX_FEE).default(0),
      renewPlanName: z.string().trim().max(60).default(""),
    }),
    response: z.object({ member: memberShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const session = await requireSession(db, args.pinToken);
      const member = await memberInGym(db, session.gymId, args.memberId);
      const pending = Math.max(0, member.feeAmount - member.amountPaid);
      if (args.renewMonths === 0) {
        if (pending === 0) {
          throw new Error(`${member.name} has no pending fee. Tick "This renews the membership" if this payment starts a new cycle.`);
        }
        if (args.amount > pending) {
          throw new Error(`That is more than the pending fee of Rs.${pending.toLocaleString("en-IN")}. Log Rs.${pending.toLocaleString("en-IN")} or mark it as a renewal.`);
        }
      }
      await db.insert(schema.payments).values({
        gymId: session.gymId,
        memberId: args.memberId,
        amount: args.amount,
        method: args.method,
        note: args.note || (args.renewMonths > 0 ? "Renewal payment" : "Fee payment"),
      });
      if (args.renewMonths > 0) {
        const today = todayIST();
        const base = member.expiryDate >= today ? addDays(member.expiryDate, 1) : today;
        const newExpiry = addDays(addMonths(base, args.renewMonths), -1);
        await db
          .update(schema.members)
          .set({
            cycleStart: base,
            expiryDate: newExpiry,
            planMonths: args.renewMonths,
            ...(args.renewPlanName ? { planName: args.renewPlanName } : {}),
            feeAmount: args.renewFee > 0 ? args.renewFee : args.amount,
            amountPaid: Math.min(args.amount, args.renewFee > 0 ? args.renewFee : args.amount),
          })
          .where(and(eq(schema.members.id, args.memberId), eq(schema.members.gymId, session.gymId)));
        await clearPendingRenewalReminders(db, session.gymId, args.memberId);
        await createRenewalReminders(db, session.gymId, args.memberId, newExpiry);
      } else {
        await db
          .update(schema.members)
          .set({ amountPaid: member.amountPaid + args.amount })
          .where(and(eq(schema.members.id, args.memberId), eq(schema.members.gymId, session.gymId)));
      }
      await audit(
        db,
        session.gymId,
        session.role,
        args.renewMonths > 0 ? "member_renewed" : "payment_logged",
        `${member.name}: Rs.${args.amount} via ${args.method}`,
      );
      const updated = await memberInGym(db, session.gymId, args.memberId);
      ctx.invalidateQueries();
      return { member: memberOut(updated) };
    },
  }),

  setReminderStatus: defineAction({
    description: "Owner/staff: marks a queued WhatsApp reminder in this gym as sent, dismissed, or back to pending.",
    request: z.object({
      pinToken: z.string().min(1),
      id: z.number().int().positive(),
      status: z.enum(["pending", "sent", "dismissed"]),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const session = await requireSession(db, args.pinToken);
      const rows = await db
        .select()
        .from(schema.reminders)
        .where(and(eq(schema.reminders.id, args.id), eq(schema.reminders.gymId, session.gymId)));
      if (!rows[0]) throw new Error("Reminder not found in this gym.");
      await db
        .update(schema.reminders)
        .set({ status: args.status, sentAt: args.status === "sent" ? new Date() : null })
        .where(and(eq(schema.reminders.id, args.id), eq(schema.reminders.gymId, session.gymId)));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  loadDemo: defineAction({
    description: "Owner only: loads clearly-labelled demo members into this gym for pitching; WhatsApp/call actions are disabled for demo members in the UI.",
    request: z.object({ pinToken: z.string().min(1) }),
    response: z.object({ added: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const session = await requireOwner(db, args.pinToken);
      const existing = await db
        .select()
        .from(schema.members)
        .where(and(eq(schema.members.gymId, session.gymId), eq(schema.members.isDemo, 1)));
      if (existing.length > 0) return { added: 0 };
      const today = todayIST();
      // Demo numbers use the 90000000xx block and are flagged isDemo; the UI
      // disables call/WhatsApp for demo members so strangers are never messaged.
      const demo: MemberInput[] = [
        { name: "Rahul Sharma", phone: "9000000011", planName: "Monthly", planMonths: 1, startDate: addDays(today, -27), feeAmount: 1500, amountPaid: 1500, method: "upi", notes: "Demo member", isDemo: 1, expiryOverride: addDays(today, 3) },
        { name: "Priya Patil", phone: "9000000012", planName: "Quarterly", planMonths: 3, startDate: addDays(today, -83), feeAmount: 4000, amountPaid: 2500, method: "cash", notes: "Demo member — balance pending", isDemo: 1, expiryOverride: addDays(today, 7) },
        { name: "Amit Verma", phone: "9000000013", planName: "Monthly", planMonths: 1, startDate: addDays(today, -35), feeAmount: 1500, amountPaid: 0, method: "cash", notes: "Demo member — expired, fee pending", isDemo: 1, expiryOverride: addDays(today, -5) },
        { name: "Sneha Desai", phone: "9000000014", planName: "Half-yearly", planMonths: 6, startDate: addDays(today, -20), feeAmount: 7500, amountPaid: 7500, method: "upi", notes: "Demo member", isDemo: 1, expiryOverride: addDays(today, 160) },
        { name: "Karan Singh", phone: "9000000015", planName: "Monthly", planMonths: 1, startDate: addDays(today, -1), feeAmount: 1500, amountPaid: 1000, method: "cash", notes: "Demo member — just joined", isDemo: 1, expiryOverride: addDays(today, 29) },
        { name: "Neha Joshi", phone: "9000000016", planName: "Quarterly", planMonths: 3, startDate: addDays(today, -89), feeAmount: 4000, amountPaid: 4000, method: "upi", notes: "Demo member — expires tomorrow", isDemo: 1, expiryOverride: addDays(today, 1) },
      ];
      for (const d of demo) {
        const m = await insertMember(db, session.gymId, d);
        if (d.startDate < addDays(today, -2)) {
          await db
            .update(schema.reminders)
            .set({ status: "sent", sentAt: new Date(`${d.startDate}T10:05:00Z`) })
            .where(and(eq(schema.reminders.memberId, m.id), eq(schema.reminders.kind, "welcome")));
        }
      }
      await audit(db, session.gymId, "owner", "demo_loaded", `${demo.length} demo members`);
      ctx.invalidateQueries();
      return { added: demo.length };
    },
  }),

  clearDemo: defineAction({
    description: "Owner only: removes all demo members of this gym, with their payments and reminders.",
    request: z.object({ pinToken: z.string().min(1) }),
    response: z.object({ removed: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const session = await requireOwner(db, args.pinToken);
      const demo = await db
        .select()
        .from(schema.members)
        .where(and(eq(schema.members.gymId, session.gymId), eq(schema.members.isDemo, 1)));
      for (const m of demo) {
        await db.batch([
          db.delete(schema.reminders).where(and(eq(schema.reminders.memberId, m.id), eq(schema.reminders.gymId, session.gymId))),
          db.delete(schema.payments).where(and(eq(schema.payments.memberId, m.id), eq(schema.payments.gymId, session.gymId))),
          db.delete(schema.members).where(and(eq(schema.members.id, m.id), eq(schema.members.gymId, session.gymId))),
        ]);
      }
      await audit(db, session.gymId, "owner", "demo_cleared", `${demo.length} demo members`);
      ctx.invalidateQueries();
      return { removed: demo.length };
    },
  }),

  createGym: defineAction({
    description: "Owner only: creates a separate gym tenant with its own code, owner PIN and optional staff PIN; its data is fully isolated.",
    request: z.object({
      pinToken: z.string().min(1),
      gymName: z.string().trim().min(2).max(80),
      code: z.string().trim().toLowerCase().min(2).max(32),
      ownerPin: pinField,
      staffPin: z.string().trim().max(8).default(""),
    }),
    response: z.object({ code: z.string(), gymName: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const session = await requireOwner(db, args.pinToken);
      if (!GYM_CODE_RE.test(args.code)) {
        throw new Error("Gym code must be 2–32 characters: lowercase letters, numbers and hyphens (e.g. iron-paradise-pune).");
      }
      if (args.staffPin && !/^\d{4,8}$/.test(args.staffPin)) throw new Error("Staff PIN must be 4 to 8 digits.");
      if (args.staffPin && args.staffPin === args.ownerPin) throw new Error("Owner and staff PINs must be different.");
      const existing = await db.select().from(schema.gyms).where(eq(schema.gyms.code, args.code));
      if (existing[0]) throw new Error(`Gym code "${args.code}" is already taken. Pick another.`);
      const [gym] = await db.insert(schema.gyms).values({ code: args.code, name: args.gymName }).returning();
      if (!gym) throw new Error("Could not create the gym.");
      await db.insert(schema.settings).values({
        gymId: gym.id,
        gymName: args.gymName,
        pin: await hashPin(args.ownerPin),
        staffPin: args.staffPin ? await hashPin(args.staffPin) : "",
        welcomeTemplate: DEFAULT_WELCOME,
        reminderTemplate: DEFAULT_REMINDER,
      });
      await audit(db, session.gymId, "owner", "gym_created", `${args.gymName} (${args.code})`);
      await audit(db, gym.id, "owner", "gym_created", `${args.gymName} (${args.code})`);
      ctx.invalidateQueries();
      return { code: gym.code, gymName: gym.name };
    },
  }),

  exportBackup: defineAction({
    description: "Owner only: exports this gym's settings (no PINs), members, payments and reminders as a JSON backup string.",
    request: z.object({ pinToken: z.string().min(1) }),
    response: z.object({ filename: z.string(), backupJson: z.string(), memberCount: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const session = await requireOwner(db, args.pinToken);
      const gymRows = await db.select().from(schema.gyms).where(eq(schema.gyms.id, session.gymId));
      const gym = gymRows[0];
      const s = await settingsFor(db, session.gymId);
      const members = await db.select().from(schema.members).where(eq(schema.members.gymId, session.gymId));
      const payments = await db.select().from(schema.payments).where(eq(schema.payments.gymId, session.gymId));
      const reminders = await db.select().from(schema.reminders).where(eq(schema.reminders.gymId, session.gymId));
      const backup = {
        app: "gym-automation-system",
        backupVersion: 1,
        exportedAt: new Date().toISOString(),
        gym: { code: gym?.code ?? "main", name: gym?.name ?? s.gymName },
        settings: settingsOut(s),
        members: members.map((m) => ({ ...memberOut(m), createdAt: m.createdAt.toISOString() })),
        payments: payments.map((p) => ({
          id: p.id,
          memberId: p.memberId,
          amount: p.amount,
          method: p.method,
          note: p.note,
          paidAt: p.paidAt.toISOString(),
        })),
        reminders: reminders.map((r) => ({
          id: r.id,
          memberId: r.memberId,
          kind: r.kind,
          dueDate: r.dueDate,
          status: r.status,
          sentAt: r.sentAt ? r.sentAt.toISOString() : null,
        })),
      };
      await audit(db, session.gymId, "owner", "backup_exported", `${members.length} members`);
      return {
        filename: `gym-backup-${gym?.code ?? "main"}-${todayIST()}.json`,
        backupJson: JSON.stringify(backup, null, 2),
        memberCount: members.length,
      };
    },
  }),

  importBackup: defineAction({
    description: "Owner only: restores a JSON backup into this gym, replacing its members/payments/reminders. Requires confirm = RESTORE.",
    request: z.object({
      pinToken: z.string().min(1),
      backupJson: z.string().min(2).max(2_000_000),
      confirm: z.literal("RESTORE"),
    }),
    response: z.object({ members: z.number(), payments: z.number(), reminders: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const session = await requireOwner(db, args.pinToken);
      let parsed: unknown;
      try {
        parsed = JSON.parse(args.backupJson);
      } catch {
        throw new Error("That file is not valid JSON. Choose a backup file exported from this app.");
      }
      const backupSchema = z.object({
        app: z.literal("gym-automation-system"),
        backupVersion: z.literal(1),
        settings: settingsShape.partial().default({}),
        members: z
          .array(
            z.object({
              id: z.number().int().positive(),
              name: z.string().trim().min(1).max(80),
              phone: z.string().trim().min(10).max(15),
              planName: z.string().trim().min(1).max(60),
              planMonths: z.number().int().min(1).max(24),
              joinedDate: z.string(),
              cycleStart: z.string(),
              expiryDate: z.string(),
              feeAmount: z.number().int().min(0).max(MAX_FEE),
              amountPaid: z.number().int().min(0).max(MAX_FEE),
              notes: z.string().max(300).default(""),
              isDemo: z.boolean().default(false),
            }),
          )
          .max(10000),
        payments: z
          .array(
            z.object({
              memberId: z.number().int().positive(),
              amount: z.number().int().min(1).max(MAX_FEE),
              method: z.enum(["cash", "upi", "other"]).default("cash"),
              note: z.string().max(200).default(""),
              paidAt: z.string(),
            }),
          )
          .max(50000)
          .default([]),
        reminders: z
          .array(
            z.object({
              memberId: z.number().int().positive(),
              kind: z.enum(["welcome", "reminder_7d", "reminder_3d", "reminder_1d"]),
              dueDate: z.string(),
              status: z.enum(["pending", "sent", "dismissed"]).default("pending"),
              sentAt: z.string().nullable().default(null),
            }),
          )
          .max(50000)
          .default([]),
      });
      const result = backupSchema.safeParse(parsed);
      if (!result.success) {
        throw new Error("That backup file does not match this app's backup format. Nothing was changed.");
      }
      const backup = result.data;
      for (const m of backup.members) {
        if (!isRealDate(m.joinedDate) || !isRealDate(m.cycleStart) || !isRealDate(m.expiryDate)) {
          throw new Error(`Backup has an invalid date for member ${m.name}. Nothing was changed.`);
        }
      }
      // Replace this gym's data only — other gyms are untouched.
      await db.batch([
        db.delete(schema.reminders).where(eq(schema.reminders.gymId, session.gymId)),
        db.delete(schema.payments).where(eq(schema.payments.gymId, session.gymId)),
        db.delete(schema.members).where(eq(schema.members.gymId, session.gymId)),
      ]);
      const idMap = new Map<number, number>();
      for (const m of backup.members) {
        const [created] = await db
          .insert(schema.members)
          .values({
            gymId: session.gymId,
            name: m.name,
            phone: normalizePhone(m.phone),
            planName: m.planName,
            planMonths: m.planMonths,
            joinedDate: m.joinedDate,
            cycleStart: m.cycleStart,
            expiryDate: m.expiryDate,
            feeAmount: m.feeAmount,
            amountPaid: Math.min(m.amountPaid, m.feeAmount),
            notes: m.notes,
            isDemo: m.isDemo ? 1 : 0,
          })
          .returning();
        if (created) idMap.set(m.id, created.id);
      }
      let paymentCount = 0;
      for (const p of backup.payments) {
        const memberId = idMap.get(p.memberId);
        if (!memberId) continue;
        const paidAt = new Date(p.paidAt);
        await db.insert(schema.payments).values({
          gymId: session.gymId,
          memberId,
          amount: p.amount,
          method: p.method,
          note: p.note,
          paidAt: Number.isNaN(paidAt.getTime()) ? new Date() : paidAt,
        });
        paymentCount++;
      }
      let reminderCount = 0;
      for (const r of backup.reminders) {
        const memberId = idMap.get(r.memberId);
        if (!memberId || !isRealDate(r.dueDate)) continue;
        await db.insert(schema.reminders).values({
          gymId: session.gymId,
          memberId,
          kind: r.kind,
          dueDate: r.dueDate,
          status: r.status,
          sentAt: r.sentAt ? new Date(r.sentAt) : null,
        });
        reminderCount++;
      }
      const s = await settingsFor(db, session.gymId);
      const bs = backup.settings;
      await db
        .update(schema.settings)
        .set({
          gymName: bs.gymName || s.gymName,
          ownerPhone: bs.ownerPhone ?? s.ownerPhone,
          upiId: bs.upiId ?? s.upiId,
          upiName: bs.upiName ?? s.upiName,
          signupUrl: bs.signupUrl ?? s.signupUrl,
          welcomeTemplate: bs.welcomeTemplate || s.welcomeTemplate,
          reminderTemplate: bs.reminderTemplate || s.reminderTemplate,
        })
        .where(eq(schema.settings.id, s.id));
      await audit(
        db,
        session.gymId,
        "owner",
        "backup_restored",
        `${idMap.size} members, ${paymentCount} payments, ${reminderCount} reminders`,
      );
      ctx.invalidateQueries();
      return { members: idMap.size, payments: paymentCount, reminders: reminderCount };
    },
  }),

  getDeploymentPackage: defineAction({
    description:
      "Owner only: returns the deployment package (docs incl. SECURITY.md and the readiness report, plus the complete source snapshot for the ZIP download). Never served to public or staff sessions, and not bundled into the client.",
    request: z.object({ pinToken: z.string().min(1) }),
    response: z.object({
      generatedAt: z.string(),
      deployFiles: z.array(
        z.object({ name: z.string(), description: z.string(), content: z.string() }),
      ),
      sourceFiles: z.array(z.object({ path: z.string(), content: z.string() })),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const session = await requireOwner(db, args.pinToken);
      await audit(
        db,
        session.gymId,
        "owner",
        "deployment_package_accessed",
        `${SOURCE_FILES.length} source files, snapshot ${SOURCE_GENERATED_AT}`,
      );
      return {
        generatedAt: SOURCE_GENERATED_AT,
        deployFiles: DEPLOY_FILES,
        sourceFiles: SOURCE_FILES,
      };
    },
  }),

  getAuditLog: defineAction({
    description: "Owner only: returns the latest audit events for this gym (logins, payments, settings, backup/restore).",
    request: z.object({ pinToken: z.string().min(1) }),
    response: z.object({
      events: z.array(
        z.object({
          id: z.number(),
          actorRole: z.string(),
          event: z.string(),
          detail: z.string(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const session = await requireOwner(db, args.pinToken);
      const rows = await db
        .select()
        .from(schema.auditLog)
        .where(eq(schema.auditLog.gymId, session.gymId))
        .orderBy(desc(schema.auditLog.id))
        .limit(60);
      return {
        events: rows.map((r) => ({
          id: r.id,
          actorRole: r.actorRole,
          event: r.event,
          detail: r.detail,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),
} satisfies ActionsModule;
