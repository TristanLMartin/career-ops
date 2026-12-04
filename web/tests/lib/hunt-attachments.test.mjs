// hunt: job attachments storage (lib/hunt-attachments.mjs): names, traversal, size cap,
// type sniffing, dedupe, soft delete, and files following a job through the tracker.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zipSync, strToU8 } from "fflate";
import {
  AttachmentError, addAttachment, attachmentCounter, contentDisposition, extractText, jobIdOf, listAttachments,
  maxAttachmentBytes, nameForType, readAttachment, removeAttachment, resolveEntry, sanitizeFilename, sniffType,
} from "../../src/lib/hunt-attachments.mjs";

// ── fixtures ─────────────────────────────────────────────────────────────────

/** A one-page PDF whose text layer says `text` (Helvetica, so pdf.js needs no font file). */
export function makePdf(text = "Senior Engineer JD") {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    null,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const stream = `BT /F1 18 Tf 72 700 Td (${text}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
export const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
export function makeDocx(paragraphs = ["Hello from Word", "Second & last"], extra = {}) {
  const body = paragraphs.map((p) => `<w:p><w:r><w:t>${p.replace(/&/g, "&amp;")}</w:t></w:r></w:p>`).join("");
  return Buffer.from(zipSync({
    "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    "word/document.xml": strToU8(`<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`),
    ...extra,
  }));
}

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "attach-"));
  fs.mkdirSync(path.join(root, "data"));
  return root;
}
const apps = [
  { n: "151", company: "ShopMy", role: "Senior Software Engineer", url: "[ashby](https://jobs.ashbyhq.com/shopmy/111)", applyLink: "" },
  { n: "152", company: "ShopMy", role: "Senior Software Engineer", url: "", applyLink: "" },
  { n: "160", company: "Other Co", role: "Engineer", url: "https://other.example/1", applyLink: "" },
];
const jobs = {
  "https://jobs.ashbyhq.com/shopmy/111": { company: "ShopMy", role: "Senior Software Engineer", group: "shopmy|swe", groupLeader: true, groupUrls: ["https://boards.example/shopmy/9"], report: { tracker: 151 } },
  "https://boards.example/shopmy/9": { company: "ShopMy", role: "Sr Software Engineer", group: "shopmy|swe", groupLeader: false },
  "https://jobs.example/acme/7": { company: "Acme", role: "Backend Engineer", group: "acme|swe backend", groupLeader: true },
};
const data = { apps, jobs };
const add = (root, entry, filename, bytes, extra = {}) => addAttachment(root, entry, { filename, bytes, ...extra });

// ── names and paths ──────────────────────────────────────────────────────────

test("sanitizeFilename: last path part only, no control chars or leading dots, length capped with the extension", () => {
  assert.equal(sanitizeFilename("../../etc/passwd"), "passwd");
  assert.equal(sanitizeFilename("..\\..\\boot.ini"), "boot.ini");
  assert.equal(sanitizeFilename("/abs/path/JD.pdf"), "JD.pdf");
  assert.equal(sanitizeFilename(".."), "file");
  assert.equal(sanitizeFilename(".hidden"), "hidden");
  assert.equal(sanitizeFilename("a\u0000b\nc.pdf"), "abc.pdf");
  assert.equal(sanitizeFilename("evil\u202efdp.exe"), "evilfdp.exe", "bidi overrides are dropped");
  assert.equal(sanitizeFilename('we<ird>:"na|me?*.txt'), "we_ird___na_me__.txt");
  assert.equal(sanitizeFilename(""), "file");
  const long = sanitizeFilename(`${"x".repeat(500)}.docx`);
  assert.equal(long.length, 200);
  assert.ok(long.endsWith(".docx"));
  assert.equal(sanitizeFilename("ShopMy one-pager é.pdf"), "ShopMy one-pager é.pdf");
});

test("nameForType: the stored extension always matches the sniffed type", () => {
  assert.equal(nameForType("resume", "pdf"), "resume.pdf");
  assert.equal(nameForType("photo.jpeg", "jpeg"), "photo.jpeg");
  assert.equal(nameForType("jd.png", "pdf"), "jd.pdf");
  assert.equal(nameForType("notes.v2", "txt"), "notes.v2.txt");
});

test("readAttachment refuses bad keys, bad ids and paths outside data/attachments", async () => {
  const root = workspace();
  const entry = resolveEntry({ tracker: "151" }, data);
  const { record } = await add(root, entry, "jd.txt", Buffer.from("hello"));
  for (const [key, id] of [["../t151", record.id], ["t151/..", record.id], ["t151", "../manifest.json"], ["t151", "a000000000000"], ["", ""]]) {
    assert.throws(() => readAttachment(root, key, id), AttachmentError, `${key} ${id}`);
  }
  // A manifest edited to point outside its folder is refused too.
  const mfile = path.join(root, "data", "attachments", "t151", "manifest.json");
  const m = JSON.parse(fs.readFileSync(mfile, "utf8"));
  m.files[0].stored = "../../../etc/passwd";
  fs.writeFileSync(mfile, JSON.stringify(m));
  assert.throws(() => readAttachment(root, "t151", record.id), AttachmentError);
  // ...and a symlink planted in the folder.
  m.files[0].stored = "link";
  fs.writeFileSync(mfile, JSON.stringify(m));
  fs.symlinkSync("/etc/hostname", path.join(root, "data", "attachments", "t151", "link"));
  assert.throws(() => readAttachment(root, "t151", record.id), AttachmentError);
});

test("contentDisposition: ASCII fallback plus the UTF-8 name, quotes neutralized", () => {
  assert.equal(contentDisposition("inline", 'a"b é.pdf'), `inline; filename="a_b e_.pdf"; filename*=UTF-8''a%22b%20%C3%A9.pdf`);
  assert.match(contentDisposition("attachment", "x.txt"), /^attachment; /);
});

// ── size and type ────────────────────────────────────────────────────────────

test("size cap: default 25 MB, env-configurable, enforced on add", async () => {
  assert.equal(maxAttachmentBytes({}), 25 * 1048576);
  assert.equal(maxAttachmentBytes({ CAREER_OPS_ATTACHMENT_MAX_MB: "5" }), 5 * 1048576);
  assert.equal(maxAttachmentBytes({ CAREER_OPS_ATTACHMENT_MAX_MB: "junk" }), 25 * 1048576);
  const root = workspace();
  const entry = resolveEntry({ tracker: "151" }, data);
  await assert.rejects(add(root, entry, "big.txt", Buffer.alloc(11, 97), { maxBytes: 10 }), (e) => e instanceof AttachmentError && e.status === 413);
  await assert.rejects(add(root, entry, "empty.txt", Buffer.alloc(0)), /empty/);
  assert.equal(listAttachments(root, entry).length, 0);
});

test("sniffType reads the bytes, not the name", async () => {
  assert.equal(await sniffType(makePdf(), "anything.png"), "pdf");
  assert.equal(await sniffType(PNG, "x.pdf"), "png");
  assert.equal(await sniffType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]), "x"), "jpeg");
  assert.equal(await sniffType(Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBPVP8 ")]), "x.webp"), "webp");
  assert.equal(await sniffType(makeDocx(), "x.docx"), "docx");
  assert.equal(await sniffType(Buffer.from("# Notes"), "n.md"), "md");
  assert.equal(await sniffType(Buffer.from("plain"), "n.txt"), "txt");
  assert.equal(await sniffType(Buffer.from("plain"), "README"), "txt");
  // Refused: markup a browser would run, other text types, other binaries, other zips, macros.
  for (const [bytes, name] of [
    [Buffer.from("<!DOCTYPE html><script>alert(1)</script>"), "jd.txt"],
    [Buffer.from("  <svg xmlns='http://www.w3.org/2000/svg' onload='x()'/>"), "logo.md"],
    [Buffer.from("﻿<html><body>x</body></html>"), "x.txt"],
    [Buffer.from("<?xml version='1.0'?><x/>"), "x.txt"],
    [Buffer.from("a,b\n1,2"), "x.csv"],
    [Buffer.from("plain"), "x.html"],
    [Buffer.from([0x4d, 0x5a, 0x90, 0x00]), "x.exe"],
    [Buffer.from([0xc3, 0x28]), "bad-utf8.txt"],
    [Buffer.from(zipSync({ "a.txt": strToU8("x") })), "x.docx"],
    [makeDocx(["x"], { "word/vbaProject.bin": strToU8("macro") }), "x.docx"],
  ]) {
    await assert.rejects(sniffType(bytes, name), AttachmentError, name);
  }
});

// ── entries, dedupe, soft delete ─────────────────────────────────────────────

test("resolveEntry: tracker rows key t<N>, untracked postings j<id>; unknown refs are null", () => {
  const t = resolveEntry({ tracker: "0151" }, data);
  assert.equal(t.key, "t151");
  assert.equal(t.company, "ShopMy");
  assert.ok(t.aliases.urls.includes("https://jobs.ashbyhq.com/shopmy/111"));
  assert.ok(t.aliases.urls.includes("https://boards.example/shopmy/9"), "a group leader stands for its group");
  // A posting that has a tracker row resolves to that row.
  assert.equal(resolveEntry({ url: "https://jobs.ashbyhq.com/shopmy/111" }, data).key, "t151");
  const p = resolveEntry({ url: "https://jobs.example/acme/7" }, data);
  assert.equal(p.key, jobIdOf("https://jobs.example/acme/7"));
  assert.equal(p.tracker, null);
  assert.equal(resolveEntry({ tracker: "999" }, data), null);
  assert.equal(resolveEntry({ tracker: "1;rm" }, data), null);
  assert.equal(resolveEntry({ url: "javascript:alert(1)" }, data), null);
  assert.equal(resolveEntry({}, data), null);
});

test("add / list / dedupe by sha256 within the job / soft delete into .trash", async () => {
  const root = workspace();
  const entry = resolveEntry({ tracker: "151" }, data);
  const a = await add(root, entry, "JD from recruiter.pdf", makePdf(), { label: "  JD from\nrecruiter ", source: "mcp" });
  assert.equal(a.duplicate, false);
  assert.match(a.record.id, /^a[0-9a-f]{12}$/);
  assert.equal(a.record.mime, "application/pdf");
  assert.equal(a.record.label, "JD from recruiter");
  assert.equal(a.record.source, "mcp");
  assert.match(a.record.sha256, /^[0-9a-f]{64}$/);
  assert.ok(fs.existsSync(path.join(root, "data", "attachments", "t151", a.record.stored)));
  // Same bytes under another name: the existing record, nothing written.
  const again = await add(root, entry, "copy.pdf", makePdf());
  assert.equal(again.duplicate, true);
  assert.equal(again.record.id, a.record.id);
  const b = await add(root, entry, "one-pager.png", PNG);
  assert.deepEqual(listAttachments(root, entry).map((r) => r.filename), ["JD from recruiter.pdf", "one-pager.png"]);
  // Soft delete: gone from the list, file in .trash, record kept with deleted_at.
  const removed = removeAttachment(root, entry, b.record.id, { via: "mcp" });
  assert.ok(removed.deleted_at);
  assert.equal(removed.deleted_via, "mcp");
  assert.deepEqual(listAttachments(root, entry).map((r) => r.id), [a.record.id]);
  assert.equal(listAttachments(root, entry, { includeDeleted: true }).length, 2);
  assert.ok(fs.existsSync(path.join(root, "data", "attachments", "t151", ".trash", b.record.stored)));
  assert.throws(() => readAttachment(root, "t151", b.record.id), AttachmentError);
  assert.throws(() => removeAttachment(root, entry, b.record.id), /already removed/);
  assert.throws(() => removeAttachment(root, entry, "a123456789abc"), /Unknown file id/);
  assert.throws(() => removeAttachment(root, entry, "../x"), /Unknown file id/);
  // After a delete the same bytes can be attached again.
  assert.equal((await add(root, entry, "one-pager.png", PNG)).duplicate, false);
});

test("files follow a posting into the tracker, through a tracker dedupe merge, and a leader change", async () => {
  const root = workspace();
  // 1) Attached while the Acme job was an untracked posting (key j...).
  const posting = resolveEntry({ url: "https://jobs.example/acme/7" }, data);
  const { record } = await add(root, posting, "notes.md", Buffer.from("# Acme notes"));
  // 2) The job is evaluated: it now has tracker row 170 (same URL). The tracker page shows it.
  const apps2 = [...apps, { n: "170", company: "Acme", role: "Backend Engineer", url: "https://jobs.example/acme/7", applyLink: "" }];
  const jobs2 = { ...jobs, "https://jobs.example/acme/7": { ...jobs["https://jobs.example/acme/7"], report: { tracker: 170 } } };
  const tracked = resolveEntry({ tracker: "170" }, { apps: apps2, jobs: jobs2 });
  assert.equal(tracked.key, "t170");
  assert.deepEqual(listAttachments(root, tracked).map((r) => r.id), [record.id]);

  // 3) Tracker dedupe merge: rows 151 and 152 are the same ShopMy role; dedup-tracker keeps 152
  //    and deletes 151. Files attached to 151 show on 152 (same company + exact role).
  const t151 = resolveEntry({ tracker: "151" }, data);
  const onePager = await add(root, t151, "one-pager.png", PNG);
  const afterMerge = { apps: apps.filter((a) => a.n !== "151"), jobs };
  const keeper = resolveEntry({ tracker: "152" }, afterMerge);
  assert.deepEqual(listAttachments(root, keeper).map((r) => r.id), [onePager.record.id]);
  // ...and a same-numbered row at another company never picks them up.
  const reused = resolveEntry({ tracker: "151" }, { apps: [{ n: "151", company: "Someone Else", role: "Designer", url: "", applyLink: "" }], jobs: {} });
  assert.equal(listAttachments(root, reused).length, 0);

  // 4) Enrich dedupe: a re-scan makes the other posting the group leader. The old leader's
  //    files show on the new leader's page through the group's member URLs.
  const sideUrl = "https://boards.example/shopmy/9";
  const side = resolveEntry({ url: sideUrl }, { apps: [], jobs });
  const sideFile = await add(root, side, "side.txt", Buffer.from("from the other posting"));
  const flipped = {
    [sideUrl]: { ...jobs[sideUrl], groupLeader: true, groupUrls: ["https://jobs.ashbyhq.com/shopmy/111"] },
    "https://jobs.ashbyhq.com/shopmy/111": { ...jobs["https://jobs.ashbyhq.com/shopmy/111"], groupLeader: false, groupUrls: undefined, report: null },
  };
  const newLeader = resolveEntry({ url: sideUrl }, { apps: [], jobs: flipped });
  const ids = listAttachments(root, newLeader).map((r) => r.id);
  assert.ok(ids.includes(sideFile.record.id) && ids.includes(onePager.record.id));
  // An unrelated job sees none of it.
  assert.equal(listAttachments(root, resolveEntry({ tracker: "160" }, data)).length, 0);
});

test("attachmentCounter: same matching as the page, each folder once", async () => {
  const root = workspace();
  const t151 = resolveEntry({ tracker: "151" }, data);
  await add(root, t151, "a.txt", Buffer.from("a"));
  await add(root, t151, "b.txt", Buffer.from("b"));
  const count = attachmentCounter(root);
  assert.equal(count({ tracker: "151", company: "ShopMy", role: "Senior Software Engineer", urls: ["https://jobs.ashbyhq.com/shopmy/111"] }), 2);
  assert.equal(count({ urls: ["https://boards.example/shopmy/9"] }), 2);
  assert.equal(count({ tracker: "160", company: "Other Co", role: "Engineer", urls: [] }), 0);
  assert.equal(attachmentCounter(workspace())({ tracker: "1" }), 0);
});

// ── text ─────────────────────────────────────────────────────────────────────

test("extractText: PDF, DOCX, TXT/MD text with max_chars; images have none", async () => {
  const pdf = await extractText(makePdf("Forward Deployed Engineer"), "application/pdf");
  assert.match(pdf.text, /Forward Deployed Engineer/);
  assert.equal(pdf.pages, 1);
  const docx = await extractText(makeDocx(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.equal(docx.text, "Hello from Word\nSecond & last");
  const md = await extractText(Buffer.from("﻿# Title\nbody body body"), "text/markdown", { maxChars: 7 });
  assert.deepEqual([md.text, md.truncated, md.chars], ["# Title", true, 22]);
  const img = await extractText(PNG, "image/png");
  assert.equal(img.text, null);
  await assert.rejects(extractText(Buffer.from("%PDF-1.4 garbage"), "application/pdf"), AttachmentError);
});
