import { useEffect, useState } from "react";
import { WifiOff } from "lucide-react";
import { useBrowserOnlineStatus } from "../lib/hooks/useBrowserOnlineStatus.ts";
import ErrorNotice from "./errors/ErrorNotice.tsx";
import { isTauri } from "../lib/desktop/tauri.ts";
import { listOutbox } from "../lib/offline/outbox.ts";

export default function OfflineStatusBanner() {
  const online = useBrowserOnlineStatus();
  const [queued, setQueued] = useState(0);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    const refresh = () => {
      void listOutbox().then((entries) => {
        if (!disposed) setQueued(entries.length);
      });
    };
    refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, []);

  if (online) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-4000 px-3 pb-[max(8px,env(safe-area-inset-bottom))]">
      <div className="pointer-events-auto mx-auto max-w-3xl">
        <ErrorNotice
          tone="warning"
          role="status"
          layout="banner"
          icon={<WifiOff size={16} />}
          title="Working offline"
        >
          Cached app pages may remain available. Workspace reads and writes,
          sign-in, and other network operations require a connection.
          {isTauri() && queued > 0
            ? ` ${queued} action${queued === 1 ? "" : "s"} queued — ${queued === 1 ? "it" : "they"} will sync automatically when you are back online.`
            : ""}
        </ErrorNotice>
      </div>
    </div>
  );
}
