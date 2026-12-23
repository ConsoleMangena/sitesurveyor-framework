import { useCallback, useMemo, useState } from "react";
import { Loader2, Megaphone, RefreshCw, Save } from "lucide-react";
import { toast } from "sonner";

import ErrorNotice from "@/components/errors/ErrorNotice.tsx";
import { DashboardHeader, DashboardShell } from "@/components/dashboard/DashboardShell.tsx";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAsyncAction } from "../../hooks/useAsyncAction.ts";
import {
  adminBroadcastNotification,
  adminSetPlatformSetting,
  listPlatformSettings,
  type PlatformSettingRow,
} from "../../lib/repositories/adminControls.ts";

interface AdminSettingsPageProps {
  isPlatformAdmin: boolean;
}

interface BannerValue {
  enabled: boolean;
  text: string;
  link?: string;
}

interface MaintenanceValue {
  enabled: boolean;
  message: string;
}

const inputClass =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";

function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${checked ? "bg-primary" : "bg-muted"}`}
    >
      <span
        className={`absolute top-0.5 size-5 rounded-full bg-white shadow transition-all ${checked ? "left-[22px]" : "left-0.5"}`}
      />
    </button>
  );
}

export default function AdminSettingsPage({ isPlatformAdmin }: AdminSettingsPageProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<PlatformSettingRow[]>([]);
  const [saving, setSaving] = useState<string | null>(null);

  // Known settings, edited through dedicated forms.
  const [banner, setBanner] = useState<BannerValue>({ enabled: false, text: "", link: "" });
  const [maintenance, setMaintenance] = useState<MaintenanceValue>({ enabled: false, message: "" });
  const [flagsJson, setFlagsJson] = useState("{}");
  const flagsError = useMemo(() => {
    try {
      const parsed = JSON.parse(flagsJson || "{}");
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return 'Feature flags must be a JSON object, e.g. {"new_checkout": true}';
      }
      return null;
    } catch {
      return "Invalid JSON.";
    }
  }, [flagsJson]);

  // Broadcast composer.
  const [broadcastTitle, setBroadcastTitle] = useState("");
  const [broadcastBody, setBroadcastBody] = useState("");
  const [broadcastLink, setBroadcastLink] = useState("");
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    if (!isPlatformAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const rows = await listPlatformSettings();
      setSettings(rows);
      const byKey = new Map(rows.map((r) => [r.key, r.value]));
      const b = byKey.get("banner");
      if (b) {
        setBanner({
          enabled: Boolean(b.enabled),
          text: String(b.text ?? ""),
          link: String(b.link ?? ""),
        });
      }
      const m = byKey.get("maintenance_mode");
      if (m) {
        setMaintenance({
          enabled: Boolean(m.enabled),
          message: String(m.message ?? ""),
        });
      }
      const f = byKey.get("feature_flags");
      if (f) setFlagsJson(JSON.stringify(f, null, 2));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load platform settings.");
    } finally {
      setLoading(false);
    }
  }, [isPlatformAdmin]);

  useAsyncAction(load, [load]);

  const saveSetting = async (key: string, value: Record<string, unknown>, description: string) => {
    setSaving(key);
    try {
      await adminSetPlatformSetting(key, value, description);
      toast.success(`Saved "${key}".`);
      await load();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : `Failed to save "${key}".`);
    } finally {
      setSaving(null);
    }
  };

  const handleBroadcast = async () => {
    if (!broadcastTitle.trim()) {
      toast.error("Give the broadcast a title.");
      return;
    }
    setSending(true);
    try {
      const delivered = await adminBroadcastNotification(
        broadcastTitle.trim(),
        broadcastBody.trim(),
        broadcastLink.trim() || undefined,
      );
      toast.success(`Broadcast delivered to ${delivered.toLocaleString()} users.`);
      setBroadcastTitle("");
      setBroadcastBody("");
      setBroadcastLink("");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Broadcast failed.");
    } finally {
      setSending(false);
    }
  };

  if (!isPlatformAdmin) return null;

  return (
    <DashboardShell className="w-full max-w-full">
      <DashboardHeader
        title="Platform settings"
        badge={<Badge variant="secondary">Platform admin</Badge>}
        subtitle="Global banner, maintenance mode, feature flags and broadcast messages — read live by the app via platform_settings"
        meta={`${settings.length} keys`}
        actions={
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading} className="gap-2">
            {loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            Refresh
          </Button>
        }
      />

      {error ? <ErrorNotice tone="danger">{error}</ErrorNotice> : null}
      {loading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="space-y-3 rounded-[4px] border border-border bg-card p-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold">Announcement banner</h3>
                <p className="text-xs text-muted-foreground">
                  Shown at the top of every page while enabled.
                </p>
              </div>
              <Toggle checked={banner.enabled} onChange={(v) => setBanner({ ...banner, enabled: v })} label="Banner enabled" />
            </div>
            <input
              type="text"
              value={banner.text}
              onChange={(e) => setBanner({ ...banner, text: e.target.value })}
              placeholder="Banner text, e.g. Scheduled maintenance tonight 22:00–23:00 UTC"
              className={inputClass}
            />
            <input
              type="text"
              value={banner.link ?? ""}
              onChange={(e) => setBanner({ ...banner, link: e.target.value })}
              placeholder="Optional link, e.g. /status"
              className={inputClass}
            />
            <Button
              size="sm"
              className="gap-2"
              disabled={saving === "banner"}
              onClick={() =>
                void saveSetting(
                  "banner",
                  { enabled: banner.enabled, text: banner.text, link: banner.link || null },
                  "Global announcement banner shown app-wide",
                )
              }
            >
              {saving === "banner" ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              Save banner
            </Button>
          </section>

          <section className="space-y-3 rounded-[4px] border border-border bg-card p-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold">Maintenance mode</h3>
                <p className="text-xs text-muted-foreground">
                  Shows a notice that the platform is under maintenance.
                </p>
              </div>
              <Toggle
                checked={maintenance.enabled}
                onChange={(v) => setMaintenance({ ...maintenance, enabled: v })}
                label="Maintenance mode enabled"
              />
            </div>
            <textarea
              value={maintenance.message}
              onChange={(e) => setMaintenance({ ...maintenance, message: e.target.value })}
              placeholder="Maintenance message, e.g. We are upgrading the survey engine — new runs resume at 23:00 UTC."
              rows={3}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <Button
              size="sm"
              className="gap-2"
              disabled={saving === "maintenance_mode"}
              onClick={() =>
                void saveSetting(
                  "maintenance_mode",
                  { enabled: maintenance.enabled, message: maintenance.message },
                  "Maintenance mode notice",
                )
              }
            >
              {saving === "maintenance_mode" ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              Save maintenance mode
            </Button>
          </section>

          <section className="space-y-3 rounded-[4px] border border-border bg-card p-5">
            <div>
              <h3 className="text-sm font-semibold">Feature flags</h3>
              <p className="text-xs text-muted-foreground">
                JSON object of booleans, e.g. {"{\"eo_change_detection\": true}"}. Read via the
                platform_settings public read policy.
              </p>
            </div>
            <textarea
              value={flagsJson}
              onChange={(e) => setFlagsJson(e.target.value)}
              rows={6}
              spellCheck={false}
              className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            {flagsError ? <p className="text-xs text-destructive">{flagsError}</p> : null}
            <Button
              size="sm"
              className="gap-2"
              disabled={saving === "feature_flags" || !!flagsError}
              onClick={() =>
                void saveSetting(
                  "feature_flags",
                  JSON.parse(flagsJson || "{}"),
                  "Platform feature flags",
                )
              }
            >
              {saving === "feature_flags" ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              Save feature flags
            </Button>
          </section>

          <section className="space-y-3 rounded-[4px] border border-border bg-card p-5">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                <Megaphone className="size-4 text-primary" />
                Broadcast notification
              </h3>
              <p className="text-xs text-muted-foreground">
                Sends an in-app notification to every active user.
              </p>
            </div>
            <input
              type="text"
              value={broadcastTitle}
              onChange={(e) => setBroadcastTitle(e.target.value)}
              placeholder="Title, e.g. New: change detection in the EO engine"
              className={inputClass}
            />
            <textarea
              value={broadcastBody}
              onChange={(e) => setBroadcastBody(e.target.value)}
              placeholder="Message body"
              rows={3}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <input
              type="text"
              value={broadcastLink}
              onChange={(e) => setBroadcastLink(e.target.value)}
              placeholder="Optional link, e.g. /satellite"
              className={inputClass}
            />
            <Button
              size="sm"
              className="gap-2"
              disabled={sending || !broadcastTitle.trim()}
              onClick={() => void handleBroadcast()}
            >
              {sending ? <Loader2 size={14} className="animate-spin" /> : <Megaphone size={14} />}
              Send broadcast
            </Button>
          </section>
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        Raw keys currently stored:{" "}
        {settings.length === 0 ? "none yet" : settings.map((s) => s.key).join(", ")}
      </p>
    </DashboardShell>
  );
}
