// hunt: the study materials library. Interview prep material recruiters
// send (PDF guides, one-pagers, DocSend decks, YouTube/Loom videos, blog posts, HackerRank
// pages), kept in one place per company and job so study-plan builders can find and schedule it.
// It is NOT the reference library (lib/hunt-references.mjs): tailoring and its fact gate read
// that one, and company prep material must never reach them. Nothing here is read by tailoring
// or evaluations.
//
// Layout: <data root>/data/study-materials/
//   index.json                                   { version, items: [record] } (deleted records kept, deleted_at set)
//   <company-slug>/_company/                     material about the company, not one role
//   <company-slug>/<tracker>-<role-slug>/        material for one tracker row ("j<id>-..." for a posting with no row)
//     <material id>__<safe filename>             a stored file (PDF, DOCX, MD, TXT, images)
//     <material id>__text.txt                    plain text pulled from it (PDF, DOCX, MD, TXT) or a page snapshot
//   inbox/                                       drop files here (+ optional "<file>.json" sidecar); import_study_inbox files them
//   _trash/                                      removed files (soft delete) and imported inbox sidecars
//   .uploads/<upload id>/                        chunked uploads in progress
//
// Files are deduplicated by sha256 across the library. Videos and gated decks (YouTube, Loom,
// Vimeo, DocSend) are link records only: their files are never downloaded (their terms forbid
// it, and they are large). Only titles come from their public oEmbed metadata.
// One write path: the dashboard's /api/profile/study-materials (the MCP server writes through it).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import dns from "node:dns";
import net from "node:net";
import { AttachmentError, TYPES, extractText, kindOf, nameForType, sanitizeFilename, sniffType } from "./hunt-attachments.mjs";

export const MATERIALS_DIR = path.join("data", "study-materials");
export const INDEX_FILE = "index.json";
export const INBOX = "inbox";
export const TRASH = "_trash";
export const UPLOADS = ".uploads";
export const COMPANY_FOLDER = "_company";
export const KINDS = Object.freeze(["pdf", "doc", "video", "article", "deck", "practice", "note", "link"]);
export const STATUSES = Object.freeze(["unread", "in_plan", "done"]);
export const ID_RE = /^m[0-9a-f]{12}$/;
export const UPLOAD_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
export const CHUNK_MAX_BYTES = 1024 * 1024;
export const MAX_TEXT_CHARS = 2_000_000;
export const FETCH_TIMEOUT_MS = 30_000;
const UPLOAD_TTL_MS = 24 * 3600 * 1000;
const MAX_TAGS = 12;

/** Hosts whose media is never downloaded: link records only (title from oEmbed at most). */
const VIDEO_HOSTS = /(^|\.)(youtube\.com|youtu\.be|loom\.com|vimeo\.com|wistia\.com|vidyard\.com)$/i;
const GATED_HOSTS = /(^|\.)(docsend\.com|pitch\.com|papermark\.io|linkedin\.com)$/i;
const PRACTICE_HOSTS = /(^|\.)(hackerrank\.com|leetcode\.com|coderpad\.io|codesignal\.com|codility\.com)$/i;

export class MaterialError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export const materialsDir = (root) => path.join(root, MATERIALS_DIR);
export function maxMaterialBytes(env = process.env) {
  const mb = Number(env.CAREER_OPS_STUDY_MAX_MB);
  return Math.round((Number.isFinite(mb) && mb > 0 ? Math.min(mb, 200) : 50) * 1048576);
}

// ── small helpers ────────────────────────────────────────────────────────────

const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");
const oneLine = (s, n) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const nullable = (s, n) => { const t = oneLine(s, n); return t || null; };
const longText = (s, n) => { const t = String(s ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, n); return t || null; };

/** "Acme, Inc." -> "acme-inc". */
export function slugify(s, max = 60) {
  return String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "");
}

/** "ID 202", "#202", "202" -> "202"; anything else null. */
export function normTracker(v) {
  if (v == null || v === "") return null;
  const m = /^(?:#|id[\s:#]*|tracker:)?\s*(\d{1,6})$/i.exec(String(v).trim());
  return m ? String(Number(m[1])) : undefined;
}

function cleanTags(tags) {
  const list = Array.isArray(tags) ? tags : String(tags ?? "").split(",");
  return [...new Set(list.map((t) => oneLine(t, 40).toLowerCase().replace(/[[\]",]/g, "")).filter(Boolean))].slice(0, MAX_TAGS);
}

function checkKind(kind) {
  if (kind == null || kind === "") return null;
  const k = String(kind).trim().toLowerCase();
  if (!KINDS.includes(k)) throw new MaterialError(`kind must be one of ${KINDS.join(", ")}.`);
  return k;
}
function checkStatus(status) {
  const s = String(status).trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!STATUSES.includes(s)) throw new MaterialError(`status must be one of ${STATUSES.join(", ")}.`);
  return s;
}
function checkUrl(url) {
  if (url == null || url === "") return null;
  let u;
  try { u = new URL(String(url).trim()); } catch { throw new MaterialError("url is not a valid URL."); }
  if (!/^https?:$/.test(u.protocol)) throw new MaterialError("url must start with http:// or https://.");
  return u.toString();
}
function checkDuration(v) {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 10000) throw new MaterialError("duration_min must be a number of minutes.");
  return Math.round(n * 10) / 10;
}
const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase(); } catch { return ""; } };
export const isVideoUrl = (url) => VIDEO_HOSTS.test(hostOf(url));
export const isGatedUrl = (url) => GATED_HOSTS.test(hostOf(url));

/** A kind from what we know: the stored file's type, else the link's host. */
export function guessKind({ url = null, mime = null, hasFile = false } = {}) {
  if (hasFile) return kindOf(mime) === "pdf" ? "pdf" : kindOf(mime) === "image" ? "doc" : "doc";
  if (!url) return "note";
  const h = hostOf(url);
  if (VIDEO_HOSTS.test(h)) return "video";
  if (/(^|\.)(docsend\.com|pitch\.com|papermark\.io)$/.test(h)) return "deck";
  if (PRACTICE_HOSTS.test(h)) return "practice";
  if (/(^|\.)drive\.google\.com$|(^|\.)docs\.google\.com$/.test(h)) return "link";
  return "article";
}

function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** A path inside the library, or a MaterialError (no "..", no absolute paths from records). */
function inside(root, rel) {
  const base = path.resolve(materialsDir(root));
  const abs = path.resolve(base, String(rel ?? ""));
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new MaterialError("Bad path.", 400);
  return abs;
}

// ── the index ────────────────────────────────────────────────────────────────

export function readIndex(root) {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(materialsDir(root), INDEX_FILE), "utf8"));
    return { version: 1, items: Array.isArray(doc?.items) ? doc.items : [] };
  } catch (e) {
    if (e?.code === "ENOENT") return { version: 1, items: [] };
    throw new MaterialError("data/study-materials/index.json is not readable JSON; fix or restore it before writing.", 500);
  }
}

