import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  listReferences, parseReference, readReference, referenceFactFiles, referencesPromptLine,
  removeReference, saveReference, slugify,
} from "../web/src/lib/hunt-references.mjs";
import { answerSources } from "../lib/hunt-tailor-fact-gate.mjs";
import { answersPrompt, coverPrompt } from "../lib/hunt-tailor-prompts.mjs";
import { buildPrompt } from "../web/src/lib/run-prompts.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "refs-"));

test("save creates an item and an index; update keeps omitted fields; ids never clash", () => {
  const root = tmp();
  const a = saveReference(root, { title: "Garden sensors", tags: "infra, Observability", summary: "12 sensors", body: "Built 12 soil sensors and 3 alerts." }, new Date("2026-11-30T10:00:00Z"));
  assert.equal(a.id, "garden-sensors");
  assert.equal(a.created, true);
  assert.deepEqual(a.tags, ["infra", "observability"]);
  const b = saveReference(root, { title: "Garden sensors", body: "Another one." });
  assert.equal(b.id, "garden-sensors-2");
  const u = saveReference(root, { id: "garden-sensors", summary: "12 sensors, 3 alerts" });
  assert.equal(u.created, false);
  assert.equal(u.title, "Garden sensors");
  assert.equal(u.body, "Built 12 soil sensors and 3 alerts.");
  assert.deepEqual(readReference(root, "garden-sensors").tags, ["infra", "observability"]);
  const index = fs.readFileSync(path.join(root, "references", "INDEX.md"), "utf8");
  assert.match(index, /`garden-sensors` - Garden sensors \[infra, observability\] - 12 sensors, 3 alerts/);
  assert.equal(listReferences(root).length, 2);
});

test("titles with quotes round-trip; text with no front matter still reads", () => {
  const root = tmp();
  const r = saveReference(root, { title: 'The "Tagsets" rollout', tags: ["a,b", "c"], body: "x" });
  assert.equal(readReference(root, r.id).title, 'The "Tagsets" rollout');
  assert.deepEqual(parseReference("just text").body, "just text");
  assert.equal(slugify("Payments CLI (2023)!"), "payments-cli-2023");
});

test("bad input is refused: no title, no text, too long, path-like ids", () => {
  const root = tmp();
  assert.throws(() => saveReference(root, { title: "", body: "x" }), /needs a title/);
  assert.throws(() => saveReference(root, { title: "t", body: "  " }), /needs some text/);
  assert.throws(() => saveReference(root, { title: "t", body: "x".repeat(60001) }), /limit/);
  assert.throws(() => readReference(root, "../cv"), /Bad reference id/);
  assert.throws(() => readReference(root, "index"), /Bad reference id/);
  assert.throws(() => removeReference(root, "nope"), /No reference/);
});

test("remove is a soft delete and the index follows", () => {
  const root = tmp();
  const r = saveReference(root, { title: "Old project", body: "x" });
  removeReference(root, r.id);
  assert.equal(listReferences(root).length, 0);
  assert.equal(fs.readdirSync(path.join(root, "references", ".trash")).length, 1);
  assert.match(fs.readFileSync(path.join(root, "references", "INDEX.md"), "utf8"), /\(empty\)/);
});

test("fact sources: every item, never the index; the answers gate reads them", () => {
  const root = tmp();
  assert.deepEqual(referenceFactFiles(root), []);
  saveReference(root, { title: "A", body: "x" });
  const files = referenceFactFiles(root);
  assert.deepEqual(files.map((f) => path.basename(f)), ["a.md"]);
  assert.ok(answerSources(root).includes(files[0]));
});

test("prompts: tailoring gets the library line only when it has items; evaluations never do", () => {
  const root = tmp();
  assert.equal(referencesPromptLine(root), "");
  saveReference(root, { title: "A", body: "x" });
  const line = referencesPromptLine(root);
  assert.match(line, /references\/INDEX\.md/);
  assert.match(line, /only the 2-4 items/);

  const cover = coverPrompt({ reportFile: "reports/001-x.md", report: "001", company: "X", brief: {}, today: "2026-11-30", references: line });
  assert.ok(cover.includes(line));
  assert.ok(!coverPrompt({ reportFile: "r", report: "001", company: "X", brief: {}, today: "t" }).includes("Reference library"));
  assert.ok(answersPrompt({ reportFile: "r", report: "001", company: "X", questions: [], today: "t", references: line }).includes(line));

  const base = { input: "7", memory: "", today: "2026-11-30", lang: "en", codeRoot: root, reportFile: "reports/007-x.md", references: line };
  assert.ok(buildPrompt({ ...base, kind: "pdf" }).includes(line));
  assert.ok(buildPrompt({ ...base, kind: "cover", coverBrief: { why: "", problem: "", approach: "", tone: "mirror" } }).includes(line));
  assert.ok(!buildPrompt({ ...base, kind: "pdf", references: "" }).includes("Reference library"));
  // Even if a caller passed it, an evaluation prompt never mentions the library.
  assert.ok(!buildPrompt({ ...base, kind: "evaluate", input: "https://jobs.example.com/1" }).includes("Reference library"));
});
