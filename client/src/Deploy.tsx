import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Check,
  Copy,
  Download,
  FileText,
  Archive,
  ClipboardCheck,
  KeyRound,
  Lock,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();
import { DEPLOY_FILES } from "./deployFiles";
import { createZip } from "./zip";

type State = ApiResponse<typeof api, "getState">;

const inputCls =
  "w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 py-2.5 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]";
const labelCls = "block text-sm font-semibold text-[var(--text)] mb-1";
const btnVolt =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--volt)] px-4 py-2.5 font-bold text-[var(--on-volt)] disabled:opacity-50";
const btnGhost =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-semibold text-[var(--text)] disabled:opacity-50";

export function downloadText(filename: string, content: string, type = "text/plain;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function Deploy({
  pinToken,
  owner,
  invalidate,
  setNotice,
  goTab,
}: {
  pinToken: string;
  owner: State | null;
  invalidate: () => void;
  setNotice: (s: string) => void;
  goTab: (t: "dashboard" | "members" | "join" | "reminders" | "pitch" | "deploy") => void;
}) {
  const [fileIdx, setFileIdx] = useState(0);
  const [zipBusy, setZipBusy] = useState(false);
  const [zipInfo, setZipInfo] = useState("");

  const downloadZip = async () => {
    setZipBusy(true);
    try {
      const { SOURCE_FILES, SOURCE_GENERATED_AT } = await import("./sourceBundle");
      const files = SOURCE_FILES.map((f) => ({
        path: `gym-automation-system/${f.path}`,
        content: f.content,
      }));
      // sourceBundle.ts is not embedded in itself; synthesise it from the
      // same snapshot so the unzipped copy rebuilds the identical package.
      files.push({
        path: "gym-automation-system/client/src/sourceBundle.ts",
        content:
          "/* GENERATED snapshot of the deployment package source.\n" +
          "   Regenerate with: bun standalone/generate-source-bundle.mjs */\n" +
          "export type SourceFile = { path: string; content: string };\n\n" +
          `export const SOURCE_GENERATED_AT = ${JSON.stringify(SOURCE_GENERATED_AT)};\n\n` +
          `export const SOURCE_FILES: SourceFile[] = ${JSON.stringify(SOURCE_FILES)};\n`,
      });
      const blob = createZip(files);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "gym-automation-system.zip";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setZipInfo(
        `${files.length} files, ${(blob.size / 1024).toFixed(0)} KB — complete source + deployment files (snapshot ${SOURCE_GENERATED_AT}).`,
      );
      setNotice("Complete deployment ZIP downloaded.");
    } catch {
      setNotice("ZIP download failed — try again, or download the files below.");
    } finally {
      setZipBusy(false);
    }
  };
  const file = DEPLOY_FILES[fileIdx] ?? DEPLOY_FILES[0]!;
  const isOwner = owner?.role === "owner";

  const copy = (text: string, label: string) => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => setNotice(`${label} copied.`))
      .catch(() => setNotice("Copy failed — use Download instead."));
  };

  return (
    <section className="pt-6">
      <p className="font-display text-lg font-semibold uppercase tracking-widest text-[var(--accent)]">
        Production / Deployment
      </p>
      <h1 className="font-display text-5xl font-bold uppercase leading-none">Production-ready package</h1>
      <p className="mt-2 max-w-2xl text-[var(--dim)]">
        The complete production deployment package — real source code, not just docs. Download the ZIP to deploy
        on your own VPS, or view/copy individual files below.
      </p>

      <div className="mt-5 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <h2 className="font-display flex items-center gap-2 text-3xl font-bold uppercase">
          <ShieldCheck size={24} className="text-[var(--accent)]" /> What was hardened
        </h2>
        <ul className="mt-3 grid gap-2 sm:grid-cols-2">
          {[
            "PINs stored as salted hashes — never plaintext",
            "Owner vs staff roles, enforced on the server",
            "Per-gym isolation: one gym can never see another's data",
            "5 wrong PINs lock the gym for 15 minutes (audited)",
            "Public sign-up rate-limited + duplicate-checked",
            "Sessions hashed at rest, 8 hours, revoked on PIN change",
            "Audit log for logins, payments, settings, backup/restore",
            "Demo members can't be called or WhatsApp'd by mistake",
          ].map((item) => (
            <li key={item} className="flex gap-2">
              <Check size={18} className="mt-0.5 shrink-0 text-[var(--accent)]" />
              <span>{item}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-sm text-[var(--dim)]">
          Full findings table: open <strong className="text-[var(--text)]">SECURITY.md</strong> below. WhatsApp stays
          one-tap wa.me until a Business API sender is configured via the WHATSAPP_* variables in .env.example.
        </p>
        {owner && (
          <p className="mt-2 font-semibold">
            Signed in as {owner.role} · gym code <span className="text-[var(--accent)]">{owner.gymCode}</span> ·{" "}
            {owner.members.length} member{owner.members.length === 1 ? "" : "s"} · staff PIN{" "}
            {owner.staffPinSet ? "is set" : "not set yet (Dashboard → Gym settings)"}
          </p>
        )}
      </div>

      {/* Complete package ZIP + readiness */}
      <div className="mt-6 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <h2 className="font-display flex items-center gap-2 text-3xl font-bold uppercase">
          <Archive size={24} className="text-[var(--accent)]" /> Complete deployment ZIP
        </h2>
        <p className="mt-2 text-[var(--dim)]">
          Everything needed to deploy on a VPS: complete React frontend source (client/src), complete backend
          (server/src + standalone server), package.json + bun.lock, Drizzle schema and all migrations,
          Dockerfile, docker-compose.yml, Caddyfile, .env.example, tests, and the readiness report. Unzip,
          edit the domain in Caddyfile, then <strong className="text-[var(--text)]">docker compose up -d --build</strong>.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={btnVolt}
            disabled={zipBusy}
            aria-label="Download complete deployment ZIP with source code"
            onClick={() => void downloadZip()}
          >
            <Download size={16} /> {zipBusy ? "Preparing ZIP…" : "Download gym-automation-system.zip"}
          </button>
          {zipInfo && <p className="font-semibold">{zipInfo}</p>}
        </div>

        <h3 className="font-display mt-6 flex items-center gap-2 text-2xl font-bold uppercase">
          <ClipboardCheck size={20} className="text-[var(--accent)]" /> Deployment readiness
        </h3>
        <ul className="mt-3 grid gap-2">
          {[
            "Clean install (bun install + frozen lockfile) — passed",
            "Strict typecheck (client + server + standalone + tests) — passed",
            "Production build produces server/dist/standalone.js + client/dist — passed",
            "Fresh-database startup: 5 migrations applied, /health OK — passed",
            "Authentication: PIN setup, wrong PIN rejected, sessions — passed",
            "Member registration + duplicate rejection — passed",
            "Payment logging + overpayment rejection — passed",
            "Per-gym data isolation + staff role limits — passed",
          ].map((item) => (
            <li key={item} className="flex gap-2">
              <Check size={18} className="mt-0.5 shrink-0 text-[var(--accent)]" />
              <span>{item}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-sm text-[var(--dim)]">
          Honest limits: the Docker image build itself could not run in the packaging environment (no Docker
          daemon) — every Dockerfile step was simulated natively instead, so the first{" "}
          <strong className="text-[var(--text)]">docker compose up --build</strong> on your VPS is the first true
          Docker run. WhatsApp sending is one-tap wa.me, not the Business API yet. Full detail:{" "}
          <strong className="text-[var(--text)]">READINESS-REPORT.md</strong> below and inside the ZIP.
        </p>
      </div>

      {/* Deployment files */}
      <div className="mt-6 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <h2 className="font-display flex items-center gap-2 text-3xl font-bold uppercase">
          <FileText size={24} /> Deployment files
        </h2>
        <div className="mt-3 flex flex-wrap gap-2">
          {DEPLOY_FILES.map((f, i) => (
            <button
              key={f.name}
              type="button"
              aria-label={`View ${f.name}`}
              aria-pressed={i === fileIdx}
              onClick={() => setFileIdx(i)}
              className={`rounded-full px-3 py-1.5 text-sm font-bold ${
                i === fileIdx
                  ? "bg-[var(--volt)] text-[var(--on-volt)]"
                  : "border border-[var(--border)] bg-[var(--surface2)] text-[var(--dim)]"
              }`}
            >
              {f.name}
            </button>
          ))}
        </div>
        <p className="mt-3 font-semibold">{file.description}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className={btnVolt} aria-label={`Download ${file.name}`} onClick={() => downloadText(file.name.split("/").pop() ?? file.name, file.content)}>
            <Download size={16} /> Download {file.name}
          </button>
          <button type="button" className={btnGhost} aria-label={`Copy ${file.name}`} onClick={() => copy(file.content, file.name)}>
            <Copy size={16} /> Copy contents
          </button>
          <button
            type="button"
            className={btnGhost}
            aria-label="Download all deployment files"
            onClick={() => {
              DEPLOY_FILES.forEach((f, i) =>
                setTimeout(() => downloadText(f.name.split("/").pop() ?? f.name, f.content), i * 250),
              );
              setNotice("Downloading all deployment files…");
            }}
          >
            <Download size={16} /> Download all
          </button>
        </div>
        <pre className="mt-4 max-h-[28rem] overflow-auto whitespace-pre-wrap break-words rounded-2xl bg-[var(--surface2)] p-4 text-[13px] leading-relaxed">
          {file.content}
        </pre>
      </div>

      {!owner && (
        <div className="mt-6 rounded-3xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-6 text-center">
          <Lock className="mx-auto text-[var(--accent)]" size={30} />
          <h2 className="font-display mt-2 text-3xl font-bold uppercase">Owner tools are locked</h2>
          <p className="mx-auto mt-1 max-w-md text-[var(--dim)]">
            Backup, restore, CSV export, creating another gym and the audit log need the owner PIN. The deployment
            files above contain no secrets and stay readable.
          </p>
          <button type="button" className={`${btnVolt} mt-4`} onClick={() => goTab("dashboard")}>
            <KeyRound size={16} /> Unlock owner dashboard
          </button>
        </div>
      )}

      {owner && !isOwner && (
        <p className="mt-6 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-semibold">
          You are signed in with the staff PIN. Backup/restore, gym creation and the audit log are owner-only — ask
          the owner to sign in for those.
        </p>
      )}

      {owner && isOwner && (
        <OwnerTools pinToken={pinToken} owner={owner} invalidate={invalidate} setNotice={setNotice} />
      )}
    </section>
  );
}

function OwnerTools({
  pinToken,
  owner,
  invalidate,
  setNotice,
}: {
  pinToken: string;
  owner: State;
  invalidate: () => void;
  setNotice: (s: string) => void;
}) {
  const [restoreText, setRestoreText] = useState("");
  const [restoreName, setRestoreName] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [gymName, setGymName] = useState("");
  const [gymCode, setGymCode] = useState("");
  const [ownerPin, setOwnerPin] = useState("");
  const [staffPin, setStaffPin] = useState("");

  const audit = useQuery({
    queryKey: ["audit", pinToken],
    queryFn: () => api.getAuditLog({ pinToken }),
    enabled: pinToken.length > 0,
  });

  const backup = useMutation({
    mutationFn: () => api.exportBackup({ pinToken }),
    onSuccess: (res) => {
      downloadText(res.filename, res.backupJson, "application/json;charset=utf-8");
      setNotice(`Backup downloaded (${res.memberCount} members). Store it in two safe places.`);
      void audit.refetch();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Backup failed."),
  });
  const restore = useMutation({
    mutationFn: () => api.importBackup({ pinToken, backupJson: restoreText, confirm: "RESTORE" }),
    onSuccess: (res) => {
      setNotice(`Restored ${res.members} members, ${res.payments} payments, ${res.reminders} reminders.`);
      setRestoreText("");
      setRestoreName("");
      setConfirm("");
      setError("");
      invalidate();
      void audit.refetch();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Restore failed. Nothing was changed."),
  });
  const createGym = useMutation({
    mutationFn: () =>
      api.createGym({ pinToken, gymName: gymName.trim(), code: gymCode.trim().toLowerCase(), ownerPin, staffPin }),
    onSuccess: (res) => {
      setNotice(`Gym "${res.gymName}" created with code ${res.code}. Sign in with that code + its owner PIN.`);
      setGymName("");
      setGymCode("");
      setOwnerPin("");
      setStaffPin("");
      setError("");
      invalidate();
      void audit.refetch();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Could not create the gym."),
  });

  const exportMembersCsv = () => {
    const rows = [
      ["Name", "Phone", "Plan", "Plan months", "Joined", "Cycle start", "Expiry", "Fee (Rs)", "Paid (Rs)", "Pending (Rs)", "Notes", "Demo"],
      ...owner.members.map((m) => [
        m.name, m.phone, m.planName, m.planMonths, m.joinedDate, m.cycleStart, m.expiryDate,
        m.feeAmount, m.amountPaid, Math.max(0, m.feeAmount - m.amountPaid), m.notes, m.isDemo ? "yes" : "no",
      ]),
    ];
    downloadText(`members-${owner.gymCode}.csv`, rows.map((r) => r.map(csvCell).join(",")).join("\n"), "text/csv;charset=utf-8");
    setNotice("Members CSV downloaded.");
  };
  const exportPaymentsCsv = () => {
    const byId = new Map(owner.members.map((m) => [m.id, m.name]));
    const rows = [
      ["Member", "Amount (Rs)", "Method", "Note", "Paid at"],
      ...owner.payments.map((p) => [byId.get(p.memberId) ?? p.memberId, p.amount, p.method, p.note, p.paidAt]),
    ];
    downloadText(`payments-${owner.gymCode}.csv`, rows.map((r) => r.map(csvCell).join(",")).join("\n"), "text/csv;charset=utf-8");
    setNotice("Payments CSV downloaded (latest 200; use JSON backup for the full history).");
  };

  return (
    <>
      <div className="mt-6 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <h2 className="font-display text-3xl font-bold uppercase">Backup, restore &amp; export</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          JSON backup covers this gym only (settings without PINs, members, payments, reminders). Take one weekly
          and before handing a gym over. Restore replaces this gym's data — other gyms are untouched.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={btnVolt} disabled={backup.isPending} onClick={() => backup.mutate()} aria-label="Download JSON backup">
            <Download size={16} /> Download backup (JSON)
          </button>
          <button type="button" className={btnGhost} onClick={exportMembersCsv} aria-label="Export members CSV">
            <Download size={16} /> Members CSV
          </button>
          <button type="button" className={btnGhost} onClick={exportPaymentsCsv} aria-label="Export payments CSV">
            <Download size={16} /> Payments CSV
          </button>
        </div>
        <div className="mt-5 grid gap-3">
          <div>
            <label htmlFor="restore-file" className={labelCls}>Restore from backup file</label>
            <input
              id="restore-file"
              aria-label="Restore from backup file"
              type="file"
              accept=".json,application/json"
              className={inputCls}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                setRestoreName(f.name);
                void f.text().then(setRestoreText).catch(() => setError("Could not read that file."));
              }}
            />
            {restoreName && <p className="mt-1 text-sm text-[var(--dim)]">Selected: {restoreName}</p>}
          </div>
          <div className="max-w-xs">
            <label htmlFor="restore-confirm" className={labelCls}>Type RESTORE to confirm</label>
            <input
              id="restore-confirm"
              aria-label="Type RESTORE to confirm"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder="RESTORE"
              className={inputCls}
            />
          </div>
          <button
            type="button"
            className="inline-flex items-center justify-center gap-2 justify-self-start rounded-xl bg-[var(--red)] px-4 py-2.5 font-bold text-white disabled:opacity-50"
            disabled={!restoreText || confirm !== "RESTORE" || restore.isPending}
            onClick={() => restore.mutate()}
            aria-label="Restore backup now"
          >
            <Upload size={16} /> Restore backup (replaces this gym's data)
          </button>
        </div>
      </div>

      <form
        className="mt-6 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (gymName.trim().length < 2) return setError("Enter the new gym's name.");
          if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(gymCode.trim().toLowerCase()))
            return setError("Gym code: lowercase letters, numbers, hyphens (e.g. iron-paradise-pune).");
          if (!/^\d{4,8}$/.test(ownerPin)) return setError("Owner PIN must be 4 to 8 digits.");
          setError("");
          createGym.mutate();
        }}
      >
        <h2 className="font-display text-3xl font-bold uppercase">Add another gym</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Each gym gets its own code, PINs and fully isolated members/payments/reminders. Members join via a sign-up
          link ending in ?gym=&lt;code&gt;. Sell the next setup without touching existing gyms.
        </p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="new-gym-name" className={labelCls}>Gym name</label>
            <input id="new-gym-name" aria-label="New gym name" {...FIELDS.createGym.gymName} value={gymName} onChange={(e) => setGymName(e.target.value)} placeholder="e.g. Iron Paradise, Baner" className={inputCls} />
          </div>
          <div>
            <label htmlFor="new-gym-code" className={labelCls}>Gym code (sign-in + QR link)</label>
            <input id="new-gym-code" aria-label="New gym code" {...FIELDS.createGym.code} value={gymCode} onChange={(e) => setGymCode(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))} placeholder="iron-paradise-baner" className={inputCls} />
          </div>
          <div>
            <label htmlFor="new-gym-owner-pin" className={labelCls}>Owner PIN (4–8 digits)</label>
            <input id="new-gym-owner-pin" aria-label="New gym owner PIN" {...FIELDS.createGym.ownerPin} inputMode="numeric" type="password" value={ownerPin} onChange={(e) => setOwnerPin(e.target.value.replace(/\D/g, ""))} className={inputCls} />
          </div>
          <div>
            <label htmlFor="new-gym-staff-pin" className={labelCls}>Staff PIN (optional)</label>
            <input id="new-gym-staff-pin" aria-label="New gym staff PIN" {...FIELDS.createGym.staffPin} inputMode="numeric" type="password" value={staffPin} onChange={(e) => setStaffPin(e.target.value.replace(/\D/g, ""))} className={inputCls} />
          </div>
        </div>
        <button type="submit" className={`${btnVolt} mt-4`} disabled={createGym.isPending}>
          Create isolated gym
        </button>
      </form>

      <div className="mt-6 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <h2 className="font-display text-3xl font-bold uppercase">Audit log</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">Latest security and money events for this gym.</p>
        {audit.isPending && <p className="mt-3 text-[var(--dim)]">Loading audit log…</p>}
        {audit.error && <p className="mt-3 font-semibold text-[var(--red)]">Could not load the audit log.</p>}
        {audit.data && audit.data.events.length === 0 && (
          <p className="mt-3 text-[var(--dim)]">No events yet — logins, payments and settings changes will appear here.</p>
        )}
        {audit.data && audit.data.events.length > 0 && (
          <ul className="mt-3 divide-y divide-[var(--border)]">
            {audit.data.events.map((ev) => (
              <li key={ev.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                <p className="font-medium">
                  <span className="font-bold">{ev.event.replaceAll("_", " ")}</span>
                  {ev.detail ? <span className="text-[var(--dim)]"> — {ev.detail}</span> : null}
                  <span className="text-[var(--dim)]"> · {ev.actorRole}</span>
                </p>
                <p className="text-sm text-[var(--dim)]">
                  {new Date(ev.createdAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>

      {error && <p className="mt-4 font-semibold text-[var(--red)]">{error}</p>}
    </>
  );
}
