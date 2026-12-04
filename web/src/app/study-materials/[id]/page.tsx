// hunt: one study material, full page (opened in a new tab from the Study materials list, or
// on a phone). Previous / next step through the same company's items in list order.
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { careerOpsRoot } from "@/lib/career-ops";
import { getMaterial, groupMaterials, listMaterials, studyTaskIds } from "@/lib/hunt-study-materials.mjs";
import { MaterialPage } from "@/components/hunt/material-page";
import type { Material } from "@/components/hunt/material-viewer";

export const dynamic = "force-dynamic";

export default async function StudyMaterialPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const root = careerOpsRoot();
  let m: Material;
  try { m = getMaterial(root, id) as Material; } catch { notFound(); }
  const groups = groupMaterials(listMaterials(root, { company: m.company })) as { jobs: { items: Material[] }[]; company_wide: Material[] }[];
  const order = groups.flatMap((g) => [...g.jobs.flatMap((j) => j.items), ...g.company_wide]);
  const i = order.findIndex((x) => x.id === m.id);
  const tasks = Object.fromEntries([...(await studyTaskIds(root))].map(([tid, t]) => [tid, { day: String(t.day), text: t.text }]));
  return (
    <div className="mx-auto max-w-[1400px] px-4 py-5 sm:px-6 max-sm:pb-24">
      <Link href={`/study-materials?company=${encodeURIComponent(m.company)}&id=${m.id}`} className="inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
        <ChevronLeft className="size-4" /> {m.company} study materials
      </Link>
      <div className="mt-3">
        <MaterialPage m={m} tasks={tasks} prevId={order[i - 1]?.id ?? null} nextId={order[i + 1]?.id ?? null} position={i >= 0 ? `${i + 1} of ${order.length}` : ""} />
      </div>
    </div>
  );
}
