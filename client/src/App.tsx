import { Component, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import QRCode from "react-qr-code";
import {
BellRing,
CalendarClock,
Check,
Copy,
IndianRupee,
LayoutDashboard,
Lock,
MessageCircle,
Pencil,
Phone,
QrCode,
Search,
Settings,
Rocket,
Sparkles,
Trash2,
TrendingUp,
UserPlus,
Users,
Wallet,
X,
} from "lucide-react";
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import { Deploy } from "./Deploy";

const FIELDS = actionFields<typeof Actions>();

type State = ApiResponse<typeof api, "getState">;
type Member = State["members"][number];
type Reminder = State["reminders"][number];
type SettingsT = State["settings"];
type Tab = "dashboard" | "members" | "join" | "reminders" | "pitch" | "deploy";

const PLANS = [
  { name: "Monthly", months: 1, fee: 1500 },
  { name: "Quarterly", months: 3, fee: 4000 },
  { name: "Half-yearly", months: 6, fee: 7500 },
  { name: "Yearly", months: 12, fee: 12000 },
];

function inr(n: number): string {
  return `₹${n.toLocaleString("en-IN")}`;
}
function fmtDate(s: string): string {
  const d = new Date(`${s}T00:00:00`);
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}
function daysLeft(today: string, expiry: string): number {
  const a = new Date(`${today}T00:00:00Z`).getTime();
  const b = new Date(`${expiry}T00:00:00Z`).getTime();
  return Math.round((b - a) / 86400000);
}
function daysText(d: number): string {
  if (d < 0) return `expired ${-d} day${-d === 1 ? "" : "s"} ago`;
  if (d === 0) return "expires today";
  if (d === 1) return "expires tomorrow";
  return `${d} days left`;
}
function pendingOf(m: Member): number {
  return Math.max(0, m.feeAmount - m.amountPaid);
}
function statusOf(m: Member, today: string): { label: string; tone: "ok" | "warn" | "bad" } {
  const d = daysLeft(today, m.expiryDate);
  if (d < 0) return { label: "Expired", tone: "bad" };
  if (d <= 7) return { label: "Expiring soon", tone: "warn" };
  return { label: "Active", tone: "ok" };
}
function upiLink(settings: SettingsT, amount: number, note: string): string {
  if (!settings.upiId) return "";
  const params = new URLSearchParams({
    pa: settings.upiId,
    pn: settings.upiName || settings.gymName,
    am: String(amount),
    cu: "INR",
    tn: note,
  });
  return `upi://pay?${params.toString()}`;
}
function waLink(phone: string, message: string): string {
  return `https://wa.me/91${phone}?text=${encodeURIComponent(message)}`;
}
function renderTemplate(template: string, m: Member, settings: SettingsT, today: string): string {
  const amount = pendingOf(m) > 0 ? pendingOf(m) : m.feeAmount;
  const link = upiLink(settings, amount, `${settings.gymName} renewal - ${m.name}`);
  const d = daysLeft(today, m.expiryDate);
  return template
    .replaceAll("{name}", m.name.split(" ")[0] ?? m.name)
    .replaceAll("{gym}", settings.gymName)
    .replaceAll("{plan}", m.planName)
    .replaceAll("{expiry}", fmtDate(m.expiryDate))
    .replaceAll("{amount}", amount.toLocaleString("en-IN"))
    .replaceAll("{days}", daysText(d))
    .replaceAll("{upi_link}", link || "[set your UPI ID in Dashboard settings]");
}
function reminderLabel(kind: string): string {
  switch (kind) {
    case "welcome":
      return "Welcome message";
    case "reminder_7d":
      return "Reminder 1 · 7 days before expiry";
    case "reminder_3d":
      return "Reminder 2 · 3 days before expiry";
    case "reminder_1d":
      return "Reminder 3 · 1 day before expiry";
    default:
      return kind;
  }
}

const inputCls =
  "w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 py-2.5 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]";
const labelCls = "block text-sm font-semibold text-[var(--text)] mb-1";
const btnVolt =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--volt)] px-4 py-2.5 font-bold text-[var(--on-volt)] disabled:opacity-50";
const btnGhost =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-semibold text-[var(--text)] disabled:opacity-50";

function Badge({ tone, children }: { tone: "ok" | "warn" | "bad" | "dim"; children: ReactNode }) {
  const colors = {
    ok: "bg-[var(--volt)] text-[var(--on-volt)]",
    warn: "bg-[var(--amber)] text-[#171a14]",
    bad: "bg-[var(--red)] text-white",
    dim: "bg-[var(--surface2)] text-[var(--dim)] border border-[var(--border)]",
  } as const;
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-bold ${colors[tone]}`}>
      {children}
    </span>
  );
}

class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (this.state.failed) {
      return (
        <div className="py-16 text-center">
          <p className="font-semibold">Something went wrong on this screen.</p>
          <button type="button" className="mt-4 rounded-xl bg-[var(--volt)] px-4 py-2.5 font-bold text-[var(--on-volt)]" onClick={() => this.setState({ failed: false })}>
            Try again
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function App() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>(() =>
    new URLSearchParams(window.location.search).get("join") === "1" ? "join" : "dashboard",
  );
  const [gymCode, setGymCode] = useState(
    () => new URLSearchParams(window.location.search).get("gym")?.trim().toLowerCase() || "main",
  );
  const [pinToken, setPinToken] = useState(() => sessionStorage.getItem("gym-owner-token") ?? "");
  const [notice, setNotice] = useState("");
  const publicState = useQuery({ queryKey: ["public", gymCode], queryFn: () => api.getPublicState({ gymCode }) });
  const ownerState = useQuery({
    queryKey: ["state", pinToken],
    queryFn: () => api.getState({ pinToken }),
    enabled: pinToken.length > 0,
    retry: false,
  });
  useEffect(() => {
    if (ownerState.error && pinToken) {
      sessionStorage.removeItem("gym-owner-token");
      setPinToken("");
    }
  }, [ownerState.error, pinToken]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 4500);
    return () => clearTimeout(t);
  }, [notice]);
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["state"] });
    void queryClient.invalidateQueries({ queryKey: ["public"] });
  };
  const unlock = (token: string) => {
    sessionStorage.setItem("gym-owner-token", token);
    setPinToken(token);
  };
  const lock = () => {
    if (pinToken) void api.logout({ pinToken }).catch(() => undefined);
    sessionStorage.removeItem("gym-owner-token");
    setPinToken("");
  };

  const pub = publicState.data;
  const owner = ownerState.data;
  const ownerTab = tab === "dashboard" || tab === "members" || tab === "reminders";

  const tabs: Array<{ id: Tab; label: string; icon: ReactNode }> = [
    { id: "dashboard", label: "Dashboard", icon: <LayoutDashboard size={20} /> },
    { id: "members", label: "Members", icon: <Users size={20} /> },
    { id: "join", label: "Join + QR", icon: <QrCode size={20} /> },
    { id: "reminders", label: "Reminders", icon: <BellRing size={20} /> },
    { id: "pitch", label: "Pitch", icon: <TrendingUp size={20} /> },
    { id: "deploy", label: "Deploy", icon: <Rocket size={20} /> },
  ];

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-3xl px-4 pb-32">
        <ErrorBoundary>
        {publicState.isPending && <p className="py-16 text-center text-[var(--dim)]">Loading gym system…</p>}
        {publicState.error && (
          <div className="py-16 text-center">
            <p className="font-semibold">Could not load the gym system.</p>
            <button type="button" className={`${btnVolt} mt-4`} onClick={() => publicState.refetch()}>
              Try again
            </button>
          </div>
        )}
        {pub && ownerTab && !owner && !pinToken && (
          <PinGate gymName={pub.settings.gymName} pinSet={pub.pinSet} gymCode={gymCode} gyms={pub.gyms} onGymCode={setGymCode} onUnlock={unlock} />
        )}
        {pub && ownerTab && !owner && pinToken && (
          <p className="py-16 text-center text-[var(--dim)]">Unlocking owner dashboard…</p>
        )}
        {pub && owner && tab === "dashboard" && (
          <Dashboard data={owner} pinToken={pinToken} invalidate={invalidate} goTab={setTab} onLock={lock} setNotice={setNotice} />
        )}
        {pub && owner && tab === "members" && (
          <Members data={owner} pinToken={pinToken} invalidate={invalidate} setNotice={setNotice} goTab={setTab} />
        )}
        {pub && tab === "join" && (
          <Join settings={pub.settings} today={pub.today} gymCode={gymCode} gyms={pub.gyms} onGymCode={setGymCode} invalidate={invalidate} setNotice={setNotice} goTab={setTab} />
        )}
        {pub && owner && tab === "reminders" && (
          <Reminders data={owner} pinToken={pinToken} invalidate={invalidate} setNotice={setNotice} />
        )}
        {pub && tab === "pitch" && (
          <Pitch memberCount={owner ? owner.members.length : null} hasDemo={owner?.hasDemo ?? false} isOwner={owner?.role === "owner"} pinToken={pinToken} invalidate={invalidate} goTab={setTab} setNotice={setNotice} />
        )}
        </ErrorBoundary>
        {pub && tab === "deploy" && (
          <Deploy pinToken={pinToken} owner={owner ?? null} invalidate={invalidate} setNotice={setNotice} goTab={setTab} />
        )}
        {notice && (
          <p role="status" className="fixed inset-x-4 bottom-24 z-40 mx-auto max-w-md rounded-xl bg-[var(--text)] px-4 py-3 text-center font-semibold text-[var(--bg)] shadow-lg">
            {notice}
          </p>
        )}
      </main>
      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--surface)] pb-safe">
        <div className="mx-auto grid max-w-3xl grid-cols-6">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-label={t.label}
              aria-current={tab === t.id ? "page" : undefined}
              onClick={() => setTab(t.id)}
              className={`flex flex-col items-center gap-0.5 py-2 text-[10px] font-bold sm:text-[11px] ${
                tab === t.id ? "text-[var(--accent)]" : "text-[var(--dim)]"
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
}

function PinGate({ gymName, pinSet, gymCode, gyms, onGymCode, onUnlock }: { gymName: string; pinSet: boolean; gymCode: string; gyms: Array<{ code: string; name: string }>; onGymCode: (c: string) => void; onUnlock: (token: string) => void }) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const verify = useMutation({
    mutationFn: (value: string) =>
      pinSet ? api.verifyPin({ gymCode, pin: value }) : api.setInitialPin({ gymCode, pin: value }),
    onSuccess: (res) => {
      if (res.ok && res.token) onUnlock(res.token);
      else setError("Wrong PIN for this gym. Check the gym code and PIN, then try again.");
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Could not check the PIN. Try again."),
  });
  return (
    <section className="mx-auto max-w-sm pt-16 text-center">
      <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-[var(--volt)] text-[var(--on-volt)]">
        <Lock size={30} />
      </div>
      <h1 className="font-display mt-5 text-4xl font-bold uppercase tracking-wide">{gymName}</h1>
      <p className="mt-1 text-[var(--dim)]">{pinSet ? "Dashboard is PIN-locked. Owner PIN = full access; staff PIN = front desk (members, payments, reminders)." : "First-time setup: create your owner PIN before sharing the sign-up link with anyone."}</p>
      <form
        className="mt-6"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (pin.length < 4) {
            setError("Enter your PIN (4–8 digits).");
            return;
          }
          verify.mutate(pin);
        }}
      >
        {gyms.length > 1 && (
          <div className="mb-4 text-left">
            <label htmlFor="gym-code" className={labelCls}>Gym</label>
            <select id="gym-code" aria-label="Gym" value={gymCode} onChange={(e) => onGymCode(e.target.value)} className={inputCls}>
              {gyms.map((g) => (
                <option key={g.code} value={g.code}>{g.name} ({g.code})</option>
              ))}
            </select>
          </div>
        )}
        <label htmlFor="pin" className={labelCls}>
          {pinSet ? "Owner or staff PIN" : "Create owner PIN (4–8 digits)"}
        </label>
        <input
          id="pin"
          aria-label="Owner or staff PIN"
          {...FIELDS.verifyPin.pin}
          inputMode="numeric"
          type="password"
          autoComplete="off"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
          className={`${inputCls} text-center text-2xl tracking-[0.5em]`}
          placeholder="••••"
        />
        {error && <p className="mt-2 font-semibold text-[var(--red)]">{error}</p>}
        <button type="submit" className={`${btnVolt} mt-4 w-full text-lg`} disabled={verify.isPending}>
          {pinSet ? "Unlock dashboard" : "Create PIN & open dashboard"}
        </button>
      </form>
      <p className="mt-4 text-sm text-[var(--dim)]">{pinSet ? "5 wrong attempts lock the dashboard for 15 minutes." : "Only you should do this step — it locks fees and member data behind your PIN."}</p>
    </section>
  );
}

