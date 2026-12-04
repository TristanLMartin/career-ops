// Tracker notes are one cell split on "; ". A ";" inside a note (in parentheses, or escaped
// as "\;" by escapeNote) must not cut it: row ID 54's next step was read back truncated.
import assert from "node:assert/strict";
import { test } from "node:test";
import { escapeNote, nextStep, noteParts, trackerRows } from "../../src/lib/hunt-tracker.mjs";

const rowA = "Recruiter screen done; Next: Email Jordan when ready to take the HackerRank so she resends it (no extension; fresh link on request) 2026-12-07; Interview: Tue 2026-11-24 10:30";

test("a ; inside parentheses stays in its note (a tracker row)", () => {
  assert.deepEqual(noteParts(rowA), [
    "Recruiter screen done",
    "Next: Email Jordan when ready to take the HackerRank so she resends it (no extension; fresh link on request) 2026-12-07",
    "Interview: Tue 2026-11-24 10:30",
  ]);
  assert.equal(nextStep(rowA).text, "Email Jordan when ready to take the HackerRank so she resends it (no extension; fresh link on request) 2026-12-07");
});

test("escapeNote protects a bare ; and nextStep reads it back whole; raw stays the stored text", () => {
  const note = `Next: ${escapeNote("Waiting; nudge Riley if no news")} 2026-12-08`;
  assert.equal(note, "Next: Waiting\\; nudge Riley if no news 2026-12-08");
  const notes = `backfilled from Gmail; ${note}; 2026-11-25: Riley says still screening`;
  assert.equal(noteParts(notes).length, 3);
  const ns = nextStep(notes);
  assert.equal(ns.text, "Waiting; nudge Riley if no news 2026-12-08");
  assert.equal(ns.raw, note);
  assert.equal(trackerRows([{ n: "55", date: "2026-11-13", company: "Hooli", role: "SWE", status: "Interview", url: "", notes }], [], {})[0].next, "Waiting; nudge Riley if no news 2026-12-08");
});

test("an unmatched ( does not swallow the notes after it; escapeNote leaves parenthesized ; alone", () => {
  assert.deepEqual(noteParts("call (maybe Tue; Next: book it"), ["call (maybe Tue", "Next: book it"]);
  assert.equal(escapeNote("a (b; c) d; e"), "a (b; c) d\\; e");
  assert.equal(escapeNote("already\\; escaped"), "already\\; escaped");
});
