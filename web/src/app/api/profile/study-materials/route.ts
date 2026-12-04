// hunt: the study materials library (lib/hunt-study-materials.mjs). One write path for the
// Study materials page and the career-ops MCP server.
//   GET                        -> { groups, summary }          (filters: company, tracker, kind, status, tag, q, unscheduled=1)
//   GET  ?id=<id>[&text=1&offset=&max_chars=]  -> { item }   (item.text when text=1)
//   POST JSON { op: add | update | remove | link | unlink | finish_upload | import_inbox, ... } -> the op's result
//   POST ?op=file&filename=&company=&tracker=&title=&source=&kind=&summary=   body = raw bytes -> { item, created, duplicate? }
//   POST ?op=chunk&upload_id=&index=&total=   body = raw chunk bytes      -> { received, total, missing }
// Writes are serialized in this process, like the attachments route. URL fetches run inside the
// serial section too (one at a time; each has its own timeout and size cap).
import { careerOpsRoot, readApplications } from "@/lib/career-ops";
import {
  CHUNK_MAX_BYTES, MaterialError, applyMaterialOp, getMaterial, groupMaterials, listMaterials, materialsSummary, maxMaterialBytes, uploadChunk, addMaterial,
} from "@/lib/hunt-study-materials.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_JSON_BYTES = 200_000;

let chain: Promise<unknown> = Promise.resolve();
const serial = <T,>(fn: () => Promise<T> | T): Promise<T> => {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
};

function fail(e: unknown) {
  if (e instanceof MaterialError) return Response.json({ error: e.message }, { status: e.status });
  console.error("[study-materials]", e);
  return Response.json({ error: "Could not update the study materials." }, { status: 500 });
}

const ctx = () => ({ apps: readApplications() });

/** The request body, refusing it once it passes the cap (Content-Length first, then while streaming). */
async function readCapped(req: Request, max: number): Promise<Buffer> {
  const declared = Number(req.headers.get("content-length"));
  const tooBig = () => new MaterialError(`That upload is over the ${Math.round(max / 1024)} KB limit for this request.`, 413);
  if (Number.isFinite(declared) && declared > max) throw tooBig();
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => {}); throw tooBig(); }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

export async function GET(req: Request) {
  try {
    const sp = new URL(req.url).searchParams;
    const root = careerOpsRoot();
    const id = sp.get("id");
    if (id) {
      const max = Math.min(Math.max(Number(sp.get("max_chars")) || 20000, 100), 200000);
      return Response.json({ item: getMaterial(root, id, { include_text: sp.get("text") === "1", offset: Number(sp.get("offset")) || 0, max_chars: max }) });
    }
    const items = listMaterials(root, {
      company: sp.get("company") || undefined,
      tracker_id: sp.get("tracker") || undefined,
      kind: sp.get("kind") || undefined,
      status: sp.get("status") || undefined,
      tag: sp.get("tag") || undefined,
      query: sp.get("q") || undefined,
      unscheduled_only: sp.get("unscheduled") === "1",
    });
    return Response.json({ total: items.length, groups: groupMaterials(items), summary: materialsSummary(root) });
  } catch (e) { return fail(e); }
}

export async function POST(req: Request) {
  try {
    const sp = new URL(req.url).searchParams;
    const root = careerOpsRoot();
    const op = sp.get("op");
    if (op === "chunk") {
      const bytes = await readCapped(req, CHUNK_MAX_BYTES);
      return Response.json(await serial(() => uploadChunk(root, { upload_id: sp.get("upload_id"), index: sp.get("index"), total: sp.get("total"), bytes })));
    }
    if (op === "file") {
      const bytes = await readCapped(req, maxMaterialBytes());
      const fields = {
        company: sp.get("company") || undefined, tracker_id: sp.get("tracker") || undefined, job_id: sp.get("job_id") || undefined,
        title: sp.get("title") || undefined, source: sp.get("source") || undefined, kind: sp.get("kind") || undefined,
        summary: sp.get("summary") || undefined, tags: sp.get("tags") || undefined, filename: sp.get("filename") || "file", bytes,
      };
      const out = await serial(() => addMaterial(root, fields, ctx()));
      return Response.json(out, { status: out.created ? 201 : 200 });
    }
    const text = await readCapped(req, MAX_JSON_BYTES);
    let body: Record<string, unknown>;
    try { body = JSON.parse(text.toString("utf8")); } catch { throw new MaterialError("Send JSON: { op, ... }."); }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new MaterialError("Send JSON: { op, ... }.");
    return Response.json(await serial(() => applyMaterialOp(root, body, ctx())));
  } catch (e) { return fail(e); }
}
