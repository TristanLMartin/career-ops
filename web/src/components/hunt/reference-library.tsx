"use client";
// hunt: the reference library on the CV page (lib/hunt-references.mjs). Extra material
// (small projects, write-ups, notes) that tailoring may draw on; evaluations never read it.
// Reads and writes go through /api/profile/references, the same path the MCP tools use.
import { useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ChevronDown, ChevronRight, FileUp, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { noMarkdownImages } from "@/lib/markdown-options.mjs";

type Item = { id: string; title: string; tags: string[]; summary: string; updated: string | null; chars: number };
type Full = Item & { body: string };
type Draft = { id: string | null; title: string; tags: string; summary: string; body: string };

const EMPTY: Draft = { id: null, title: "", tags: "", summary: "", body: "" };
const dateLabel = (iso: string | null) => {
  const t = Date.parse(iso ?? "");
  return Number.isFinite(t) ? new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles" }) : "";
};
const field = "w-full rounded-xl border border-border bg-surface/50 px-3 py-2 text-sm outline-none focus:border-brand/40";
const pill = "inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1.5 text-sm text-foreground transition-colors hover:border-brand/40 hover:text-brand-text disabled:opacity-50";

export function ReferenceLibrary() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [open, setOpen] = useState<Record<string, Full | "loading">>({});
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/profile/references", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error);
      setItems(json.items);
    } catch {
      setError("Could not load the reference library.");
      setItems([]);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function fetchItem(id: string): Promise<Full | null> {
    const res = await fetch(`/api/profile/references?id=${encodeURIComponent(id)}`, { cache: "no-store" });
    const json = await res.json().catch(() => null);
    if (!res.ok) { setError(json?.error ?? "Could not open that item."); return null; }
    return json.item;
  }

  async function toggle(id: string) {
    if (open[id]) { setOpen(({ [id]: _, ...rest }) => rest); return; }
    setOpen((o) => ({ ...o, [id]: "loading" }));
    const item = await fetchItem(id);
    setOpen(({ [id]: _, ...rest }) => (item ? { ...rest, [id]: item } : rest));
  }

  async function edit(id: string) {
    setError(null);
    const item = await fetchItem(id);
    if (item) setDraft({ id, title: item.title, tags: item.tags.join(", "), summary: item.summary, body: item.body });
  }

  async function save() {
    if (!draft) return;
    setBusy(true); setError(null);
    try {
      const res = await fetch("/api/profile/references", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: draft.id, title: draft.title, tags: draft.tags, summary: draft.summary, body: draft.body }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) { setError(json?.error ?? `Save failed (HTTP ${res.status}).`); return; }
      setDraft(null);
      setOpen(({ [json.item.id]: _, ...rest }) => rest);
      await load();
    } catch {
      setError("The dashboard did not answer; nothing was saved.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string, title: string) {
    if (!window.confirm(`Remove "${title}" from the reference library?`)) return;
    setError(null);
    const res = await fetch(`/api/profile/references?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    const json = await res.json().catch(() => null);
    if (!res.ok) setError(json?.error ?? "Could not remove it.");
    await load();
  }

  async function fromFile(f: File | undefined) {
    if (!f || !draft) return;
    if (f.size > 400_000) { setError(`${f.name} is too large. Split it into smaller items.`); return; }
    const text = await f.text();
    setDraft({ ...draft, body: text, title: draft.title || f.name.replace(/\.(md|markdown|txt)$/i, "") });
    if (file.current) file.current.value = "";
  }

  return (
    <section aria-labelledby="ref-lib" className="mx-auto max-w-6xl px-6 pb-12">
      <div className="flex flex-wrap items-end justify-between gap-3 border-t border-border pt-8">
        <div>
          <h2 id="ref-lib" className="font-display text-xl tracking-tight text-landing">Reference library</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Smaller projects, write-ups and notes that don&apos;t fit on the CV. Job reviews never read these. When a CV, cover letter or application answers are tailored, only the few that fit that job are opened.
          </p>
        </div>
        {!draft && (
          <button type="button" className={pill} onClick={() => { setError(null); setDraft({ ...EMPTY }); }}>
            <Plus className="size-4" /> Add
          </button>
        )}
      </div>

      {error && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{error}</p>}

      {draft && (
        <div className="mt-4 space-y-3 rounded-2xl border border-border bg-surface/30 p-4">
          <input aria-label="Title" placeholder="Title, e.g. Recipe sharing app" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} className={field} />
          <input aria-label="Tags" placeholder="Tags, comma separated, e.g. payments, react, sql" value={draft.tags} onChange={(e) => setDraft({ ...draft, tags: e.target.value })} className={field} />
          <input aria-label="Summary" placeholder="One line: what it is and the result" value={draft.summary} onChange={(e) => setDraft({ ...draft, summary: e.target.value })} className={field} />
          <textarea aria-label="Text" placeholder="The details, in your own words. Markdown is fine." value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} spellCheck={false} className={`${field} min-h-[14rem] font-mono`} />
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={save} disabled={busy || !draft.title.trim() || !draft.body.trim()} className="inline-flex items-center gap-2 rounded-full bg-brand px-4 py-1.5 text-sm font-medium text-brand-foreground hover:bg-brand-200 disabled:opacity-50">
              {busy && <Loader2 className="size-4 animate-spin" />} Save
            </button>
            <button type="button" className={pill} onClick={() => file.current?.click()}><FileUp className="size-4" /> Load .md / .txt</button>
            <input ref={file} type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" hidden onChange={(e) => void fromFile(e.target.files?.[0])} />
            <button type="button" className="text-sm text-muted hover:text-foreground" onClick={() => setDraft(null)}>Cancel</button>
          </div>
        </div>
      )}

      {items === null ? (
        <p className="mt-4 text-sm text-muted">Loading…</p>
      ) : items.length === 0 ? (
        !draft && <p className="mt-4 text-sm text-faint">Nothing here yet.</p>
      ) : (
        <ul className="mt-4 divide-y divide-border rounded-2xl border border-border">
          {items.map((r) => {
            const o = open[r.id];
            return (
              <li key={r.id} className="p-3">
                <div className="flex items-start gap-2">
                  <button type="button" aria-expanded={!!o} onClick={() => void toggle(r.id)} className="mt-0.5 text-muted hover:text-foreground" aria-label={o ? "Collapse" : "Expand"}>
                    {o ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                  </button>
                  <div className="min-w-0 flex-1">
                    <button type="button" onClick={() => void toggle(r.id)} className="text-left text-sm font-medium text-foreground hover:text-brand-text">{r.title}</button>
                    {r.summary && <p className="text-sm text-muted">{r.summary}</p>}
                    <p className="mt-0.5 text-xs text-faint">
                      {r.tags.length > 0 && <span>{r.tags.join(" · ")} · </span>}
                      {dateLabel(r.updated)}
                    </p>
                  </div>
                  <button type="button" onClick={() => void edit(r.id)} className="text-muted hover:text-foreground" aria-label={`Edit ${r.title}`}><Pencil className="size-4" /></button>
                  <button type="button" onClick={() => void remove(r.id, r.title)} className="text-muted hover:text-red-600" aria-label={`Remove ${r.title}`}><Trash2 className="size-4" /></button>
                </div>
                {o === "loading" && <p className="ml-6 mt-2 text-sm text-muted">Loading…</p>}
                {o && o !== "loading" && (
                  <article className="report-prose ml-6 mt-2 [&_p]:whitespace-pre-line">
                    <ReactMarkdown remarkPlugins={[remarkGfm]} {...noMarkdownImages}>{o.body}</ReactMarkdown>
                  </article>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
