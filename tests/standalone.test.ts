/* Functional tests for the self-hosted standalone server.
 *
 *   bun run build && bun run test
 *
 * Boots server/dist/standalone.js on a scratch SQLite database and drives
 * it over real HTTP: health, first-run PIN setup, authentication (wrong
 * PIN rejected, correct PIN issues a session), public member registration,
 * payment logging, staff role limits, and per-gym data isolation.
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
    expect(await home.text()).toContain("Gym Automation System");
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
