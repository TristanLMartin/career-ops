// hunt: serves one stored study material file: GET ?id=<material id>[&download=1].
// Same rules as /api/profile/attachments/file: the type is the one sniffed at ingest, PDFs and
// images open inline, everything else downloads; nosniff plus a CSP that allows no script, and
// CSP `sandbox` on every type but PDF (see that route for why PDFs can't take it).
import fs from "node:fs";
import { careerOpsRoot } from "@/lib/career-ops";
import { contentDisposition, kindOf } from "@/lib/hunt-attachments.mjs";
import { MaterialError, readMaterialFile } from "@/lib/hunt-study-materials.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BASE_CSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; object-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  try {
    const { record, file } = readMaterialFile(careerOpsRoot(), sp.get("id") ?? "");
    const kind = kindOf(record.mime);
    const inline = sp.get("download") !== "1" && (kind === "pdf" || kind === "image" || kind === "text" || kind === "markdown");
    const type = kind === "text" || kind === "markdown" ? "text/plain; charset=utf-8" : record.mime;
    const body = fs.readFileSync(file);
    return new Response(new Uint8Array(body), {
      headers: {
        "content-type": type,
        "content-length": String(body.length),
        "content-disposition": contentDisposition(inline ? "inline" : "attachment", record.filename),
        "x-content-type-options": "nosniff",
        "content-security-policy": kind === "pdf" ? BASE_CSP : `${BASE_CSP}; sandbox`,
        "cross-origin-resource-policy": "same-origin",
        "referrer-policy": "no-referrer",
        "cache-control": "private, max-age=0, must-revalidate",
      },
    });
  } catch (e) {
    const status = e instanceof MaterialError ? e.status : 500;
    if (status === 500) console.error("[study-materials/file]", e);
    return new Response("Not found", { status, headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" } });
  }
}