/* ---------------- shared bits ---------------- */

type Shared = {
  data: State;
  pinToken: string;
  invalidate: () => void;
  setNotice: (s: string) => void;
};

function copyText(text: string, setNotice: (s: string) => void, label: string) {
  void navigator.clipboard
    ?.writeText(text)
    .then(() => setNotice(`${label} copied.`))
    .catch(() => setNotice(`Copy this: ${text}`));
}

function MemberActions({
  member,
  data,
  pinToken,
  invalidate,
  setNotice,
  compact,
}: Shared & { member: Member; compact?: boolean }) {
  const [payOpen, setPayOpen] = useState(false);
  const settings = data.settings;
  const pending = pendingOf(member);
  const amount = pending > 0 ? pending : member.feeAmount;
  const link = upiLink(settings, amount, `${settings.gymName} fee - ${member.name}`);
  const waMsg = renderTemplate(settings.reminderTemplate, member, settings, data.today);
  return (
    <div>
      <div className="flex flex-wrap gap-2">
        {member.isDemo ? (
          <span className="inline-flex items-center gap-2 rounded-xl border border-dashed border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--dim)]">
            Demo member — call/WhatsApp disabled
          </span>
        ) : (
          <>
            <a href={`tel:+91${member.phone}`} aria-label={`Call ${member.name}`} className={btnGhost}>
              <Phone size={16} /> Call
            </a>
            <a
              href={waLink(member.phone, waMsg)}
              target="_blank"
              rel="noreferrer"
              aria-label={`WhatsApp ${member.name}`}
              className={btnGhost}
            >
              <MessageCircle size={16} /> WhatsApp
            </a>
          </>
        )}
        {!compact && link && (
          <button
            type="button"
            aria-label={`Copy UPI payment link for ${member.name}`}
            className={btnGhost}
            onClick={() => copyText(link, setNotice, "UPI link")}
          >
            <Copy size={16} /> UPI link
          </button>
        )}
        <button
          type="button"
          aria-label={`Log payment from ${member.name}`}
          className={btnVolt}
          onClick={() => setPayOpen(true)}
        >
          <IndianRupee size={16} /> Log payment
        </button>
      </div>
      {payOpen && (
        <PaymentModal
          member={member}
          pinToken={pinToken}
          invalidate={invalidate}
          setNotice={setNotice}
          onClose={() => setPayOpen(false)}
        />
      )}
    </div>
  );
}

function PaymentModal({
  member,
  pinToken,
  invalidate,
  setNotice,
  onClose,
}: {
  member: Member;
  pinToken: string;
  invalidate: () => void;
  setNotice: (s: string) => void;
  onClose: () => void;
}) {
  const pending = pendingOf(member);
  const [amount, setAmount] = useState(String(pending > 0 ? pending : member.feeAmount));
  const [method, setMethod] = useState<"cash" | "upi" | "other">("cash");
  const [renew, setRenew] = useState(pending === 0);
  const [renewMonths, setRenewMonths] = useState(member.planMonths);
  const [error, setError] = useState("");
  const log = useMutation({
    mutationFn: () =>
      api.logPayment({
        pinToken,
        memberId: member.id,
        amount: Number(amount),
        method,
        note: "",
        renewMonths: renew ? renewMonths : 0,
        renewFee: renew ? Number(amount) : 0,
        renewPlanName: renew ? (PLANS.find((p) => p.months === renewMonths)?.name ?? "") : "",
      }),
    onSuccess: (res) => {
      setNotice(
        renew
          ? `${member.name} renewed till ${fmtDate(res.member.expiryDate)}.`
          : `${inr(Number(amount))} logged from ${member.name}.`,
      );
      invalidate();
      onClose();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Could not log payment."),
  });
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={`Log payment from ${member.name}`}>
      <form
        className="w-full max-w-md rounded-t-3xl bg-[var(--surface)] p-5 pb-safe sm:rounded-3xl"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (!Number(amount) || Number(amount) <= 0) {
            setError("Enter the amount received.");
            return;
          }
          if (!renew && pending === 0) {
            setError("No pending fee — tick \u201cThis renews the membership\u201d if this starts a new cycle.");
            return;
          }
          if (!renew && Number(amount) > pending) {
            setError(`That is more than the pending ${inr(pending)}. Log ${inr(pending)} or mark it as a renewal.`);
            return;
          }
          log.mutate();
        }}
      >
        <div className="flex items-start justify-between">
          <h2 className="font-display text-3xl font-bold uppercase">Log payment</h2>
          <button type="button" aria-label="Close payment form" className={btnGhost} onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <p className="text-[var(--dim)]">
          {member.name} · {member.planName} · expires {fmtDate(member.expiryDate)}
          {pending > 0 ? ` · ${inr(pending)} pending` : " · fully paid"}
        </p>
        <div className="mt-4 grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="pay-amount" className={labelCls}>Amount received (₹)</label>
            <input id="pay-amount" aria-label="Amount received in rupees" {...FIELDS.logPayment.amount} inputMode="numeric" type="number" value={amount} onChange={(e) => setAmount(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label htmlFor="pay-method" className={labelCls}>Method</label>
            <select id="pay-method" aria-label="Payment method" value={method} onChange={(e) => setMethod(e.target.value as "cash" | "upi" | "other")} className={inputCls}>
              <option value="cash">Cash</option>
              <option value="upi">UPI</option>
              <option value="other">Other</option>
            </select>
          </div>
        </div>
        <label className="mt-4 flex items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 py-3 font-semibold">
          <input type="checkbox" checked={renew} onChange={(e) => setRenew(e.target.checked)} className="h-5 w-5" aria-label="This payment renews the membership" />
          This renews the membership
        </label>
        {renew && (
          <div className="mt-3">
            <label htmlFor="renew-months" className={labelCls}>Renew for</label>
            <select id="renew-months" aria-label="Renewal duration" value={renewMonths} onChange={(e) => setRenewMonths(Number(e.target.value))} className={inputCls}>
              {PLANS.map((p) => (
                <option key={p.months} value={p.months}>{p.name} ({p.months} month{p.months > 1 ? "s" : ""})</option>
              ))}
            </select>
            <p className="mt-1 text-sm text-[var(--dim)]">Expiry extends and 3 fresh reminders are queued automatically.</p>
          </div>
        )}
        {error && <p className="mt-3 font-semibold text-[var(--red)]">{error}</p>}
        <button type="submit" className={`${btnVolt} mt-5 w-full text-lg`} disabled={log.isPending}>
          Save payment
        </button>
      </form>
    </div>
  );
}

