/* Gym Automation System — standalone self-hosted server (VPS / Docker).
 *
 * This is the entrypoint the Dockerfile runs:
 *   bun run server/dist/standalone.js
 * (built from this file by standalone/build.mjs — see `bun run build`).
 *
 * It exposes the exact same action handlers as the Muse-hosted build
 * (server/src/actions.ts, imported below — no forked business logic):
 *   POST /actions   { "action": "verifyPin", "args": { ... } }
 *                   -> 200 { "result": ... } | 4xx { "error": "..." }
 *   GET  /health    -> 200 { "ok": true, ... }
 *   GET  /*         -> the built React client from client/dist (SPA fallback)
 *
 * Configuration (environment variables, see .env.example):
 *   APP_PORT / PORT   Port to listen on            (default 3000)
 *   APP_HOST          Bind address                 (default 0.0.0.0)
 *   DATABASE_URL      SQLite file: "file:/data/gym.db" or a plain path
 *                     (default ./data/gym.db relative to the working dir)
 *   CLIENT_DIST       Built client directory       (default ./client/dist)
 *   MIGRATIONS_DIR    Drizzle SQL migrations       (default ./drizzle)
 *   APP_ENV           "production" | "development" (default production)
 *
 * On boot it applies any pending drizzle/*.sql migrations (tracked in the
 * __standalone_migrations table), so a fresh volume becomes a working
 * database with no manual setup. The first gym ("main") and its settings
 * row are created by the action layer on first request; the owner creates
 * the owner PIN in the UI on first run.
 */
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { Actions } from "../server/src/actions";
import * as schema from "../server/src/schema";
import type { Ctx } from "./shims/space-sdk";

const APP_ENV = process.env.APP_ENV ?? "production";
const PORT = Number(process.env.APP_PORT ?? process.env.PORT ?? 3000);
const HOST = process.env.APP_HOST ?? "0.0.0.0";
const MAX_BODY_BYTES = 2 * 1024 * 1024; // backup restore payloads included

function log(level: "info" | "warn" | "error", event: string, detail: Record<string, unknown> = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...detail });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

/* ---------- paths ---------- */
// Works from the repo root (`bun run server/dist/standalone.js`), from
// standalone/ during development, and inside Docker (WORKDIR /app).
function firstExisting(candidates: string[]): string {
  for (const c of candidates) if (existsSync(c)) return c;
  return candidates[0] ?? ".";
}
const ROOT = firstExisting([
  process.cwd(),
  resolve(import.meta.dir, "..", ".."), // server/dist -> repo root
  resolve(import.meta.dir, ".."), // standalone/ -> repo root
]);
const CLIENT_DIST = process.env.CLIENT_DIST
  ? resolve(process.env.CLIENT_DIST)
  : firstExisting([join(ROOT, "client", "dist"), join(process.cwd(), "client", "dist")]);
const MIGRATIONS_DIR = process.env.MIGRATIONS_DIR
  ? resolve(process.env.MIGRATIONS_DIR)
  : firstExisting([join(ROOT, "drizzle"), join(process.cwd(), "drizzle")]);

function databasePath(): string {
  const raw = process.env.DATABASE_URL ?? "./data/gym.db";
  if (/^postgres(ql)?:\/\//i.test(raw)) {
    throw new Error(
      "DATABASE_URL is a Postgres URL, but this build uses SQLite (single-VPS). " +
        "Set DATABASE_URL=file:/data/gym.db — see DEPLOYMENT.md.",
    );
  }
  const path = raw.startsWith("file:") ? raw.slice("file:".length) : raw;
  return resolve(path);
}

/* ---------- database + migrations ---------- */
const dbFile = databasePath();
mkdirSync(dirname(dbFile), { recursive: true });
const sqlite = new Database(dbFile, { create: true });
sqlite.exec("PRAGMA journal_mode = WAL;");
sqlite.exec("PRAGMA foreign_keys = ON;");
sqlite.exec("PRAGMA busy_timeout = 5000;");

function applyMigrations() {
  sqlite.exec(
    "CREATE TABLE IF NOT EXISTS __standalone_migrations (" +
      "name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)",
  );
  const applied = new Set(
    sqlite
      .query("SELECT name FROM __standalone_migrations")
      .all()
      .map((r) => (r as { name: string }).name),
  );
  if (!existsSync(MIGRATIONS_DIR)) {
    throw new Error(`Migrations directory not found: ${MIGRATIONS_DIR} (set MIGRATIONS_DIR)`);
  }
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    const statements = sql
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean);
    const run = sqlite.transaction(() => {
      for (const stmt of statements) sqlite.exec(stmt);
      sqlite
        .query("INSERT INTO __standalone_migrations (name, applied_at) VALUES (?, ?)")
        .run(file, Date.now());
    });
    run();
    log("info", "migration_applied", { file });
  }
  log("info", "migrations_ready", { total: files.length, database: dbFile });
}
applyMigrations();

