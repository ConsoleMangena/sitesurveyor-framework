/**
 * The workspace header button that opens the EO workbench window.
 *
 * Desktop-shell only: the workbench drives the local Python engine the shell
 * spawns, which a browser build has no access to — so the button must not
 * appear there.
 */

import { Satellite } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { invokeShell, isTauri } from "@/lib/desktop/tauri";

export default function WorkbenchLauncher() {
  const [opening, setOpening] = useState(false);
  if (!isTauri()) return null;

  const open = async () => {
    setOpening(true);
    try {
      await invokeShell("workbench_open");
    } catch (error) {
      // A silent failure here reads as a dead button — say what happened.
      toast.error("Could not open the Earth Observation workbench", {
        description: error instanceof Error ? error.message : "The engine window could not start.",
      });
    } finally {
      setOpening(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void open()}
      disabled={opening}
      title="Open the Earth Observation workbench — the local analysis engine"
      className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs hover:bg-accent disabled:opacity-50"
    >
      <Satellite className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">EO Workbench</span>
    </button>
  );
}
