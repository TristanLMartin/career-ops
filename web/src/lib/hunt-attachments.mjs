// hunt: files attached to a job (a JD from a recruiter, a one-pager, an offer letter), kept
// next to the job's data and shown on its page. One storage module for the dashboard routes and
// the career-ops MCP server (which imports this file read-only and writes through the routes).
//
// Layout: data/attachments/<entry key>/
//   manifest.json   { version, key, aliases, files: [record] }
//   <id>-<name>     the stored bytes
//   .trash/         soft-deleted files (the record stays in the manifest with deleted_at)
//
// Entry key: "t<N>" for a tracker row, else "j<id>" (the posting URL's job id) for a posting
// with no tracker row yet. A key alone is not stable (dedup-tracker deletes the duplicate row,
// a repost gets a new URL), so each manifest also records aliases and a page shows every
// folder whose aliases match it: a shared posting URL (a group leader's page includes its
// members' URLs), the same tracker number at the same company, or the same company and exact
// role title (dedup-tracker's own merge test). Files follow a posting into the tracker, through
// a tracker merge, and through a re-scan that changes the group leader.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { keyOf } from "./hunt-job-pay.mjs";

export const ATTACH_DIR = path.join("data", "attachments");
export const DEFAULT_MAX_MB = 25;
export const KEY_RE = /^(t\d{1,6}|j[0-9a-f]{9})$/;
export const FILE_ID_RE = /^a[0-9a-f]{12}$/;
const MAX_LABEL = 200;
const MAX_NAME = 200;
const MAX_DOCX_XML = 50 * 1024 * 1024; // decompressed word/document.xml (zip-bomb guard)
const MAX_PDF_PAGES = 200;

export class AttachmentError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

/** Upload cap in bytes: CAREER_OPS_ATTACHMENT_MAX_MB (default 25, at most 200). */
export function maxAttachmentBytes(env = process.env) {
  const mb = Number(env?.CAREER_OPS_ATTACHMENT_MAX_MB);
  return Math.round((Number.isFinite(mb) && mb > 0 ? Math.min(mb, 200) : DEFAULT_MAX_MB) * 1024 * 1024);
}

const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");
/** The dashboard's / MCP's job id for a posting URL (the enrich key). */
export const jobIdOf = (url) => "j" + sha256(String(url)).slice(0, 9);
const normN = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");
const normCompany = (c) => String(c ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
/** dedup-tracker's identity: same company and the same role title, case/space-insensitive. */
export function entryIdentity(company, role) {
  const co = normCompany(company);
  const r = String(role ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  return co && r ? `${co}|${r}` : null;
}

// ── types ────────────────────────────────────────────────────────────────────

export const TYPES = {
  pdf: { mime: "application/pdf", ext: ["pdf"], kind: "pdf" },
  png: { mime: "image/png", ext: ["png"], kind: "image" },
  jpeg: { mime: "image/jpeg", ext: ["jpg", "jpeg"], kind: "image" },
  webp: { mime: "image/webp", ext: ["webp"], kind: "image" },
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ext: ["docx"], kind: "docx" },
  md: { mime: "text/markdown", ext: ["md", "markdown"], kind: "markdown" },
  txt: { mime: "text/plain", ext: ["txt"], kind: "text" },
};
export const ALLOWED_TYPES_TEXT = "PDF, PNG, JPG, WebP, TXT, MD or DOCX";
const KIND_OF_MIME = Object.fromEntries(Object.values(TYPES).map((t) => [t.mime, t.kind]));
export const kindOf = (mime) => KIND_OF_MIME[mime] ?? null;

const extOf = (name) => { const m = /\.([A-Za-z0-9]{1,10})$/.exec(String(name ?? "")); return m ? m[1].toLowerCase() : ""; };
const startsWith = (b, bytes, at = 0) => b.length >= at + bytes.length && bytes.every((x, i) => b[at + i] === x);
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));

function zipNames(b) {
  const names = new Map();
  try {
    // Lists entries without inflating any (filter returns false).
    unzipSyncLazy()(b, { filter(f) { names.set(f.name, f.originalSize); return false; } });
  } catch { return null; }
  return names;
}
let fflate = null;
async function loadFflate() { fflate ??= await import("fflate"); return fflate; }
function unzipSyncLazy() {
  if (!fflate) throw new Error("fflate not loaded");
  return fflate.unzipSync;
}

/**
 * The type from the file's bytes (the name only picks between TXT and MD, which have no magic
 * number). Returns a TYPES key, or throws AttachmentError for anything not allowed: HTML, SVG,
 * XML, scripts, macro-enabled Word files, other zips, other binaries.
 */