const rawDb = drizzle(sqlite, { schema });
/* drizzle-orm/bun-sqlite has no .batch() (the hosted SDK provides one).
 * Wrap the handle so db.batch([...]) runs the statements in order inside a
 * single SQLite transaction — the same atomicity the hosted batch gives. */
const db = new Proxy(rawDb, {
  get(target, prop, receiver) {
    if (prop === "batch") {
      return async (statements: readonly PromiseLike<unknown>[]) => {
        const results: unknown[] = [];
        sqlite.exec("BEGIN");
        try {
          for (const stmt of statements) results.push(await stmt);
          sqlite.exec("COMMIT");
        } catch (e) {
          sqlite.exec("ROLLBACK");
          throw e;
        }
        return results;
      };
    }
    const value = Reflect.get(target, prop, receiver) as unknown;
    return typeof value === "function" ? value.bind(target) : value;
  },
});
const ctx: Ctx = {
  db: () => db as never,
  invalidateQueries: () => undefined,
};

/* ---------- HTTP ---------- */
const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "SAMEORIGIN",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...SECURITY_HEADERS },
  });
}

type AnyAction = {
  description: string;
  request: { parse: (v: unknown) => unknown };
  response: { parse: (v: unknown) => unknown };
  handler: (ctx: Ctx, args: never) => Promise<unknown>;
};
const actionMap = Actions as unknown as Record<string, AnyAction>;

async function handleAction(req: Request): Promise<Response> {
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return json(413, { error: "Request body too large." });
  let payload: { action?: unknown; args?: unknown };
  try {
    payload = JSON.parse(text) as typeof payload;
  } catch {
    return json(400, { error: "Request body must be JSON: {action, args}." });
  }
  const name = typeof payload.action === "string" ? payload.action : "";
  const action = actionMap[name];
  if (!action) return json(404, { error: `Unknown action "${name}".` });
  let args: unknown;
  try {
    args = action.request.parse(payload.args ?? {});
  } catch (e) {
    const issues = (e as { issues?: { path: (string | number)[]; message: string }[] }).issues;
    const message = issues?.length
      ? issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")
      : "Invalid input.";
    return json(400, { error: message });
  }
  try {
    const result = await action.handler(ctx, args as never);
    return json(200, { result: action.response.parse(result) });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Something went wrong. Please try again.";
    log("warn", "action_error", { action: name, error: message });
    return json(400, { error: message });
  }
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

async function serveStatic(pathname: string): Promise<Response> {
  const indexFile = join(CLIENT_DIST, "index.html");
  if (!existsSync(indexFile)) {
    return json(503, {
      error: "Client build not found. Run `bun run build` first (see README.md).",
    });
  }
  // Resolve inside CLIENT_DIST only — no path traversal.
  const rel = decodeURIComponent(pathname).replace(/^\/+/, "");
  const candidate = resolve(CLIENT_DIST, rel);
  if (rel && candidate.startsWith(resolve(CLIENT_DIST)) && existsSync(candidate)) {
    const file = Bun.file(candidate);
    if (file.size > 0 || rel.includes(".")) {
      const ext = rel.slice(rel.lastIndexOf("."));
      const immutable = rel.startsWith("assets/");
      return new Response(file, {
        headers: {
          "content-type": CONTENT_TYPES[ext] ?? "application/octet-stream",
          "cache-control": immutable
            ? "public, max-age=31536000, immutable"
            : "no-cache",
          ...SECURITY_HEADERS,
        },
      });
    }
  }
  // SPA fallback (also serves ?gym=<code> sign-up links).
  return new Response(Bun.file(indexFile), {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", ...SECURITY_HEADERS },
  });
}

const server = Bun.serve({
  port: PORT,
  hostname: HOST,
  async fetch(req) {
    const url = new URL(req.url);
    try {
      if (url.pathname === "/health") {
        const row = sqlite.query("SELECT COUNT(*) AS n FROM gyms").get() as { n: number };
        return json(200, { ok: true, env: APP_ENV, gyms: row.n, ts: new Date().toISOString() });
      }
      if (url.pathname === "/actions") {
        if (req.method !== "POST") return json(405, { error: "Use POST /actions." });
        return await handleAction(req);
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        return json(405, { error: "Method not allowed." });
      }
      return await serveStatic(url.pathname);
    } catch (e) {
      log("error", "request_failed", {
        path: url.pathname,
        error: e instanceof Error ? e.message : String(e),
      });
      return json(500, { error: "Internal server error." });
    }
  },
});

log("info", "standalone_started", {
  url: `http://${HOST}:${server.port}`,
  env: APP_ENV,
  database: dbFile,
  clientDist: CLIENT_DIST,
  migrationsDir: MIGRATIONS_DIR,
  actions: Object.keys(actionMap).length,
});
