// Study materials: interview prep material recruiters sent (PDF guides, decks, videos, posts,
// practice pages), kept per company and job. Storage is career-ops'
// web/src/lib/hunt-study-materials.mjs (read here with the dashboard's own helpers); every
// write goes through the dashboard's /api/profile/study-materials, so type sniffing, the size
// caps, dedupe, URL fetch rules, text extraction and soft delete are the dashboard's.
// Separate from the reference library on purpose: tailoring reads that one, never this.
import { z } from "zod";
import { ToolError } from "./config.mjs";
import { dashboardPost, dashboardSend } from "./dashboard-client.mjs";
import { parseTrackerRef } from "./format.mjs";

/**
 * Strict base64 (standard or URL-safe alphabet, optional data: URL prefix, whitespace ignored).
 * Returns the bytes or throws a ToolError; Buffer.from alone would silently skip bad characters.
 */
export function decodeBase64(input) {
  let s = String(input ?? "").trim();
  const m = /^data:[^,;]*(;[^,;]*)*;base64,/i.exec(s);
  if (m) s = s.slice(m[0].length);
  s = s.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (!s) throw new ToolError("content_base64 is empty.");
  if (s.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) throw new ToolError("content_base64 is not valid base64.");
  const padded = s + "=".repeat((4 - (s.length % 4)) % 4);
  const bytes = Buffer.from(padded, "base64");
  if (bytes.toString("base64").replace(/=+$/, "") !== padded.replace(/=+$/, "")) throw new ToolError("content_base64 is not valid base64.");
  return bytes;
}

const MATERIAL_ID = z.string().regex(/^m[0-9a-f]{12}$/, "material ids come from list_study_materials");
const TASK_ID = z.string().regex(/^[a-z0-9]{2,40}$/, "task ids come from get_study_plan");
const KIND = z.enum(["pdf", "doc", "video", "article", "deck", "practice", "note", "link"]);
const STATUS = z.enum(["unread", "in_plan", "done"]);
/** Inline files only up to this; bigger ones go by URL, chunks or the inbox. */
export const INLINE_MAX_BYTES = 2 * 1024 * 1024;
const INLINE_MAX_B64 = Math.ceil(INLINE_MAX_BYTES / 3) * 4 + 256;
const CHUNK_MAX_B64 = Math.ceil((1024 * 1024) / 3) * 4 + 256;
const VIA = "mcp";

function refused(res, what) {
  const msg = res.json?.error;
  return new ToolError(msg ? `${what}: ${msg}` : `${what} (the dashboard answered HTTP ${res.status}).`);
}

async function op(data, body, what = "Not changed", timeoutMs = 60_000) {
  const res = await dashboardPost(data.p, "/api/profile/study-materials", { via: VIA, ...body }, { timeoutMs });
  if (!res.ok || !res.json) throw refused(res, what);
  return res.json;
}

const jobFields = {
  tracker_id: z.string().max(40).optional().describe('Tracker row, like "ID 303" or "303". Any row works, including ones added by hand with no posting. Leave out (and job_id) for company-wide material.'),
  job_id: z.string().max(2000).optional().describe("A search_jobs id (j…) or posting URL, for a job not in the tracker. If it is in the tracker, its row is used."),
};

