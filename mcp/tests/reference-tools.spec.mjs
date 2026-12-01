// list_references / get_reference / save_reference / remove_reference, against the fixture
// through a stand-in dashboard that uses career-ops' real storage lib.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeWorkspace, startFakeDashboard, callTool } from "./helpers.mjs";

let ws, dash, config;
before(async () => { ws = makeWorkspace(); dash = await startFakeDashboard(ws.root); config = ws.configFor(dash.port); });
after(async () => { await dash.close(); ws.cleanup(); });

test("save a new item, list it (and by tag), read it, update one field, remove it", async () => {
  const empty = await callTool(config, "list_references", {});
  assert.equal(empty.isError, false, empty.text);
  assert.equal(empty.value.total, 0);

  const saved = await callTool(config, "save_reference", { title: "Garden sensors", tags: ["infra", "observability"], summary: "12 sensors, 3 alerts", body: "Set up 12 soil sensors and 3 alerts." });
  assert.equal(saved.isError, false, saved.text);
  assert.equal(saved.value.id, "garden-sensors");
  assert.equal(saved.value.created, true);
  assert.equal(saved.value.body, undefined); // the reply is the record, not the text back
  assert.ok(fs.existsSync(path.join(ws.root, "references", "INDEX.md")));
  assert.equal(dash.calls.at(-1).url, "/api/profile/references");

  assert.equal((await callTool(config, "list_references", { tag: "infra" })).value.total, 1);
  assert.equal((await callTool(config, "list_references", { tag: "payments" })).value.total, 0);

  const got = await callTool(config, "get_reference", { id: "garden-sensors" });
  assert.equal(got.value.body, "Set up 12 soil sensors and 3 alerts.");

  const upd = await callTool(config, "save_reference", { id: "garden-sensors", summary: "12 sensors" });
  assert.equal(upd.isError, false, upd.text);
  assert.equal(upd.value.created, false);
  assert.equal((await callTool(config, "get_reference", { id: "garden-sensors" })).value.body, "Set up 12 soil sensors and 3 alerts.");

  const rm = await callTool(config, "remove_reference", { id: "garden-sensors" });
  assert.equal(rm.isError, false, rm.text);
  assert.equal((await callTool(config, "list_references", {})).value.total, 0);
});

test("refusals: a new item needs a title and body; unknown and bad ids", async () => {
  assert.match((await callTool(config, "save_reference", { title: "x" })).text, /needs a title and a body/);
  assert.match((await callTool(config, "get_reference", { id: "nope" })).text, /No reference/);
  assert.match((await callTool(config, "remove_reference", { id: "nope" })).text, /Not removed: No reference/);
  await assert.rejects(callTool(config, "get_reference", { id: "../cv" }), /reference ids come from list_references/); // schema refuses path-like ids
});
