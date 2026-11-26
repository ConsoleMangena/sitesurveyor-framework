import { useEffect, useState } from "react";
import { AlertTriangle, Info, X } from "lucide-react";
import { getPlatformSetting } from "../../lib/repositories/adminControls.ts";

interface BannerState {
  text: string;
  link: string | null;
}

/**
 * Reads the admin-controlled `banner` and `maintenance_mode` rows from
 * platform_settings (public read policy) and renders them above the app.
 * Degrades silently when the table or keys do not exist yet.
 */
export function PlatformBanner() {
  const [banner, setBanner] = useState<BannerState | null>(null);
  const [maintenance, setMaintenance] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [b, m] = await Promise.all([
          getPlatformSetting("banner"),
          getPlatformSetting("maintenance_mode"),
        ]);
        if (cancelled) return;
        if (b?.enabled && typeof b.text === "string" && b.text.trim()) {
          setBanner({ text: b.text, link: typeof b.link === "string" ? b.link : null });
        }
        if (m?.enabled && typeof m.message === "string" && m.message.trim()) {
          setMaintenance(m.message);
        }
      } catch {
        // Settings table not deployed yet — no banner.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (dismissed || (!banner && !maintenance)) return null;

  return (
    <div className="relative z-40 space-y-0">
      {maintenance ? (
        <div
          role="alert"
          className="flex items-start gap-2 bg-warning/12 px-4 py-2 text-xs font-medium text-warning"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{maintenance}</span>
        </div>
      ) : null}
      {banner ? (
        <div className="flex items-start gap-2 bg-primary/10 px-4 py-2 text-xs font-medium text-primary">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            {banner.link ? (
              <a href={banner.link} className="underline underline-offset-2">
                {banner.text}
              </a>
            ) : (
              banner.text
            )}
          </span>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Dismiss announcement"
            className="shrink-0 rounded p-0.5 hover:bg-primary/15"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