function writeIndex(root, doc) {
  atomicWrite(path.join(materialsDir(root), INDEX_FILE), JSON.stringify({ version: 1, items: doc.items }, null, 1) + "\n");
}

function newId(doc) {
  const taken = new Set(doc.items.map((r) => r.id));
  for (;;) { const id = `m${crypto.randomBytes(6).toString("hex")}`; if (!taken.has(id)) return id; }
}

function findLive(doc, id) {
  if (!ID_RE.test(String(id ?? ""))) throw new MaterialError(`Bad material id "${id}". Ids look like m1a2b3c4d5e6; use list_study_materials.`, 404);
  const r = doc.items.find((x) => x.id === id && !x.deleted_at);
  if (!r) throw new MaterialError(`No study material "${id}". Use list_study_materials.`, 404);
  return r;
}

// ── where a record lives ─────────────────────────────────────────────────────

/**
 * Company, tracker row, job and folder for a record. tracker_id must be a real tracker row
 * (any status: hand-added rows with no posting or job work too). Its company is used unless one
 * is given; a company already in the library keeps its first spelling.
 */
function placement(doc, { company, tracker_id, job_id, role }, apps) {
  const n = normTracker(tracker_id);
  if (n === undefined) throw new MaterialError(`tracker_id "${tracker_id}" is not a tracker number (like "ID 202").`);
  let row = null;
  if (n) {
    row = (apps ?? []).find((a) => String(Number(a.n)) === n) ?? null;
    if (!row) throw new MaterialError(`No tracker row ID ${n}. Use list_tracker with query to find it.`, 404);
  }
  const jid = job_id == null || job_id === "" ? null : String(job_id).trim();
  if (jid && !/^j[0-9a-f]{9}$/.test(jid)) throw new MaterialError(`job_id "${job_id}" is not a search_jobs id (like j1a2b3c4d5).`);
  let name = oneLine(company, 120) || oneLine(row?.company, 120);
  if (!name) throw new MaterialError("Say which company it is for (company, or tracker_id).");
  const slug = slugify(name) || "company";
  const known = doc.items.find((r) => !r.deleted_at && r.company_slug === slug);
  if (known) name = known.company;
  const roleName = oneLine(row?.role ?? role, 160) || null;
  const roleSlug = slugify(roleName ?? "", 40) || "role";
  const folder = n ? `${slug}/${n}-${roleSlug}` : jid ? `${slug}/${jid}-${roleSlug}` : `${slug}/${COMPANY_FOLDER}`;
  return { company: name, company_slug: slug, tracker_id: n, job_id: jid, role: n || jid ? roleName : null, folder };
}

/** Move a record's files into its (new) folder; paths in the record follow. */
function moveFiles(root, r, folder) {
  for (const key of ["file_path", "extracted_text_path", "transcript_path"]) {
    if (!r[key]) continue;
    const from = inside(root, r[key]);
    const to = inside(root, path.posix.join(folder, path.basename(r[key])));
    if (from === to) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (fs.existsSync(from)) fs.renameSync(from, to);
    r[key] = path.relative(materialsDir(root), to).split(path.sep).join("/");
  }
  r.folder = folder;
}

// ── public shape ─────────────────────────────────────────────────────────────

/** A record as tools and pages show it (no internal fields beyond paths relative to the library). */
export function publicMaterial(r) {
  const out = {
    id: r.id, company: r.company, tracker_id: r.tracker_id ?? null, job_id: r.job_id ?? null, role: r.role ?? null,
    title: r.title, kind: r.kind, source: r.source ?? null, url: r.url ?? null,
    file_path: r.file_path ?? null, filename: r.filename ?? null, type: r.mime ?? null, size: r.size ?? null, pages: r.pages ?? null,
    extracted_text_path: r.extracted_text_path ?? null, text_chars: r.text_chars ?? null, transcript_path: r.transcript_path ?? null,
    duration_min: r.duration_min ?? null, tags: r.tags ?? [], summary: r.summary ?? null, notes: r.notes ?? null,
    added_at: r.added_at, updated_at: r.updated_at ?? r.added_at, status: r.status, linked_task_ids: r.linked_task_ids ?? [],
    awaiting_file: r.awaiting_file ?? null,
  };
  if (r.deleted_at) out.deleted_at = r.deleted_at;
  return out;
}

// ── reading ──────────────────────────────────────────────────────────────────

function textOf(root, r) {
  if (!r.extracted_text_path) return "";
  try { return fs.readFileSync(inside(root, r.extracted_text_path), "utf8"); } catch { return ""; }
}

