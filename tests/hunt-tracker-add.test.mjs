// Tests for scripts/hunt-tracker-add.mjs: add a tracker row by hand.
// Runs the real script against a temp data root with fictional rows, then reads the tracker back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handNotes, readInput } from "../scripts/hunt-tracker-add.mjs";
import { loadCanonicalStates } from "../tracker-utils.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SCRIPT = path.join(ROOT, "scripts", "hunt-tracker-add.mjs");
const states = loadCanonicalStates(path.join(ROOT, "templates", "states.yml"));
const TODAY = "2026-11-28";

const HEADER = "| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |";
const SEP = "|---|------|---------|------|-------|--------|-----|--------|-------|-----|";
const EXISTING = [
  "| 1 | 2026-11-01 | Northwind Grocers | Senior Software Engineer, Payments Platform | 4.2/5 | Evaluated | ❌ | — | | [example.com](https://jobs.example.com/northwind/11) |",
  "| 2 | 2026-11-02 | Bramblewood Bank | Payments Engineer | N/A | Applied | ❌ | — | added by hand | |",
];

function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hunt-tracker-add-"));
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  fs.mkdirSync(path.join(root, "reports"), { recursive: true });
  fs.writeFileSync(path.join(root, "data", "applications.md"), ["# Applications Tracker", "", HEADER, SEP, ...EXISTING, ""].join("\n"));
  return root;
}

function run(root, input, args = []) {
  const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: "", CAREER_OPS_DATA_DIR: "", CAREER_OPS_TRACKER_DB: path.join(root, "tracker.db") };
  delete env.CAREER_OPS_ADDITIONS;
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { input: JSON.stringify(input), encoding: "utf8", env, timeout: 60_000 });
  const last = r.stdout.trim().split("\n").pop();
  return { out: JSON.parse(last), stderr: r.stderr };
}

const tracker = (root) => fs.readFileSync(path.join(root, "data", "applications.md"), "utf8");

test("readInput: required fields, status, date and pipe checks", () => {
  assert.match(readInput({ company: "A" }, { states, today: TODAY }).error, /Company and role/);
  assert.match(readInput({ company: "A", role: "B", status: "Evaluated" }, { states, today: TODAY }).error, /Status must be/);
  assert.match(readInput({ company: "A", role: "B", date: "2026-02-30" }, { states, today: TODAY }).error, /real date/);
  assert.match(readInput({ company: "A", role: "B", date: "2026-12-01" }, { states, today: TODAY }).error, /future/);
  assert.match(readInput({ company: "A|B", role: "B" }, { states, today: TODAY }).error, /\|/);
  assert.match(readInput({ company: "A", role: "B", url: "ftp://x" }, { states, today: TODAY }).error, /http/);
  const ok = readInput({ company: " Acme ", role: "Senior  SWE", status: "interview" }, { states, today: TODAY }).input;
  assert.deepEqual([ok.company, ok.role, ok.status, ok.date], ["Acme", "Senior SWE", "Interview", TODAY]);
});

test("handNotes: applied date is written so the Tracker reads it", () => {
  assert.equal(handNotes({ status: "Applied", date: "2026-11-20", notes: "referral from Sam" }), "added by hand; applied 2026-11-20; referral from Sam");
  assert.equal(handNotes({ status: "Speculative", date: "2026-11-20", notes: "" }), "added by hand");
});

test("adds a new row through the merge, with a fresh ID, URL and notes", () => {
  const root = makeRoot();
  const { out, stderr } = run(root, { company: "Larkspur Analytics", role: "Staff Platform Engineer", status: "Applied", date: "2026-11-20", url: "https://jobs.example.com/larkspur/5", notes: "via referral" });
  assert.equal(out.status, "added", JSON.stringify(out) + stderr);
  assert.equal(out.entry.n, "3");
  const row = tracker(root).split("\n").find((l) => l.includes("Larkspur Analytics"));
  assert.match(row, /\| 3 \| 2026-11-20 \| Larkspur Analytics \| Staff Platform Engineer \| N\/A \| Applied \|/);
  assert.match(row, /added by hand; applied 2026-11-20; via referral/);
  assert.match(row, /jobs\.example\.com\/larkspur\/5/);
  const pending = path.join(root, "batch", "tracker-additions");
  assert.ok(!fs.existsSync(pending) || !fs.readdirSync(pending).some((f) => f.endsWith(".tsv")), "no TSV left waiting");
});

test("duplicate: same posting URL, or same company + role, returns the existing ID and writes nothing", () => {
  const root = makeRoot();
  const before = tracker(root);
  const byUrl = run(root, { company: "Northwind", role: "Backend", url: "https://jobs.example.com/northwind/11" }).out;
  assert.equal(byUrl.status, "duplicate");
  assert.equal(byUrl.match.n, "1");
  assert.equal(byUrl.similar, false);
  const byRole = run(root, { company: "Bramblewood Bank", role: "Payments Engineer" }, ["--force"]).out;
  assert.equal(byRole.status, "duplicate", "force never overrides an exact match");
  assert.equal(byRole.match.n, "2");
  assert.equal(tracker(root), before);
});

test("similar title: reported as similar, and --force adds it anyway", () => {
  const root = makeRoot();
  const first = run(root, { company: "Northwind Grocers", role: "Senior Software Engineer, Payments" }).out;
  assert.equal(first.status, "duplicate", JSON.stringify(first));
  assert.equal(first.similar, true);
  const forced = run(root, { company: "Northwind Grocers", role: "Senior Software Engineer, Payments" }, ["--force"]).out;
  assert.equal(forced.status, "added", JSON.stringify(forced));
});

test("invalid input writes nothing", () => {
  const root = makeRoot();
  const before = tracker(root);
  assert.equal(run(root, { company: "Acme" }).out.status, "invalid");
  assert.equal(tracker(root), before);
});
