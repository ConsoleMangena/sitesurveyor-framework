/**
 * The workspace header button that opens the Sandbox.
 *
 * It appears wherever the Sandbox can run. The desktop shell opens its own
 * window over the Python engine it spawns; a browser opens the same page as an
 * in-app route, against the hosted engine configured on its connect screen.
 */

import { Satellite } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { canOpenSandbox, openSandbox } from "./openSandbox";

export default function WorkbenchLauncher() {
  const navigate = useNavigate();
  const [opening, setOpening] = useState(false);
  if (!canOpenSandbox()) return null;

  const open = async () => {
    setOpening(true);
    try {
      const route = await openSandbox();
      if (route) navigate(route);
    } catch (error) {
      // A silent failure here reads as a dead button — say what happened.
      toast.error("Could not open the Sandbox", {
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
      title="Open the Sandbox — the Earth Observation workspace"
      className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs hover:bg-accent disabled:opacity-50"
    >
      <Satellite className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">Sandbox</span>
    </button>
  );
}
