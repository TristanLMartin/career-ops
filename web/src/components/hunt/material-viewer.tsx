"use client";
// hunt: one study material, shown for review: the PDF / video / Drive preview embedded, or the
// page's readable snapshot, plus status, notes, linked study tasks and the extracted text.
// Used in the right pane of /study-materials and full-page at /study-materials/<id>.
// How each material is shown: lib/hunt-study-embed.mjs.
import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronLeft, ChevronRight, ExternalLink, Loader2, Maximize2, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { embedFor } from "@/lib/hunt-study-embed.mjs";

export type Material = {
  id: string; company: string; tracker_id: string | null; job_id: string | null; role: string | null; title: string; kind: string;
  source: string | null; url: string | null; file_path: string | null; filename: string | null; type: string | null; size: number | null;
  pages: number | null; text_chars: number | null; duration_min: number | null; tags: string[]; summary: string | null; notes: string | null;
  added_at: string; status: string; linked_task_ids: string[]; awaiting_file: string | null;
};
export type TaskInfo = Record<string, { day: string; text: string }>;
type Embed = { view: string; src?: string; aspect?: string; reason?: string; openHref: string | null; openLabel: string | null };

export const STATUS_LABEL: Record<string, string> = { unread: "Unread", in_plan: "In plan", done: "Done" };
export const STATUS_CLASS: Record<string, string> = {
  unread: "bg-surface-hover text-muted",
  in_plan: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  done: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
};
export const pill = "inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1.5 text-sm text-foreground transition-colors hover:border-brand/40 hover:text-brand-text disabled:opacity-50";

