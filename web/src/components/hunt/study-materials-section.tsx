// hunt: the job page's "Study materials (N)" section: this tracker row's prep material
// (titles, kind, status) with a link to the filtered Study materials page.
import Link from "next/link";
import { careerOpsRoot } from "@/lib/career-ops";
import { listMaterials } from "@/lib/hunt-study-materials.mjs";

const STATUS_LABEL: Record<string, string> = { unread: "unread", in_plan: "in plan", done: "done" };

export function StudyMaterialsSection({ tracker }: { tracker: string }) {
  let items: { id: string; title: string; kind: string; status: string }[] = [];
  try { items = listMaterials(careerOpsRoot(), { tracker_id: tracker }); } catch { return null; }
  const href = `/study-materials?tracker=${encodeURIComponent(tracker)}`;
  return (
    <section aria-labelledby="study-materials" className="mt-6">
      <h2 id="study-materials" className="text-sm font-semibold text-foreground">
        <Link href={href} className="hover:text-brand-text">Study materials ({items.length})</Link>
      </h2>
      {items.length === 0 ? (
        <p className="mt-1 text-sm text-faint">None yet.</p>
      ) : (
        <ul className="mt-1 space-y-0.5 text-sm">
          {items.slice(0, 8).map((m) => (
            <li key={m.id}>
              <Link href={`/study-materials/${m.id}`} className="text-brand-text underline-offset-2 hover:underline">{m.title}</Link>
              <span className="text-xs text-faint"> · {m.kind} · {STATUS_LABEL[m.status] ?? m.status}</span>
            </li>
          ))}
          {items.length > 8 && <li><Link href={href} className="text-xs text-muted hover:text-foreground">All {items.length}</Link></li>}
        </ul>
      )}
    </section>
  );
}
