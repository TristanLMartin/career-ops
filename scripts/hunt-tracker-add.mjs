#!/usr/bin/env node
// hunt-tracker-add: put a job straight into the tracker by hand.
// For jobs applied to outside the dashboard (a referral, a recruiter, a site the scanners never see),
// so the row can be tracked like any other. No posting fetch, no evaluation, zero AI tokens.
//
// 1. Duplicate check against the tracker with career-ops' own matcher
//    (precheck-duplicate.mjs findDuplicateCandidates: same posting URL, same company + title,
//    similar title). A similar title can be overridden with force; an exact match cannot.
// 2. Write through upstream's import path (import-tracker.mjs planImport + writeImport):
//    a reserved number, a headed tracker-addition TSV with score N/A, then merge-tracker.mjs.
//    Nothing here edits data/applications.md directly.
//
// Usage: echo '{"company":"","role":"","status":"Applied","date":"YYYY-MM-DD","url":"","location":"","notes":""}' \
//          | node scripts/hunt-tracker-add.mjs [--force]
//   prints, as its LAST line, one JSON object: {status: "added"|"duplicate"|"invalid"|"error", ...}
import { getCareerOpsRoot, resolveTrackerPath, resolveTrackerPathForWrite } from "../path-resolver.mjs";
import { isMainModule } from "../lib/is-main-module.mjs";
import { localToday } from "../lib/local-today.mjs";
import { findDuplicateCandidates, loadTrackerRows } from "../precheck-duplicate.mjs";
import { planImport, writeImport } from "../import-tracker.mjs";
import { loadCanonicalStates, resolveCanonicalState } from "../tracker-utils.mjs";
import { resolveColumns } from "../tracker-parse.mjs";
import { normalizeUrl } from "../url-key.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STATES_FILE = path.join(CODE_ROOT, "templates", "states.yml");

/** Statuses a hand-added row may start in: the Tracker page's (past Evaluated, not dropped). */
export const ADD_STATUSES = Object.freeze(["Speculative", "Applied", "Responded", "Assessment", "Interview", "Offer", "Hired", "Rejected"]);

const clean = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Validate and normalize the caller's fields. Returns {input} or {error}. */
export function readInput(raw, { states, today }) {
  const company = clean(raw?.company, 200);
  const role = clean(raw?.role, 300);
  const location = clean(raw?.location, 200);
  const notes = clean(raw?.notes, 300);
  const url = clean(raw?.url, 2000);
  const date = clean(raw?.date, 10) || today;
  if (!company || !role) return { error: "Company and role are both needed." };
  if ([company, role, location, notes, url].some((s) => s.includes("|"))) return { error: "Fields can't contain the | character." };
  if (url && !/^https?:\/\/[^\s/]+/i.test(url)) return { error: "The link must start with http:// or https://." };
  const status = resolveCanonicalState(clean(raw?.status, 40) || "Applied", states);
  if (!status || !ADD_STATUSES.includes(status)) return { error: `Status must be one of: ${ADD_STATUSES.join(", ")}.` };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
    return { error: "The date must be a real date as YYYY-MM-DD." };
  }
  if (date > today) return { error: "The date can't be in the future." };
  return { input: { company, role, status, date, url, location, notes } };
}

/** The Notes cell for a hand-added row. "applied YYYY-MM-DD" is what the Tracker reads as the applied date. */
export function handNotes({ status, date, notes }) {
  return ["added by hand", status !== "Speculative" ? `applied ${date}` : "", notes].filter(Boolean).join("; ");
}

/**
 * @param {object} raw  caller fields
 * @param {{root?: string, force?: boolean, today?: string}} [opts]
 */
export async function addTrackerEntry(raw, { root = getCareerOpsRoot(), force = false, today = localToday() } = {}) {
  const states = loadCanonicalStates(STATES_FILE);
  const { input, error } = readInput(raw, { states, today });
  if (error) return { status: "invalid", message: error };

  let trackerPath = resolveTrackerPath(root);
  if (!fs.existsSync(trackerPath)) return { status: "error", message: "No tracker file yet (data/applications.md)." };
  const tracker = loadTrackerRows(trackerPath) ?? [];

  const candidates = findDuplicateCandidates(tracker, { company: input.company, title: input.role, url: input.url });
  const strong = candidates.find((c) => c.reason === "url" || c.reason === "same-title" || c.reason === "req");
  const similar = candidates[0];
  if (strong || (similar && !force)) {
    const c = strong ?? similar;
    return { status: "duplicate", similar: !strong, reason: c.detail, match: { n: String(c.num), company: c.company, role: c.role, status: c.status } };
  }

  const lines = fs.readFileSync(trackerPath, "utf8").split(/\r?\n/);
  const colmap = resolveColumns(lines);
  const keepUrl = Boolean(input.url) && colmap?.url != null;
  const header = ["company", "role", "status", "date", "url", "location", "notes"];
  const row = [input.company, input.role, input.status, input.date, keepUrl ? input.url : "", input.location, ""];
  const plan = planImport([header, row], { states, trackerRows: tracker, today, dayFirst: false, source: "hand" });
  const entry = plan.entries[0];
  if (entry?.outcome === "tracked") {
    const hit = tracker.find((t) => String(t.num) === String(entry.trackedNum));
    return { status: "duplicate", similar: false, reason: "same company and role", match: { n: String(entry.trackedNum), company: hit?.company ?? input.company, role: hit?.role ?? input.role, status: hit?.status ?? "" } };
  }
  if (entry?.outcome !== "import") return { status: "error", message: `Couldn't plan the row (${entry?.outcome ?? "empty"}).` };
  entry.notes = handNotes({ ...input, notes: [input.notes, input.url && !keepUrl ? input.url : ""].filter(Boolean).join("; ") });

  const before = new Set(tracker.map((t) => String(t.num)));
  const code = await writeImport([entry], { colmap });
  const after = loadTrackerRows(trackerPath) ?? [];
  const urlKey = keepUrl ? normalizeUrl(input.url) : "";
  const added = after.filter((t) => !before.has(String(t.num)) && t.company === input.company && (urlKey ? normalizeUrl(t.url) === urlKey : true)).at(-1);
  if (code !== 0 || !added) return { status: "error", message: "The tracker merge didn't take the row. Nothing was added; try again." };
  return { status: "added", entry: { n: String(added.num), company: added.company, role: added.role, status: added.status, date: input.date, url: keepUrl ? input.url : "" } };
}

if (isMainModule(import.meta.url)) {
  const force = process.argv.includes("--force");
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  let raw;
  try { raw = JSON.parse(text || "{}"); } catch { raw = null; }
  const out = raw && typeof raw === "object"
    ? await addTrackerEntry(raw, { force }).catch((e) => ({ status: "error", message: String(e?.message ?? e).slice(0, 300) }))
    : { status: "invalid", message: "bad input" };
  // merge-tracker writes its own progress to stdout first; the caller reads this last line.
  process.stdout.write(`\n${JSON.stringify(out)}\n`);
  process.exit(0);
}
