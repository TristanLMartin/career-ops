"use client";
// hunt: "Add a job" on the Tracker page — put a job you applied to (or are talking to) straight
// into the tracker, no posting fetch and no evaluation. Saves through /api/profile/tracker-add
// (duplicate check, then upstream's tracker merge).
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { TRACKER_STATUSES } from "@/lib/hunt-tracker.mjs";

type Match = { n: string; company: string; role: string; status: string };
type Result =
  | { status: "added"; entry: Match }
  | { status: "duplicate"; similar: boolean; reason: string; match: Match }
  | { status: "invalid" | "error"; message: string };

function localToday() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 10);
}

const EMPTY = { company: "", role: "", status: "Applied", date: "", url: "", location: "", notes: "" };
const FIELD = "min-h-[40px] rounded-md border border-border bg-background px-3 text-sm";

export function TrackerAddForm({ onShow, onClose }: { onShow: (query: string) => void; onClose: () => void }) {
  const router = useRouter();
  const [f, setF] = useState({ ...EMPTY, date: localToday() });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value }); setResult(null); };

  async function submit(force = false) {
    setBusy(true);
    try {
      const res = await fetch("/api/profile/tracker-add", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...f, force }) });
      const r = (await res.json()) as Result;
      setResult(r);
      if (r.status === "added") { setF({ ...EMPTY, date: localToday() }); router.refresh(); }
    } catch {
      setResult({ status: "error", message: "Couldn't reach the dashboard server." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="mt-4 rounded-xl border border-border bg-surface p-4"
      onSubmit={(e) => { e.preventDefault(); void submit(); }}
      aria-labelledby="tracker-add"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="tracker-add" className="text-sm font-semibold text-foreground">Add a job to the tracker</h2>
        <button type="button" onClick={onClose} className="text-xs text-muted hover:text-foreground">Close</button>
      </div>
      <p className="mt-0.5 text-xs text-muted">For a job you applied to or are talking to that isn&apos;t here yet. It isn&apos;t scored.</p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <input required value={f.company} onChange={set("company")} placeholder="Company" aria-label="Company" maxLength={200} className={FIELD} />
        <input required value={f.role} onChange={set("role")} placeholder="Role" aria-label="Role" maxLength={300} className={FIELD} />
        <label className="flex items-center gap-2 text-xs text-muted">
          Status
          <select value={f.status} onChange={set("status")} className={`${FIELD} flex-1 text-foreground`}>
            {TRACKER_STATUSES.map((s: string) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs text-muted">
          {f.status === "Speculative" ? "Date" : "Applied on"}
          <input type="date" required value={f.date} max={localToday()} onChange={set("date")} className={`${FIELD} flex-1 text-foreground`} />
        </label>
        <input type="url" value={f.url} onChange={set("url")} placeholder="Link to the posting (optional)" aria-label="Posting link" maxLength={2000} className={`${FIELD} sm:col-span-2`} />
        <input value={f.location} onChange={set("location")} placeholder="Location (optional)" aria-label="Location" maxLength={200} className={FIELD} />
        <input value={f.notes} onChange={set("notes")} placeholder="Note (optional), e.g. referral from Sam" aria-label="Note" maxLength={300} className={FIELD} />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="submit" disabled={busy || !f.company.trim() || !f.role.trim()} className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md bg-brand px-3 text-sm font-medium text-brand-foreground disabled:opacity-60">
          {busy && <Loader2 className="size-4 animate-spin" />}Add to tracker
        </button>
        {result?.status === "added" && (
          <span className="text-sm text-emerald-800 dark:text-emerald-400">
            Added {result.entry.company} as ID {result.entry.n}.{" "}
            <button type="button" onClick={() => onShow(`ID ${result.entry.n}`)} className="font-medium underline-offset-2 hover:underline">Show it</button>
          </span>
        )}
        {(result?.status === "invalid" || result?.status === "error") && <span role="alert" className="text-sm text-red-700 dark:text-red-400">{result.message}</span>}
      </div>
      {result?.status === "duplicate" && (
        <div role="status" className="mt-3 rounded-md bg-amber-500/10 p-3 text-sm">
          <p className="font-medium text-amber-900 dark:text-amber-300">
            {result.similar ? "Looks like one already in your tracker" : "Already in your tracker"}: ID {result.match.n} · {result.match.company} · {result.match.role}{result.match.status ? ` (${result.match.status})` : ""}
          </p>
          <p className="mt-0.5 text-xs text-muted">Matched on {result.reason}. Change its status instead of adding it again.</p>
          <p className="mt-1.5 flex gap-4 text-xs">
            <button type="button" onClick={() => onShow(`ID ${result.match.n}`)} className="font-medium text-brand-text hover:underline">Show it</button>
            {result.similar && <button type="button" onClick={() => void submit(true)} className="text-muted hover:text-foreground">It&apos;s a different job, add it anyway</button>}
          </p>
        </div>
      )}
    </form>
  );
}
