// hunt: the reference library. Extra material about the candidate (small
// projects, write-ups, old resumes, performance notes) kept OUT of every evaluation and read
// only when tailoring a CV, cover letter or application answers.
//
//   <data root>/references/<slug>.md    one item: front matter (title, tags, summary, updated) + body
//   <data root>/references/INDEX.md     generated: one line per item, the only file a tailoring
//                                       run reads up front; it then opens the 2-4 items that fit
//   <data root>/references/.trash/      removed items (soft delete)
//
// Evaluations never read this folder (they read cv.md, modes/_profile.md and article-digest.md),
// so a big library does not make a Sonnet review dearer. The fact gates (verify-cv-facts.mjs,
// lib/hunt-tailor-fact-gate.mjs) treat every item as a source, so a fact copied from an item
// passes like one copied from cv.md. Item text is the candidate's own material, not posting data.
// One write path: the dashboard (/api/profile/references) and the career-ops MCP server.
import fs from "node:fs";
import path from "node:path";

export const REFERENCES_DIR = "references";
export const INDEX_FILE = "INDEX.md";
export const MAX_REFERENCE_CHARS = 60000;
export const MAX_REFERENCES = 500;
const RESERVED = new Set(["index", "readme"]);

export class ReferenceError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export const referencesDir = (root) => path.join(root, REFERENCES_DIR);