/**
 * Live records matching every filter given. query: all words must appear in the title, summary,
 * tags, source, notes, company or the extracted text. unscheduled_only: not done and no study
 * task linked yet (what a plan builder still has to schedule).
 * @param {string} root
 * @param {{ company?: string, tracker_id?: string | null, kind?: string, status?: string, tag?: string, query?: string, unscheduled_only?: boolean }} [filters]
 * @returns {any[]}
 */
export function listMaterials(root, { company, tracker_id, kind, status, tag, query, unscheduled_only = false } = {}) {
  const doc = readIndex(root);
  const co = company ? slugify(company) : null;
  const n = tracker_id == null || tracker_id === "" ? null : normTracker(tracker_id);
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const t = tag ? String(tag).trim().toLowerCase() : null;
  return doc.items.filter((r) => {
    if (r.deleted_at) return false;
    if (co && r.company_slug !== co && !slugify(r.company).includes(co)) return false;
    if (n !== null && (n === undefined || r.tracker_id !== n)) return false;
    if (kind && r.kind !== String(kind).toLowerCase()) return false;
    if (status && r.status !== String(status).toLowerCase().replace(/[\s-]+/g, "_")) return false;
    if (t && !(r.tags ?? []).includes(t)) return false;
    if (unscheduled_only && (r.status === "done" || (r.linked_task_ids ?? []).length)) return false;
    if (words.length) {
      const hay = [r.title, r.summary, (r.tags ?? []).join(" "), r.source, r.notes, r.company, r.role, r.url].join(" ").toLowerCase();
      if (!words.every((w) => hay.includes(w))) {
        const text = textOf(root, r).toLowerCase();
        if (!words.every((w) => hay.includes(w) || text.includes(w))) return false;
      }
    }
    return true;
  }).sort((a, b) => a.company.localeCompare(b.company) || String(a.tracker_id ?? "").localeCompare(String(b.tracker_id ?? "")) || String(a.added_at).localeCompare(String(b.added_at)));
}

/** Records grouped by company, then job (tracker row / posting), company-wide first. */
export function groupMaterials(records, map = publicMaterial) {
  const byCo = new Map();
  for (const r of records) {
    if (!byCo.has(r.company_slug)) byCo.set(r.company_slug, { company: r.company, company_wide: [], jobs: new Map() });
    const g = byCo.get(r.company_slug);
    if (!r.tracker_id && !r.job_id) { g.company_wide.push(map(r)); continue; }
    const key = r.tracker_id ? `t${r.tracker_id}` : r.job_id;
    if (!g.jobs.has(key)) g.jobs.set(key, { tracker_id: r.tracker_id ?? null, job_id: r.job_id ?? null, role: r.role ?? null, items: [] });
    g.jobs.get(key).items.push(map(r));
  }
  return [...byCo.values()].sort((a, b) => a.company.localeCompare(b.company)).map((g) => ({ company: g.company, company_wide: g.company_wide, jobs: [...g.jobs.values()] }));
}

/** One record, optionally with its extracted text from offset (max_chars at a time). */
export function getMaterial(root, id, { include_text = false, offset = 0, max_chars = 20000 } = {}) {
  const r = findLive(readIndex(root), id);
  const out = publicMaterial(r);
  if (include_text) {
    const all = textOf(root, r);
    const from = Math.max(0, Math.min(Number(offset) || 0, all.length));
    const text = all.slice(from, from + max_chars);
    out.text = r.extracted_text_path ? text : null;
    out.text_offset = from;
    out.text_total_chars = all.length;
    out.text_next_offset = from + text.length < all.length ? from + text.length : null;
    if (!r.extracted_text_path) out.text_reason = r.awaiting_file ? `The file is not here yet: drop "${r.awaiting_file}" into data/study-materials/inbox/ and run import_study_inbox.` : r.url ? "A link record: no stored text (open the url)." : "No text stored.";
  }
  return out;
}

/** The stored file for serving: { record, file }. */
export function readMaterialFile(root, id) {
  const r = findLive(readIndex(root), id);
  if (!r.file_path) throw new MaterialError("That material has no stored file.", 404);
  const file = inside(root, r.file_path);
  if (!fs.existsSync(file)) throw new MaterialError("The file is missing on disk.", 404);
  return { record: r, file };
}

/** task id -> [{ id, title, kind }] for every live record linked to it. */
export function taskMaterials(root) {
  const out = new Map();
  for (const r of readIndex(root).items) {
    if (r.deleted_at) continue;
    for (const t of r.linked_task_ids ?? []) {
      if (!out.has(t)) out.set(t, []);
      out.get(t).push({ id: r.id, title: r.title, kind: r.kind });
    }
  }
  return out;
}

/** Live record counts per tracker number (job pages, Tracker rows). */
export function trackerCounts(root) {
  const out = new Map();
  for (const r of readIndex(root).items) if (!r.deleted_at && r.tracker_id) out.set(r.tracker_id, (out.get(r.tracker_id) ?? 0) + 1);
  return out;
}

/** Files waiting in inbox/ (not sidecars, not dotfiles). */
export function inboxFiles(root) {
  try {
    return fs.readdirSync(path.join(materialsDir(root), INBOX), { withFileTypes: true })
      .filter((d) => d.isFile() && !d.name.startsWith(".") && !/\.json$/i.test(d.name) && !/\.tmp-/.test(d.name)).map((d) => d.name).sort();
  } catch { return []; }
}

/** For Home / get_summary: totals. */
export function materialsSummary(root) {
  const live = readIndex(root).items.filter((r) => !r.deleted_at);
  return {
    total: live.length,
    unscheduled: live.filter((r) => r.status !== "done" && !(r.linked_task_ids ?? []).length).length,
    awaiting_files: live.filter((r) => r.awaiting_file).map((r) => ({ id: r.id, company: r.company, title: r.title, awaiting_file: r.awaiting_file })),
    inbox: inboxFiles(root).length,
  };
}

