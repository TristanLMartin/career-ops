// hunt: the study materials library (lib/hunt-study-materials.mjs): records, folders per
// company and job, sha256 dedupe, text extraction, URL ingest (with no private targets and no
// video downloads), chunked upload with a hash check, inbox import, task links, soft delete.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { test } from "node:test";
import {
  addMaterial, applyMaterialOp, finishUpload, getMaterial, groupMaterials, htmlToText, importInbox, inboxFiles, linkTask,
  listMaterials, materialsDir, materialsSummary, readIndex, removeMaterial, taskMaterials, unlinkTask, updateMaterial, uploadChunk,
} from "../../src/lib/hunt-study-materials.mjs";

/** A one-page PDF saying `text`; pad adds an unreferenced stream of that many bytes (a big file). */
function makePdf(text = "Coding interview guide", pad = 0) {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    null,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const stream = `BT /F1 18 Tf 72 700 Td (${text}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  if (pad) objs.push(`<< /Length ${pad} >>\nstream\n${"x".repeat(pad)}\nendstream`);
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const apps = [
  { n: "101", company: "Acme", role: "Senior Backend Engineer, Platform", url: "[ats](https://ats.example.com/r/1)" },
  { n: "202", company: "Globex", role: "Software Engineer - Backend", url: "" },
];
const DAYS = "# Plan\n\n## Phase A\n\n### Day 1: Arrays\n- [ ] Coding: two sum <!-- id:task1 -->\n- [ ] Read: the guide <!-- id:task2 -->\n";

function ws() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "study-mat-"));
  fs.mkdirSync(path.join(root, "data", "study"), { recursive: true });
  fs.writeFileSync(path.join(root, "data", "study", "days.md"), DAYS);
  return root;
}

/** A fetch stand-in serving a map of url -> { status, type, body, location }. */
function fakeFetch(routes) {
  const seen = [];
  const impl = async (url) => {
    seen.push(url);
    const r = routes[url];
    if (!r) return new Response("nope", { status: 404 });
    const headers = { "content-type": r.type ?? "text/html" };
    if (r.location) headers.location = r.location;
    return new Response(r.body ?? "", { status: r.status ?? 200, headers });
  };
  return { impl, seen };
}
const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

test("a link, a file for a tracker row, and a company-wide note land in their folders and group by company then job", async () => {
  const root = ws();
  const link = await addMaterial(root, { company: "Acme", url: "https://acme.example/blog/2024-memo", title: "Investor memo", source: "Recruiter email 2026-12-01", tracker_id: "ID 101" }, { apps });
  assert.equal(link.created, true);
  assert.equal(link.item.kind, "article");
  assert.equal(link.item.tracker_id, "101");
  const file = await addMaterial(root, { tracker_id: "202", title: "Prep notes", bytes: Buffer.from("# Globex\nCitus, Kafka, caching"), filename: "notes.md" }, { apps });
  assert.equal(file.item.company, "Globex");
  assert.match(file.item.file_path, /^globex\/202-software-engineer-backend\/m[0-9a-f]{12}__notes\.md$/);
  assert.equal(file.item.text_chars, "# Globex\nCitus, Kafka, caching".length);
  const note = await addMaterial(root, { company: "globex", title: "System design round", kind: "note", notes: "Expect Citus, Kafka and caching." }, { apps });
  assert.equal(note.item.company, "Globex"); // the library's first spelling
  assert.equal(note.item.tracker_id, null);
  const groups = groupMaterials(listMaterials(root));
  assert.deepEqual(groups.map((g) => g.company), ["Acme", "Globex"]);
  assert.equal(groups[1].company_wide.length, 1);
  assert.equal(groups[1].jobs[0].tracker_id, "202");
  assert.equal(groups[1].jobs[0].items[0].title, "Prep notes");
  // search reaches extracted text
  assert.deepEqual(listMaterials(root, { query: "kafka caching" }).map((r) => r.title).sort(), ["Prep notes", "System design round"]);
  assert.equal(listMaterials(root, { tracker_id: "ID 202" }).length, 1);
});

test("a hand-added tracker row with no posting works; an unknown row is refused", async () => {
  const root = ws();
  await assert.rejects(addMaterial(root, { tracker_id: "999", title: "x" }, { apps }), /No tracker row ID 999/);
  await assert.rejects(addMaterial(root, { title: "x" }, { apps }), /which company/);
  const ok = await addMaterial(root, { tracker_id: "ID 202", title: "Role Q&A deck", url: "https://docsend.com/view/abc" }, { apps });
  assert.equal(ok.item.kind, "deck");
});

test("a PDF's text is extracted and paged; the same bytes twice are one record", async () => {
  const root = ws();
  const pdf = makePdf("Coding interview guide");
  const a = await addMaterial(root, { tracker_id: "101", title: "Guide", bytes: pdf, filename: "Coding Round Guide.pdf" }, { apps });
  assert.equal(a.item.kind, "pdf");
  assert.equal(a.item.pages, 1);
  const g = getMaterial(root, a.item.id, { include_text: true, max_chars: 6 });
  assert.equal(g.text, "Coding");
  assert.equal(g.text_next_offset, 6);
  assert.match(getMaterial(root, a.item.id, { include_text: true, offset: 6 }).text, /interview guide/);
  const b = await addMaterial(root, { company: "Other", title: "Copy", bytes: pdf, filename: "copy.pdf" }, { apps });
  assert.equal(b.duplicate, true);
  assert.equal(b.item.id, a.item.id);
  assert.equal(readIndex(root).items.length, 1);
  await assert.rejects(addMaterial(root, { company: "X", title: "page", bytes: Buffer.from("<!doctype html><p>x"), filename: "a.txt" }, { apps }), /HTML/);
});

test("URL ingest: a PDF is downloaded (redirect followed), an HTML page gives title + snapshot, a YouTube link gets its oEmbed title only", async () => {
  const root = ws();
  const big = makePdf("Big guide", 3_300_000);
  assert.ok(big.length > 3 * 1048576);
  const yt = "https://www.youtube.com/watch?v=AbCdEfGhIj0";
  const { impl, seen } = fakeFetch({
    "https://example.com/guide": { status: 302, location: "/files/guide.pdf" },
    "https://example.com/files/guide.pdf": { type: "application/pdf", body: big },
    "https://example.com/blog": { type: "text/html; charset=utf-8", body: `<html><head><title>AI startups &amp; Acme</title><script>evil()</script></head><body><h1>Hello</h1><p>${"Real words here. ".repeat(30)}</p></body></html>` },
    [`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(yt)}`]: { type: "application/json", body: JSON.stringify({ title: "Intro to Acme", author_name: "Acme" }) },
  });
  const ctx = { apps, fetchImpl: impl, lookup: publicLookup };
  const pdf = await addMaterial(root, { tracker_id: "101", url: "https://example.com/guide", fetch: true, source: "test" }, ctx);
  assert.equal(pdf.fetch.ok, true, pdf.fetch.what);
  assert.equal(pdf.item.kind, "pdf");
  assert.equal(pdf.item.size, big.length);
  assert.match(getMaterial(root, pdf.item.id, { include_text: true }).text, /Big guide/);
  const page = await addMaterial(root, { company: "Acme", url: "https://example.com/blog", fetch: true }, ctx);
  assert.equal(page.item.title, "AI startups & Acme");
  const snap = getMaterial(root, page.item.id, { include_text: true }).text;
  assert.match(snap, /Real words here/);
  assert.doesNotMatch(snap, /evil/);
  const vid = await addMaterial(root, { company: "Acme", url: yt, fetch: true }, ctx);
  assert.equal(vid.item.kind, "video");
  assert.equal(vid.item.title, "Intro to Acme");
  assert.equal(vid.item.file_path, null);
  assert.ok(!seen.includes(yt), "the video page itself is never fetched");
  const deck = await addMaterial(root, { company: "Globex", url: "https://docsend.com/view/x", fetch: true }, ctx);
  assert.equal(deck.fetch.ok, false);
  assert.equal(deck.item.kind, "deck");
});

test("URL ingest refuses private addresses and oversize downloads, and still keeps the link", async () => {
  const root = ws();
  const { impl } = fakeFetch({ "https://example.com/huge.pdf": { type: "application/pdf", body: makePdf("x", 2000) } });
  const priv = await addMaterial(root, { company: "X", url: "http://192.168.0.10:3000/", fetch: true }, { apps, fetchImpl: impl });
  assert.equal(priv.fetch.ok, false);
  assert.match(priv.fetch.what, /private address|web ports/);
  const tail = await addMaterial(root, { company: "X", url: "https://intranet.example/", fetch: true }, { apps, fetchImpl: impl, lookup: async () => [{ address: "100.100.1.2" }] });
  assert.match(tail.fetch.what, /private address/);
  const big = await addMaterial(root, { company: "X", url: "https://example.com/huge.pdf", fetch: true }, { apps, fetchImpl: impl, lookup: publicLookup, maxBytes: 1000 });
  assert.match(big.fetch.what, /limit/);
  assert.equal(big.item.file_path, null);
  assert.equal(listMaterials(root).length, 3);
});

test("chunked upload: chunks in any order, sha256 checked, a >3 MB PDF stored", async () => {
  const root = ws();
  const pdf = makePdf("Chunked guide", 3_200_000);
  const size = 200 * 1024;
  const parts = [];
  for (let i = 0; i < pdf.length; i += size) parts.push(pdf.subarray(i, i + size));
  const order = parts.map((_, i) => i).reverse();
  let last;
  for (const i of order) last = uploadChunk(root, { upload_id: "mail-guide-1", index: i, total: parts.length, bytes: parts[i] });
  assert.deepEqual(last.missing, []);
  await assert.rejects(finishUpload(root, { upload_id: "mail-guide-1", sha256: "0".repeat(64), tracker_id: "101", filename: "g.pdf" }, { apps }), /sha256 mismatch/);
  const hash = crypto.createHash("sha256").update(pdf).digest("hex");
  const out = await finishUpload(root, { upload_id: "mail-guide-1", sha256: hash, tracker_id: "101", title: "Guide", filename: "Coding Round Guide.pdf" }, { apps });
  assert.equal(out.item.size, pdf.length);
  assert.match(getMaterial(root, out.item.id, { include_text: true }).text, /Chunked guide/);
  assert.ok(!fs.existsSync(path.join(materialsDir(root), ".uploads", "mail-guide-1")));
  await assert.rejects(finishUpload(root, { upload_id: "mail-guide-1", sha256: hash }, { apps }), /No upload/);
  assert.throws(() => uploadChunk(root, { upload_id: "../x", index: 0, total: 1, bytes: Buffer.from("a") }), /upload_id/);
});

test("inbox import: a file awaited by name fills its record; a sidecar names the job; no company is skipped", async () => {
  const root = ws();
  const waiting = await addMaterial(root, { tracker_id: "101", title: "Coding Round Guide", kind: "pdf", awaiting_file: "Coding Round Guide.pdf", source: "Recruiter email 2026-12-01" }, { apps });
  assert.match(getMaterial(root, waiting.item.id, { include_text: true }).text_reason, /inbox/);
  assert.equal(materialsSummary(root).awaiting_files.length, 1);
  const inbox = path.join(materialsDir(root), "inbox");
  fs.mkdirSync(inbox, { recursive: true });
  fs.writeFileSync(path.join(inbox, "Coding Round Guide.pdf"), makePdf("Acme coding round", 3_300_000));
  fs.writeFileSync(path.join(inbox, "initech.pdf"), makePdf("Initech CoderPad"));
  fs.writeFileSync(path.join(inbox, "initech.pdf.json"), JSON.stringify({ company: "Initech", title: "Initech - Engineering Coding Interview", source: "Sam Lee email 2026-12-03" }));
  fs.writeFileSync(path.join(inbox, "loose.txt"), "no idea whose");
  const r = await importInbox(root, {}, { apps });
  assert.equal(r.imported, 2);
  assert.deepEqual(r.left_in_inbox, ["loose.txt"]);
  const filled = getMaterial(root, waiting.item.id, { include_text: true });
  assert.equal(filled.awaiting_file, null);
  assert.match(filled.text, /Acme coding round/);
  assert.ok(filled.size > 3 * 1048576);
  assert.equal(listMaterials(root, { company: "initech" })[0].source, "Sam Lee email 2026-12-03");
  assert.equal(r.results.find((x) => x.file === "loose.txt").result, "skipped");
  assert.deepEqual(inboxFiles(root), ["loose.txt"]);
  const again = await importInbox(root, { defaults: { company: "Misc" } }, { apps });
  assert.equal(again.imported, 1);
});

test("task links live on the material: status follows, the plan side is derived, unknown tasks refused", async () => {
  const root = ws();
  const m = (await addMaterial(root, { company: "Umbrella", url: "https://www.hackerrank.com/test/sample", title: "Sample test" }, { apps })).item;
  assert.equal(m.kind, "practice");
  assert.equal(listMaterials(root, { unscheduled_only: true }).length, 1);
  await assert.rejects(linkTask(root, m.id, "nope"), /No study task/);
  const l = await linkTask(root, m.id, "task1");
  assert.equal(l.item.status, "in_plan");
  await linkTask(root, m.id, "task1"); // idempotent
  assert.deepEqual(getMaterial(root, m.id).linked_task_ids, ["task1"]);
  assert.deepEqual(taskMaterials(root).get("task1"), [{ id: m.id, title: "Sample test", kind: "practice" }]);
  assert.equal(listMaterials(root, { unscheduled_only: true }).length, 0);
  assert.equal(materialsSummary(root).unscheduled, 0);
  unlinkTask(root, m.id, "task1");
  assert.equal(getMaterial(root, m.id).status, "unread");
});

test("update moves files to another job; remove is a soft delete into _trash", async () => {
  const root = ws();
  const m = (await addMaterial(root, { company: "Acme", title: "Notes", bytes: Buffer.from("acme notes"), filename: "acme-interview-guide-notes.md" }, { apps })).item;
  assert.match(m.file_path, /^acme\/_company\//);
  const moved = (await updateMaterial(root, m.id, { tracker_id: "101", status: "done", tags: ["Coding", "coding", "algo"] }, { apps })).item;
  assert.match(moved.file_path, /^acme\/101-senior-backend-engineer-/);
  assert.ok(fs.existsSync(path.join(materialsDir(root), moved.file_path)));
  assert.ok(fs.existsSync(path.join(materialsDir(root), moved.extracted_text_path)));
  assert.deepEqual(moved.tags, ["coding", "algo"]);
  const back = (await updateMaterial(root, m.id, { tracker_id: null }, { apps })).item;
  assert.match(back.file_path, /^acme\/_company\//);
  await assert.rejects(updateMaterial(root, m.id, { status: "skimmed" }, { apps }), /status must be/);
  const gone = removeMaterial(root, m.id);
  assert.ok(gone.deleted_at);
  assert.match(gone.file_path, /^_trash\//);
  assert.ok(fs.existsSync(path.join(materialsDir(root), gone.file_path)));
  assert.equal(listMaterials(root).length, 0);
  assert.equal(readIndex(root).items.length, 1); // history kept
  assert.throws(() => getMaterial(root, m.id), /No study material/);
});

test("applyMaterialOp dispatches JSON ops; htmlToText never keeps markup", async () => {
  const root = ws();
  const a = await applyMaterialOp(root, { op: "add", company: "Initech", title: "CoderPad format", kind: "note", summary: "45-min CoderPad" }, { apps });
  const u = await applyMaterialOp(root, { op: "update", id: a.item.id, fields: { summary: "45-min CoderPad, LeetCode-style" } }, { apps });
  assert.equal(u.item.summary, "45-min CoderPad, LeetCode-style");
  await applyMaterialOp(root, { op: "link", id: a.item.id, task_id: "task2" }, { apps });
  const r = await applyMaterialOp(root, { op: "remove", id: a.item.id, via: "mcp" }, { apps });
  assert.ok(r.removed.deleted_at);
  await assert.rejects(applyMaterialOp(root, { op: "explode" }), /Unknown op/);
  const { title, text } = htmlToText('<title>T &amp; U</title><body><script>x()</script><p>One</p><p>Two</p></body>');
  assert.equal(title, "T & U");
  assert.equal(text, "One\nTwo");
});

test("page snapshots keep the article, not the site menus; refetch replaces a snapshot", async () => {
  const words = "Our plan for the year in plain words. ".repeat(20);
  const page = `<html><body><header><a>Skip to main content</a><nav><ul><li>Products</li><li>Pricing</li></ul></nav></header>
    <p>Back to main menu</p><main><ul><li></li><li></li></ul><article><h1>Acme’s 2024 Investor Memo</h1><p>${words}</p></article></main><footer>© Acme</footer></body></html>`;
  const { text } = htmlToText(page);
  assert.match(text, /^Acme’s 2024 Investor Memo\n/);
  assert.doesNotMatch(text, /Products|Pricing|Skip to|Back to main|©/);
  assert.doesNotMatch(text, /^-\s*$/m);
  const root = ws();
  let body = "<html><body><p>old</p></body></html>";
  const fetchImpl = async () => new Response(body, { headers: { "content-type": "text/html" } });
  const ctx = { apps, fetchImpl, lookup: publicLookup };
  const m = (await addMaterial(root, { company: "Acme", url: "https://example.com/memo", title: "Investor memo", fetch: true }, ctx)).item;
  assert.equal(m.text_chars, null); // too short to keep
  body = page;
  const r = await updateMaterial(root, m.id, { refetch: true }, ctx);
  assert.equal(r.fetch.ok, true, r.fetch.what);
  assert.equal(r.item.title, "Investor memo");
  assert.match(getMaterial(root, m.id, { include_text: true }).text, /Our plan for the year/);
  await assert.rejects(updateMaterial(root, (await addMaterial(root, { company: "X", title: "n", kind: "note" }, ctx)).item.id, { refetch: true }, ctx), /Only a link/);
});
