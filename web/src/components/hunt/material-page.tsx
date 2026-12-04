"use client";
// hunt: client half of /study-materials/<id>: the shared viewer, full size, with previous /
// next links (j/k too) through the same company's items.
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { MaterialViewer, type Material, type TaskInfo } from "@/components/hunt/material-viewer";

export function MaterialPage({ m, tasks, prevId, nextId, position }: { m: Material; tasks: TaskInfo; prevId: string | null; nextId: string | null; position: string }) {
  const router = useRouter();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const to = e.key === "j" ? nextId : e.key === "k" ? prevId : null;
      if (to) { e.preventDefault(); router.push(`/study-materials/${to}`); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prevId, nextId, router]);
  return (
    <>
      {position && <p className="mb-1 text-xs text-faint">{position} at {m.company}</p>}
      <MaterialViewer
        m={m}
        tasks={tasks}
        mode="page"
        prev={prevId ? { href: `/study-materials/${prevId}` } : null}
        next={nextId ? { href: `/study-materials/${nextId}` } : null}
        onChanged={() => router.refresh()}
      />
    </>
  );
}
