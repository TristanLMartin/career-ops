// hunt: Tracker search across EVERY tracker row (the page itself lists only the ones in flight),
// so an Evaluated or Discarded job can be found by ID, link, company or role and its status changed.
import { readApplications, readApplicationStatusLog } from "@/lib/career-ops";
import { readHuntEnrichment } from "@/lib/hunt-data";
import { isInFlight, matchesQuery, parseStatusLog, trackerRows } from "@/lib/hunt-tracker.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LIMIT = 25;

export async function GET(req: Request) {
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim().slice(0, 300);
  if (!q) return Response.json({ q, total: 0, rows: [] });
  let logText = "";
  try { logText = readApplicationStatusLog() ?? ""; } catch { /* dates fall back to the tracker */ }
  const rows = (trackerRows(readApplications(), parseStatusLog(logText), readHuntEnrichment().jobs, Date.now(), { all: true }) as Array<{ status: string; updated: string; n: string }>)
    .filter((r) => matchesQuery(r, q))
    .sort((a, b) => Number(isInFlight(b.status)) - Number(isInFlight(a.status)) || (b.updated > a.updated ? 1 : b.updated < a.updated ? -1 : 0) || Number(b.n) - Number(a.n));
  return Response.json({ q, total: rows.length, rows: rows.slice(0, LIMIT) });
}
