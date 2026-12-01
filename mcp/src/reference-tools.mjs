// The reference library: extra material about the candidate (smaller projects, write-ups, notes)
// that CV, cover-letter and application-answer tailoring may draw on. Evaluations never read it,
// so adding items costs nothing per job review. Storage is career-ops'
// web/src/lib/hunt-references.mjs (read here with the dashboard's own helpers); saves and
// removals go through the dashboard's /api/profile/references, so validation, the size cap, the
// index rebuild and soft delete are the dashboard's.
import { z } from "zod";
import { ToolError } from "./config.mjs";
import { dashboardPost, dashboardSend } from "./dashboard-client.mjs";

const REF_ID = z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/, "reference ids come from list_references");
/** The dashboard's per-item cap (MAX_REFERENCE_CHARS). */
export const MAX_REFERENCE_CHARS = 60000;

function refused(res, what) {
  const msg = res.json?.error;
  return new ToolError(msg ? `${what}: ${msg}` : `${what} (the dashboard answered HTTP ${res.status}).`);
}

export function referenceTools({ profileArg }) {
  return {
    list_references: {
      description: "The reference library: extra material (smaller projects, write-ups, notes) that tailoring a CV, cover letter or application answers may draw on. Job evaluations never read it. Each item: id, title, tags, one-line summary, updated, chars. Read one with get_reference.",
      input: { profile: profileArg, tag: z.string().max(40).optional().describe("Only items with this tag.") },
      async run(data, a) {
        const M = await data.M();
        const tag = a.tag?.trim().toLowerCase();
        const items = M.references.listReferences(data.root).filter((r) => !tag || r.tags.includes(tag));
        return { total: items.length, items };
      },
    },

    get_reference: {
      description: "One reference library item with its full text (id from list_references).",
      input: { profile: profileArg, id: REF_ID },
      async run(data, a) {
        const M = await data.M();
        const item = M.references.readReference(data.root, a.id);
        if (!item) throw new ToolError(`No reference "${a.id}". Use list_references.`);
        return item;
      },
    },

    save_reference: {
      description: `Add an item to the reference library, or update one (pass its id; fields you leave out keep their values). Write the candidate's own facts and wording: tailoring copies from these items and the fact gate checks claims against them, so never add a number or claim the candidate did not give you. title: short name. tags: a few lowercase words to match jobs by (e.g. ["payments", "go"]). summary: one line, what it is and the result; tailoring picks items from the titles, tags and summaries. body: the details, Markdown, up to ${MAX_REFERENCE_CHARS.toLocaleString("en-US")} characters (split longer material into several items).`,
      input: {
        profile: profileArg,
        id: REF_ID.optional().describe("Update this item. Leave out to add a new one."),
        title: z.string().min(1).max(160).optional(),
        tags: z.array(z.string().min(1).max(40)).max(12).optional(),
        summary: z.string().max(300).optional(),
        body: z.string().min(1).max(MAX_REFERENCE_CHARS).optional(),
      },
      async run(data, a) {
        if (!a.id && (!a.title || !a.body)) throw new ToolError("A new reference needs a title and a body.");
        const res = await dashboardPost(data.p, "/api/profile/references", { id: a.id, title: a.title, tags: a.tags, summary: a.summary, body: a.body });
        if (!res.ok || !res.json?.item) throw refused(res, "Not saved");
        const { body: _b, ...item } = res.json.item;
        void _b;
        return item;
      },
    },

    remove_reference: {
      description: "Remove an item from the reference library (id from list_references). Soft delete: the file is kept in references/.trash/ on the server.",
      input: { profile: profileArg, id: REF_ID },
      async run(data, a) {
        const res = await dashboardSend(data.p, "DELETE", `/api/profile/references?id=${encodeURIComponent(a.id)}`);
        if (!res.ok) throw refused(res, "Not removed");
        return res.json;
      },
    },
  };
}
