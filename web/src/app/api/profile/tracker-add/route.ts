// hunt: add a job to the tracker by hand (Tracker page "Add a job", MCP add_tracker_entry).
// Runs scripts/hunt-tracker-add.mjs: duplicate check, then upstream's import path
// (reserved number, tracker-addition TSV, merge-tracker.mjs). Zero AI tokens.
import { spawn } from "node:child_process";
import path from "node:path";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { readJsonObject } from "@/lib/json-body";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

export async function POST(req: Request) {
  const body = await readJsonObject<Record<string, unknown>>(req);
  if (!body) return Response.json({ status: "invalid", message: "bad request" }, { status: 400 });
  const input = {
    company: str(body.company, 200), role: str(body.role, 300), status: str(body.status, 40), date: str(body.date, 10),
    url: str(body.url, 2000), location: str(body.location, 200), notes: str(body.notes, 300),
  };
  const script = path.join(path.dirname(rootScript("scan")), "scripts", "hunt-tracker-add.mjs");
  const args = [script, ...(body.force === true ? ["--force"] : [])];
  const out = await new Promise<string>((resolve) => {
    const child = spawn(process.execPath, args, { cwd: resolveCodeRoot(process.cwd(), process.env), env: { ...process.env, CAREER_OPS_ROOT: careerOpsRoot() }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    const timer = setTimeout(() => child.kill("SIGTERM"), 60000);
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", () => { /* merge-tracker warnings; the JSON line carries the outcome */ });
    child.on("close", () => { clearTimeout(timer); resolve(stdout); });
    child.stdin.end(JSON.stringify(input));
  });
  const last = out.trim().split("\n").pop() ?? "";
  try {
    const j = JSON.parse(last);
    return Response.json(j, { status: j.status === "invalid" ? 400 : j.status === "error" ? 500 : 200 });
  } catch {
    return Response.json({ status: "error", message: "The tracker helper didn't answer. Check the Tracker before trying again." }, { status: 500 });
  }
}