// ── storing a file ───────────────────────────────────────────────────────────

/**
 * Put bytes on a record: sniffed type, size cap, sha256 dedupe across the library, text pulled
 * out of PDF / DOCX / MD / TXT into a .txt beside it. Returns { duplicate: record } when the same
 * bytes are already stored on another live record (nothing written).
 */
async function storeFile(root, doc, r, bytes, filename, { maxBytes = maxMaterialBytes() } = {}) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (b.length > maxBytes) throw new MaterialError(`That file is over the ${Math.round(maxBytes / 1048576)} MB limit.`, 413);
  let typeKey;
  try { typeKey = await sniffType(b, filename); } catch (e) {
    if (e instanceof AttachmentError) throw new MaterialError(e.message.replace(/can be attached/g, "can be stored"), e.status ?? 400);
    throw e;
  }
  const hash = sha256(b);
  const dup = doc.items.find((x) => !x.deleted_at && x.sha256 === hash && x.id !== r.id);
  if (dup) return { duplicate: dup };
  const display = nameForType(sanitizeFilename(filename || "file"), typeKey);
  const safe = display.normalize("NFKD").replace(/[^\x20-\x7e]/g, "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+/, "").slice(-100) || "file";
  const rel = `${r.folder}/${r.id}__${safe}`;
  atomicWrite(inside(root, rel), b);
  Object.assign(r, { file_path: rel, filename: display, mime: TYPES[typeKey].mime, size: b.length, sha256: hash, awaiting_file: null });
  try {
    const t = await extractText(b, r.mime, { maxChars: MAX_TEXT_CHARS });
    if (typeof t.text === "string") {
      const trel = `${r.folder}/${r.id}__text.txt`;
      atomicWrite(inside(root, trel), t.text);
      Object.assign(r, { extracted_text_path: trel, text_chars: t.text.length, pages: t.pages ?? null, text_error: null });
    }
  } catch (e) {
    r.text_error = e instanceof AttachmentError ? e.message : "The text could not be read.";
  }
  return { duplicate: null };
}

// ── fetching a URL ───────────────────────────────────────────────────────────

function privateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const s = ip.toLowerCase();
  if (s.startsWith("::ffff:")) return privateAddress(s.slice(7));
  return s === "::" || s === "::1" || /^f[cd]/.test(s) || /^fe[89ab]/.test(s);
}

/** Refuse loopback, LAN, tailnet and link-local targets (this server sits inside a homelab). */
async function assertPublic(url, lookup) {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) throw new MaterialError("Only http(s) links can be fetched.");
  if (u.port && !["80", "443"].includes(u.port)) throw new MaterialError("Only links on the normal web ports can be fetched.");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => { throw new MaterialError(`Could not resolve ${host}.`); });
  if (!addrs.length || addrs.some((a) => privateAddress(a.address))) throw new MaterialError("That link points at a private address; only public pages can be fetched.");
}

/**
 * GET a public URL: max 5 redirects (each re-checked), a timeout, a size cap read while
 * streaming. Returns { url, status, contentType, bytes }.
 */
export async function fetchPublic(url, { fetchImpl = fetch, lookup = dns.promises.lookup, allowPrivate = false, maxBytes = maxMaterialBytes(), timeoutMs = FETCH_TIMEOUT_MS, accept = "*/*" } = {}) {
  let current = url;
  const signal = AbortSignal.timeout(timeoutMs);
  for (let hop = 0; hop <= 5; hop++) {
    if (!allowPrivate) await assertPublic(current, lookup);
    let res;
    try {
      res = await fetchImpl(current, { redirect: "manual", signal, headers: { "user-agent": "Mozilla/5.0 (compatible; career-ops study materials)", accept } });
    } catch (e) {
      throw new MaterialError(e?.name === "TimeoutError" || e?.name === "AbortError" ? "The download timed out." : "The link could not be reached.", 502);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      current = new URL(res.headers.get("location"), current).toString();
      await res.body?.cancel().catch(() => {});
      continue;
    }
    if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new MaterialError(`The link answered HTTP ${res.status}.`, 502); }
    const declared = Number(res.headers.get("content-length"));
    const tooBig = () => new MaterialError(`That download is over the ${Math.round(maxBytes / 1048576)} MB limit.`, 413);
    if (Number.isFinite(declared) && declared > maxBytes) { await res.body?.cancel().catch(() => {}); throw tooBig(); }
    const chunks = [];
    let size = 0;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        let step;
        try { step = await reader.read(); } catch { throw new MaterialError("The download timed out.", 502); }
        if (step.done) break;
        size += step.value.byteLength;
        if (size > maxBytes) { await reader.cancel().catch(() => {}); throw tooBig(); }
        chunks.push(Buffer.from(step.value));
      }
    }
    return { url: current, status: res.status, contentType: String(res.headers.get("content-type") ?? "").toLowerCase(), bytes: Buffer.concat(chunks) };
  }
  throw new MaterialError("Too many redirects.", 502);
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…" };
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    const k = e.toLowerCase();
    if (ENTITIES[k]) return ENTITIES[k];
    if (!k.startsWith("#")) return all;
    const cp = k.startsWith("#x") ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    try { return String.fromCodePoint(cp); } catch { return ""; }
  });
}