export function studyMaterialTools({ profileArg, jobIndex, findJob }) {
  /** tracker_id / job_id as the dashboard wants them; a job in the tracker resolves to its row. */
  async function resolveJob(data, a) {
    const out = {};
    if (a.tracker_id !== undefined) {
      if (a.tracker_id === null || a.tracker_id === "") out.tracker_id = null;
      else {
        const n = parseTrackerRef(a.tracker_id);
        if (!n) throw new ToolError(`tracker_id "${a.tracker_id}" is not a tracker number (like "ID 303").`);
        out.tracker_id = n;
      }
    }
    if (a.job_id) {
      const idx = await jobIndex(data);
      const hit = findJob(idx, a.job_id);
      if (!hit) throw new ToolError(`No job "${a.job_id}". Use search_jobs to find an id.`);
      if (hit.app && out.tracker_id == null) out.tracker_id = String(hit.app.n);
      if (hit.id) out.job_id = hit.id;
    }
    return out;
  }

  /** Task id -> "Day N: text", for linked_tasks in tool output. */
  async function taskLabels(data) {
    const M = await data.M();
    return M.studyMaterials.studyTaskIds(data.root);
  }
  const withTasks = (m, tasks) => ({ ...m, linked_tasks: (m.linked_task_ids ?? []).map((t) => (tasks.has(t) ? { id: t, day: tasks.get(t).day, text: tasks.get(t).text } : { id: t, missing: true })) });

  return {
    list_study_materials: {
      description: "The study materials library: interview prep material from recruiters (PDF guides, decks, videos, blog posts, practice pages, notes), grouped by company, then job (tracker row), plus company-wide items. Returns records without file bytes: id, title, kind, source, url, status (unread | in_plan | done), linked study tasks, whether text is stored. Study-plan builders: call this with unscheduled_only=true BEFORE planning, schedule every item it returns, and link each task you create to its material (add_study_task material_ids, or link_study_task). This is NOT the reference library (that one is about the candidate, for tailoring).",
      input: {
        profile: profileArg,
        company: z.string().max(120).optional(),
        tracker_id: z.string().max(40).optional().describe('Only this tracker row, e.g. "ID 101".'),
        kind: KIND.optional(),
        status: STATUS.optional(),
        tag: z.string().max(40).optional(),
        query: z.string().max(200).optional().describe("Words matched against titles, summaries, tags, notes and the stored text of files and page snapshots."),
        unscheduled_only: z.boolean().default(false).describe("Only items not done and not linked to any study task yet."),
      },
      async run(data, a) {
        const M = await data.M();
        if (a.tracker_id && !parseTrackerRef(a.tracker_id)) throw new ToolError(`tracker_id "${a.tracker_id}" is not a tracker number (like "ID 101").`);
        const items = M.studyMaterials.listMaterials(data.root, { company: a.company, tracker_id: a.tracker_id ? parseTrackerRef(a.tracker_id) : undefined, kind: a.kind, status: a.status, tag: a.tag, query: a.query, unscheduled_only: a.unscheduled_only });
        const tasks = await taskLabels(data);
        const slim = (r) => {
          const m = M.studyMaterials.publicMaterial(r);
          const out = { id: m.id, title: m.title, kind: m.kind, status: m.status, source: m.source, url: m.url, has_text: !!m.text_chars, duration_min: m.duration_min, summary: m.summary, tags: m.tags, added_at: m.added_at };
          if (m.filename) out.file = `${m.filename} (${Math.round((m.size ?? 0) / 1024)} KB${m.pages ? `, ${m.pages} pages` : ""})`;
          if (m.awaiting_file) out.awaiting_file = `${m.awaiting_file} (not here yet: the user drops it into data/study-materials/inbox/)`;
          const linked = withTasks(m, tasks).linked_tasks;
          if (linked.length) out.linked_tasks = linked;
          return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== null && v !== undefined && !(Array.isArray(v) && !v.length)));
        };
        const groups = M.studyMaterials.groupMaterials(items, slim).map((g) => ({
          company: g.company,
          jobs: g.jobs.map((j) => ({ tracker: j.tracker_id ? `ID ${j.tracker_id}` : null, job_id: j.job_id, role: j.role, items: j.items })),
          company_wide: g.company_wide,
        }));
        const s = M.studyMaterials.materialsSummary(data.root);
        return { total: items.length, library: { items: s.total, not_in_plan: s.unscheduled, files_in_inbox: s.inbox }, groups };
      },
    },

    get_study_material: {
      description: "One study material: the full record plus its stored text (from the PDF / DOCX / MD / TXT, or a page snapshot), max_chars at a time from offset; text_next_offset says where to continue. Link records (videos, gated decks) have no text: open the url.",
      input: { profile: profileArg, id: MATERIAL_ID, include_text: z.boolean().default(true), offset: z.number().int().min(0).default(0), max_chars: z.number().int().min(100).max(200000).default(20000) },
      async run(data, a) {
        const M = await data.M();
        let m;
        try { m = M.studyMaterials.getMaterial(data.root, a.id, { include_text: a.include_text, offset: a.offset, max_chars: a.max_chars }); } catch (e) {
          if (e instanceof M.studyMaterials.MaterialError) throw new ToolError(e.message);
          throw e;
        }
        return withTasks(m, await taskLabels(data));
      },
    },

    add_study_material: {
      description: `Add study material for a company or job: a link (url), a note (title + notes), or a small file (content_base64 + filename, up to ${INLINE_MAX_BYTES / 1048576} MB inline; bigger files: fetch by url, upload_study_file_chunk + finish_study_upload, or the inbox). fetch=true makes the server download a public PDF/DOCX/MD/TXT link itself (size cap, type check, timeout) and extract its text; an HTML page gets its title and a readable text snapshot; YouTube/Loom/Vimeo get their title (and Loom its length) from public metadata and are never downloaded; DocSend/LinkedIn are stored as links only. awaiting_file: the file exists but isn't reachable (e.g. an email attachment): the record waits, and a file of that name dropped into data/study-materials/inbox/ fills it. source: who sent it and when, e.g. "Recruiter email 2026-12-01". The same file twice is stored once (duplicate: true). Never put company prep material in the reference library.`,
      input: {
        profile: profileArg,
        company: z.string().max(120).optional().describe("Company name; optional when tracker_id is given (the row's company is used)."),
        ...jobFields,
        title: z.string().max(300).optional().describe("Optional with a url + fetch (the page title is used) or a file (its name)."),
        kind: KIND.optional().describe("Guessed when left out: pdf for PDFs, video for YouTube/Loom, deck for DocSend, practice for HackerRank/LeetCode, article for other links, note without a link."),
        source: z.string().max(300).optional(),
        url: z.string().url().max(2000).optional(),
        fetch: z.boolean().default(false),
        snapshot: z.boolean().default(true).describe("With fetch on an HTML page: keep a readable text copy."),
        content_base64: z.string().min(1).max(INLINE_MAX_B64).optional(),
        filename: z.string().max(255).optional(),
        awaiting_file: z.string().max(255).optional(),
        duration_min: z.number().min(0).max(10000).optional(),
        tags: z.array(z.string().min(1).max(40)).max(12).optional(),
        summary: z.string().max(400).optional().describe("One line: what it is."),
        notes: z.string().max(20000).optional(),
        status: STATUS.optional(),
      },
      async run(data, a) {
        const job = await resolveJob(data, a);
        const fields = { company: a.company, title: a.title, kind: a.kind, source: a.source, url: a.url, fetch: a.fetch, snapshot: a.snapshot, awaiting_file: a.awaiting_file, duration_min: a.duration_min, tags: a.tags, summary: a.summary, notes: a.notes, status: a.status, ...job };
        if (a.content_base64) {
          const bytes = decodeBase64(a.content_base64);
          if (!a.filename) throw new ToolError("Pass filename with content_base64.");
          // The file goes up as raw bytes; then any fields the query string can't carry are set.
          const q = new URLSearchParams({ op: "file", filename: a.filename });
          for (const [k, v] of Object.entries({ company: fields.company, tracker: job.tracker_id, job_id: job.job_id, title: a.title, source: a.source, kind: a.kind, summary: a.summary, tags: a.tags?.join(",") })) if (v) q.set(k, String(v));
          const res = await dashboardSend(data.p, "POST", `/api/profile/study-materials?${q}`, { body: bytes, contentType: "application/octet-stream", timeoutMs: 120_000 });
          if (!res.ok || !res.json?.item) throw refused(res, "Not added");
          if (res.json.created && (a.notes || a.status || a.duration_min != null)) {
            const upd = await op(data, { op: "update", id: res.json.item.id, fields: { notes: a.notes, status: a.status, duration_min: a.duration_min } });
            return { ...res.json, item: upd.item };
          }
          return res.json;
        }
        if (a.fetch && !a.url) throw new ToolError("fetch needs a url.");
        return op(data, { op: "add", ...fields }, "Not added", 90_000);
      },
    },

    update_study_material: {
      description: "Edit a study material: title, kind, source, url, summary, notes, tags, duration_min, status (unread | in_plan | done), or move it to another job or company (its files move too). To make it company-wide pass tracker_id: \"\" (empty). transcript_path: a file the user added under data/study-materials/ with their own transcript or notes for a video. refetch: true re-reads a link (fresh page copy).",
      input: {
        profile: profileArg, id: MATERIAL_ID,
        company: z.string().max(120).optional(),
        tracker_id: z.string().max(40).optional().describe('Move to this tracker row ("ID 303"); "" = company-wide.'),
        job_id: z.string().max(2000).optional(),
        title: z.string().min(1).max(300).optional(), kind: KIND.optional(), source: z.string().max(300).optional(), url: z.string().url().max(2000).optional(),
        summary: z.string().max(400).optional(), notes: z.string().max(20000).optional(), tags: z.array(z.string().min(1).max(40)).max(12).optional(),
        duration_min: z.number().min(0).max(10000).optional(), status: STATUS.optional(), transcript_path: z.string().max(400).optional(),
        refetch: z.boolean().optional().describe("Fetch a link again: a fresh readable copy of the page (or the file, if the link now serves one). The title is kept."),
      },
      async run(data, a) {
        const { profile: _p, id, tracker_id, job_id, ...rest } = a;
        void _p;
        const fields = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
        Object.assign(fields, await resolveJob(data, { tracker_id, job_id }));
        if (!Object.keys(fields).length) throw new ToolError("Nothing to change.");
        return op(data, { op: "update", id, fields });
      },
    },

    remove_study_material: {
      description: "Remove a study material (id from list_study_materials). Soft delete: its file moves to data/study-materials/_trash/ and the record is kept with deleted_at. Only when the user asked for it.",
      input: { profile: profileArg, id: MATERIAL_ID },
      async run(data, a) { return op(data, { op: "remove", id: a.id }, "Not removed"); },
    },

    link_study_task: {
      description: "Link a study-plan task (task_id from get_study_plan) to the material it covers. The link shows on the Study page (\"Covers: …\") and in get_study_plan; an unread material becomes in_plan. Linking twice is harmless.",
      input: { profile: profileArg, material_id: MATERIAL_ID, task_id: TASK_ID },
      async run(data, a) { return op(data, { op: "link", id: a.material_id, task_id: a.task_id }, "Not linked"); },
    },

    unlink_study_task: {
      description: "Remove a task-to-material link. A material left with no task goes back from in_plan to unread.",
      input: { profile: profileArg, material_id: MATERIAL_ID, task_id: TASK_ID },
      async run(data, a) { return op(data, { op: "unlink", id: a.material_id, task_id: a.task_id }, "Not unlinked"); },
    },

    upload_study_file_chunk: {
      description: "Send a big file (e.g. a Gmail attachment you hold as bytes) in pieces: base64 chunks of about 200 KB (at most 1 MB each), index 0..total-1, same upload_id (6-64 letters, digits, - or _; pick one) for all. Chunks can be re-sent. Then call finish_study_upload with the whole file's sha256. Unfinished uploads expire after 24 h.",
      input: { profile: profileArg, upload_id: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/), index: z.number().int().min(0), total: z.number().int().min(1).max(10000), content_base64: z.string().min(1).max(CHUNK_MAX_B64) },
      async run(data, a) {
        const bytes = decodeBase64(a.content_base64);
        const q = new URLSearchParams({ op: "chunk", upload_id: a.upload_id, index: String(a.index), total: String(a.total) });
        const res = await dashboardSend(data.p, "POST", `/api/profile/study-materials?${q}`, { body: bytes, contentType: "application/octet-stream", timeoutMs: 60_000 });
        if (!res.ok || !res.json) throw refused(res, "Chunk not stored");
        return res.json;
      },
    },

    finish_study_upload: {
      description: "Join an upload's chunks, check the sha256 (hex of the whole file), store it with its extracted text, and add the material (same fields as add_study_material) or, with material_id, fill that record's missing file (e.g. one awaiting a file).",
      input: {
        profile: profileArg, upload_id: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/), sha256: z.string().regex(/^[0-9a-fA-F]{64}$/), filename: z.string().min(1).max(255),
        material_id: MATERIAL_ID.optional(),
        company: z.string().max(120).optional(), ...jobFields,
        title: z.string().max(300).optional(), kind: KIND.optional(), source: z.string().max(300).optional(), url: z.string().url().max(2000).optional(),
        tags: z.array(z.string().min(1).max(40)).max(12).optional(), summary: z.string().max(400).optional(), notes: z.string().max(20000).optional(),
      },
      async run(data, a) {
        const job = await resolveJob(data, a);
        const { profile: _p, tracker_id: _t, job_id: _j, ...rest } = a;
        void _p; void _t; void _j;
        return op(data, { op: "finish_upload", ...rest, ...job }, "Not stored", 120_000);
      },
    },

    import_study_inbox: {
      description: "File everything in data/study-materials/inbox/ (where the user or any process with disk access drops files) into the library. Per file: a sidecar \"<file>.json\" ({company, tracker_id, title, source, kind, tags, summary} or {material_id}) wins; else a record awaiting a file of that exact name is filled; else the company / tracker_id / title / source passed here apply. Files with no company stay in the inbox (listed with the reason). files: only these names.",
      input: {
        profile: profileArg,
        company: z.string().max(120).optional(), ...jobFields,
        title: z.string().max(300).optional(), source: z.string().max(300).optional(), kind: KIND.optional(), tags: z.array(z.string().min(1).max(40)).max(12).optional(),
        files: z.array(z.string().min(1).max(255)).max(100).optional(),
      },
      async run(data, a) {
        const job = await resolveJob(data, a);
        const defaults = Object.fromEntries(Object.entries({ company: a.company, title: a.title, source: a.source, kind: a.kind, tags: a.tags, ...job }).filter(([, v]) => v !== undefined));
        return op(data, { op: "import_inbox", defaults, files: a.files }, "Not imported", 180_000);
      },
    },
  };
}

/** task id -> [{ id, title }] for get_study_plan / get_study_today (empty map if the library can't be read). */
export async function taskMaterialMap(data) {
  try {
    const M = await data.M();
    return M.studyMaterials.taskMaterials(data.root);
  } catch { return new Map(); }
}
