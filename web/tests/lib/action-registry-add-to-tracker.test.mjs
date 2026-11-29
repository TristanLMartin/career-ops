// hunt: the assistant's addToTracker action — confirm first, then the Tracker's add endpoint.
import assert from "node:assert/strict";
import test from "node:test";

import "../helpers/web-ts-alias-loader.mjs";

const { dispatch } = await import("../../src/app/actions/registry.ts");
const { buildSystemPreamble } = await import("../../src/lib/assistant-preamble.mjs");

function context(answer = null) {
  const adds = [];
  const pushes = [];
  return {
    adds, pushes,
    ctx: {
      push(p) { pushes.push(p); }, replace() {}, startJob() { return null; }, inbox: [], applications: [], jobForUrl() {},
      rememberFact() {}, writeStatus() {}, setApplyField() {}, startApply() {},
      addTrackerEntry(entry) { adds.push(entry); return Promise.resolve(answer); },
    },
  };
}

test("asks before adding, names the job, status and applied date", async () => {
  const { ctx, adds } = context();
  const r = dispatch("addToTracker", { company: " Acme ", role: "Senior  Backend Engineer", date: "2026-11-20", note: "referral" }, ctx);
  assert.equal(r.status, "confirm");
  assert.equal(r.summary, "Add Acme · Senior Backend Engineer to your tracker as Applied, applied 2026-11-20?");
  assert.equal(adds.length, 0, "nothing is written before the user confirms");
  const info = r.run();
  assert.equal(await info.failure, null);
  assert.deepEqual(adds, [{ company: "Acme", role: "Senior Backend Engineer", status: "Applied", date: "2026-11-20", notes: "referral" }]);
});

test("a refusal from the endpoint (already tracked) reaches the card as the failure", async () => {
  const { ctx } = context("Not added: it is already ID 54 (Salesforce · FDE, Interview).");
  const r = dispatch("addToTracker", { company: "Salesforce", role: "FDE", status: "interview" }, ctx);
  assert.match(r.summary, /as Interview, applied today\?$/);
  assert.match(await r.run().failure, /already ID 54/);
});

test("bad input is ignored with a reason, never sent", () => {
  const { ctx, adds } = context();
  assert.equal(dispatch("addToTracker", { company: "Acme" }, ctx).status, "ignored");
  assert.equal(dispatch("addToTracker", { company: "Acme", role: "R", status: "Evaluated" }, ctx).status, "ignored");
  assert.equal(dispatch("addToTracker", { company: "Acme", role: "R", date: "11/20/2026" }, ctx).status, "ignored");
  assert.equal(dispatch("addToTracker", { company: "Acme", role: "R", url: "javascript:alert(1)" }, ctx).status, "ignored");
  const { ctx: noWrite } = context();
  delete noWrite.addTrackerEntry;
  assert.equal(dispatch("addToTracker", { company: "Acme", role: "R" }, noWrite).status, "ignored");
  assert.equal(adds.length, 0);
});

test("force is passed only when asked, and the card says so", () => {
  const { ctx } = context();
  const r = dispatch("addToTracker", { company: "Acme", role: "R", status: "Speculative", force: true }, ctx);
  assert.equal(r.summary, "Add Acme · R to your tracker as Speculative? (even though a similar role is already tracked)");
});

test("navigate may open the Tracker, searched", () => {
  const { ctx, pushes } = context();
  dispatch("navigate", { path: "/tracker?q=ID%2054" }, ctx);
  dispatch("navigate", { path: "/trackers" }, ctx);
  assert.deepEqual(pushes, ["/tracker?q=ID%2054"]);
});

test("the assistant is told how to find a row and when to add one", () => {
  const p = buildSystemPreamble();
  assert.match(p, /addToTracker \{"company"/);
  assert.match(p, /FIND its number first: search data\/applications\.md/);
  assert.match(p, /\/tracker\?q=/);
});