async function post(body: Record<string, unknown>) {
  const res = await fetch("/api/profile/study-materials", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j;
}

function Media({ m, e, tall }: { m: Material; e: Embed; tall: boolean }) {
  if (e.view === "pdf") {
    // Our own route, served inline; no sandbox attribute (Chromium refuses PDFs in sandboxed frames).
    return <iframe src={e.src} title={m.title} className={cn("w-full rounded-xl border border-border bg-surface", tall ? "h-[calc(100dvh-11rem)] min-h-[480px]" : "h-[72vh] min-h-[420px]")} />;
  }
  if (e.view === "image") {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={e.src} alt={m.title} className="max-h-[75vh] w-auto rounded-xl border border-border" />;
  }
  if (e.view === "frame") {
    return (
      <div className={cn("overflow-hidden rounded-xl border border-border bg-black", e.aspect === "video" ? "aspect-video w-full" : tall ? "h-[calc(100dvh-11rem)] min-h-[480px]" : "h-[72vh] min-h-[420px]")}>
        <iframe
          src={e.src}
          title={m.title}
          className="size-full"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
        />
      </div>
    );
  }
  if (e.view === "awaiting") {
    return <p className="rounded-xl border border-dashed border-border p-4 text-sm text-muted">The file isn&apos;t here yet. Save <strong className="font-medium text-foreground">{m.awaiting_file}</strong> into <code className="text-xs">data/study-materials/inbox/</code> and press Import on the list.</p>;
  }
  if (e.view === "outside") {
    return (
      <div className="rounded-xl border border-border bg-surface/40 p-5 text-sm">
        <p className="text-muted">{e.reason}</p>
        {e.openHref && <a className={cn(pill, "mt-3")} href={e.openHref} target="_blank" rel="noreferrer">{e.openLabel} <ExternalLink className="size-3.5" /></a>}
      </div>
    );
  }
  return null;
}

export function MaterialViewer({ m, tasks, mode = "pane", prev = null, next = null, onClose, onChanged }: {
  m: Material; tasks: TaskInfo; mode?: "pane" | "page";
  prev?: { href: string; onClick?: () => void } | null; next?: { href: string; onClick?: () => void } | null;
  onClose?: () => void; onChanged: () => void;
}) {
  const e = embedFor(m) as Embed;
  const textFirst = e.view === "text" || e.view === "reader";
  const [showText, setShowText] = useState(textFirst);
  const [text, setText] = useState<string | null>(null);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function load(offset = 0) {
    const res = await fetch(`/api/profile/study-materials?id=${encodeURIComponent(m.id)}&text=1&offset=${offset}&max_chars=40000`, { cache: "no-store" });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { setError(j.error ?? `HTTP ${res.status}`); return; }
    setText((t) => (offset ? (t ?? "") : "") + (j.item.text ?? ""));
    setNextOffset(j.item.text_next_offset ?? null);
  }
  useEffect(() => { if (showText && text === null && m.text_chars) void load(0); }, [showText]); // eslint-disable-line react-hooks/exhaustive-deps

  async function refetch() {
    setBusy("refetch"); setError("");
    try {
      const r = await post({ op: "update", id: m.id, fields: { refetch: true } });
      if (r.fetch && !r.fetch.ok) setError(r.fetch.what);
      setText(null); onChanged();
    } catch (err) { setError((err as Error).message); } finally { setBusy(""); }
  }

  async function setStatus(status: string) {
    setBusy(status); setError("");
    try { await post({ op: "update", id: m.id, fields: { status } }); onChanged(); } catch (err) { setError((err as Error).message); } finally { setBusy(""); }
  }

  const nav = (to: { href: string; onClick?: () => void } | null, label: string, Icon: typeof ChevronLeft) =>
    to ? (
      <Link href={to.href} onClick={(ev) => { if (to.onClick && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey) { ev.preventDefault(); to.onClick(); } }} aria-label={label} title={label} className="inline-flex size-8 items-center justify-center rounded-full border border-border text-muted hover:text-foreground">
        <Icon className="size-4" />
      </Link>
    ) : <span aria-hidden className="inline-flex size-8 items-center justify-center rounded-full border border-border/50 text-faint/50"><Icon className="size-4" /></span>;

  return (
    <article className="min-w-0">
      <header className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className={cn("font-semibold text-foreground", mode === "page" ? "text-xl" : "text-base")}>{m.title}</h2>
          <p className="mt-0.5 text-xs text-faint">
            {[m.company, m.tracker_id ? `ID ${m.tracker_id}` : "company-wide", m.kind, m.duration_min ? `${Math.round(m.duration_min)} min` : "", m.pages ? `${m.pages} pages` : ""].filter(Boolean).join(" · ")}
          </p>
          {m.source && <p className="mt-0.5 truncate text-xs text-faint" title={m.source}>From {m.source}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {nav(prev, "Previous (k or ↑)", ChevronLeft)}
          {nav(next, "Next (j or ↓)", ChevronRight)}
          {mode === "pane" && (
            <a href={`/study-materials/${m.id}`} target="_blank" rel="noreferrer" aria-label="Open in a new tab" title="Open in a new tab" className="inline-flex size-8 items-center justify-center rounded-full border border-border text-muted hover:text-foreground"><Maximize2 className="size-3.5" /></a>
          )}
          {onClose && <button type="button" onClick={onClose} aria-label="Close" className="inline-flex size-8 items-center justify-center rounded-full text-muted hover:text-foreground"><X className="size-4" /></button>}
        </div>
      </header>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {e.openHref && e.view !== "outside" && <a className={pill} href={e.openHref} target="_blank" rel="noreferrer">{e.openLabel} <ExternalLink className="size-3.5" /></a>}
        {m.file_path && m.url && <a className={pill} href={m.url} target="_blank" rel="noreferrer">Original link <ExternalLink className="size-3.5" /></a>}
        <span className="ml-auto flex gap-1" role="group" aria-label="Status">
          {(["unread", "in_plan", "done"] as const).map((s) => (
            <button key={s} type="button" onClick={() => void setStatus(s)} disabled={!!busy} aria-pressed={m.status === s} className={cn("rounded-full px-2.5 py-1 text-xs", m.status === s ? `${STATUS_CLASS[s]} font-medium` : "text-muted hover:text-foreground")}>
              {busy === s ? <Loader2 className="inline size-3 animate-spin" /> : STATUS_LABEL[s]}
            </button>
          ))}
        </span>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">{error}</p>}

      <div className="mt-3"><Media m={m} e={e} tall={mode === "page"} /></div>

      {(m.summary || m.notes || m.linked_task_ids.length > 0 || m.tags.length > 0) && (
        <div className="mt-4 space-y-2">
          {m.summary && <p className="text-sm text-foreground">{m.summary}</p>}
          {m.notes && <p className="whitespace-pre-wrap text-sm text-muted">{m.notes}</p>}
          {m.linked_task_ids.length > 0 && (
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-faint">In the study plan</p>
              <ul className="mt-1 space-y-1 text-sm">
                {m.linked_task_ids.map((t) => <li key={t}><Link href="/study/plan" className="text-brand-text hover:underline">{tasks[t] ? `Day ${tasks[t].day}` : t}</Link>{tasks[t] ? ` — ${tasks[t].text}` : " (task not in the plan)"}</li>)}
              </ul>
            </div>
          )}
          {m.tags.length > 0 && <p className="text-xs text-faint">{m.tags.join(" · ")}</p>}
        </div>
      )}

      {!m.file_path && m.url && (e.view === "reader" || e.view === "outside") && !/(docsend|linkedin)\.com/.test(m.url) && (
        <p className="mt-3 text-xs text-faint">
          {e.view === "reader" ? "This is a saved copy of the page. " : ""}
          <button type="button" onClick={() => void refetch()} disabled={!!busy} className="underline hover:text-foreground">{busy === "refetch" ? "Fetching…" : e.view === "reader" ? "Fetch it again" : "Try saving a readable copy"}</button>
        </p>
      )}

      {!!m.text_chars && (
        <div className="mt-4">
          <button type="button" onClick={() => setShowText((v) => !v)} aria-expanded={showText} className="flex items-center gap-1 text-xs font-medium uppercase tracking-wide text-faint hover:text-foreground">
            <ChevronDown className={cn("size-3.5 transition-transform", !showText && "-rotate-90")} />
            {e.view === "reader" ? "Readable copy of the page" : e.view === "pdf" ? "Extracted text" : "Text"} ({m.text_chars.toLocaleString("en-US")} characters)
          </button>
          {showText && (text === null ? <p className="mt-1 text-sm text-muted">Loading…</p> : (() => {
            // A page snapshot starts with "Snapshot of <url> taken <time>": shown as a caption.
            const snap = /^Snapshot of (\S+) taken (\S+)\n+/.exec(text);
            const body = snap ? text.slice(snap[0].length) : text;
            return (
              <>
                {snap && <p className="mt-1 text-xs text-faint">Saved {new Date(snap[2]).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} from {snap[1].replace(/^https?:\/\/(www\.)?/, "")}</p>}
                <pre className={cn("mt-1 whitespace-pre-wrap break-words rounded-xl bg-surface/50 p-4 font-sans text-sm leading-relaxed text-foreground", mode === "page" && "max-w-3xl")}>{body}</pre>
              </>
            );
          })())}
          {showText && nextOffset !== null && <button type="button" className="mt-2 text-sm text-brand-text hover:underline" onClick={() => void load(nextOffset)}>Load more</button>}
        </div>
      )}
    </article>
  );
}
