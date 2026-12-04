// Regression: tracker rows added by hand (add_tracker_entry, Gmail backfill) have no posting URL
// and no job. update_tracker said '"202" is not a tracker row'
// because findJob's URL lookup returned "" (not nullish) and stopped there. Also: a next step
// with ";" is stored escaped and read back whole.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeWorkspace, startFakeDashboard, callTool } from "./helpers.mjs";

let ws, dash, config;
const apps = () => path.join(ws.root, "data", "applications.md");
const row = (n) => fs.readFileSync(apps(), "utf8").split("\n").find((l) => l.startsWith(`| ${n} |`));
before(async () => {
  ws = makeWorkspace(); dash = await startFakeDashboard(ws.root); config = ws.configFor(dash.port);
  fs.appendFileSync(apps(), [
    "| 202 | 2026-11-26 | Globex | Software Engineer - Backend | N/A | Responded | ❌ | — | added by hand; applied 2026-11-26; Next: book John's calendar link |  |",
    "| 55 | 2026-11-13 | Hooli | Senior Software Engineer | N/A | Interview | ❌ | — | backfilled from Gmail, not evaluated; Next: Waiting on loop scheduling |  |",
    "",
  ].join("\n"));
});
after(async () => { await dash.close(); ws.cleanup(); });

for (const id of ["202", "ID 202", "#202"]) {
  test(`update_tracker finds a hand-added row with no job or URL by "${id}"`, async () => {
    const r = await callTool(config, "update_tracker", { id, append_note: `ping ${id}` });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.value.entry.n, "202");
  });
}

test("update_tracker status + next step on a hand-added row", async () => {
  const r = await callTool(config, "update_tracker", { id: "ID 202", status: "Interview", next_step: "Wait for John's reply on January timing" });
  assert.equal(r.isError, false, r.text);
  assert.match(row(202), /\| Interview \|/);
  assert.ok(row(202).includes("Next: Wait for John's reply on January timing"));
  assert.ok(!row(202).includes("book John's calendar link"));
});

test("next_step with ; is escaped on write and read back whole", async () => {
  const r = await callTool(config, "update_tracker", { id: "55", next_step: "Waiting; nudge Riley if no news", next_date: "2026-12-08" });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.value.entry.next_step, "Waiting; nudge Riley if no news 2026-12-08");
  assert.equal(r.value.entry.next_date, "2026-12-08");
  assert.ok(row(55).includes("Next: Waiting\\; nudge Riley if no news 2026-12-08"), row(55));
  // and it can be replaced again (the stored raw note is what --replace-note gets)
  const again = await callTool(config, "update_tracker", { id: "55", next_step: "Loop scheduled" });
  assert.equal(again.isError, false, again.text);
  assert.equal(again.value.entry.next_step, "Loop scheduled");
  assert.ok(!row(55).includes("nudge Riley"), row(55));
});

test("get_job works on a hand-added row", async () => {
  const g = await callTool(config, "get_job", { id: "ID 55" });
  assert.equal(g.isError, false, g.text);
  assert.equal(g.value.company, "Hooli");
});
