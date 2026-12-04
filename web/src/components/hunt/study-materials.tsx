"use client";
// hunt: the Study materials page body. On wide screens it is two panes that each scroll on
// their own and fill the window: the list (company tabs, then company > job groups) on the left,
// the selected item embedded on the right, so picking an item never scrolls the page. j/k or the
// arrow keys step through the list. Every row is a real link to /study-materials/<id>, so
// Cmd/Ctrl-click or middle-click opens it full-page in a new tab; on phones a tap opens it there.
// Status changes and inbox imports go through /api/profile/study-materials (the MCP's route too).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Code, ExternalLink, File, FileText, Inbox, Link2, Loader2, Newspaper, PlayCircle, Presentation, Search, StickyNote } from "lucide-react";
import { cn } from "@/lib/cn";
import { MaterialViewer, STATUS_CLASS, STATUS_LABEL, pill, type Material, type TaskInfo } from "@/components/hunt/material-viewer";

export type { Material } from "@/components/hunt/material-viewer";
export type MaterialGroup = { company: string; company_wide: Material[]; jobs: { tracker_id: string | null; job_id: string | null; role: string | null; items: Material[] }[] };
type Filters = { company: string; tracker: string; kind: string; status: string; q: string; open: string };

export const KIND_ICON: Record<string, typeof File> = { pdf: FileText, doc: File, video: PlayCircle, article: Newspaper, deck: Presentation, practice: Code, note: StickyNote, link: Link2 };
const KIND_LABEL: Record<string, string> = { pdf: "PDFs", doc: "Docs", video: "Videos", article: "Articles", deck: "Decks", practice: "Practice", note: "Notes", link: "Links" };
const select = "min-h-[36px] rounded-lg border border-border bg-surface/50 px-2 text-sm text-foreground outline-none focus:border-brand/40";
const day = (iso: string) => { const t = Date.parse(iso); return Number.isFinite(t) ? new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles" }) : ""; };
const WIDE = "(min-width: 1024px)";

async function post(body: Record<string, unknown>) {
  const res = await fetch("/api/profile/study-materials", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j;
}

export function StudyMaterials({ groups, companyCounts, total, unscheduled, kinds, statuses, filters, tasks, inbox, awaiting }: {
  groups: MaterialGroup[]; companyCounts: { company: string; count: number }[]; total: number; unscheduled: number; kinds: string[]; statuses: string[];
  filters: Filters; tasks: TaskInfo; inbox: string[]; awaiting: { id: string; title: string; awaiting_file: string }[];
}) {
  const router = useRouter();
  const [q, setQ] = useState(filters.q);
  const order = useMemo(() => groups.flatMap((g) => [...g.jobs.flatMap((j) => j.items), ...g.company_wide]), [groups]);
  const [openId, setOpenId] = useState(filters.open && order.some((m) => m.id === filters.open) ? filters.open : "");
  const [wide, setWide] = useState(false);
  const [error, setError] = useState("");
  const [importing, setImporting] = useState(false);
  const [importNote, setImportNote] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const mq = window.matchMedia(WIDE);
    const on = () => setWide(mq.matches);
    on(); mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  // Wide screens always show something on the right: the first item when none is picked.
  const current = order.find((m) => m.id === openId) ?? (wide ? order[0] : undefined) ?? null;
  const idx = current ? order.indexOf(current) : -1;

  const pick = useCallback((id: string) => {
    setOpenId(id);
    const sp = new URLSearchParams(window.location.search);
    sp.set("id", id);
    window.history.replaceState(null, "", `/study-materials?${sp}`);
    viewRef.current?.scrollTo({ top: 0 });
    requestAnimationFrame(() => listRef.current?.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: "nearest" }));
  }, []);

  useEffect(() => {
    if (!wide) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const step = e.key === "j" || e.key === "ArrowDown" ? 1 : e.key === "k" || e.key === "ArrowUp" ? -1 : 0;
      if (!step || idx < 0) return;
      const to = order[idx + step];
      if (to) { e.preventDefault(); pick(to.id); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [wide, idx, order, pick]);

  function go(patch: Partial<Filters>) {
    const next = { ...filters, ...patch };
    const sp = new URLSearchParams();
    for (const k of ["company", "tracker", "kind", "status", "q"] as const) if (next[k]) sp.set(k, next[k]);
    router.push(`/study-materials${sp.size ? `?${sp}` : ""}`);
  }

  async function importInbox() {
    setImporting(true); setError(""); setImportNote("");
    try {
      const r = await post({ op: "import_inbox" });
      const skipped = (r.results ?? []).filter((x: { result: string }) => x.result === "skipped");
      setImportNote(`Imported ${r.imported}.${skipped.length ? ` Left in the inbox: ${skipped.map((x: { file: string; reason: string }) => `${x.file} (${x.reason})`).join("; ")}` : ""}`);
      router.refresh();
    } catch (e) { setError((e as Error).message); } finally { setImporting(false); }
  }

  const filtered = Boolean(filters.tracker || filters.kind || filters.status || filters.q);
  const navTo = (m: Material | undefined) => (m ? { href: `/study-materials/${m.id}`, onClick: () => pick(m.id) } : null);

  return (
    <div className="lg:flex lg:min-h-0 lg:flex-1 lg:flex-col">
      {/* company tabs */}
      <nav aria-label="Companies" className="-mx-1 flex gap-1 overflow-x-auto pb-1">
        {[{ company: "", count: total }, ...companyCounts].map((c) => {
          const active = (filters.company || "") === c.company;
          return (
            <button key={c.company || "all"} type="button" onClick={() => go({ company: c.company, tracker: "" })} aria-pressed={active}
              className={cn("shrink-0 rounded-full px-3 py-1.5 text-sm transition-colors", active ? "bg-brand-soft font-medium text-brand-text" : "text-muted hover:bg-surface-hover hover:text-foreground")}>
              {c.company || "All"} <span className="tabular-nums text-faint">{c.count}</span>
            </button>
          );
        })}
      </nav>

      <div className="mt-3 lg:grid lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(300px,25rem)_minmax(0,1fr)] lg:gap-6">
        {/* left: filters + list, scrolls on its own */}
        <div ref={listRef} className="min-w-0 lg:overflow-y-auto lg:pr-1">
          <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); go({ q: q.trim() }); }}>
            <label className="relative min-w-[12rem] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-faint" />
              <input aria-label="Search titles, summaries and text" placeholder="Search, incl. text inside files" value={q} onChange={(e) => setQ(e.target.value)} className="min-h-[36px] w-full rounded-lg border border-border bg-surface/50 pl-8 pr-2 text-sm outline-none focus:border-brand/40" />
            </label>
            <select aria-label="Kind" value={filters.kind} onChange={(e) => go({ kind: e.target.value })} className={select}>
              <option value="">All kinds</option>
              {kinds.map((k) => <option key={k} value={k}>{KIND_LABEL[k] ?? k}</option>)}
            </select>
            <select aria-label="Status" value={filters.status} onChange={(e) => go({ status: e.target.value })} className={select}>
              <option value="">Any status</option>
              {statuses.map((s) => <option key={s} value={s}>{STATUS_LABEL[s] ?? s}</option>)}
            </select>
          </form>
          <p className="mt-2 text-xs text-faint">
            {order.length} shown · {unscheduled} not in the study plan yet
            {filters.tracker && <> · ID {filters.tracker} only</>}
            {filtered && <> · <button type="button" className="underline hover:text-foreground" onClick={() => { setQ(""); go({ tracker: "", kind: "", status: "", q: "" }); }}>clear filters</button></>}
          </p>

          {(inbox.length > 0 || awaiting.length > 0 || importNote) && (
            <div className="mt-2 rounded-xl border border-border bg-surface/30 p-2.5 text-xs text-muted">
              {inbox.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <Inbox className="size-3.5 text-faint" />
                  <span>{inbox.length} file{inbox.length === 1 ? "" : "s"} in the inbox</span>
                  <button type="button" className={cn(pill, "px-2.5 py-1 text-xs")} onClick={() => void importInbox()} disabled={importing}>{importing && <Loader2 className="size-3.5 animate-spin" />} Import</button>
                </div>
              )}
              {awaiting.length > 0 && <p className={cn(inbox.length > 0 && "mt-1.5")}>Waiting for: {awaiting.map((a) => `“${a.awaiting_file}”`).join(", ")} (save into data/study-materials/inbox/)</p>}
              {importNote && <p className="mt-1.5">{importNote}</p>}
            </div>
          )}
          {error && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">{error}</p>}

          <div className="mt-3 space-y-5 pb-6">
            {groups.length === 0 && <p className="text-sm text-faint">{filtered ? "Nothing matches." : "Nothing here yet."}</p>}
            {groups.map((g) => (
              <section key={g.company} aria-label={g.company}>
                {!filters.company && <h2 className="sticky top-0 z-10 bg-background/95 py-1.5 font-display text-lg tracking-tight text-landing backdrop-blur">{g.company}</h2>}
                {g.jobs.map((j) => (
                  <div key={j.tracker_id ?? j.job_id} className="mt-1.5">
                    <p className="truncate text-[11px] font-medium uppercase tracking-wide text-faint" title={j.role ?? ""}>
                      {j.tracker_id ? <Link href={`/pipeline/${encodeURIComponent(j.tracker_id)}`} className="hover:text-foreground">ID {j.tracker_id}</Link> : "Posting"}
                      {j.role ? ` · ${j.role}` : ""}
                    </p>
                    <Rows items={j.items} current={current?.id ?? ""} wide={wide} onPick={pick} />
                  </div>
                ))}
                {g.company_wide.length > 0 && (
                  <div className="mt-1.5">
                    <p className="text-[11px] font-medium uppercase tracking-wide text-faint">Company-wide</p>
                    <Rows items={g.company_wide} current={current?.id ?? ""} wide={wide} onPick={pick} />
                  </div>
                )}
              </section>
            ))}
          </div>
        </div>

        {/* right: the selected item, scrolls on its own; hidden on phones (rows open the full page) */}
        <div ref={viewRef} className="hidden min-w-0 lg:block lg:overflow-y-auto lg:pb-6 lg:pr-1">
          {current ? (
            <MaterialViewer key={current.id} m={current} tasks={tasks} prev={navTo(order[idx - 1])} next={navTo(order[idx + 1])} onChanged={() => router.refresh()} />
          ) : <p className="text-sm text-faint">Pick an item to open it here.</p>}
        </div>
      </div>
    </div>
  );
}

