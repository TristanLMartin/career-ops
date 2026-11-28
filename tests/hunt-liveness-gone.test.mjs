import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeGone } from "../scripts/hunt-liveness.mjs";

test("mergeGone closes postings an evaluation found gone; a newer active check wins", () => {
  const checks = { u2: { verdict: "active", at: "2026-11-30" }, u3: { verdict: "active", at: "2026-11-20" } };
  const gone = new Map([
    ["u1", { at: "2026-11-28T23:00:00Z", status: "error: gated: needs_confirmation: Sorry, this job was removed" }],
    ["u2", { at: "2026-11-28T23:00:00Z", status: "error: gated: needs_confirmation: 404" }],
    ["u3", { at: "2026-11-28T23:00:00Z", status: "error: gated: needs_confirmation: 404" }],
  ]);
  assert.equal(mergeGone(checks, gone), 2);
  assert.equal(checks.u1.verdict, "expired");
  assert.match(checks.u1.reason, /^evaluation: Sorry, this job was removed/);
  assert.equal(checks.u2.verdict, "active");
  assert.equal(checks.u3.verdict, "expired");
});