export async function sniffType(bytes, filename = "") {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (!b.length) throw new AttachmentError("The file is empty.");
  if (b.subarray(0, 1024).includes(Buffer.from("%PDF-"))) return "pdf";
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith(b, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(b, ascii("RIFF")) && startsWith(b, ascii("WEBP"), 8)) return "webp";
  if (startsWith(b, [0x50, 0x4b, 0x03, 0x04])) {
    await loadFflate();
    const names = zipNames(b);
    if (names?.has("word/document.xml") && names.has("[Content_Types].xml")) {
      if ([...names.keys()].some((n) => /vbaProject\.bin$/i.test(n))) throw new AttachmentError("Macro-enabled Word files are not allowed.");
      return "docx";
    }
    throw new AttachmentError(`Only ${ALLOWED_TYPES_TEXT} files can be attached (that is a zip archive).`);
  }
  // Text: valid UTF-8, no NUL bytes, and not markup a browser would run.
  if (b.includes(0)) throw new AttachmentError(`Only ${ALLOWED_TYPES_TEXT} files can be attached.`);
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(b); } catch {
    throw new AttachmentError(`Only ${ALLOWED_TYPES_TEXT} files can be attached (text must be UTF-8).`);
  }
  if (/^﻿?\s*<(!doctype|html|head|body|svg|\?xml|script|iframe|object|embed)\b/i.test(text)) {
    throw new AttachmentError("HTML, SVG and XML files are not allowed. Save it as PDF or TXT first.");
  }
  const ext = extOf(filename);
  if (TYPES.md.ext.includes(ext)) return "md";
  if (ext === "" || TYPES.txt.ext.includes(ext)) return "txt";
  throw new AttachmentError(`Only ${ALLOWED_TYPES_TEXT} files can be attached (".${ext}" is not one).`);
}

// ── names ────────────────────────────────────────────────────────────────────

/**
 * A display filename safe to store in the manifest: the last path part only (no directories,
 * so "../../x" is "x"), no control characters, no leading dots, at most 200 characters with
 * the extension kept. Never empty.
 */