function MemberCard({ member, data, pinToken, invalidate, setNotice }: Shared & { member: Member }) {
  const status = statusOf(member, data.today);
  const pending = pendingOf(member);
  const d = daysLeft(data.today, member.expiryDate);
  return (
    <article className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-lg font-bold leading-tight">
            {member.name} {member.isDemo && <Badge tone="dim">demo</Badge>}
          </h3>
          <p className="text-sm text-[var(--dim)]">
            +91 {member.phone} · {member.planName} · joined {fmtDate(member.joinedDate)}
          </p>
        </div>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl bg-[var(--surface2)] px-2 py-2">
          <p className="text-xs font-bold uppercase text-[var(--dim)]">Expires</p>
          <p className="font-bold">{fmtDate(member.expiryDate)}</p>
          <p className="text-xs text-[var(--dim)]">{daysText(d)}</p>
        </div>
        <div className="rounded-xl bg-[var(--surface2)] px-2 py-2">
          <p className="text-xs font-bold uppercase text-[var(--dim)]">Fee</p>
          <p className="font-bold">{inr(member.feeAmount)}</p>
          <p className="text-xs text-[var(--dim)]">paid {inr(member.amountPaid)}</p>
        </div>
        <div className="rounded-xl bg-[var(--surface2)] px-2 py-2">
          <p className="text-xs font-bold uppercase text-[var(--dim)]">Pending</p>
          <p className={`font-bold ${pending > 0 ? "text-[var(--red)]" : ""}`}>{pending > 0 ? inr(pending) : "Nil"}</p>
          <p className="text-xs text-[var(--dim)]">{pending > 0 ? "to collect" : "all clear"}</p>
        </div>
      </div>
      {member.notes && <p className="mt-2 text-sm text-[var(--dim)]">{member.notes}</p>}
      <div className="mt-3">
        <MemberActions member={member} data={data} pinToken={pinToken} invalidate={invalidate} setNotice={setNotice} />
      </div>
    </article>
  );
}

/* ---------------- Dashboard ---------------- */

function Dashboard({
  data,
  pinToken,
  invalidate,
  goTab,
  onLock,
  setNotice,
}: Shared & { goTab: (t: Tab) => void; onLock: () => void }) {
  const today = data.today;
  const members = data.members;
  const pendingMembers = members.filter((m) => pendingOf(m) > 0);
  const pendingTotal = pendingMembers.reduce((sum, m) => sum + pendingOf(m), 0);
  const expiring = members.filter((m) => {
    const d = daysLeft(today, m.expiryDate);
    return d >= 0 && d <= 7;
  });
  const expired = members.filter((m) => daysLeft(today, m.expiryDate) < 0);
  const active = members.length - expired.length;
  const dueReminders = data.reminders.filter((r) => r.status === "pending" && r.dueDate <= today);
  const collectedThisMonth = data.collectedThisMonth;
  const isOwner = data.role === "owner";
  const memberById = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);

  const loadDemo = useMutation({
    mutationFn: () => api.loadDemo({ pinToken }),
    onSuccess: (res) => {
      setNotice(res.added > 0 ? `${res.added} demo members loaded — try the pitch now.` : "Demo members are already loaded.");
      invalidate();
    },
    onError: () => setNotice("Could not load demo members."),
  });
  const clearDemo = useMutation({
    mutationFn: () => api.clearDemo({ pinToken }),
    onSuccess: (res) => {
      setNotice(`${res.removed} demo members removed.`);
      invalidate();
    },
    onError: () => setNotice("Could not remove demo members."),
  });

  return (
    <section className="pt-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-display text-lg font-semibold uppercase tracking-widest text-[var(--accent)]">Owner dashboard</p>
          <h1 className="font-display text-5xl font-bold uppercase leading-none">{data.settings.gymName}</h1>
          <p className="mt-1 text-[var(--dim)]">{fmtDate(today)} · gym code {data.gymCode} · signed in as {data.role} · fees, expiries and reminders at a glance</p>
        </div>
        <button type="button" className={btnGhost} onClick={onLock} aria-label="Lock dashboard">
          <Lock size={16} /> Lock
        </button>
      </div>

      {!isOwner && (
        <div className="mt-5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <p className="font-bold">Staff access</p>
          <p className="text-sm text-[var(--dim)]">You can view members, log payments and send reminders. Settings, deleting members, demo data and backup/restore need the owner PIN.</p>
        </div>
      )}
      {isOwner && !data.settings.upiId && (
        <div className="mt-5 rounded-2xl border border-[var(--amber)] bg-[var(--surface)] p-4">
          <p className="font-bold">Add your UPI ID to switch on 1-tap renewal payments</p>
          <p className="text-sm text-[var(--dim)]">Open Settings below and enter the UPI ID members should pay (e.g. yourgym@okhdfcbank). Reminder messages will then carry a ready-to-pay UPI link with the exact amount.</p>
        </div>
      )}

      <div className="mt-5 rounded-3xl bg-[var(--text)] p-5 text-[var(--bg)]">
        <p className="font-display text-lg font-semibold uppercase tracking-widest opacity-70">Pending fees to collect</p>
        <p className="font-display text-7xl font-bold leading-none text-[var(--volt)]">{inr(pendingTotal)}</p>
        <p className="mt-2 opacity-80">
          from {pendingMembers.length} member{pendingMembers.length === 1 ? "" : "s"} · {expiring.length} expiring in 7 days · {dueReminders.length} WhatsApp reminder{dueReminders.length === 1 ? "" : "s"} due
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className={btnVolt} onClick={() => goTab("reminders")}>
            <BellRing size={16} /> Send due reminders
          </button>
          <button type="button" className="inline-flex items-center gap-2 rounded-xl border border-current px-4 py-2.5 font-bold" onClick={() => goTab("join")}>
            <UserPlus size={16} /> Add member
          </button>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "Active members", value: String(active) },
          { label: "Expiring ≤ 7 days", value: String(expiring.length) },
          { label: "Expired", value: String(expired.length) },
          { label: "Collected this month", value: inr(collectedThisMonth) },
        ].map((s) => (
          <div key={s.label} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <p className="font-display text-4xl font-bold leading-none">{s.value}</p>
            <p className="mt-1 text-sm font-semibold text-[var(--dim)]">{s.label}</p>
          </div>
        ))}
      </div>

      <QuickLog data={data} pinToken={pinToken} invalidate={invalidate} setNotice={setNotice} />

      {members.length === 0 && (
        <div className="mt-6 rounded-3xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-6 text-center">
          <Sparkles className="mx-auto text-[var(--accent)]" size={32} />
          <h2 className="font-display mt-2 text-3xl font-bold uppercase">No members yet</h2>
          <p className="mx-auto mt-1 max-w-md text-[var(--dim)]">
            Load demo members to see pending fees, expiries and reminders in action — perfect for pitching a gym owner — or add your first real member from the Join + QR tab.
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {isOwner && (
              <button type="button" className={btnVolt} disabled={loadDemo.isPending} onClick={() => loadDemo.mutate()}>
                Load demo members
              </button>
            )}
            <button type="button" className={btnGhost} onClick={() => goTab("join")}>
              Add first member
            </button>
          </div>
        </div>
      )}

      {pendingMembers.length > 0 && (
        <div className="mt-8">
          <h2 className="font-display text-3xl font-bold uppercase">Pending fees</h2>
          <p className="text-sm text-[var(--dim)]">Call, WhatsApp with UPI link, or log the cash — one tap each.</p>
          <div className="mt-3 grid gap-3">
            {pendingMembers.map((m) => (
              <MemberCard key={m.id} member={m} data={data} pinToken={pinToken} invalidate={invalidate} setNotice={setNotice} />
            ))}
          </div>
        </div>
      )}

      {expiring.length > 0 && (
        <div className="mt-8">
          <h2 className="font-display flex items-center gap-2 text-3xl font-bold uppercase">
            <CalendarClock size={26} /> Expiring this week
          </h2>
          <div className="mt-3 grid gap-3">
            {expiring.map((m) => (
              <MemberCard key={m.id} member={m} data={data} pinToken={pinToken} invalidate={invalidate} setNotice={setNotice} />
            ))}
          </div>
        </div>
      )}

      {data.payments.length > 0 && (
        <div className="mt-8">
          <h2 className="font-display flex items-center gap-2 text-3xl font-bold uppercase">
            <Wallet size={26} /> Recent payments
          </h2>
          <ul className="mt-3 divide-y divide-[var(--border)] rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
            {data.payments.slice(0, 10).map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <div>
                  <p className="font-bold">{memberById.get(p.memberId)?.name ?? "Member"}</p>
                  <p className="text-sm text-[var(--dim)]">
                    {p.note} · {p.method.toUpperCase()} · {new Date(p.paidAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}
                  </p>
                </div>
                <p className="font-display text-2xl font-bold text-[var(--accent)]">{inr(p.amount)}</p>
              </li>
            ))}
          </ul>
        </div>
      )}

      {isOwner && <SettingsForm data={data} pinToken={pinToken} invalidate={invalidate} setNotice={setNotice} />}

      {isOwner && members.some((m) => m.isDemo) && (
        <div className="mt-6 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <p className="font-bold">Demo data is loaded</p>
          <p className="text-sm text-[var(--dim)]">Demo members are marked “demo”. Remove them before handing the system to a real gym.</p>
          <button type="button" className={`${btnGhost} mt-3`} disabled={clearDemo.isPending} onClick={() => clearDemo.mutate()}>
            <Trash2 size={16} /> Remove demo members
          </button>
        </div>
      )}
    </section>
  );
}