/** A readable plain-text snapshot of an HTML page, and its <title>. Never rendered as HTML. */
export function htmlToText(html) {
  const s = String(html ?? "");
  const title = decodeEntities((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(s)?.[1] ?? "").replace(/\s+/g, " ").trim());
  const og = decodeEntities((/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(s)?.[1] ?? "").trim());
  const whole = /<body[^>]*>([\s\S]*)<\/body>/i.exec(s)?.[1] ?? s;
  // The article itself when the page marks it (<article>, else <main>), so site menus stay out.
  const pick = (tag) => [...whole.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "gi"))].map((m) => m[1]).sort((a, b) => b.length - a.length)[0] ?? null;
  const plain = (h) => (h ?? "").replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().length;
  const article = pick("article"), main = pick("main");
  const scope = plain(article) >= 500 ? article : plain(main) >= 500 ? main : whole;
  let body = scope
    .replace(/<(script|style|noscript|svg|template|iframe|head|nav|footer|form|header|aside|button)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/(p|div|section|article|li|h[1-6]|tr|blockquote|pre|ul|ol|table|header|main)>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, " ");
  body = decodeEntities(body).replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n")
    // empty bullets and the usual skip-link / menu chrome
    .split("\n").filter((l) => !/^[-•·*|]*$/.test(l.trim()) && !/^(skip to (main )?content|back to (main )?menu|main menu|menu|close|search|log ?in|sign ?in|sign up|share|copy link)$/i.test(l.trim())).join("\n")
    .replace(/\n{3,}/g, "\n\n").trim();
  return { title: og || title, text: body };
}

/** oEmbed title (and Loom's duration) for a video link; never the video itself. */
async function oembed(url, ctx) {
  const h = hostOf(url);
  const endpoint = /youtube\.com$|youtu\.be$/.test(h) ? `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`
    : /loom\.com$/.test(h) ? `https://www.loom.com/v1/oembed?url=${encodeURIComponent(url)}`
    : /vimeo\.com$/.test(h) ? `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(url)}` : null;
  if (!endpoint) return null;
  const got = await fetchPublic(endpoint, { ...ctx, maxBytes: 256 * 1024, accept: "application/json" });
  const j = JSON.parse(got.bytes.toString("utf8"));
  return { title: oneLine(j.title, 300) || null, author: oneLine(j.author_name, 120) || null, duration_min: Number(j.duration) > 0 ? Math.round(Number(j.duration) / 6) / 10 : null };
}

const FILE_TYPES = /^(application\/pdf|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document|text\/markdown|text\/plain|text\/x-markdown|application\/octet-stream|binary\/octet-stream)/;

/**
 * Fetch a link into a record: a PDF/DOCX/MD/TXT is stored as the record's file; an HTML page
 * gives a title and (snapshot) a readable text copy; video links give an oEmbed title only;
 * gated decks (DocSend, LinkedIn) are not fetched at all. Never throws: { ok, ... }.
 */
async function fetchInto(root, doc, r, { snapshot = true, ...ctx } = {}) {
  try {
    if (isVideoUrl(r.url)) {
      const meta = await oembed(r.url, ctx);
      if (meta?.title && r.title_from_url) { r.title = meta.title; r.title_from_url = false; }
      if (meta?.duration_min && r.duration_min == null) r.duration_min = meta.duration_min;
      if (meta?.author && !r.notes) r.notes = `By ${meta.author}`;
      return { ok: true, what: "video link: title from oEmbed metadata only (the video is never downloaded)" };
    }
    if (isGatedUrl(r.url)) return { ok: false, what: "gated page (sign-in or viewer link): stored as a link record only" };
    const got = await fetchPublic(r.url, ctx);
    const ct = got.contentType;
    if (/text\/html|application\/xhtml/.test(ct) || (!FILE_TYPES.test(ct) && /^\s*</.test(got.bytes.subarray(0, 512).toString("utf8")))) {
      const { title, text } = htmlToText(got.bytes.toString("utf8"));
      if (title && r.title_from_url) { r.title = oneLine(title, 300); r.title_from_url = false; }
      if (snapshot && text.length >= 200) {
        const trel = `${r.folder}/${r.id}__text.txt`;
        const cut = text.slice(0, 200_000);
        atomicWrite(inside(root, trel), `Snapshot of ${got.url} taken ${new Date().toISOString()}\n\n${cut}`);
        Object.assign(r, { extracted_text_path: trel, text_chars: cut.length, snapshot_of: got.url });
        return { ok: true, what: `page: title${snapshot ? " and a readable text snapshot" : ""}` };
      }
      return { ok: true, what: "page: title only" + (snapshot ? " (no readable text found)" : "") };
    }
    if (!FILE_TYPES.test(ct) && ct) return { ok: false, what: `not a PDF, DOCX, MD or TXT file (${ct.split(";")[0]}): stored as a link` };
    const name = decodeURIComponent(new URL(got.url).pathname.split("/").pop() || "download");
    const stored = await storeFile(root, doc, r, got.bytes, name, ctx);
    if (stored.duplicate) return { ok: true, what: "file already in the library", duplicate_of: stored.duplicate.id };
    if (r.kind === "article" || r.kind === "link") r.kind = guessKind({ mime: r.mime, hasFile: true });
    return { ok: true, what: `file stored (${Math.round(r.size / 1024)} KB${r.pages ? `, ${r.pages} pages` : ""})` };
  } catch (e) {
    return { ok: false, what: e instanceof MaterialError ? e.message : "The link could not be fetched." };
  }
}

// ── writes ───────────────────────────────────────────────────────────────────

const titleFromUrl = (url) => { try { const u = new URL(url); return `${u.hostname.replace(/^www\./, "")}${u.pathname.length > 1 ? u.pathname : ""}`.slice(0, 200); } catch { return url; } };

/**
 * Add a record: a link (url), a note (notes / summary only), or a file (bytes + filename).
 * fetch: download the url (files stored, pages snapshotted, video titles from oEmbed).
 * awaiting_file: the file is not here yet (an email attachment); dropping a file of that name
 * into inbox/ fills this record on import.
 * ctx: { apps (tracker rows), now, fetchImpl, lookup, allowPrivate, maxBytes }.
 * Returns { item, created, duplicate?, fetch? }.
 */