export function sanitizeFilename(name) {
  let s = String(name ?? "").normalize("NFC");
  s = s.split(/[\\/]/).pop() ?? "";
  s = s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/[<>:"|?*]/g, "_").replace(/\s+/g, " ").trim();
  s = s.replace(/^[.\s]+/, "").replace(/[.\s]+$/, "");
  if (!s) s = "file";
  if (s.length > MAX_NAME) {
    const ext = extOf(s);
    const keep = ext ? `.${ext}` : "";
    s = s.slice(0, MAX_NAME - keep.length).trimEnd() + keep;
  }
  return s;
}

/** The display name with the extension made to match the sniffed type ("resume" -> "resume.pdf"). */
export function nameForType(name, typeKey) {
  const t = TYPES[typeKey];
  const ext = extOf(name);
  if (t.ext.includes(ext)) return name;
  const otherAllowed = Object.values(TYPES).some((x) => x.ext.includes(ext));
  return `${otherAllowed ? name.slice(0, -(ext.length + 1)) : name}.${t.ext[0]}`;
}

/** On-disk name: "<id>-<ascii slug>"; the id keeps it unique, the slug keeps it readable. */
function storedName(id, display) {
  const slug = display.normalize("NFKD").replace(/[^\x20-\x7e]/g, "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+/, "").slice(-80) || "file";
  return `${id}-${slug}`;
}

function cleanLabel(label) {
  if (label == null) return null;
  const s = String(label).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_LABEL);
  return s || null;
}

// ── entries ──────────────────────────────────────────────────────────────────

/**
 * The attachment entry for a job page.
 * @param {{ tracker?: string | number | null, url?: string | null }} ref  a tracker number and/or a posting URL
 * @param {{ apps?: Array<Record<string, any>>, jobs?: Record<string, any> }} data  parsed tracker rows and enrich jobs
 * @returns {null | { key: string, tracker: string | null, url: string | null, company: string, role: string, aliases: { tracker: string | null, company: string, role: string, urls: string[], identity: string | null } }}
 */
export function resolveEntry(ref, { apps = [], jobs = {} } = {}) {
  let app = null;
  if (ref?.tracker != null && String(ref.tracker).trim()) {
    const n = normN(ref.tracker);
    if (!/^\d{1,6}$/.test(n)) return null;
    app = apps.find((a) => normN(a.n) === n) ?? null;
    if (!app) return null;
  }
  let url = null;
  if (ref?.url) {
    url = String(ref.url).trim();
    if (!/^https?:\/\//i.test(url)) return null;
  }
  const wanted = new Set([url, app?.url, app?.applyLink].map(keyOf).filter(Boolean));
  let rowUrl = null;
  for (const u of Object.keys(jobs)) if (wanted.has(keyOf(u))) { rowUrl = u; break; }
  if (!rowUrl) for (const [u, r] of Object.entries(jobs)) if ((r?.groupUrls ?? []).some((g) => wanted.has(keyOf(g)))) { rowUrl = u; break; }
  if (!rowUrl && app) for (const [u, r] of Object.entries(jobs)) if (r?.report?.tracker != null && normN(r.report.tracker) === normN(app.n)) { rowUrl = u; break; }
  const row = rowUrl ? jobs[rowUrl] : null;
  if (!app && row?.report?.tracker != null) app = apps.find((a) => normN(a.n) === normN(row.report.tracker)) ?? null;
  if (!app && !url && !rowUrl) return null;
  // A posting's own URL keys it; a URL that is only a group member's keys by that URL too.
  const postingUrl = url && Object.prototype.hasOwnProperty.call(jobs, url) ? url : url ?? rowUrl;
  const company = String(app?.company ?? row?.company ?? "").trim();
  const role = String(app?.role ?? row?.displayRole ?? row?.role ?? "").trim();
  const urls = new Set([...wanted, keyOf(rowUrl), keyOf(postingUrl)].filter(Boolean));
  // The group leader's page stands for the whole group (one row on the Jobs list).
  if (row && row.groupLeader !== false) for (const g of row.groupUrls ?? []) { const k = keyOf(g); if (k) urls.add(k); }
  const tracker = app ? normN(app.n) : null;
  return {
    key: tracker ? `t${tracker}` : jobIdOf(postingUrl),
    tracker,
    url: postingUrl ?? null,
    company,
    role,
    aliases: { tracker, company, role, urls: [...urls].sort(), identity: entryIdentity(company, role) },
  };
}

const attachRoot = (root) => path.join(root, ATTACH_DIR);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };

function writeAtomic(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

/** Every folder's manifest: [{ key, dir, m }]. Folders with a bad name or manifest are skipped. */
export function readManifests(root) {
  const base = attachRoot(root);
  let names = [];
  try { names = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory() && KEY_RE.test(d.name)).map((d) => d.name); } catch { return []; }
  const out = [];
  for (const key of names) {
    const dir = path.join(base, key);
    const m = readJson(path.join(dir, "manifest.json"));
    if (m && Array.isArray(m.files)) out.push({ key, dir, m });
  }
  return out;
}

function companiesAgree(a, b) {
  const x = normCompany(a), y = normCompany(b);
  return !x || !y || x === y;
}

/** True when a folder's manifest belongs to this entry (see the header). */
export function folderMatches(m, entry) {
  const a = m?.aliases ?? {};
  if ((m.key === entry.key || (entry.tracker && a.tracker === entry.tracker)) && companiesAgree(a.company, entry.company)) return true;
  if (entry.aliases.identity && a.identity === entry.aliases.identity) return true;
  const mine = new Set(entry.aliases.urls);
  return (a.urls ?? []).some((u) => mine.has(u));
}

/** Live (or all) records for an entry, oldest first, each with entry_key (its folder). */
export function listAttachments(root, entry, { includeDeleted = false } = {}) {
  const out = [];
  for (const { key, m } of readManifests(root)) {
    if (!folderMatches(m, entry)) continue;
    for (const r of m.files) {
      if (!includeDeleted && r.deleted_at) continue;
      const fromRole = m.aliases?.role && entry.role && m.aliases.role.toLowerCase() !== entry.role.toLowerCase() ? m.aliases.role : null;
      out.push({ ...r, entry_key: key, ...(fromRole ? { from_role: fromRole } : {}) });
    }
  }
  return out.sort((x, y) => String(x.added_at).localeCompare(String(y.added_at)));
}

/**
 * Store one file for an entry. Same bytes already attached (live) to the entry: returns that
 * record with duplicate: true and writes nothing.
 * @param {string} root
 * @param {any} entry  from resolveEntry
 * @param {{ filename: string, bytes: Buffer | Uint8Array, label?: string | null, source?: string, maxBytes?: number, now?: Date }} opts
 * @returns {Promise<{ record: Record<string, any>, duplicate: boolean }>}
 */
export async function addAttachment(root, entry, { filename, bytes, label = null, source = "dashboard", maxBytes = maxAttachmentBytes(), now = new Date() }) {
  if (!entry || !KEY_RE.test(entry.key)) throw new AttachmentError("Unknown job.", 404);
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
  if (b.length > maxBytes) throw new AttachmentError(`That file is ${(b.length / 1048576).toFixed(1)} MB; the limit is ${Math.round(maxBytes / 1048576)} MB.`, 413);
  const typeKey = await sniffType(b, filename);
  const display = nameForType(sanitizeFilename(filename), typeKey);
  const hash = sha256(b);
  const existing = listAttachments(root, entry).find((r) => r.sha256 === hash);
  if (existing) return { record: existing, duplicate: true };

  const dir = path.join(attachRoot(root), entry.key);
  fs.mkdirSync(dir, { recursive: true });
  const mfile = path.join(dir, "manifest.json");
  const m = readJson(mfile) ?? { version: 1, key: entry.key, aliases: {}, files: [] };
  // Aliases only grow: a URL or identity this folder answered to keeps working.
  const old = m.aliases ?? {};
  m.aliases = {
    tracker: entry.tracker ?? old.tracker ?? null,
    company: entry.company || old.company || "",
    role: entry.role || old.role || "",
    urls: [...new Set([...(old.urls ?? []), ...entry.aliases.urls])].sort(),
    identity: entry.aliases.identity ?? old.identity ?? null,
  };
  let id;
  do { id = "a" + crypto.randomBytes(6).toString("hex"); } while (m.files.some((r) => r.id === id));
  const stored = storedName(id, display);
  writeAtomic(path.join(dir, stored), b);
  const record = {
    id, filename: display, stored, mime: TYPES[typeKey].mime, size: b.length, sha256: hash,
    added_at: now.toISOString(), source: source === "mcp" ? "mcp" : "dashboard",
    ...(cleanLabel(label) ? { label: cleanLabel(label) } : {}),
  };
  m.files.push(record);
  writeAtomic(mfile, JSON.stringify(m, null, 1) + "\n");
  return { record: { ...record, entry_key: entry.key }, duplicate: false };
}

/** Soft delete: the file moves to <folder>/.trash/, the record keeps deleted_at. */
export function removeAttachment(root, entry, fileId, { via = "dashboard", now = new Date() } = {}) {
  if (!FILE_ID_RE.test(String(fileId ?? ""))) throw new AttachmentError("Unknown file id.", 404);
  for (const { dir, m } of readManifests(root)) {
    if (!folderMatches(m, entry)) continue;
    const r = m.files.find((x) => x.id === fileId);
    if (!r) continue;
    if (r.deleted_at) throw new AttachmentError("That file was already removed.", 404);
    const trash = path.join(dir, ".trash");
    fs.mkdirSync(trash, { recursive: true });
    const from = path.join(dir, r.stored);
    if (fs.existsSync(from)) fs.renameSync(from, path.join(trash, r.stored));
    r.deleted_at = now.toISOString();
    r.deleted_via = via === "mcp" ? "mcp" : "dashboard";
    writeAtomic(path.join(dir, "manifest.json"), JSON.stringify(m, null, 1) + "\n");
    return { ...r };
  }
  throw new AttachmentError("Unknown file id.", 404);
}

/**
 * One live file by folder key and id, for serving: { record, file }. Refuses bad keys/ids and
 * any path that resolves outside data/attachments.
 */
export function readAttachment(root, entryKey, fileId) {
  if (!KEY_RE.test(String(entryKey ?? "")) || !FILE_ID_RE.test(String(fileId ?? ""))) throw new AttachmentError("Not found.", 404);
  const base = attachRoot(root);
  const dir = path.join(base, entryKey);
  const m = readJson(path.join(dir, "manifest.json"));
  const r = m?.files?.find((x) => x.id === fileId && !x.deleted_at);
  if (!r || typeof r.stored !== "string" || r.stored !== path.basename(r.stored)) throw new AttachmentError("Not found.", 404);
  const file = path.join(dir, r.stored);
  let real;
  try { real = fs.realpathSync(file); } catch { throw new AttachmentError("Not found.", 404); }
  const realBase = fs.realpathSync(base);
  if (!real.startsWith(realBase + path.sep) || !fs.statSync(real).isFile()) throw new AttachmentError("Not found.", 404);
  return { record: { ...r, entry_key: entryKey }, file: real };
}

/** The record for one of an entry's live files (any matching folder), or null. */
export function findAttachment(root, entry, fileId) {
  return listAttachments(root, entry).find((r) => r.id === fileId) ?? null;
}

// ── list badges ──────────────────────────────────────────────────────────────

/**
 * A counter for list rows: count({ tracker, company, role, urls }) = live files attached to
 * that job (same matching as a job page; each folder counted once).
 */
/**
 * @param {string} root
 * @returns {(row?: { tracker?: string | number | null, company?: string, role?: string, urls?: Array<string | null | undefined> }) => number}
 */
export function attachmentCounter(root) {
  const folders = readManifests(root)
    .map(({ key, m }) => ({ key, m, live: m.files.filter((r) => !r.deleted_at).length }))
    .filter((f) => f.live > 0);
  return ({ tracker = null, company = "", role = "", urls = [] } = {}) => {
    if (!folders.length) return 0;
    const n = tracker != null && String(tracker).trim() ? normN(tracker) : null;
    const entry = {
      key: n ? `t${n}` : "", tracker: n, company, role,
      aliases: { urls: urls.map((u) => keyOf(u)).filter(Boolean), identity: entryIdentity(company, role) },
    };
    return folders.reduce((sum, f) => sum + (folderMatches(f.m, entry) ? f.live : 0), 0);
  };
}

// ── text ─────────────────────────────────────────────────────────────────────

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (all, e) => {
    const k = e.toLowerCase();
    if (k === "amp") return "&"; if (k === "lt") return "<"; if (k === "gt") return ">";
    if (k === "quot") return '"'; if (k === "apos") return "'";
    const cp = k.startsWith("#x") ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    try { return String.fromCodePoint(cp); } catch { return ""; }
  });
}