function QuickLog({ data, pinToken, invalidate, setNotice }: Shared) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const parsed = useMemo(() => {
    const match = text.trim().match(/^(?:paid\s+)?(.+?)(?:\s+(\d[\d,]*))?$/i);
    if (!match || !text.trim()) return null;
    const namePart = (match[1] ?? "").trim().toLowerCase();
    const exact = data.members.filter((m) => m.name.toLowerCase() === namePart);
    const starts = data.members.filter((m) => m.name.toLowerCase().startsWith(namePart));
    const includes = data.members.filter((m) => m.name.toLowerCase().includes(namePart));
    const matches = exact.length ? exact : starts.length ? starts : includes;
    if (matches.length !== 1) return { member: null, amount: 0, ambiguous: matches.map((m) => m.name) };
    const member = matches[0]!;
    const typed = match[2] ? Number(match[2].replaceAll(",", "")) : 0;
    const amount = typed > 0 ? typed : pendingOf(member) > 0 ? pendingOf(member) : member.feeAmount;
    return { member, amount };
  }, [text, data.members]);

  const log = useMutation({
    mutationFn: () => {
      if (!parsed?.member) throw new Error("No matching member.");
      return api.logPayment({
        pinToken,
        memberId: parsed.member.id,
        amount: parsed.amount,
        method: "cash",
        note: "Cash payment (quick log)",
        renewMonths: 0,
        renewFee: 0,
      });
    },
    onSuccess: () => {
      if (parsed?.member) setNotice(`${inr(parsed.amount)} cash logged from ${parsed.member.name}.`);
      setText("");
      setError("");
      invalidate();
    },
    onError: () => setError("Could not log that payment."),
  });

  return (
    <div className="mt-6 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
      <h2 className="font-display text-3xl font-bold uppercase">Quick cash log</h2>
      <p className="text-sm text-[var(--dim)]">Member paid at the desk? Type it like you would say it — no forms, no registers.</p>
      <form
        className="mt-3 flex flex-col gap-2 sm:flex-row"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (!parsed?.member) {
            setError(
              parsed && parsed.ambiguous.length > 1
                ? `That matches ${parsed.ambiguous.join(", ")}. Type the full name so the payment goes to the right member.`
                : "No member matches that name. Check the spelling or add the member first.",
            );
            return;
          }
          log.mutate();
        }}
      >
        <input
          aria-label="Quick payment, for example paid Rahul 1500"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="paid Rahul 1500"
          className={`${inputCls} flex-1 text-lg`}
        />
        <button type="submit" className={btnVolt} disabled={log.isPending || !text.trim()}>
          Log cash payment
        </button>
      </form>
      {parsed?.member && (
        <p className="mt-2 font-semibold text-[var(--accent)]">
          → {inr(parsed.amount)} cash from {parsed.member.name}
          {pendingOf(parsed.member) > 0 ? ` (${inr(pendingOf(parsed.member))} pending)` : ""}
        </p>
      )}
      {error && <p className="mt-2 font-semibold text-[var(--red)]">{error}</p>}
    </div>
  );
}