export async function addMaterial(root, fields = {}, ctx = {}) {
  const now = (ctx.now ?? new Date()).toISOString();
  const doc = readIndex(root);
  const url = checkUrl(fields.url);
  const bytes = fields.bytes ?? null;
  const title = oneLine(fields.title, 300);
  if (!title && !url && !bytes) throw new MaterialError("A study material needs a title, a url or a file.");
  if (bytes && fields.awaiting_file) throw new MaterialError("Pass either a file or awaiting_file, not both.");
  const place = placement(doc, fields, ctx.apps);
  const r = {
    id: newId(doc), ...place,
    title: title || (fields.filename ? sanitizeFilename(fields.filename) : titleFromUrl(url)),
    title_from_url: !title && !bytes,
    kind: checkKind(fields.kind),
    source: nullable(fields.source, 300), url,
    file_path: null, filename: null, mime: null, size: null, sha256: null, pages: null,
    extracted_text_path: null, text_chars: null, transcript_path: null,
    duration_min: checkDuration(fields.duration_min), tags: cleanTags(fields.tags ?? []),
    summary: nullable(fields.summary, 400), notes: longText(fields.notes, 20000),
    added_at: now, updated_at: now, status: fields.status ? checkStatus(fields.status) : "unread", linked_task_ids: [],
    awaiting_file: fields.awaiting_file ? sanitizeFilename(fields.awaiting_file) : null,
  };
  let fetchResult = null;
  if (bytes) {
    const stored = await storeFile(root, doc, r, bytes, fields.filename, ctx);
    if (stored.duplicate) return { item: publicMaterial(stored.duplicate), created: false, duplicate: true };
  } else if (url && fields.fetch) {
    fetchResult = await fetchInto(root, doc, r, { snapshot: fields.snapshot !== false, ...ctx });
    if (fetchResult.duplicate_of) return { item: publicMaterial(doc.items.find((x) => x.id === fetchResult.duplicate_of)), created: false, duplicate: true, fetch: fetchResult };
  }
  r.kind ??= guessKind({ url, mime: r.mime, hasFile: !!r.file_path });
  delete r.title_from_url;
  doc.items.push(r);
  writeIndex(root, doc);
  return { item: publicMaterial(r), created: true, ...(fetchResult ? { fetch: fetchResult } : {}) };
}

/**
 * Edit fields, change status, or move the record to another job / company (its files move with
 * it). Pass tracker_id: null (or "") with no job to make it company-wide. bytes + filename add
 * the file to a record that has none (e.g. one awaiting a file).
 */
export async function updateMaterial(root, id, fields = {}, ctx = {}) {
  const doc = readIndex(root);
  const r = findLive(doc, id);
  const has = (k) => Object.prototype.hasOwnProperty.call(fields, k) && fields[k] !== undefined;
  if (has("title")) { const t = oneLine(fields.title, 300); if (!t) throw new MaterialError("title can't be empty."); r.title = t; }
  if (has("kind")) r.kind = checkKind(fields.kind) ?? r.kind;
  if (has("source")) r.source = nullable(fields.source, 300);
  if (has("url")) r.url = checkUrl(fields.url);
  if (has("duration_min")) r.duration_min = checkDuration(fields.duration_min);
  if (has("tags")) r.tags = cleanTags(fields.tags);
  if (has("summary")) r.summary = nullable(fields.summary, 400);
  if (has("notes")) r.notes = longText(fields.notes, 20000);
  if (has("status")) r.status = checkStatus(fields.status);
  if (has("awaiting_file")) r.awaiting_file = fields.awaiting_file ? sanitizeFilename(fields.awaiting_file) : null;
  if (has("transcript_path")) {
    const t = fields.transcript_path ? String(fields.transcript_path) : null;
    if (t) { const abs = inside(root, t); if (!fs.existsSync(abs)) throw new MaterialError(`No file at study-materials/${t}.`); }
    r.transcript_path = t;
  }
  if (has("company") || has("tracker_id") || has("job_id")) {
    const place = placement(doc, {
      company: has("company") ? fields.company : has("tracker_id") && fields.tracker_id ? null : r.company,
      tracker_id: has("tracker_id") ? fields.tracker_id : r.tracker_id,
      job_id: has("job_id") ? fields.job_id : has("tracker_id") ? null : r.job_id,
      role: r.role,
    }, ctx.apps);
    const { folder, ...rest } = place;
    Object.assign(r, rest);
    moveFiles(root, r, folder);
  }
  let refetched = null;
  if (fields.refetch) {
    // Re-read a link: a new page snapshot (or the file, if the link now serves one). The title stays.
    if (!r.url) throw new MaterialError("Only a link can be fetched again.");
    if (r.file_path) throw new MaterialError("That material already has its file.");
    refetched = await fetchInto(root, doc, r, { snapshot: true, ...ctx });
  }
  let duplicate = false;
  if (fields.bytes) {
    if (r.file_path) throw new MaterialError("That material already has a file. Add the new file as its own material.");
    const stored = await storeFile(root, doc, r, fields.bytes, fields.filename, ctx);
    if (stored.duplicate) duplicate = stored.duplicate.id;
    else if (["link", "article", "note"].includes(r.kind)) r.kind = guessKind({ mime: r.mime, hasFile: true });
  }
  r.updated_at = (ctx.now ?? new Date()).toISOString();
  writeIndex(root, doc);
  return { item: publicMaterial(r), ...(duplicate ? { duplicate_of: duplicate } : {}), ...(refetched ? { fetch: refetched } : {}) };
}