/** Plain text of a .docx (word/document.xml): paragraphs, tabs and line breaks kept. */
export async function docxText(bytes) {
  const { unzipSync, strFromU8 } = await loadFflate();
  let xml = null;
  const out = unzipSync(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes), {
    filter(f) {
      if (f.name !== "word/document.xml") return false;
      if (f.originalSize > MAX_DOCX_XML) throw new AttachmentError("That Word file is too large to read.");
      return true;
    },
  });
  xml = out["word/document.xml"] ? strFromU8(out["word/document.xml"]) : null;
  if (xml == null) throw new AttachmentError("That Word file has no document body.");
  const text = xml
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:(br|cr)\b[^>]*\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(text).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Plain text of a PDF with pdf.js (no rendering, no scripts, no font loading). */
export async function pdfText(bytes, { maxChars = Infinity } = {}) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: false, verbosity: 0 });
  try {
    const pdf = await task.promise;
    let text = "";
    const pages = Math.min(pdf.numPages, MAX_PDF_PAGES);
    for (let i = 1; i <= pages && text.length <= maxChars; i++) {
      const page = await pdf.getPage(i);
      const { items } = await page.getTextContent();
      text += items.map((it) => ("str" in it ? it.str + (it.hasEOL ? "\n" : " ") : "")).join("") + "\n\n";
      page.cleanup();
    }
    return { text: text.replace(/[ \t]+\n/g, "\n").trim(), pages: pdf.numPages };
  } catch (e) {
    if (e?.name === "PasswordException") throw new AttachmentError("That PDF is password protected.");
    throw new AttachmentError("That PDF could not be read.");
  } finally {
    await task.destroy();
  }
}