function Rows({ items, current, wide, onPick }: { items: Material[]; current: string; wide: boolean; onPick: (id: string) => void }) {
  return (
    <ul className="mt-1 divide-y divide-border overflow-hidden rounded-xl border border-border">
      {items.map((m) => {
        const Icon = KIND_ICON[m.kind] ?? File;
        const on = wide && m.id === current;
        const tasks = m.linked_task_ids.length;
        return (
          <li key={m.id} data-id={m.id} className="group relative">
            <Link
              href={`/study-materials/${m.id}`}
              onClick={(e) => { if (wide && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) { e.preventDefault(); onPick(m.id); } }}
              aria-current={on ? "true" : undefined}
              className={cn("flex items-start gap-2.5 px-3 py-2.5 pr-9 hover:bg-surface-hover", on && "bg-brand-soft/60 hover:bg-brand-soft/60")}
            >
              <Icon className="mt-0.5 size-4 shrink-0 text-faint" aria-label={m.kind} />
              <span className="min-w-0 flex-1">
                <span className={cn("line-clamp-2 text-sm text-foreground", on && "font-medium")}>{m.title}</span>
                <span className="mt-0.5 block text-xs text-faint">
                  {[m.duration_min ? `${Math.round(m.duration_min)} min` : "", m.pages ? `${m.pages} pages` : "", m.awaiting_file ? "file not here yet" : "", day(m.added_at), tasks ? `${tasks} task${tasks === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ")}
                </span>
              </span>
              <span className={cn("mt-0.5 shrink-0 rounded-full px-1.5 py-px text-[10px] font-medium", STATUS_CLASS[m.status])}>{STATUS_LABEL[m.status] ?? m.status}</span>
            </Link>
            <a href={`/study-materials/${m.id}`} target="_blank" rel="noreferrer" aria-label={`Open ${m.title} in a new tab`} title="Open in a new tab"
              className="absolute right-2 top-2.5 hidden rounded p-0.5 text-faint hover:text-foreground group-hover:block group-focus-within:block">
              <ExternalLink className="size-3.5" />
            </a>
          </li>
        );
      })}
    </ul>
  );
}
