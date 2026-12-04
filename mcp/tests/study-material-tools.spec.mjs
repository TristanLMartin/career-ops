// Study materials tools against the fixture, through a stand-in dashboard that uses career-ops'
// real lib/hunt-study-materials.mjs. Covers every tool, a >3 MB PDF by chunks, URL fetch and
// the inbox, links shown in get_study_plan / get_study_today / add_study_task, and get_summary.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { makeWorkspace, startFakeDashboard, callTool } from "./helpers.mjs";

let ws, dash, config;
const apps = () => path.join(ws.root, "data", "applications.md");
before(async () => {
  ws = makeWorkspace(); dash = await startFakeDashboard(ws.root); config = ws.configFor(dash.port);
  fs.appendFileSync(apps(), "| 303 | 2026-11-23 | Initech | Software Engineer, Backend/Platform | N/A | Interview | ❌ | — | added by hand |  |\n");
});
after(async () => { await dash.close(); ws.cleanup(); });

function makePdf(text, pad = 0) {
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
const ok = (r) => { assert.equal(r.isError, false, r.text); return r.value; };

test("add a link, a note and a small file; list groups them by company and job; hand-added rows work", async () => {
  const link = ok(await callTool(config, "add_study_material", { tracker_id: "ID 303", url: "https://www.hackerrank.com/test/sample", title: "HackerRank sample test", source: "Sam Lee email 2026-12-03" }));
  assert.equal(link.item.company, "Initech");
  assert.equal(link.item.kind, "practice");
  const note = ok(await callTool(config, "add_study_material", { company: "Initech", title: "CoderPad format", notes: "45-min CoderPad, LeetCode-style", summary: "How the round is graded" }));
  assert.equal(note.item.kind, "note");
  const file = ok(await callTool(config, "add_study_material", { tracker_id: "1", title: "Acme guide", content_base64: makePdf("Acme guide text").toString("base64"), filename: "guide.pdf", notes: "from the recruiter", status: "unread" }));
  assert.equal(file.item.kind, "pdf");
  assert.equal(file.item.notes, "from the recruiter");
  const list = ok(await callTool(config, "list_study_materials", {}));
  assert.equal(list.total, 3);
  assert.deepEqual(list.groups.map((g) => g.company), ["Acme Robotics", "Initech"]);
  const initech = list.groups[1];
  assert.equal(initech.jobs[0].tracker, "ID 303");
  assert.equal(initech.company_wide[0].title, "CoderPad format");
  assert.equal(list.groups[0].jobs[0].items[0].has_text, true);
  const g = ok(await callTool(config, "get_study_material", { id: file.item.id }));
  assert.match(g.text, /Acme guide text/);
  const bad = await callTool(config, "add_study_material", { tracker_id: "ID 999", title: "x" });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /No tracker row ID 999/);
  assert.equal((await callTool(config, "get_study_material", { id: "m000000000000" })).isError, true);
});

test("a >3 MB PDF by chunks, sha256 checked, then readable", async () => {
  const pdf = makePdf("Acme coding algo round", 3_300_000);
  assert.ok(pdf.length > 3 * 1048576);
  const size = 200 * 1024;
  const total = Math.ceil(pdf.length / size);
  for (let i = 0; i < total; i++) {
    const r = ok(await callTool(config, "upload_study_file_chunk", { upload_id: "acme-guide-1", index: i, total, content_base64: pdf.subarray(i * size, (i + 1) * size).toString("base64") }));
    assert.equal(r.received, i + 1);
  }
  const wrong = await callTool(config, "finish_study_upload", { upload_id: "acme-guide-1", sha256: "a".repeat(64), filename: "Coding Round Guide.pdf", tracker_id: "1" });
  assert.equal(wrong.isError, true);
  assert.match(wrong.text, /sha256 mismatch/);
  const sha = crypto.createHash("sha256").update(pdf).digest("hex");
  const done = ok(await callTool(config, "finish_study_upload", { upload_id: "acme-guide-1", sha256: sha, filename: "Coding Round Guide.pdf", tracker_id: "1", title: "Coding Algo guide", source: "recruiter email" }));
  assert.equal(done.size, pdf.length);
  const g = ok(await callTool(config, "get_study_material", { id: done.item.id, max_chars: 200 }));
  assert.match(g.text, /Acme coding algo round/);
});

test("fetch=true downloads a public PDF (stand-in fetch); a video gets only its oEmbed title", async () => {
  const pdf = makePdf("Fetched guide");
  const yt = "https://www.youtube.com/watch?v=abc";
  dash.setFetch(async (url) => {
    if (url === "https://example.com/guide.pdf") return new Response(pdf, { headers: { "content-type": "application/pdf" } });
    if (url.startsWith("https://www.youtube.com/oembed")) return new Response(JSON.stringify({ title: "Intro video" }), { headers: { "content-type": "application/json" } });
    return new Response("no", { status: 404 });
  }, async () => [{ address: "93.184.216.34" }]);
  const f = ok(await callTool(config, "add_study_material", { company: "Globex", url: "https://example.com/guide.pdf", fetch: true }));
  assert.equal(f.fetch.ok, true, f.fetch.what);
  assert.equal(f.item.kind, "pdf");
  const v = ok(await callTool(config, "add_study_material", { company: "Globex", url: yt, fetch: true }));
  assert.equal(v.item.title, "Intro video");
  assert.equal(v.item.file_path, null);
});

