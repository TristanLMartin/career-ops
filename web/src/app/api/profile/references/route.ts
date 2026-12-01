// hunt: the reference library (lib/hunt-references.mjs). One write path for the CV page and
// the career-ops MCP server.
//   GET                 -> { items: [{ id, title, tags, summary, updated, chars }] }
//   GET    ?id=<id>     -> { item: { id, title, tags, summary, updated, body, chars } }
//   POST   JSON { id?, title?, tags?, summary?, body? } -> { item }  (no id: create; id: update, omitted fields kept)
//   DELETE ?id=<id>     -> { removed }  (soft: moved to references/.trash/)
// Writes are serialized in this process, like the attachments route.
import { careerOpsRoot } from "@/lib/career-ops";
import { ReferenceError, listReferences, readReference, removeReference, saveReference } from "@/lib/hunt-references.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 400_000;

let chain: Promise<unknown> = Promise.resolve();
const serial = <T,>(fn: () => Promise<T> | T): Promise<T> => {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
};

function fail(e: unknown) {
  if (e instanceof ReferenceError) return Response.json({ error: e.message }, { status: e.status });
  console.error("[references]", e);
  return Response.json({ error: "Could not update the reference library." }, { status: 500 });
}

export async function GET(req: Request) {
  try {
    const id = new URL(req.url).searchParams.get("id");
    if (!id) return Response.json({ items: listReferences(careerOpsRoot()) });
    const item = readReference(careerOpsRoot(), id);
    if (!item) return Response.json({ error: `No reference "${id}".` }, { status: 404 });
    return Response.json({ item });
  } catch (e) { return fail(e); }
}

export async function POST(req: Request) {
  try {
    const declared = Number(req.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw new ReferenceError("That reference is too large. Split it into smaller items.", 413);
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) throw new ReferenceError("That reference is too large. Split it into smaller items.", 413);
    let b: { id?: unknown; title?: unknown; tags?: unknown; summary?: unknown; body?: unknown };
    try { b = JSON.parse(text); } catch { throw new ReferenceError("Send JSON: { title, tags, summary, body }."); }
    const str = (v: unknown) => (v === undefined || v === null ? undefined : String(v));
    const item = await serial(() => saveReference(careerOpsRoot(), {
      id: str(b.id) || null,
      title: str(b.title),
      tags: Array.isArray(b.tags) ? b.tags.map(String) : str(b.tags),
      summary: str(b.summary),
      body: str(b.body),
    }));
    return Response.json({ item });
  } catch (e) { return fail(e); }
}

export async function DELETE(req: Request) {
  try {
    const id = new URL(req.url).searchParams.get("id") ?? "";
    return Response.json(await serial(() => removeReference(careerOpsRoot(), id)));
  } catch (e) { return fail(e); }
}