/** Soft delete: files move to _trash/, the record keeps deleted_at (and its task links, for history). */
export function removeMaterial(root, id, { now = new Date(), via = "dashboard" } = {}) {
  const doc = readIndex(root);
  const r = findLive(doc, id);
  for (const key of ["file_path", "extracted_text_path"]) {
    if (!r[key]) continue;
    const from = inside(root, r[key]);
    const to = inside(root, `${TRASH}/${path.basename(r[key])}`);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (fs.existsSync(from)) fs.renameSync(from, to);
    r[key] = `${TRASH}/${path.basename(r[key])}`;
  }
  Object.assign(r, { deleted_at: now.toISOString(), deleted_via: via });
  writeIndex(root, doc);
  return publicMaterial(r);
}

/** Every task id in the study plan (archived ones too), from data/study/days.md. */
export async function studyTaskIds(root) {
  const { parseDays } = await import("./hunt-study-days.mjs");
  let md = "";
  try { md = fs.readFileSync(path.join(root, "data", "study", "days.md"), "utf8"); } catch { /* no plan */ }
  const ids = new Map();
  for (const d of parseDays(md).days) for (const i of [...d.items, ...(d.archived ?? [])]) ids.set(i.id, { day: d.fast ? `ft${d.n}` : d.n, text: i.text });
  return ids;
}

/**
 * Link a study task to a material. The link is stored once, on the material
 * (linked_task_ids); the plan side is derived from it (taskMaterials), so the two can't drift.
 * An unread material becomes in_plan.
 */
export async function linkTask(root, materialId, taskId, ctx = {}) {
  const tasks = ctx.taskIds ?? await studyTaskIds(root);
  const t = String(taskId ?? "").trim();
  if (!tasks.has(t)) throw new MaterialError(`No study task "${t}". Use get_study_plan for task ids.`, 404);
  const doc = readIndex(root);
  const r = findLive(doc, materialId);
  r.linked_task_ids ??= [];
  const added = !r.linked_task_ids.includes(t);
  if (added) r.linked_task_ids.push(t);
  if (r.status === "unread") r.status = "in_plan";
  r.updated_at = (ctx.now ?? new Date()).toISOString();
  writeIndex(root, doc);
  return { item: publicMaterial(r), task: { id: t, ...tasks.get(t) }, added };
}

/** Remove a link; a material left with no task goes back from in_plan to unread. */
export function unlinkTask(root, materialId, taskId, { now = new Date() } = {}) {
  const doc = readIndex(root);
  const r = findLive(doc, materialId);
  const t = String(taskId ?? "").trim();
  const had = (r.linked_task_ids ?? []).includes(t);
  r.linked_task_ids = (r.linked_task_ids ?? []).filter((x) => x !== t);
  if (!r.linked_task_ids.length && r.status === "in_plan") r.status = "unread";
  r.updated_at = now.toISOString();
  writeIndex(root, doc);
  return { item: publicMaterial(r), removed: had };
}

// ── chunked upload ───────────────────────────────────────────────────────────

const uploadDir = (root, id) => {
  if (!UPLOAD_ID_RE.test(String(id ?? ""))) throw new MaterialError("upload_id must be 6-64 letters, digits, - or _ (pick one and reuse it for every chunk).");
  return path.join(materialsDir(root), UPLOADS, id);
};

function sweepUploads(root, nowMs) {
  const base = path.join(materialsDir(root), UPLOADS);
  let names = [];
  try { names = fs.readdirSync(base); } catch { return; }
  for (const n of names) {
    try { if (nowMs - fs.statSync(path.join(base, n)).mtimeMs > UPLOAD_TTL_MS) fs.rmSync(path.join(base, n), { recursive: true, force: true }); } catch { /* next */ }
  }
}

/** Store chunk index (0-based) of total. Chunks can arrive in any order and be re-sent. */
export function uploadChunk(root, { upload_id, index, total, bytes }, { maxBytes = maxMaterialBytes(), now = new Date() } = {}) {
  const dir = uploadDir(root, upload_id);
  const i = Number(index), n = Number(total);
  if (!Number.isInteger(n) || n < 1 || n > 10000) throw new MaterialError("total must be the number of chunks (1 or more).");
  if (!Number.isInteger(i) || i < 0 || i >= n) throw new MaterialError(`index must be 0..${n - 1}.`);
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
  if (!b.length) throw new MaterialError("The chunk is empty.");
  if (b.length > CHUNK_MAX_BYTES) throw new MaterialError(`A chunk can be at most ${CHUNK_MAX_BYTES / 1024} KB (about 200 KB is best).`, 413);
  sweepUploads(root, now.getTime());
  fs.mkdirSync(dir, { recursive: true });
  const metaFile = path.join(dir, "meta.json");
  let meta = null;
  try { meta = JSON.parse(fs.readFileSync(metaFile, "utf8")); } catch { /* first chunk */ }
  if (meta && meta.total !== n) throw new MaterialError(`This upload was started with total ${meta.total}; start a new upload_id to change it.`);
  if (!meta) { meta = { total: n, started_at: now.toISOString() }; atomicWrite(metaFile, JSON.stringify(meta)); }
  atomicWrite(path.join(dir, `part-${String(i).padStart(5, "0")}`), b);
  const parts = fs.readdirSync(dir).filter((f) => f.startsWith("part-"));
  const size = parts.reduce((s, f) => s + fs.statSync(path.join(dir, f)).size, 0);
  if (size > maxBytes) { fs.rmSync(dir, { recursive: true, force: true }); throw new MaterialError(`The upload passed the ${Math.round(maxBytes / 1048576)} MB limit and was dropped.`, 413); }
  const have = new Set(parts.map((f) => Number(f.slice(5))));
  const missing = [];
  for (let k = 0; k < n && missing.length < 50; k++) if (!have.has(k)) missing.push(k);
  return { upload_id, received: have.size, total: n, bytes_so_far: size, missing };
}