/** "Payments CLI (2023)!" -> "payments-cli-2023". */
export function slugify(s) {
  return String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;
function checkSlug(slug) {
  if (!SLUG_RE.test(String(slug ?? "")) || RESERVED.has(slug)) throw new ReferenceError(`Bad reference id "${slug}". Use list_references for ids.`, 404);
  return slug;
}

const oneLine = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
function cleanTags(tags) {
  const list = Array.isArray(tags) ? tags : String(tags ?? "").split(",");
  return [...new Set(list.map((t) => oneLine(t, 40).toLowerCase().replace(/[[\]",]/g, "")).filter(Boolean))].slice(0, 12);
}

/** Front matter + body -> { title, tags, summary, updated, body }. Tolerates a file with no front matter. */
export function parseReference(text) {
  const s = String(text ?? "").replace(/^﻿/, "");
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(s);
  const meta = {};
  if (m) {
    for (const line of m[1].split("\n")) {
      const kv = /^([a-z_]+):\s*(.*)$/.exec(line);
      if (kv) meta[kv[1]] = kv[2].trim();
    }
  }
  const unq = (v) => String(v ?? "").replace(/^"(.*)"$/, "$1").replace(/\\"/g, '"');
  const tags = meta.tags ? cleanTags(meta.tags.replace(/^\[|\]$/g, "").split(",").map(unq)) : [];
  return { title: unq(meta.title), tags, summary: unq(meta.summary), updated: unq(meta.updated) || null, body: (m ? s.slice(m[0].length) : s).trim() };
}

const q = (v) => `"${String(v).replace(/"/g, '\\"')}"`;
export function formatReference({ title, tags = [], summary = "", updated, body }) {
  return `---\ntitle: ${q(title)}\ntags: [${tags.map(q).join(", ")}]\nsummary: ${q(summary)}\nupdated: ${updated}\n---\n\n${String(body).trim()}\n`;
}

function itemFiles(root) {
  let names = [];
  try { names = fs.readdirSync(referencesDir(root)); } catch { return []; }
  return names.filter((n) => n.endsWith(".md") && !RESERVED.has(n.slice(0, -3).toLowerCase())).sort();
}

/** Every item's metadata (no body), newest first. */
export function listReferences(root) {
  const out = [];
  for (const name of itemFiles(root)) {
    const file = path.join(referencesDir(root), name);
    let text = "";
    try { text = fs.readFileSync(file, "utf8"); } catch { continue; }
    const r = parseReference(text);
    out.push({ id: name.slice(0, -3), title: r.title || name.slice(0, -3), tags: r.tags, summary: r.summary, updated: r.updated, chars: r.body.length });
  }
  return out.sort((a, b) => String(b.updated ?? "").localeCompare(String(a.updated ?? "")) || a.id.localeCompare(b.id));
}

/** One item with its body, or null. */
export function readReference(root, id) {
  checkSlug(id);
  let text;
  try { text = fs.readFileSync(path.join(referencesDir(root), `${id}.md`), "utf8"); } catch { return null; }
  const r = parseReference(text);
  return { id, ...r, title: r.title || id, chars: r.body.length };
}

/** Absolute paths of every item, for the fact gates. */
export function referenceFactFiles(root) {
  return itemFiles(root).map((n) => path.join(referencesDir(root), n));
}

/** The index a tailoring run reads first: one line per item. */
export function renderIndex(items) {
  const head = "# Reference library index\n\nGenerated; do not edit. One line per item: `id` - title [tags] - summary. Open references/<id>.md for the full text.\n";
  if (!items.length) return `${head}\n(empty)\n`;
  return `${head}\n${items.map((r) => `- \`${r.id}\` - ${oneLine(r.title, 120)}${r.tags.length ? ` [${r.tags.join(", ")}]` : ""}${r.summary ? ` - ${oneLine(r.summary, 200)}` : ""}`).join("\n")}\n`;
}

export function writeIndex(root) {
  fs.mkdirSync(referencesDir(root), { recursive: true });
  const items = listReferences(root);
  fs.writeFileSync(path.join(referencesDir(root), INDEX_FILE), renderIndex(items));
  return items.length;
}

/**
 * Create or update one item. id: update that item (created if missing); without id, a new id
 * from the title (a clash gets -2, -3...). Omitted fields keep their stored values on update.
 * @param {string} root
 * @param {{ id?: string | null, title?: string, tags?: string | string[], summary?: string, body?: string }} fields
 * @param {Date} [now]
 */
export function saveReference(root, { id = /** @type {string | null} */ (null), title, tags, summary, body } = {}, now = new Date()) {
  const prev = id ? readReference(root, checkSlug(id)) : null;
  const t = oneLine(title ?? prev?.title, 160);
  if (!t) throw new ReferenceError("A reference needs a title.");
  const b = String(body ?? prev?.body ?? "").replace(/\r\n?/g, "\n").trim();
  if (!b) throw new ReferenceError("A reference needs some text.");
  if (b.length > MAX_REFERENCE_CHARS) throw new ReferenceError(`That text is ${b.length.toLocaleString("en-US")} characters; the limit is ${MAX_REFERENCE_CHARS.toLocaleString("en-US")}. Split it into smaller items.`, 413);
  let slug = id;
  if (!slug) {
    if (itemFiles(root).length >= MAX_REFERENCES) throw new ReferenceError(`The library is full (${MAX_REFERENCES} items).`, 409);
    const base = slugify(t) || "reference";
    slug = RESERVED.has(base) ? `${base}-item` : base;
    for (let n = 2; fs.existsSync(path.join(referencesDir(root), `${slug}.md`)); n++) slug = `${base.slice(0, 55)}-${n}`;
  }
  const item = {
    title: t,
    tags: tags === undefined ? prev?.tags ?? [] : cleanTags(tags),
    summary: oneLine(summary === undefined ? prev?.summary ?? "" : summary, 300),
    updated: now.toISOString(),
    body: b,
  };
  fs.mkdirSync(referencesDir(root), { recursive: true });
  const file = path.join(referencesDir(root), `${slug}.md`);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, formatReference(item), { mode: 0o600 });
  fs.renameSync(tmp, file);
  writeIndex(root);
  return { id: slug, created: !prev, ...item, chars: b.length };
}

/** Soft delete: the file moves to references/.trash/. */
export function removeReference(root, id) {
  checkSlug(id);
  const file = path.join(referencesDir(root), `${id}.md`);
  if (!fs.existsSync(file)) throw new ReferenceError(`No reference "${id}".`, 404);
  const trash = path.join(referencesDir(root), ".trash");
  fs.mkdirSync(trash, { recursive: true });
  fs.renameSync(file, path.join(trash, `${id}-${Date.now()}.md`));
  writeIndex(root);
  return { removed: id };
}

/** The tailoring prompt's instruction, or "" when the library is empty (no extra reads). */
export function referencesPromptLine(root) {
  if (!itemFiles(root).length) return "";
  return `Reference library: ${REFERENCES_DIR}/${INDEX_FILE} lists extra material from the candidate (smaller projects, write-ups, older roles), one line per item. Read that index, then open only the 2-4 items whose title, tags or summary fit this job (${REFERENCES_DIR}/<id>.md) and skip the rest. Use them like cv.md: as a source for projects and bullets, wording kept close to the item's own (the fact gate checks claims against cv.md, article-digest.md and these items). Never present an item as a job title or employer that cv.md does not list.`;
}
