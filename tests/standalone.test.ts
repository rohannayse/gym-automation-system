/* Functional tests for the self-hosted standalone server.
 *
 *   bun run build && bun run test
 *
 * Boots server/dist/standalone.js on a scratch SQLite database and drives
 * it over real HTTP: health, first-run PIN setup, authentication (wrong
 * PIN rejected, correct PIN issues a session), public member registration,
 * payment logging, staff role limits, per-gym data isolation, and the
 * owner-only deployment package (not present in the public client bundle).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = 3217;
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = mkdtempSync(join(tmpdir(), "gym-test-"));
let proc: ReturnType<typeof Bun.spawn> | null = null;

async function action<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ status: number; result?: T; error?: string }> {
  const res = await fetch(`${BASE}/actions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: name, args }),
  });
  const body = (await res.json()) as { result?: T; error?: string };
  return { status: res.status, ...body };
}

function todayIST(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
}

let ownerToken = "";
let memberId = 0;

beforeAll(async () => {
  proc = Bun.spawn(["bun", "run", "server/dist/standalone.js"], {
    env: {
      ...process.env,
      APP_PORT: String(PORT),
      APP_ENV: "production",
      DATABASE_URL: `file:${join(tmp, "gym.db")}`,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await Bun.sleep(200);
  }
  throw new Error("standalone server did not start (did you run `bun run build`?)");
});

afterAll(() => {
  proc?.kill();
  rmSync(tmp, { recursive: true, force: true });
});

describe("standalone server", () => {
  test("health endpoint and client shell are served", async () => {
    const health = await fetch(`${BASE}/health`);
    expect(health.status).toBe(200);
    expect(((await health.json()) as { ok: boolean }).ok).toBe(true);
    const home = await fetch(`${BASE}/?gym=main`);
    expect(home.status).toBe(200);
    const html = await home.text();
    expect(html).toContain("Gym Automation System");
    // The QR poster's default target (join form deep link) is served too.
    const join = await fetch(`${BASE}/?gym=main&join=1`);
    expect(join.status).toBe(200);

    // The deployment package must not leak through the public client
    // bundle: no SECURITY/readiness doc content, no source snapshot.
    const asset = html.match(/assets\/[^"]+\.js/)?.[0];
    expect(asset).toBeTruthy();
    const js = await (await fetch(`${BASE}/${asset}`)).text();
    expect(js).toContain("join=1"); // QR default link is built client-side
    expect(js).not.toContain("Deployment Readiness Report");
    expect(js).not.toContain("legacy PINs re-hashed on next sign-in");
    expect(js).not.toContain("to activate this QR");
  });

  test("authentication: first-run PIN setup, wrong PIN rejected, correct PIN signs in", async () => {
    const pub = await action<{ pinSet: boolean }>("getPublicState", { gymCode: "main" });
    expect(pub.result?.pinSet).toBe(false);

    const setup = await action<{ ok: boolean; token: string; role: string }>("setInitialPin", {
      gymCode: "main",
      pin: "4321",
    });
    expect(setup.result?.ok).toBe(true);
    expect(setup.result?.role).toBe("owner");
    ownerToken = setup.result?.token ?? "";
    expect(ownerToken.length).toBeGreaterThan(10);

    const wrong = await action<{ ok: boolean; token: string | null }>("verifyPin", {
      gymCode: "main",
      pin: "9999",
    });
    expect(wrong.result?.ok).toBe(false);
    expect(wrong.result?.token).toBeNull();

    const right = await action<{ ok: boolean; token: string; role: string }>("verifyPin", {
      gymCode: "main",
      pin: "4321",
    });
    expect(right.result?.ok).toBe(true);
    expect(right.result?.role).toBe("owner");

    const noAuth = await action("getState", { pinToken: "not-a-real-token" });
    expect(noAuth.status).toBe(400);
  });

  test("member registration via public sign-up, duplicate rejected", async () => {
    const join = await action<{ member: { id: number; amountPaid: number }; renewed: boolean }>(
      "addMember",
      {
        gymCode: "main",
        name: "Test Member",
        phone: "9876543210",
        planName: "Monthly",
        planMonths: 1,
        startDate: todayIST(),
        feeAmount: 1500,
        amountPaid: 500,
        method: "cash",
      },
    );
    expect(join.status).toBe(200);
    memberId = join.result?.member.id ?? 0;
    expect(memberId).toBeGreaterThan(0);
    expect(join.result?.member.amountPaid).toBe(500);

    const dup = await action("addMember", {
      gymCode: "main",
      name: "Test Member",
      phone: "9876543210",
      planName: "Monthly",
      planMonths: 1,
      startDate: todayIST(),
      feeAmount: 1500,
      amountPaid: 0,
    });
    expect(dup.status).toBe(400);
    expect(dup.error).toContain("already a member");
  });

  test("payment logging clears the pending fee and queues reminders", async () => {
    const pay = await action<{ member: { amountPaid: number } }>("logPayment", {
      pinToken: ownerToken,
      memberId,
      amount: 1000,
      method: "upi",
    });
    expect(pay.status).toBe(200);
    expect(pay.result?.member.amountPaid).toBe(1500);

    const overpay = await action("logPayment", {
      pinToken: ownerToken,
      memberId,
      amount: 100,
      method: "cash",
    });
    expect(overpay.status).toBe(400); // no pending fee left

    const state = await action<{
      members: unknown[];
      payments: unknown[];
      reminders: { kind: string }[];
      collectedThisMonth: number;
    }>("getState", { pinToken: ownerToken });
    expect(state.result?.members.length).toBe(1);
    expect(state.result?.payments.length).toBe(2); // joining 500 + 1000
    expect(state.result?.collectedThisMonth).toBe(1500);
    const kinds = (state.result?.reminders ?? []).map((r) => r.kind).sort();
    expect(kinds).toEqual(["reminder_1d", "reminder_3d", "reminder_7d", "welcome"]);
  });

  test("gym data isolation: a second gym sees none of the first gym's data", async () => {
    const created = await action<{ code: string }>("createGym", {
      pinToken: ownerToken,
      gymName: "Second Gym",
      code: "second-gym",
      ownerPin: "8765",
      staffPin: "1111",
    });
    expect(created.result?.code).toBe("second-gym");

    const login2 = await action<{ ok: boolean; token: string }>("verifyPin", {
      gymCode: "second-gym",
      pin: "8765",
    });
    expect(login2.result?.ok).toBe(true);
    const token2 = login2.result?.token ?? "";

    const state2 = await action<{ members: unknown[]; payments: unknown[] }>("getState", {
      pinToken: token2,
    });
    expect(state2.result?.members.length).toBe(0);
    expect(state2.result?.payments.length).toBe(0);

    // Cross-gym mutation attempt: gym 2's owner cannot pay gym 1's member.
    const cross = await action("logPayment", {
      pinToken: token2,
      memberId,
      amount: 100,
      method: "cash",
      renewMonths: 1,
    });
    expect(cross.status).toBe(400);
    expect(cross.error).toContain("not found in this gym");

    // Same phone may join the other gym — tenants are independent.
    const join2 = await action("addMember", {
      gymCode: "second-gym",
      name: "Test Member",
      phone: "9876543210",
      planName: "Monthly",
      planMonths: 1,
      startDate: todayIST(),
      feeAmount: 2000,
      amountPaid: 2000,
    });
    expect(join2.status).toBe(200);

    // Staff PIN gets staff role and cannot use owner-only actions.
    const staff = await action<{ ok: boolean; token: string; role: string }>("verifyPin", {
      gymCode: "second-gym",
      pin: "1111",
    });
    expect(staff.result?.role).toBe("staff");
    const staffExport = await action("exportBackup", { pinToken: staff.result?.token ?? "" });
    expect(staffExport.status).toBe(400);
    const staffPackage = await action("getDeploymentPackage", {
      pinToken: staff.result?.token ?? "",
    });
    expect(staffPackage.status).toBe(400);
  });

  test("deployment package is owner-only (source ZIP + SECURITY/readiness docs)", async () => {
    const anonymous = await action("getDeploymentPackage", { pinToken: "not-a-real-token" });
    expect(anonymous.status).toBe(400);

    const pkg = await action<{
      generatedAt: string;
      deployFiles: { name: string; content: string }[];
      sourceFiles: { path: string; content: string }[];
    }>("getDeploymentPackage", { pinToken: ownerToken });
    expect(pkg.status).toBe(200);
    const docNames = (pkg.result?.deployFiles ?? []).map((f) => f.name);
    expect(docNames).toContain("SECURITY.md");
    expect(docNames).toContain("READINESS-REPORT.md");
    const paths = (pkg.result?.sourceFiles ?? []).map((f) => f.path);
    expect(paths).toContain("client/src/App.tsx");
    expect(paths).toContain("server/src/actions.ts");
    expect(paths).toContain("Dockerfile");
    // The snapshot must not embed itself or the old public client bundles.
    expect(paths).not.toContain("server/src/deploymentPackage.ts");
    expect(paths).not.toContain("client/src/sourceBundle.ts");
    expect(paths).not.toContain("client/src/deployFiles.ts");
    const dockerfile = pkg.result?.sourceFiles.find((f) => f.path === "Dockerfile")?.content ?? "";
    expect(dockerfile).toContain("oven/bun:1.4.4-alpine");
    expect(dockerfile).not.toContain("APP_PORT=3000");
    const appTsx = pkg.result?.sourceFiles.find((f) => f.path === "client/src/App.tsx")?.content ?? "";
    expect(appTsx).toContain("window.location.origin");
    expect(appTsx).not.toContain("to activate this QR");
  });

  test("batch deletes work standalone (demo load/clear + member delete)", async () => {
    const demo = await action<{ added: number }>("loadDemo", { pinToken: ownerToken });
    expect(demo.result?.added).toBeGreaterThan(0);
    const cleared = await action<{ removed: number }>("clearDemo", { pinToken: ownerToken });
    expect(cleared.result?.removed).toBe(demo.result?.added);

    const del = await action<{ ok: boolean }>("deleteMember", {
      pinToken: ownerToken,
      id: memberId,
    });
    expect(del.result?.ok).toBe(true);
    const state = await action<{ members: unknown[]; payments: unknown[] }>("getState", {
      pinToken: ownerToken,
    });
    expect(state.result?.members.length).toBe(0);
    expect(state.result?.payments.length).toBe(0);
  });
});
