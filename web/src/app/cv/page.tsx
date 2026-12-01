import { CvEditor } from "@/components/cv-editor";
import { ReferenceLibrary } from "@/components/hunt/reference-library"; // hunt: reference library

export const dynamic = "force-dynamic";

export default function CvPage() {
  return (
    <>
      <CvEditor />
      <ReferenceLibrary />
    </>
  );
}
