// Tracker search box (matchesQuery) and the all-rows option the search reads.
import assert from "node:assert/strict";
import { test } from "node:test";
import { matchesQuery, trackerRows } from "../../src/lib/hunt-tracker.mjs";

const row = { n: "12", company: "Stripe", role: "Backend Engineer, Radar", location: "Seattle, WA", status: "Applied", url: "https://stripe.com/jobs/search?gh_jid=8301253" };

test("an ID finds that row only, in any of the ways people type it", () => {
  for (const q of ["12", "ID 12", "id12", "#12", " 012 "]) assert.equal(matchesQuery(row, q), true, q);
  for (const q of ["1", "13", "ID 120"]) assert.equal(matchesQuery(row, q), false, q);
});

test("a link finds the same posting, not a sibling on the same board", () => {
  assert.equal(matchesQuery(row, "https://stripe.com/jobs/search?gh_jid=8301253&utm_source=x"), true);
  assert.equal(matchesQuery(row, "https://stripe.com/jobs/search?gh_jid=999"), false);
  assert.equal(matchesQuery({ ...row, url: "" }, "https://stripe.com/jobs/search?gh_jid=8301253"), false);
});

test("words must all appear in company, role, location or status", () => {
  assert.equal(matchesQuery(row, "stripe radar"), true);
  assert.equal(matchesQuery(row, "SEATTLE applied"), true);
  assert.equal(matchesQuery(row, "stripe nyc"), false);
  assert.equal(matchesQuery(row, ""), true);
});

test("trackerRows keeps only in-flight rows unless all is asked for", () => {
  const apps = [
    { n: "1", date: "2026-11-01", company: "A", role: "R", status: "Evaluated", notes: "", url: "" },
    { n: "2", date: "2026-11-02", company: "B", role: "R", status: "Applied", notes: "", url: "" },
  ];
  assert.deepEqual(trackerRows(apps, []).map((r) => r.n), ["2"]);
  assert.deepEqual(trackerRows(apps, [], {}, Date.now(), { all: true }).map((r) => r.n), ["1", "2"]);
});