function SettingsForm({ data, pinToken, invalidate, setNotice }: Shared) {
  const s = data.settings;
  const [open, setOpen] = useState(false);
  const [gymName, setGymName] = useState(s.gymName);
  const [ownerPhone, setOwnerPhone] = useState(s.ownerPhone);
  const [upiId, setUpiId] = useState(s.upiId);
  const [upiName, setUpiName] = useState(s.upiName);
  const [signupUrl, setSignupUrl] = useState(s.signupUrl);
  const [welcomeTemplate, setWelcomeTemplate] = useState(s.welcomeTemplate);
  const [reminderTemplate, setReminderTemplate] = useState(s.reminderTemplate);
  const [newPin, setNewPin] = useState("");
  const [newStaffPin, setNewStaffPin] = useState("");
  const [clearStaffPin, setClearStaffPin] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (open) return;
    setGymName(s.gymName);
    setOwnerPhone(s.ownerPhone);
    setUpiId(s.upiId);
    setUpiName(s.upiName);
    setSignupUrl(s.signupUrl);
    setWelcomeTemplate(s.welcomeTemplate);
    setReminderTemplate(s.reminderTemplate);
  }, [open, s.gymName, s.ownerPhone, s.upiId, s.upiName, s.signupUrl, s.welcomeTemplate, s.reminderTemplate]);
  const save = useMutation({
    mutationFn: () =>
      api.updateSettings({ pinToken, gymName, ownerPhone, upiId, upiName, signupUrl, welcomeTemplate, reminderTemplate, newPin, newStaffPin, clearStaffPin }),
    onSuccess: () => {
      setNotice("Settings saved.");
      setNewPin("");
      setNewStaffPin("");
      setClearStaffPin(false);
      setError("");
      invalidate();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Could not save settings."),
  });
  return (
    <div className="mt-8 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
      <button type="button" className="flex w-full items-center justify-between text-left" aria-label="Toggle gym settings" onClick={() => setOpen(!open)}>
        <span className="font-display flex items-center gap-2 text-3xl font-bold uppercase">
          <Settings size={24} /> Gym settings
        </span>
        <span className="font-bold text-[var(--accent)]">{open ? "Close" : "Open"}</span>
      </button>
      {open && (
        <form
          className="mt-4 grid gap-4"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="set-gym" className={labelCls}>Gym name</label>
              <input id="set-gym" aria-label="Gym name" {...FIELDS.updateSettings.gymName} value={gymName} onChange={(e) => setGymName(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label htmlFor="set-phone" className={labelCls}>Owner WhatsApp number</label>
              <input id="set-phone" aria-label="Owner WhatsApp number" {...FIELDS.updateSettings.ownerPhone} inputMode="tel" value={ownerPhone} onChange={(e) => setOwnerPhone(e.target.value)} placeholder="9876543210" className={inputCls} />
            </div>
            <div>
              <label htmlFor="set-upi" className={labelCls}>UPI ID (for renewal links)</label>
              <input id="set-upi" aria-label="UPI ID" {...FIELDS.updateSettings.upiId} value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="yourgym@okhdfcbank" className={inputCls} />
            </div>
            <div>
              <label htmlFor="set-upiname" className={labelCls}>Name shown in UPI app</label>
              <input id="set-upiname" aria-label="Name shown in UPI app" {...FIELDS.updateSettings.upiName} value={upiName} onChange={(e) => setUpiName(e.target.value)} placeholder={gymName} className={inputCls} />
            </div>
          </div>
          <div>
            <label htmlFor="set-signup" className={labelCls}>Public sign-up link for the QR poster (optional override)</label>
            <input id="set-signup" aria-label="Public sign-up link" {...FIELDS.updateSettings.signupUrl} value={signupUrl} onChange={(e) => setSignupUrl(e.target.value)} placeholder="Leave blank to use this site's join form" className={inputCls} />
            <p className="mt-1 text-sm text-[var(--dim)]">Leave blank and the QR works out of the box: it opens this site's join form directly (or a WhatsApp chat with the owner number above, if one is set). Paste a custom https link only if members should land somewhere else.</p>
          </div>
          <div>
            <label htmlFor="set-welcome" className={labelCls}>WhatsApp welcome template</label>
            <textarea id="set-welcome" aria-label="WhatsApp welcome template" {...FIELDS.updateSettings.welcomeTemplate} rows={3} value={welcomeTemplate} onChange={(e) => setWelcomeTemplate(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label htmlFor="set-reminder" className={labelCls}>WhatsApp renewal reminder template</label>
            <textarea id="set-reminder" aria-label="WhatsApp renewal reminder template" {...FIELDS.updateSettings.reminderTemplate} rows={4} value={reminderTemplate} onChange={(e) => setReminderTemplate(e.target.value)} className={inputCls} />
            <p className="mt-1 text-sm text-[var(--dim)]">Placeholders: {"{name} {gym} {plan} {expiry} {amount} {days} {upi_link}"} — filled automatically per member.</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="set-pin" className={labelCls}>New owner PIN (leave blank to keep)</label>
              <input id="set-pin" aria-label="New owner PIN" {...FIELDS.updateSettings.newPin} inputMode="numeric" type="password" value={newPin} onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ""))} placeholder="4–8 digits" className={inputCls} />
              <p className="mt-1 text-sm text-[var(--dim)]">Changing it signs out every other owner session.</p>
            </div>
            <div>
              <label htmlFor="set-staff-pin" className={labelCls}>Staff PIN for front desk {data.staffPinSet ? "(set — enter to change)" : "(not set)"}</label>
              <input id="set-staff-pin" aria-label="Staff PIN" {...FIELDS.updateSettings.newStaffPin} inputMode="numeric" type="password" value={newStaffPin} onChange={(e) => setNewStaffPin(e.target.value.replace(/\D/g, ""))} placeholder="4–8 digits, different from owner" className={inputCls} />
              <p className="mt-1 text-sm text-[var(--dim)]">Staff can view members, log payments and send reminders — not settings, deletes or backups.</p>
              {data.staffPinSet && (
                <label className="mt-2 flex items-center gap-2 font-semibold">
                  <input type="checkbox" checked={clearStaffPin} onChange={(e) => setClearStaffPin(e.target.checked)} className="h-5 w-5" aria-label="Remove staff PIN" />
                  Remove staff PIN (signs staff out)
                </label>
              )}
            </div>
          </div>
          {error && <p className="font-semibold text-[var(--red)]">{error}</p>}
          <button type="submit" className={`${btnVolt} justify-self-start`} disabled={save.isPending}>
            <Check size={16} /> Save settings
          </button>
        </form>
      )}
    </div>
  );
}

/* ---------------- Members / CRM ---------------- */

function Members({ data, pinToken, invalidate, setNotice, goTab }: Shared & { goTab: (t: Tab) => void }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "pending" | "expiring" | "expired" | "paid">("all");
  const [editing, setEditing] = useState<Member | null>(null);
  const today = data.today;
  const filtered = data.members.filter((m) => {
    const q = query.trim().toLowerCase();
    if (q && !m.name.toLowerCase().includes(q) && !m.phone.includes(q)) return false;
    const d = daysLeft(today, m.expiryDate);
    switch (filter) {
      case "pending":
        return pendingOf(m) > 0;
      case "expiring":
        return d >= 0 && d <= 7;
      case "expired":
        return d < 0;
      case "paid":
        return pendingOf(m) === 0 && d >= 0;
      default:
        return true;
    }
  });
  const chips: Array<{ id: typeof filter; label: string }> = [
    { id: "all", label: `All (${data.members.length})` },
    { id: "pending", label: "Pending fees" },
    { id: "expiring", label: "Expiring soon" },
    { id: "expired", label: "Expired" },
    { id: "paid", label: "Paid & active" },
  ];
  return (
    <section className="pt-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-5xl font-bold uppercase leading-none">Members</h1>
          <p className="mt-1 text-[var(--dim)]">Your CRM — every member, expiry date and payment status, no register book.</p>
        </div>
        <button type="button" className={btnVolt} onClick={() => goTab("join")}>
          <UserPlus size={16} /> Add member
        </button>
      </div>
      <div className="relative mt-5">
        <Search size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--dim)]" />
        <input
          aria-label="Search members by name or phone"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search name or phone…"
          className={`${inputCls} pl-10`}
        />
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {chips.map((c) => (
          <button
            key={c.id}
            type="button"
            aria-label={`Filter: ${c.label}`}
            aria-pressed={filter === c.id}
            onClick={() => setFilter(c.id)}
            className={`rounded-full px-3 py-1.5 text-sm font-bold ${
              filter === c.id ? "bg-[var(--volt)] text-[var(--on-volt)]" : "border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>
      <div className="mt-4 grid gap-3">
        {filtered.map((m) => (
          <div key={m.id}>
            <MemberCard member={m} data={data} pinToken={pinToken} invalidate={invalidate} setNotice={setNotice} />
            {data.role === "owner" && (
              <button type="button" className="mt-1 inline-flex items-center gap-1 px-2 py-1 text-sm font-bold text-[var(--accent)]" aria-label={`Edit ${m.name}`} onClick={() => setEditing(m)}>
                <Pencil size={14} /> Edit member details
              </button>
            )}
          </div>
        ))}
        {filtered.length === 0 && (
          <p className="rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-6 text-center text-[var(--dim)]">
            {data.members.length === 0
              ? "No members yet. Add one from Join + QR, or load demo members from the Dashboard."
              : "No members match this search/filter."}
          </p>
        )}
      </div>
      {editing && (
        <EditMemberModal member={editing} pinToken={pinToken} invalidate={invalidate} setNotice={setNotice} onClose={() => setEditing(null)} />
      )}
    </section>
  );
}

function EditMemberModal({
  member,
  pinToken,
  invalidate,
  setNotice,
  onClose,
}: {
  member: Member;
  pinToken: string;
  invalidate: () => void;
  setNotice: (s: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(member.name);
  const [phone, setPhone] = useState(member.phone);
  const [planName, setPlanName] = useState(member.planName);
  const [planMonths, setPlanMonths] = useState(String(member.planMonths));
  const [expiryDate, setExpiryDate] = useState(member.expiryDate);
  const [feeAmount, setFeeAmount] = useState(String(member.feeAmount));
  const [amountPaid, setAmountPaid] = useState(String(member.amountPaid));
  const [notes, setNotes] = useState(member.notes);
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      api.updateMember({
        pinToken,
        id: member.id,
        name,
        phone,
        planName,
        planMonths: Number(planMonths),
        expiryDate,
        feeAmount: Number(feeAmount),
        amountPaid: Number(amountPaid),
        notes,
      }),
    onSuccess: () => {
      setNotice(`${name} updated.`);
      invalidate();
      onClose();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Could not save."),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteMember({ pinToken, id: member.id }),
    onSuccess: () => {
      setNotice(`${member.name} deleted.`);
      invalidate();
      onClose();
    },
    onError: () => setError("Could not delete this member."),
  });
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={`Edit ${member.name}`}>
      <form
        className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-[var(--surface)] p-5 pb-safe sm:rounded-3xl"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="flex items-start justify-between">
          <h2 className="font-display text-3xl font-bold uppercase">Edit member</h2>
          <button type="button" aria-label="Close edit form" className={btnGhost} onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="mt-4 grid gap-3">
          <div>
            <label htmlFor="edit-name" className={labelCls}>Name</label>
            <input id="edit-name" aria-label="Member name" {...FIELDS.updateMember.name} value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label htmlFor="edit-phone" className={labelCls}>WhatsApp number</label>
            <input id="edit-phone" aria-label="WhatsApp number" {...FIELDS.updateMember.phone} inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className={inputCls} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="edit-plan" className={labelCls}>Plan</label>
              <input id="edit-plan" aria-label="Plan name" {...FIELDS.updateMember.planName} value={planName} onChange={(e) => setPlanName(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label htmlFor="edit-months" className={labelCls}>Plan months</label>
              <input id="edit-months" aria-label="Plan months" {...FIELDS.updateMember.planMonths} type="number" value={planMonths} onChange={(e) => setPlanMonths(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label htmlFor="edit-expiry" className={labelCls}>Expiry date</label>
              <input id="edit-expiry" aria-label="Expiry date" {...FIELDS.updateMember.expiryDate} type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label htmlFor="edit-fee" className={labelCls}>Fee (₹)</label>
              <input id="edit-fee" aria-label="Fee in rupees" {...FIELDS.updateMember.feeAmount} type="number" value={feeAmount} onChange={(e) => setFeeAmount(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label htmlFor="edit-paid" className={labelCls}>Paid so far (₹)</label>
              <input id="edit-paid" aria-label="Paid so far in rupees" {...FIELDS.updateMember.amountPaid} type="number" value={amountPaid} onChange={(e) => setAmountPaid(e.target.value)} className={inputCls} />
            </div>
          </div>
          <div>
            <label htmlFor="edit-notes" className={labelCls}>Notes</label>
            <input id="edit-notes" aria-label="Notes" {...FIELDS.updateMember.notes} value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} />
          </div>
        </div>
        {error && <p className="mt-3 font-semibold text-[var(--red)]">{error}</p>}
        <button type="submit" className={`${btnVolt} mt-5 w-full`} disabled={save.isPending}>
          Save changes
        </button>
        {!confirmDelete ? (
          <button type="button" className="mt-3 w-full py-2 font-bold text-[var(--red)]" aria-label={`Delete ${member.name}`} onClick={() => setConfirmDelete(true)}>
            Delete member
          </button>
        ) : (
          <button type="button" className="mt-3 w-full rounded-xl bg-[var(--red)] py-2.5 font-bold text-white" aria-label={`Confirm delete ${member.name}`} disabled={remove.isPending} onClick={() => remove.mutate()}>
            Tap again to permanently delete {member.name}
          </button>
        )}
      </form>
    </div>
  );
}

/* ---------------- Join form + QR poster ---------------- */

function Join({ settings, today, gymCode, gyms, onGymCode, invalidate, setNotice, goTab }: { settings: SettingsT; today: string; gymCode: string; gyms: Array<{ code: string; name: string }>; onGymCode: (c: string) => void; invalidate: () => void; setNotice: (s: string) => void; goTab: (t: Tab) => void }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [planIdx, setPlanIdx] = useState(0);
  const [months, setMonths] = useState(1);
  const [fee, setFee] = useState("1500");
  const [startDate, setStartDate] = useState(today);
  const [paid, setPaid] = useState("1500");
  const [method, setMethod] = useState<"cash" | "upi" | "other">("upi");
  const [error, setError] = useState("");
  const [joined, setJoined] = useState<Member | null>(null);
  const [renewed, setRenewed] = useState(false);
  const [website, setWebsite] = useState("");

  const plan = PLANS[planIdx] ?? PLANS[0]!;
  const add = useMutation({
    mutationFn: () =>
      api.addMember({
        gymCode,
        website,
        name: name.trim(),
        phone: phone.trim(),
        planName: plan.name,
        planMonths: months,
        startDate,
        feeAmount: Number(fee),
        amountPaid: Number(paid),
        method,
        notes: "",
      }),
    onSuccess: (res) => {
      setJoined(res.member);
      setRenewed(res.renewed);
      setError("");
      invalidate();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Could not add the member."),
  });

  // Default sign-up link: this site's own join form, so the QR poster works
  // out of the box on Render/VPS with no settings. A custom sign-up link in
  // Dashboard settings overrides it; an owner WhatsApp number (with no
  // custom link) makes the QR open a WhatsApp chat instead.
  const defaultSignupUrl = `${window.location.origin}/?gym=${encodeURIComponent(gymCode)}&join=1`;
  const qrValue = settings.signupUrl
    ? settings.signupUrl
    : settings.ownerPhone
      ? waLink(settings.ownerPhone, `Hi! I want to join ${settings.gymName}. Please share the membership details.`)
      : defaultSignupUrl;
  const effectiveSignupLink = settings.signupUrl || (settings.ownerPhone ? "" : defaultSignupUrl);

  return (
    <section className="pt-6">
      <h1 className="font-display text-5xl font-bold uppercase leading-none">Join {settings.gymName}</h1>
      <p className="mt-1 text-[var(--dim)]">5 quick fields. The member is saved to the CRM instantly, a WhatsApp welcome is queued, and 3 renewal reminders are scheduled before expiry.</p>

      {joined ? (
        <div className="mt-6 rounded-3xl border border-[var(--accent)] bg-[var(--surface)] p-6 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[var(--volt)] text-[var(--on-volt)]">
            <Check size={28} />
          </div>
          <h2 className="font-display mt-3 text-4xl font-bold uppercase">{renewed ? "Welcome back" : "Welcome"}, {joined.name.split(" ")[0]}!</h2>
          <p className="mx-auto mt-1 max-w-md text-[var(--dim)]">
            {joined.planName} membership active till <strong className="text-[var(--text)]">{fmtDate(joined.expiryDate)}</strong>.
            {pendingOf(joined) > 0 ? ` ${inr(pendingOf(joined))} is still pending.` : " Fee fully paid."} Reminders are queued for 7, 3 and 1 day before expiry.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <a
              href={waLink(joined.phone, renderTemplate(settings.welcomeTemplate, joined, settings, today))}
              target="_blank"
              rel="noreferrer"
              className={btnVolt}
              aria-label={`Send WhatsApp welcome to ${joined.name}`}
            >
              <MessageCircle size={16} /> Send WhatsApp welcome
            </a>
            {pendingOf(joined) > 0 && upiLink(settings, pendingOf(joined), `${settings.gymName} fee - ${joined.name}`) && (
              <a href={upiLink(settings, pendingOf(joined), `${settings.gymName} fee - ${joined.name}`)} className={btnGhost} aria-label="Pay pending fee via UPI">
                <IndianRupee size={16} /> Pay {inr(pendingOf(joined))} via UPI
              </a>
            )}
            <button
              type="button"
              className={btnGhost}
              onClick={() => {
                setJoined(null);
                setName("");
                setPhone("");
              }}
            >
              Add another member
            </button>
            <button type="button" className={btnGhost} onClick={() => goTab("members")}>
              View in CRM
            </button>
          </div>
        </div>
      ) : (
        <form
          className="mt-6 grid gap-4 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (name.trim().length < 2) return setError("Enter the member's name.");
            if (phone.replace(/\D/g, "").length < 10) return setError("Enter a valid 10-digit WhatsApp number.");
            if (!startDate) return setError("Pick a start date.");
            if (Number(fee) < 0 || Number(paid) < 0) return setError("Fee and paid amount cannot be negative.");
            if (Number(paid) > Number(fee)) return setError("Paid now cannot be more than the fee.");
            setError("");
            add.mutate();
          }}
        >
          {gyms.length > 1 && (
            <div>
              <label htmlFor="join-gym" className={labelCls}>Gym</label>
              <select id="join-gym" aria-label="Gym" value={gymCode} onChange={(e) => onGymCode(e.target.value)} className={inputCls}>
                {gyms.map((g) => (
                  <option key={g.code} value={g.code}>{g.name} ({g.code})</option>
                ))}
              </select>
            </div>
          )}
          <input
            {...FIELDS.addMember.website}
            aria-hidden="true"
            tabIndex={-1}
            autoComplete="off"
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
            className="hidden"
            name="website"
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="join-name" className={labelCls}>1 · Full name</label>
              <input id="join-name" aria-label="Full name" {...FIELDS.addMember.name} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Rahul Sharma" className={inputCls} />
            </div>
            <div>
              <label htmlFor="join-phone" className={labelCls}>2 · WhatsApp number</label>
              <input id="join-phone" aria-label="WhatsApp number" {...FIELDS.addMember.phone} inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98765 43210" className={inputCls} />
            </div>
          </div>
          <div>
            <span className={labelCls}>3 · Plan</span>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {PLANS.map((p, i) => (
                <button
                  key={p.name}
                  type="button"
                  aria-label={`Plan ${p.name}, ${inr(p.fee)}`}
                  aria-pressed={planIdx === i}
                  onClick={() => {
                    setPlanIdx(i);
                    setMonths(p.months);
                    setFee(String(p.fee));
                    setPaid(String(p.fee));
                  }}
                  className={`rounded-2xl border px-3 py-3 text-left ${
                    planIdx === i ? "border-[var(--accent)] bg-[var(--volt)] text-[var(--on-volt)]" : "border-[var(--border)] bg-[var(--surface2)]"
                  }`}
                >
                  <span className="font-display block text-2xl font-bold uppercase leading-none">{p.name}</span>
                  <span className="text-sm font-semibold opacity-80">{p.months} mo · {inr(p.fee)}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="join-start" className={labelCls}>4 · Start date</label>
              <input id="join-start" aria-label="Start date" {...FIELDS.addMember.startDate} type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label htmlFor="join-fee" className={labelCls}>5 · Fee (₹)</label>
              <input id="join-fee" aria-label="Fee in rupees" {...FIELDS.addMember.feeAmount} type="number" value={fee} onChange={(e) => setFee(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label htmlFor="join-paid" className={labelCls}>Paid now (₹)</label>
              <input id="join-paid" aria-label="Paid now in rupees" {...FIELDS.addMember.amountPaid} type="number" value={paid} onChange={(e) => setPaid(e.target.value)} className={inputCls} />
            </div>
          </div>
          <div className="max-w-xs">
            <label htmlFor="join-method" className={labelCls}>Paid via</label>
            <select id="join-method" aria-label="Paid via" value={method} onChange={(e) => setMethod(e.target.value as "cash" | "upi" | "other")} className={inputCls}>
              <option value="upi">UPI</option>
              <option value="cash">Cash</option>
              <option value="other">Other</option>
            </select>
          </div>
          {Number(fee) > Number(paid) && (
            <p className="rounded-xl bg-[var(--surface2)] px-3 py-2 font-semibold">
              {inr(Number(fee) - Number(paid))} will show as pending fees on the owner dashboard.
            </p>
          )}
          {error && <p className="font-semibold text-[var(--red)]">{error}</p>}
          <button type="submit" className={`${btnVolt} text-lg`} disabled={add.isPending}>
            <UserPlus size={18} /> Join now — save to CRM
          </button>
        </form>
      )}

      <div className="mt-8 grid gap-4 sm:grid-cols-[auto_1fr] sm:items-center">
        <div className="mx-auto rounded-3xl bg-white p-5 text-center text-[#14161a] shadow-sm">
          <p className="font-display text-3xl font-bold uppercase leading-none">{settings.gymName}</p>
          <p className="mb-3 text-sm font-semibold">Scan to join in 30 seconds</p>
          <div className="mx-auto w-fit rounded-xl border-4 border-[#14161a] p-2">
            <QRCode value={qrValue} size={180} aria-label="QR code for gym sign-up" />
          </div>
          <p className="mt-3 text-sm font-bold">No forms · No waiting · WhatsApp welcome</p>
        </div>
        <div>
          <h2 className="font-display text-3xl font-bold uppercase">Front-desk QR poster</h2>
          <p className="mt-1 text-[var(--dim)]">
            {settings.signupUrl
              ? "This QR opens your custom public sign-up link. Print this screen or screenshot the poster and stick it at the desk and on the mirror."
              : settings.ownerPhone
                ? "This QR currently opens a WhatsApp chat with the owner number. Remove the owner number or add a custom sign-up link in Dashboard settings if you would rather it open the join form directly."
                : "This QR is active out of the box — it opens this site's join form directly, no setup needed. Print this screen or screenshot the poster and stick it at the desk and on the mirror. You can point it elsewhere anytime via Dashboard settings."}
          </p>
          <ol className="mt-3 list-decimal space-y-1 pl-5 font-medium">
            <li>New member scans the QR at the desk.</li>
            <li>They fill 5 fields — name, WhatsApp, plan, start date, fee.</li>
            <li>They get a WhatsApp welcome; you see them in the CRM instantly.</li>
            <li>Before expiry, 3 reminders go out with a 1-tap UPI renewal link.</li>
          </ol>
          {effectiveSignupLink && (
            <>
              <p className="mt-3 break-all text-sm font-semibold text-[var(--dim)]">{effectiveSignupLink}</p>
              <button type="button" className={`${btnGhost} mt-2`} onClick={() => copyText(effectiveSignupLink, setNotice, "Sign-up link")}>
                <Copy size={16} /> Copy sign-up link
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

/* ---------------- Reminders queue ---------------- */

function Reminders({ data, pinToken, invalidate, setNotice }: Shared) {
  const memberById = useMemo(() => new Map(data.members.map((m) => [m.id, m])), [data.members]);
  const pending = data.reminders.filter((r) => r.status === "pending" && memberById.has(r.memberId));
  const due = pending.filter((r) => r.dueDate <= data.today);
  const upcoming = pending.filter((r) => r.dueDate > data.today);
  const history = data.reminders.filter((r) => r.status !== "pending" && memberById.has(r.memberId)).slice(-15).reverse();

  return (
    <section className="pt-6">
      <h1 className="font-display text-5xl font-bold uppercase leading-none">Reminder queue</h1>
      <p className="mt-1 max-w-2xl text-[var(--dim)]">
        Every member automatically gets a welcome plus 3 renewal reminders (7, 3 and 1 day before expiry), each with a 1-tap UPI renewal link.
        Sending is one tap via WhatsApp (<span className="font-semibold text-[var(--text)]">wa.me</span>) — no WhatsApp Business API is connected yet, so you tap “Send on WhatsApp”, the message opens ready in WhatsApp, and the queue marks it sent. Connecting the Business API later makes this fully hands-free.
      </p>

      <h2 className="font-display mt-8 text-3xl font-bold uppercase">Due now ({due.length})</h2>
      <div className="mt-3 grid gap-3">
        {due.map((r) => (
          <ReminderCard key={r.id} reminder={r} member={memberById.get(r.memberId)!} data={data} pinToken={pinToken} invalidate={invalidate} setNotice={setNotice} />
        ))}
        {due.length === 0 && (
          <p className="rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-6 text-center text-[var(--dim)]">
            Nothing due today. New members and upcoming expiries will appear here automatically.
          </p>
        )}
      </div>

      {upcoming.length > 0 && (
        <>
          <h2 className="font-display mt-8 text-3xl font-bold uppercase">Coming up ({upcoming.length})</h2>
          <div className="mt-3 grid gap-3">
            {upcoming.slice(0, 20).map((r) => (
              <ReminderCard key={r.id} reminder={r} member={memberById.get(r.memberId)!} data={data} pinToken={pinToken} invalidate={invalidate} setNotice={setNotice} />
            ))}
          </div>
        </>
      )}

      {history.length > 0 && (
        <>
          <h2 className="font-display mt-8 text-3xl font-bold uppercase">Sent / dismissed</h2>
          <ul className="mt-3 divide-y divide-[var(--border)] rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
            {history.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <p className="font-medium">
                  {memberById.get(r.memberId)?.name} · {reminderLabel(r.kind)}
                </p>
                <Badge tone={r.status === "sent" ? "ok" : "dim"}>{r.status}</Badge>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function ReminderCard({
  reminder,
  member,
  data,
  pinToken,
  invalidate,
  setNotice,
}: Shared & { reminder: Reminder; member: Member }) {
  const [showMsg, setShowMsg] = useState(false);
  const settings = data.settings;
  const isWelcome = reminder.kind === "welcome";
  const message = renderTemplate(isWelcome ? settings.welcomeTemplate : settings.reminderTemplate, member, settings, data.today);
  const amount = pendingOf(member) > 0 ? pendingOf(member) : member.feeAmount;
  const link = upiLink(settings, amount, `${settings.gymName} renewal - ${member.name}`);
  const overdue = reminder.dueDate < data.today;
  const setStatus = useMutation({
    mutationFn: (status: "sent" | "dismissed" | "pending") => api.setReminderStatus({ pinToken, id: reminder.id, status }),
    onSuccess: (_res, status) => {
      setNotice(status === "sent" ? `Marked sent to ${member.name}.` : status === "dismissed" ? "Reminder dismissed." : "Reminder restored.");
      invalidate();
    },
    onError: () => setNotice("Could not update the reminder."),
  });
  return (
    <article className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-lg font-bold leading-tight">{member.name}</h3>
          <p className="text-sm text-[var(--dim)]">
            {reminderLabel(reminder.kind)} · due {fmtDate(reminder.dueDate)} · membership {daysText(daysLeft(data.today, member.expiryDate))}
          </p>
        </div>
        <Badge tone={overdue ? "bad" : reminder.dueDate === data.today ? "warn" : "dim"}>
          {overdue ? "Overdue" : reminder.dueDate === data.today ? "Due today" : "Scheduled"}
        </Badge>
      </div>
      <button type="button" className="mt-2 text-sm font-bold text-[var(--accent)]" aria-label={`${showMsg ? "Hide" : "Preview"} message for ${member.name}`} onClick={() => setShowMsg(!showMsg)}>
        {showMsg ? "Hide message" : "Preview WhatsApp message"}
      </button>
      {showMsg && (
        <p className="mt-2 whitespace-pre-wrap break-words rounded-xl bg-[var(--surface2)] p-3 text-sm">{message}</p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {member.isDemo ? (
          <span className="inline-flex items-center gap-2 rounded-xl border border-dashed border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--dim)]">
            Demo member — WhatsApp sending disabled, preview/copy only
          </span>
        ) : (
          <a
            href={waLink(member.phone, message)}
            target="_blank"
            rel="noreferrer"
            aria-label={`Send WhatsApp ${isWelcome ? "welcome" : "reminder"} to ${member.name}`}
            className={btnVolt}
            onClick={() => setStatus.mutate("sent")}
          >
            <MessageCircle size={16} /> Send on WhatsApp
          </a>
        )}
        <button type="button" className={btnGhost} aria-label={`Copy message for ${member.name}`} onClick={() => copyText(message, setNotice, "Message")}>
          <Copy size={16} /> Copy message
        </button>
        {!isWelcome && link && (
          <button type="button" className={btnGhost} aria-label={`Copy UPI renewal link for ${member.name}`} onClick={() => copyText(link, setNotice, "UPI link")}>
            <IndianRupee size={16} /> UPI link · {inr(amount)}
          </button>
        )}
        <button type="button" className={btnGhost} aria-label={`Dismiss reminder for ${member.name}`} disabled={setStatus.isPending} onClick={() => setStatus.mutate("dismissed")}>
          Dismiss
        </button>
      </div>
    </article>
  );
}

/* ---------------- Pitch / demo ---------------- */

function Pitch({ memberCount, hasDemo, isOwner, pinToken, invalidate, goTab, setNotice }: { memberCount: number | null; hasDemo: boolean; isOwner: boolean; pinToken: string; invalidate: () => void; goTab: (t: Tab) => void; setNotice: (s: string) => void }) {
  const [membersCount, setMembersCount] = useState(150);
  const [fee, setFee] = useState(1500);
  const [savedPct, setSavedPct] = useState(10);
  const recovered = Math.round((membersCount * (savedPct / 100) * fee) / 100) * 100;
  const paybackMonths = recovered > 0 ? Math.max(1, Math.ceil(15000 / recovered)) : null;
  const loadDemo = useMutation({
    mutationFn: () => api.loadDemo({ pinToken }),
    onSuccess: (res) => {
      setNotice(res.added > 0 ? "Demo members loaded — open the Dashboard." : "Demo members already loaded.");
      invalidate();
    },
    onError: () => setNotice("Could not load demo members."),
  });

  const included = [
    "QR poster for the front desk — members join themselves in 30 seconds",
    "Digital member CRM: plan, expiry date and payment status for everyone",
    "Instant WhatsApp welcome for every new member",
    "3 automatic renewal reminders before expiry (7, 3 and 1 day)",
    "1-tap UPI renewal link inside every reminder — exact amount pre-filled",
    "Pending-fees dashboard: who owes what, with 1-tap call & WhatsApp",
    "Quick cash logging — just type “paid Rahul 1500”",
    "Owner + staff PINs with role-based access, so fees stay private",
    "Per-gym data isolation, audit log and one-click backup/restore",
    "Setup done for you: gym name, UPI ID, plans and message templates",
  ];
  const script = [
    "“Sir, how do you track whose membership ends this week?” (Let him say: register / memory.)",
    "Show the QR poster: “Your member scans this, fills 5 fields, done.” Add yourself as a member live.",
    "Open the Dashboard with your PIN: point at pending fees total — “This is money sitting in your register right now.”",
    "Open Reminders: “7, 3 and 1 day before expiry, this WhatsApp goes with a UPI pay link. He pays from home, you don't chase.”",
    "Type “paid Rahul 1500” in Quick cash log: “Cash at the desk? Two seconds, no register.”",
    "Close: “Full setup is ₹15,000 one time. If it saves even 10 renewals a month, it pays for itself in the first month.”",
  ];

  return (
    <section className="pt-6">
      <p className="font-display text-lg font-semibold uppercase tracking-widest text-[var(--accent)]">Sell this to local gyms</p>
      <h1 className="font-display text-6xl font-bold uppercase leading-[0.95]">
        Your gym, on autopilot.
      </h1>
      <p className="mt-3 max-w-2xl text-lg text-[var(--dim)]">
        Members join by QR, get a WhatsApp welcome, and renew through a UPI link before they expire — while the owner sees pending fees and expiries on one PIN-locked dashboard. No register book, no chasing members for fees.
      </p>

      <div className="mt-6 rounded-3xl bg-[var(--text)] p-6 text-[var(--bg)]">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="font-display text-lg font-semibold uppercase tracking-widest opacity-70">Complete setup</p>
            <p className="font-display text-7xl font-bold leading-none text-[var(--volt)]">₹15,000</p>
            <p className="mt-1 opacity-80">one-time · live at your gym the same day</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btnVolt} disabled={loadDemo.isPending} onClick={() => { if (!pinToken || !isOwner) { setNotice("Unlock with the owner PIN first, then load the demo."); goTab("dashboard"); } else loadDemo.mutate(); }}>
              <Sparkles size={16} /> Load demo &amp; show owner
            </button>
            <button type="button" className="inline-flex items-center gap-2 rounded-xl border border-current px-4 py-2.5 font-bold" onClick={() => goTab("join")}>
              <QrCode size={16} /> Show QR join
            </button>
          </div>
        </div>
        <ul className="mt-5 grid gap-2 sm:grid-cols-2">
          {included.map((item) => (
            <li key={item} className="flex gap-2">
              <Check size={18} className="mt-0.5 shrink-0 text-[var(--volt)]" />
              <span>{item}</span>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-sm opacity-70">
          Optional add-on you can offer: ₹999/month support + WhatsApp Business API for fully automatic sending. Today, reminders send in one tap via WhatsApp — be upfront about that in the pitch.
        </p>
      </div>

      <div className="mt-6 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <h2 className="font-display text-3xl font-bold uppercase">“Will it pay for itself?” — do the maths live</h2>
        <div className="mt-4 grid gap-5 sm:grid-cols-3">
          <div>
            <label htmlFor="roi-members" className={labelCls}>Members in the gym: {membersCount}</label>
            <input id="roi-members" aria-label="Members in the gym" type="range" min={30} max={600} step={10} value={membersCount} onChange={(e) => setMembersCount(Number(e.target.value))} className="w-full" />
          </div>
          <div>
            <label htmlFor="roi-fee" className={labelCls}>Monthly fee: {inr(fee)}</label>
            <input id="roi-fee" aria-label="Monthly fee" type="range" min={500} max={4000} step={100} value={fee} onChange={(e) => setFee(Number(e.target.value))} className="w-full" />
          </div>
          <div>
            <label htmlFor="roi-saved" className={labelCls}>Renewals saved by reminders: {savedPct}%</label>
            <input id="roi-saved" aria-label="Renewals saved by reminders percent" type="range" min={2} max={30} step={1} value={savedPct} onChange={(e) => setSavedPct(Number(e.target.value))} className="w-full" />
          </div>
        </div>
        <p className="mt-4 text-lg">
          If reminders save just <strong>{savedPct}%</strong> of renewals, that is about{" "}
          <strong className="font-display text-4xl font-bold text-[var(--accent)]">{inr(recovered)}/month</strong>{" "}
          recovered — the ₹15,000 setup pays back in{" "}
          <strong>{paybackMonths === null ? "—" : `${paybackMonths} month${paybackMonths === 1 ? "" : "s"}`}</strong>.
        </p>
        <p className="text-sm text-[var(--dim)]">Illustrative maths for the pitch — adjust the sliders to the gym in front of you.</p>
      </div>

      <div className="mt-6 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <h2 className="font-display text-3xl font-bold uppercase">2-minute demo script</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5">
          {script.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ol>
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className={btnVolt} onClick={() => goTab("dashboard")}>
            <LayoutDashboard size={16} /> Open owner dashboard
          </button>
          <button type="button" className={btnGhost} onClick={() => goTab("reminders")}>
            <BellRing size={16} /> Show reminder queue
          </button>
        </div>
        <p className="mt-3 text-sm text-[var(--dim)]">
          {memberCount === null
            ? "Unlock the owner dashboard to see live member counts for your gym."
            : `Currently ${memberCount} member${memberCount === 1 ? "" : "s"} in this gym${hasDemo ? " (including demo members)" : ""}.`}
        </p>
      </div>
    </section>
  );
}