test("inbox: a file awaited by name is filled on import", async () => {
  const w = ok(await callTool(config, "add_study_material", { tracker_id: "303", title: "Initech - Engineering Coding Interview", kind: "pdf", awaiting_file: "Initech - Engineering Coding Interview.pdf", source: "Recruiter email 2026-12-03" }));
  const listed = ok(await callTool(config, "list_study_materials", { tracker_id: "ID 303" }));
  assert.ok(listed.groups[0].jobs[0].items.some((i) => /not here yet/.test(i.awaiting_file ?? "")));
  const inbox = path.join(ws.root, "data", "study-materials", "inbox");
  fs.mkdirSync(inbox, { recursive: true });
  fs.writeFileSync(path.join(inbox, "Initech - Engineering Coding Interview.pdf"), makePdf("Clarify first then code"));
  const r = ok(await callTool(config, "import_study_inbox", {}));
  assert.equal(r.imported, 1);
  assert.equal(r.results[0].material_id, w.item.id);
  assert.match(ok(await callTool(config, "get_study_material", { id: w.item.id })).text, /Clarify first/);
});

test("links: link_study_task, add_study_task material_ids, get_study_plan / get_study_today show them; unscheduled_only", async () => {
  const plan = ok(await callTool(config, "get_study_plan", {}));
  const task = plan.days[0].tasks[0].id;
  const m = ok(await callTool(config, "list_study_materials", { company: "Initech", kind: "note" })).groups[0].company_wide[0];
  const before = ok(await callTool(config, "list_study_materials", { unscheduled_only: true })).total;
  const l = ok(await callTool(config, "link_study_task", { material_id: m.id, task_id: task }));
  assert.equal(l.item.status, "in_plan");
  assert.equal(ok(await callTool(config, "list_study_materials", { unscheduled_only: true })).total, before - 1);
  const p2 = ok(await callTool(config, "get_study_plan", {}));
  assert.deepEqual(p2.days[0].tasks[0].materials, [{ id: m.id, title: "CoderPad format" }]);
  const today = ok(await callTool(config, "get_study_today", {}));
  assert.deepEqual(today.tasks.find((t) => t.id === task).materials, [{ id: m.id, title: "CoderPad format" }]);
  const g = ok(await callTool(config, "get_study_material", { id: m.id, include_text: false }));
  assert.equal(g.linked_tasks[0].id, task);
  assert.equal(g.linked_tasks[0].day, 1);
  // add_study_task with material_ids links in one call; a bad id adds nothing
  const bad = await callTool(config, "add_study_task", { day: 2, text: "Read the Initech guide", material_ids: ["m000000000000"] });
  assert.equal(bad.isError, true);
  assert.equal(ok(await callTool(config, "get_study_plan", {})).days[1].tasks.length, p2.days[1].tasks.length);
  const added = ok(await callTool(config, "add_study_task", { day: 2, type: "Read", text: "Read the Initech guide", material_ids: [m.id] }));
  assert.deepEqual(added.materials, [{ id: m.id, title: "CoderPad format" }]);
  const p3 = ok(await callTool(config, "get_study_plan", {}));
  assert.deepEqual(p3.days[1].tasks.find((t) => t.id === added.task.id).materials, [{ id: m.id, title: "CoderPad format" }]);
  const u = ok(await callTool(config, "unlink_study_task", { material_id: m.id, task_id: task }));
  assert.equal(u.removed, true);
});

test("update moves to another job or company-wide; remove is soft; get_summary has a Study materials line", async () => {
  const m = ok(await callTool(config, "list_study_materials", { company: "Initech", kind: "note" })).groups[0].company_wide[0];
  const moved = ok(await callTool(config, "update_study_material", { id: m.id, tracker_id: "ID 303", status: "done", tags: ["coding"] }));
  assert.equal(moved.item.tracker_id, "303");
  assert.equal(moved.item.status, "done");
  const back = ok(await callTool(config, "update_study_material", { id: m.id, tracker_id: "" }));
  assert.equal(back.item.tracker_id, null);
  assert.equal((await callTool(config, "update_study_material", { id: m.id })).isError, true);
  const r = ok(await callTool(config, "remove_study_material", { id: m.id }));
  assert.ok(r.removed.deleted_at);
  assert.equal((await callTool(config, "get_study_material", { id: m.id })).isError, true);
  const s = await callTool(config, "get_summary", {});
  assert.equal(s.isError, false, s.text);
  assert.match(s.text, /Study materials: \d+ items, \d+ not yet in the plan/);
});

test("the reference library never sees study materials", async () => {
  const refs = ok(await callTool(config, "list_references", {}));
  assert.equal(refs.total, 0);
  assert.ok(!fs.existsSync(path.join(ws.root, "references")) || fs.readdirSync(path.join(ws.root, "references")).every((f) => !/initech|coderpad/i.test(f)));
});

test("update_study_material refetch: a fresh page copy, title kept", async () => {
  const words = "Readable article text about the role. ".repeat(20);
  dash.setFetch(async () => new Response(`<html><body><nav>Menu</nav><article><h1>Role notes</h1><p>${words}</p></article></body></html>`, { headers: { "content-type": "text/html" } }), async () => [{ address: "93.184.216.34" }]);
  const a = ok(await callTool(config, "add_study_material", { company: "Globex", url: "https://example.com/role", title: "Role page" }));
  const r = ok(await callTool(config, "update_study_material", { id: a.item.id, refetch: true }));
  assert.equal(r.fetch.ok, true, r.fetch.what);
  assert.equal(r.item.title, "Role page");
  assert.match(ok(await callTool(config, "get_study_material", { id: a.item.id })).text, /Readable article text/);
});