/**
 * Text for PDF / DOCX / TXT / MD, at most maxChars: { text, chars, truncated, pages? }.
 * Images (and anything else): { text: null, reason }.
 */
export async function extractText(file, mime, { maxChars = 20000 } = {}) {
  const kind = kindOf(mime);
  const bytes = Buffer.isBuffer(file) ? file : fs.readFileSync(file);
  let text, pages;
  if (kind === "pdf") ({ text, pages } = await pdfText(bytes, { maxChars }));
  else if (kind === "docx") text = await docxText(bytes);
  else if (kind === "text" || kind === "markdown") text = bytes.toString("utf8").replace(/^﻿/, "");
  else return { text: null, reason: kind === "image" ? "Images have no text to extract." : "No text for this type." };
  const truncated = text.length > maxChars;
  return { text: truncated ? text.slice(0, maxChars) : text, chars: text.length, truncated, ...(pages != null ? { pages } : {}) };
}

/** RFC 6266 Content-Disposition with an ASCII fallback and the UTF-8 name. */
export function contentDisposition(kind, filename) {
  const ascii = String(filename).normalize("NFKD").replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${kind === "inline" ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/** What get_job / list_files show for a record. */
export function publicRecord(r) {
  const out = { id: r.id, filename: r.filename, label: r.label ?? null, type: r.mime, size: r.size, added_at: r.added_at, source: r.source, sha256: r.sha256 };
  if (r.from_role) out.from_role = r.from_role;
  if (r.deleted_at) out.deleted_at = r.deleted_at;
  return out;
}