/** Join every chunk, check the sha256, then add (or fill material_id's missing file). */
export async function finishUpload(root, { upload_id, sha256: want, material_id = null, ...fields }, ctx = {}) {
  const dir = uploadDir(root, upload_id);
  let meta;
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8")); } catch { throw new MaterialError(`No upload "${upload_id}" (it may have expired after 24 h). Send the chunks again.`, 404); }
  const bufs = [];
  for (let k = 0; k < meta.total; k++) {
    const f = path.join(dir, `part-${String(k).padStart(5, "0")}`);
    if (!fs.existsSync(f)) throw new MaterialError(`Chunk ${k} of ${meta.total} is missing; send it, then finish again.`);
    bufs.push(fs.readFileSync(f));
  }
  const bytes = Buffer.concat(bufs);
  const got = sha256(bytes);
  if (!/^[0-9a-f]{64}$/i.test(String(want ?? ""))) throw new MaterialError("sha256 must be the file's 64-character hex SHA-256.");
  if (got !== String(want).toLowerCase()) throw new MaterialError(`sha256 mismatch: the joined ${bytes.length} bytes hash to ${got}. Re-send the chunks (same upload_id) and finish again.`, 422);
  const out = material_id ? await updateMaterial(root, material_id, { bytes, filename: fields.filename }, ctx) : await addMaterial(root, { ...fields, bytes }, ctx);
  fs.rmSync(dir, { recursive: true, force: true });
  return { ...out, size: bytes.length, sha256: got };
}

// ── inbox ────────────────────────────────────────────────────────────────────

/**
 * File everything in inbox/ into the library. Per file, in order: its sidecar "<name>.json"
 * ({ material_id } or { company, tracker_id, job_id, title, source, kind, tags, summary }),
 * else a record awaiting a file of that exact name, else the defaults passed in. Imported files
 * leave the inbox (the stored copy is the file); sidecars and duplicates go to _trash/.
 * only: limit to these file names.
 */
export async function importInbox(root, { defaults = {}, only = null } = {}, ctx = {}) {
  const inbox = path.join(materialsDir(root), INBOX);
  const names = inboxFiles(root).filter((n) => !only || only.includes(n));
  const results = [];
  const toTrash = (from, sub) => {
    const to = path.join(materialsDir(root), TRASH, sub, `${Date.now()}-${path.basename(from)}`);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
  };
  for (const name of names) {
    const file = path.join(inbox, name);
    const sideFile = [`${file}.json`, file.replace(/\.[^.]+$/, ".json")].find((f) => f !== file && fs.existsSync(f)) ?? null;
    let side = {};
    if (sideFile) {
      try { side = JSON.parse(fs.readFileSync(sideFile, "utf8")) ?? {}; } catch { results.push({ file: name, result: "skipped", reason: `${path.basename(sideFile)} is not valid JSON` }); continue; }
    }
    try {
      const bytes = fs.readFileSync(file);
      const doc = readIndex(root);
      const waiting = side.material_id ? null : doc.items.find((r) => !r.deleted_at && !r.file_path && r.awaiting_file && r.awaiting_file.toLowerCase() === name.toLowerCase());
      const target = side.material_id ?? waiting?.id ?? null;
      let out;
      if (target) out = await updateMaterial(root, target, { bytes, filename: name }, ctx);
      else {
        const f = { ...defaults, ...side };
        if (!f.company && !f.tracker_id) { results.push({ file: name, result: "skipped", reason: "needs a company or tracker_id (add a sidecar JSON or pass them)" }); continue; }
        out = await addMaterial(root, { ...f, title: f.title || name.replace(/\.[^.]+$/, ""), bytes, filename: name }, ctx);
      }
      const dupOf = out.duplicate ? out.item.id : out.duplicate_of ?? null;
      if (dupOf) { toTrash(file, "inbox-duplicates"); results.push({ file: name, result: "duplicate", material_id: dupOf }); }
      else { fs.rmSync(file); results.push({ file: name, result: target ? "filled" : "added", material_id: out.item.id, title: out.item.title, folder: path.posix.dirname(out.item.file_path), text_chars: out.item.text_chars }); }
      if (sideFile) toTrash(sideFile, "inbox-sidecars");
    } catch (e) {
      results.push({ file: name, result: "skipped", reason: e instanceof MaterialError ? e.message : "could not be imported" });
      if (!(e instanceof MaterialError)) console.error("[study-materials inbox]", e);
    }
  }
  return { imported: results.filter((r) => r.result === "added" || r.result === "filled").length, results, left_in_inbox: inboxFiles(root) };
}

// ── one dispatcher for the route (and the MCP test stand-in) ─────────────────

/**
 * JSON ops: add, update, remove, link, unlink, finish_upload, import_inbox.
 * (Chunks and raw file uploads carry bytes, so the route passes those separately.)
 */
export async function applyMaterialOp(root, body, ctx = {}) {
  const b = body ?? {};
  const via = typeof b.via === "string" && b.via.trim() ? b.via.trim().slice(0, 40) : "dashboard";
  switch (b.op) {
    case "add": return addMaterial(root, b, ctx);
    case "update": return updateMaterial(root, String(b.id ?? ""), b.fields ?? {}, ctx);
    case "remove": return { removed: removeMaterial(root, String(b.id ?? ""), { via, now: ctx.now }) };
    case "link": return linkTask(root, String(b.id ?? ""), b.task_id, ctx);
    case "unlink": return unlinkTask(root, String(b.id ?? ""), b.task_id, ctx);
    case "finish_upload": return finishUpload(root, b, ctx);
    case "import_inbox": return importInbox(root, { defaults: b.defaults ?? {}, only: Array.isArray(b.files) ? b.files.map(String) : null }, ctx);
    default: throw new MaterialError(`Unknown op "${String(b.op)}".`);
  }
}
