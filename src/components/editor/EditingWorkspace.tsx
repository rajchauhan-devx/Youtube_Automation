import { useEffect, useState } from "react";
import type { Script } from "../../data";
import { ArtifactsTab } from "../artifacts/ArtifactsTab";
import { ReviewAdjustTab } from "./ReviewAdjustTab";
import { DirectorCuts } from "./DirectorCuts";
export function EditingWorkspace({
  script,
  onUpdate,
}: {
  script: Script | null;
  onUpdate: (patch: Partial<Script>) => unknown;
}) {
  const [mode, setMode] = useState<"legacy" | "enhanced" | "director">(
    script?.editingProjectId ? "enhanced" : "legacy",
  );

  useEffect(() => {
    setMode(script?.editingProjectId ? "enhanced" : "legacy");
  }, [script?.id, script?.editingProjectId]);
  return (
    <>
      <div className="studio-card mb-4 flex flex-wrap items-center gap-2 p-2">
        <button
          className={mode === "legacy" ? "studio-btn-primary !py-2" : "studio-btn-ghost !border-transparent !bg-transparent"}
          onClick={() => setMode("legacy")}
        >
          Legacy timeline & export
        </button>
        <button
          className={mode === "enhanced" ? "studio-btn-primary !py-2" : "studio-btn-ghost !border-transparent !bg-transparent"}
          onClick={() => setMode("enhanced")}
        >
          Enhanced revision & export
        </button>
        <button disabled={!script} className={mode === "director" ? "studio-btn-primary !py-2" : "studio-btn-ghost !py-2"} onClick={() => setMode("director")}>Director cuts</button>
      </div>
      {mode === "director" && script ? <DirectorCuts key={script.id} id={script.id}/> : mode === "legacy" ? (
        <ReviewAdjustTab script={script} onUpdate={onUpdate} />
      ) : (
        <ArtifactsTab
          key={script?.id}
          script={script}
          onUpdate={onUpdate}
          editor
        />
      )}
    </>
  );
}
