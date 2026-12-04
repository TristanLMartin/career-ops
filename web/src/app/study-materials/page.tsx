// hunt: Study materials — every piece of interview prep material recruiters sent, grouped by
// company, then by job (tracker row), plus a company-wide group. On wide screens the page fills
// the window and the list and the viewer scroll separately (components/hunt/study-materials).
// Storage and rules: lib/hunt-study-materials.mjs; writes go through
// /api/profile/study-materials (the MCP server writes through the same route).
import { careerOpsRoot } from "@/lib/career-ops";
import { KINDS, STATUSES, groupMaterials, inboxFiles, listMaterials, materialsSummary, studyTaskIds } from "@/lib/hunt-study-materials.mjs";
import { StudyMaterials, type MaterialGroup } from "@/components/hunt/study-materials";

export const dynamic = "force-dynamic";

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v ?? "").slice(0, 200);

export default async function StudyMaterialsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const root = careerOpsRoot();
  const filters = { company: one(sp.company), tracker: one(sp.tracker), kind: one(sp.kind), status: one(sp.status), q: one(sp.q), open: one(sp.id) };
  let groups: MaterialGroup[] = [];
  let companyCounts: { company: string; count: number }[] = [];
  let error = "";
  let tasks = new Map<string, { day: string | number; text: string }>();
  let summary = { total: 0, unscheduled: 0, awaiting_files: [] as { id: string; title: string; awaiting_file: string }[], inbox: 0 };
  try {
    const items = listMaterials(root, {
      company: filters.company || undefined, tracker_id: filters.tracker || undefined, kind: filters.kind || undefined,
      status: filters.status || undefined, query: filters.q || undefined,
    });
    groups = groupMaterials(items) as MaterialGroup[];
    const counts = new Map<string, number>();
    for (const r of listMaterials(root)) counts.set(r.company, (counts.get(r.company) ?? 0) + 1);
    companyCounts = [...counts].sort((a, b) => a[0].localeCompare(b[0])).map(([company, count]) => ({ company, count }));
    summary = materialsSummary(root);
    tasks = await studyTaskIds(root);
  } catch (e) {
    error = e instanceof Error ? e.message : "Could not read the study materials.";
  }
  const taskInfo = Object.fromEntries([...tasks].map(([id, t]) => [id, { day: String(t.day), text: t.text }]));
  return (
    <div className="mx-auto flex max-w-[1800px] flex-col px-4 py-6 sm:px-6 max-sm:pb-24 lg:h-dvh lg:py-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h1 className="font-display text-2xl tracking-tight text-landing">Study materials</h1>
        <p className="hidden text-xs text-faint lg:block">Click to view here · ⌘/Ctrl-click opens a new tab · j/k to step through</p>
      </div>
      <div className="mt-3 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col">
        {error ? (
          <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>
        ) : (
          <StudyMaterials
            groups={groups}
            companyCounts={companyCounts}
            total={summary.total}
            unscheduled={summary.unscheduled}
            kinds={[...KINDS]}
            statuses={[...STATUSES]}
            filters={filters}
            tasks={taskInfo}
            inbox={inboxFiles(root)}
            awaiting={summary.awaiting_files}
          />
        )}
      </div>
    </div>
  );
}
