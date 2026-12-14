import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  CheckCircle2,
  CreditCard,
  Database,
  Download,
  FileSpreadsheet,
  HardDrive,
  Server,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import { Label } from "../../components/ui/label.tsx";
import { Badge } from "../../components/ui/badge.tsx";
import { Card, CardContent } from "../../components/ui/card.tsx";
import { Switch } from "../../components/ui/switch.tsx";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select.tsx";
import ErrorNotice from "../../components/errors/ErrorNotice.tsx";
import InviteEarnSection from "../../components/workspace/InviteEarnSection.tsx";
import { SecretField } from "../../components/settings/SecretField.tsx";
import { buildWorkspaceCsvFiles, buildWorkspaceExport } from "../../lib/repositories/workspaceExport.ts";
import { downloadTextFile } from "../../lib/share/shareLinks.ts";
import {
  DashboardHeader,
  DashboardSection,
  DashboardShell,
} from "../../components/dashboard/DashboardShell.tsx";
import { KpiCard, KpiGrid } from "../../components/dashboard/KpiCard.tsx";
import { useDatabaseStats } from "../../lib/hooks/useDatabaseStats.ts";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/ui/tabs.tsx";
import EngineSettingsSection from "../../features/workbench/EngineSettingsSection.tsx";
import { canOpenSandbox } from "../../features/workbench/openSandbox.ts";

import {
  clearWorkspaceDeafricaToken,
  getWorkspaceDeafricaToken,
  getWorkspaceSettings,
  readPreference,
  setWorkspaceDeafricaToken,
  setWorkspacePreference,
  updateWorkspaceSettings,
  type WorkspacePreferenceKey,
  type WorkspaceSettingsRow,
} from "../../lib/repositories/workspaceSettings.ts";


import { getMyWorkspaceMembership } from "../../lib/repositories/workspaces.ts";

import type { TablesUpdate } from "../../lib/supabase/types.ts";
import { useWorkspaceStorage } from "../../lib/hooks/useWorkspaceStorage.ts";

interface WorkspaceSettingsProps {
  workspaceId: string;
  isPlatformAdmin?: boolean;
  onNavigate?: (view: string) => void;
}

const dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

const TIMEZONES = [
  "Africa/Harare",
  "Africa/Johannesburg",
  "Africa/Gaborone",
  "Africa/Lusaka",
  "Africa/Maputo",
  "Africa/Lagos",
  "Africa/Nairobi",
  "Africa/Accra",
  "Africa/Cairo",
  "Europe/London",
  "Europe/Berlin",
  "America/New_York",
  "America/Los_Angeles",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Australia/Sydney",
  "UTC",
];

const CURRENCIES = ["USD", "ZWG", "ZAR", "BWP", "EUR", "GBP", "NGN", "KES", "GHS", "AED", "ZMW"];

function SettingRow({
  title,
  description,
  checked,
  onCheckedChange,
  disabled,
}: {
  title: string;
  description: string;
  checked: boolean;
  onCheckedChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-col gap-2 border-b py-3 last:border-b-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="min-w-0">
        <p className="text-sm font-medium">{title}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>
      </div>
      <Switch
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        aria-label={title}
        className="shrink-0"
      />
    </div>
  );
}

function StatNote({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-destructive/20 bg-destructive/10 p-4">
      <HardDrive size={16} className="mt-0.5 shrink-0 text-destructive" />
      <div className="min-w-0">
        <p className="text-sm font-medium">Unable to load storage info</p>
        <p className="mt-1 break-words text-xs text-muted-foreground">{children}</p>
      </div>
    </div>
  );
}

export default function WorkspaceSettingsPage({
  workspaceId,
  isPlatformAdmin = false,
  onNavigate,
}: WorkspaceSettingsProps) {
  const { totalSizeGB, tablesSizeGB, loading, error } = useDatabaseStats();
  const {
    usedMb,
    limitMb,
    percent,
    fileCount,
    purchasedStorageMb,
    expiringStorageMb,
    nextStorageExpiration,
    overQuota,
    loading: storageLoading,
    error: storageError,
  } = useWorkspaceStorage(workspaceId);
  const [settingsRow, setSettingsRow] = useState<WorkspaceSettingsRow | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [deafricaTokenInput, setDeafricaTokenInput] = useState("");
  const [deafricaConfigured, setDeafricaConfigured] = useState(false);
  const [deafricaNotice, setDeafricaNotice] = useState<string | null>(null);
  const [tokenSaving, setTokenSaving] = useState(false);
  const [prefSaving, setPrefSaving] = useState<WorkspacePreferenceKey | null>(null);
  const [fieldSaving, setFieldSaving] = useState(false);
  const [canManage, setCanManage] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    if (isPlatformAdmin) return;
    try {
      const [row, membership] = await Promise.all([
        getWorkspaceSettings(workspaceId),
        getMyWorkspaceMembership(workspaceId),
      ]);
      setSettingsRow(row);
      setCanManage(membership?.role === "owner" || membership?.role === "admin");
      setSettingsError(null);
      setDeafricaNotice(null);
      try {
        const token = await getWorkspaceDeafricaToken(workspaceId);
        setDeafricaTokenInput(token ?? "");
        setDeafricaConfigured(Boolean(token));
      } catch {
        setDeafricaTokenInput("");
        setDeafricaConfigured(false);
      }
    } catch (loadError) {
      setSettingsError(
        loadError instanceof Error ? loadError.message : "Unable to load workspace settings.",
      );
    } finally {
      setSettingsLoaded(true);
    }
  }, [workspaceId, isPlatformAdmin]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const saveDeafricaToken = async () => {
    if (!canManage || tokenSaving) return;
    setTokenSaving(true);
    setSettingsError(null);
    setDeafricaNotice(null);
    try {
      const saved = await setWorkspaceDeafricaToken(workspaceId, deafricaTokenInput);
      // Read it back before claiming success: an upsert that the policies
      // allowed to run but that stored nothing would otherwise look identical
      // to a save in this screen, and the failure would surface on the next
      // run instead.
      const stored = await getWorkspaceDeafricaToken(workspaceId);
      if (stored !== saved) {
        throw new Error(
          "The token was written but could not be read back — check the workspace_eo_tokens policies.",
        );
      }
      setDeafricaTokenInput(saved);
      setDeafricaConfigured(true);
      setDeafricaNotice("Token saved — Earth Observation runs for this workspace will use it.");
    } catch (saveError) {
      setSettingsError(saveError instanceof Error ? saveError.message : "Unable to save the DE Africa token.");
    } finally {
      setTokenSaving(false);
    }
  };

  const clearDeafricaToken = async () => {
    if (!canManage || tokenSaving) return;
    setTokenSaving(true);
    setSettingsError(null);
    setDeafricaNotice(null);
    try {
      await clearWorkspaceDeafricaToken(workspaceId);
      const stored = await getWorkspaceDeafricaToken(workspaceId);
      if (stored !== null) {
        throw new Error("The token could not be removed — try again.");
      }
      setDeafricaTokenInput("");
      setDeafricaConfigured(false);
      setDeafricaNotice("Token removed — runs fall back to the server's environment key.");
    } catch (saveError) {
      setSettingsError(saveError instanceof Error ? saveError.message : "Unable to clear the DE Africa token.");
    } finally {
      setTokenSaving(false);
    }
  };

  const togglePreference = async (key: WorkspacePreferenceKey, value: boolean) => {
    if (!canManage || prefSaving) return;
    setSettingsRow((prev) =>
      prev
        ? {
            ...prev,
            settings: {
              ...(prev.settings as Record<string, unknown>),
              [key]: value,
            } as WorkspaceSettingsRow["settings"],
          }
        : prev,
    );
    setPrefSaving(key);
    setSettingsError(null);
    try {
      const next = await setWorkspacePreference(workspaceId, key, value);
      setSettingsRow(next);
    } catch (saveError) {
      setSettingsError(
        saveError instanceof Error ? saveError.message : "Unable to save the setting.",
      );
      void loadSettings();
    } finally {
      setPrefSaving(null);
    }
  };

  /** One-click JSON export of everything this workspace can read under RLS. */
  const handleExportData = async () => {
    setExporting(true);
    setExportError(null);
    try {
      const data = await buildWorkspaceExport(workspaceId);
      downloadTextFile(
        `sitesurveyor-workspace-${workspaceId.slice(0, 8)}-${new Date().toISOString().slice(0, 10)}.json`,
        JSON.stringify(data, null, 2),
        "application/json;charset=utf-8;",
      );
    } catch (err) {
      setExportError(err instanceof Error ? err.message : "The export failed. Try again.");
    } finally {
      setExporting(false);
    }
  };

  /** Same export as JSON, but as one CSV file per table for spreadsheets. */
  const handleExportCsv = async () => {
    setExporting(true);
    setExportError(null);
    try {
      const data = await buildWorkspaceExport(workspaceId);
      const stamp = new Date().toISOString().slice(0, 10);
      for (const file of buildWorkspaceCsvFiles(data)) {
        downloadTextFile(
          `${file.name.replace(".csv", "")}-${workspaceId.slice(0, 8)}-${stamp}.csv`,
          file.contents,
          "text/csv;charset=utf-8;",
        );
      }
    } catch (err) {
      setExportError(err instanceof Error ? err.message : "The export failed. Try again.");
    } finally {
      setExporting(false);
    }
  };

  const changeSettingsField = async (patch: TablesUpdate<"workspace_settings">) => {
    if (!canManage || fieldSaving) return;
    setFieldSaving(true);
    setSettingsError(null);
    try {
      const next = await updateWorkspaceSettings(workspaceId, patch);
      setSettingsRow(next);
    } catch (saveError) {
      setSettingsError(
        saveError instanceof Error ? saveError.message : "Unable to save workspace preferences.",
      );
    } finally {
      setFieldSaving(false);
    }
  };

  const storageUsedGB = usedMb / 1024;
  const storageLimitGB = limitMb / 1024;
  const isNearLimit = percent >= 80;
  const isAtLimit = percent >= 95;

  if (isPlatformAdmin) {
    return (
      <DashboardShell className="w-full max-w-full">
        <DashboardHeader
          badge={<Badge variant="secondary">Platform</Badge>}
          title="System Settings"
          subtitle="Platform-wide database and system statistics."
          meta={loading ? "Reading…" : `${totalSizeGB.toFixed(2)} GB on disk`}
        />

        <DashboardSection title="System database">
          {loading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 size={24} className="animate-spin text-muted-foreground" />
              <span className="ml-2 text-muted-foreground">
                Loading database stats...
              </span>
            </div>
          ) : error ? (
            <StatNote>{error}</StatNote>
          ) : (
            <KpiGrid>
              <KpiCard
                title="Total database size"
                value={`${totalSizeGB.toFixed(2)} GB`}
                subtext="all schemas and storage objects"
                icon={<Database className="h-4 w-4" />}
                tone="primary"
              />
              <KpiCard
                title="Tables size"
                value={`${tablesSizeGB.toFixed(2)} GB`}
                subtext="relational table data"
                icon={<Server className="h-4 w-4" />}
                tone="info"
              />
            </KpiGrid>
          )}
        </DashboardSection>
      </DashboardShell>
    );
  }

  return (
    <DashboardShell className="w-full max-w-full">
      <DashboardHeader
        badge={<Badge variant="secondary">Workspace</Badge>}
        title="Workspace Settings"
        subtitle="Manage your workspace storage, team, and preferences."
        meta={
          storageLoading
            ? "Loading…"
            : `${storageUsedGB.toFixed(2)} GB of ${storageLimitGB.toFixed(2)} GB used`
        }
        actions={
          <Button
            variant="outline"
            size="sm"
            className="gap-2"
            onClick={() => onNavigate?.("billing")}
          >
            <HardDrive size={16} />
            Add storage
          </Button>
        }
      />

      {settingsError ? (
        <ErrorNotice
          tone="danger"
          layout="banner"
          title="Unable to load or save workspace settings"
          action={
            <Button variant="outline" size="sm" onClick={() => void loadSettings()}>
              Try again
            </Button>
          }
        >
          {settingsError}
        </ErrorNotice>
      ) : null}

      <Tabs defaultValue="general" className="w-full">
        <TabsList className="flex-wrap">
          <TabsTrigger value="general">General</TabsTrigger>
          <TabsTrigger value="secrets">Secrets</TabsTrigger>
          <TabsTrigger value="storage">Storage &amp; data</TabsTrigger>
          {canOpenSandbox() ? <TabsTrigger value="sandbox">Sandbox</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="general" className="mt-4 flex flex-col gap-8">
        <DashboardSection title="Workspace preferences">
          <Card>
            <CardContent className="grid grid-cols-1 gap-4 pt-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="ws-timezone">Timezone</Label>
                <Select
                  value={settingsRow?.timezone ?? "Africa/Harare"}
                  onValueChange={(value) => void changeSettingsField({ timezone: value })}
                  disabled={!settingsLoaded || !canManage || fieldSaving}
                >
                  <SelectTrigger id="ws-timezone" aria-label="Timezone">
                    <SelectValue placeholder="Select timezone" />
                  </SelectTrigger>
                  <SelectContent>
                    {TIMEZONES.map((tz) => (
                      <SelectItem key={tz} value={tz}>
                        {tz.replace(/_/g, " ")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="ws-currency">Default currency</Label>
                <Select
                  value={settingsRow?.default_currency ?? "USD"}
                  onValueChange={(value) => void changeSettingsField({ default_currency: value })}
                  disabled={!settingsLoaded || !canManage || fieldSaving}
                >
                  <SelectTrigger id="ws-currency" aria-label="Default currency">
                    <SelectValue placeholder="Select currency" />
                  </SelectTrigger>
                  <SelectContent>
                    {CURRENCIES.map((currency) => (
                      <SelectItem key={currency} value={currency}>
                        {currency}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {!canManage && settingsLoaded && (
                <p className="text-xs text-muted-foreground sm:col-span-2">
                  Only workspace owners and admins can change workspace preferences.
                </p>
              )}
            </CardContent>
          </Card>
        </DashboardSection>

        <DashboardSection title="Team">
          <Card>
            <CardContent className="pt-4">
              <SettingRow
                title="Allow team invites"
                description="Active members can invite others with a non-admin role. Owners and admins can always invite."
                checked={readPreference(settingsRow, "allow_team_invites")}
                onCheckedChange={(value) => void togglePreference("allow_team_invites", value)}
                disabled={!settingsLoaded || !canManage || prefSaving !== null}
              />
              <SettingRow
                title="Require admin approval"
                description="Invitations sent by non-admin members join as pending until an owner or admin approves them."
                checked={readPreference(settingsRow, "require_admin_approval")}
                onCheckedChange={(value) => void togglePreference("require_admin_approval", value)}
                disabled={!settingsLoaded || !canManage || prefSaving !== null}
              />
              {!canManage && settingsLoaded && (
                <p className="pt-3 text-xs text-muted-foreground">
                  Only workspace owners and admins can change team settings.
                </p>
              )}
            </CardContent>
          </Card>
        </DashboardSection>

        <DashboardSection title="Notifications">
          <Card>
            <CardContent className="pt-4">
              <SettingRow
                title="Email notifications"
                description="Email updates about invites, approvals and important workspace events"
                checked={readPreference(settingsRow, "notify_email")}
                onCheckedChange={(value) => void togglePreference("notify_email", value)}
                disabled={!settingsLoaded || !canManage || prefSaving !== null}
              />
              <SettingRow
                title="Project updates"
                description="Get notified about project changes in this workspace"
                checked={readPreference(settingsRow, "notify_project_updates")}
                onCheckedChange={(value) => void togglePreference("notify_project_updates", value)}
                disabled={!settingsLoaded || !canManage || prefSaving !== null}
              />
            </CardContent>
          </Card>
        </DashboardSection>
        <DashboardSection title="Invite & earn">
          <Card>
            <CardContent className="pt-4">
              <InviteEarnSection />
            </CardContent>
          </Card>
        </DashboardSection>

        </TabsContent>
        <TabsContent value="secrets" className="mt-4 flex flex-col gap-8">
        <DashboardSection title="Secrets">
          <Card>
            <CardContent className="space-y-5">
              <p className="text-xs text-muted-foreground">
                Keys for the data sources that need one. They are stored per workspace, only
                owners and admins can read or change them, and they are never shown again once
                saved — paste a new value to replace one.
              </p>
              <div className="space-y-2">
                <Label htmlFor="ws-deafrica-token">DE Africa token</Label>
                <div className="flex gap-1.5">
                  <Input
                    id="ws-deafrica-token"
                    type="password"
                    autoComplete="off"
                    placeholder={deafricaConfigured ? "Token saved" : "Paste token"}
                    value={deafricaTokenInput}
                    disabled={!settingsLoaded || !canManage || tokenSaving}
                    onChange={(event) => {
                      setDeafricaTokenInput(event.target.value);
                      setDeafricaNotice(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void saveDeafricaToken();
                    }}
                  />
                  <Button
                    type="button"
                    size="sm"
                    aria-label="Save DE Africa token"
                    disabled={!settingsLoaded || !canManage || tokenSaving || !deafricaTokenInput.trim()}
                    onClick={() => void saveDeafricaToken()}
                  >
                    {tokenSaving ? <Loader2 className="animate-spin" size={14} /> : "Save"}
                  </Button>
                  {deafricaConfigured ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label="Clear DE Africa token"
                      disabled={!settingsLoaded || !canManage || tokenSaving}
                      onClick={() => void clearDeafricaToken()}
                    >
                      Clear
                    </Button>
                  ) : null}
                </div>
                <p className="text-xs text-muted-foreground">
                  Earth Observation runs and the desktop Sandbox use it.
                </p>
                {deafricaNotice ? (
                  <p className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="size-3.5" aria-hidden="true" />
                    {deafricaNotice}
                  </p>
                ) : null}
              </div>

              <SecretField
                secretKey="sliderule_api_key"
                label="SlideRule API key"
                effect="ICESat-2 laser-altimetry cross-checks use it."
                where="Free from slideruleearth.io — without it the ICESat-2 geodetic reading reports why it is unavailable."
                workspaceId={workspaceId}
                canManage={canManage}
              />
              <SecretField
                secretKey="earthdata_token"
                label="NASA Earthdata token"
                effect="SWOT water-surface readings and PO.DAAC subsetting use it."
                where="Free from urs.earthdata.nasa.gov — without it the SWOT reading is skipped, not failed."
                workspaceId={workspaceId}
                canManage={canManage}
              />
              {!canManage && (
                <p className="text-xs text-muted-foreground">
                  Only workspace owners and admins can read or change secrets.
                </p>
              )}
            </CardContent>
          </Card>
        </DashboardSection>

        </TabsContent>
        <TabsContent value="storage" className="mt-4 flex flex-col gap-8">
        <DashboardSection title="Storage">
          <Card>
            <CardContent className="space-y-5">
              {storageLoading ? (
                <div className="flex items-center justify-center py-8">
                  <Loader2 size={24} className="animate-spin text-muted-foreground" />
                  <span className="ml-2 text-muted-foreground">Loading storage...</span>
                </div>
              ) : storageError ? (
                <StatNote>{storageError}</StatNote>
              ) : (
                <>
                  <div className="space-y-2">
                    <div className="flex items-baseline justify-between gap-3 text-sm">
                      <span className="text-muted-foreground">Storage used</span>
                      <span
                        className={
                          isAtLimit
                            ? "font-medium text-destructive"
                            : isNearLimit
                              ? "font-medium text-warning"
                              : "font-medium text-foreground"
                        }
                      >
                        {percent}%
                      </span>
                    </div>
                    <div
                      className="h-2 overflow-hidden rounded-full bg-muted"
                      role="progressbar"
                      aria-valuenow={Math.min(percent, 100)}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label="Workspace storage used"
                    >
                      <div
                        className={`h-full transition-all ${
                          isAtLimit
                            ? "bg-destructive"
                            : isNearLimit
                              ? "bg-warning"
                              : "bg-primary"
                        }`}
                        style={{ width: `${Math.min(percent, 100)}%` }}
                      />
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {Math.max(limitMb / 1024 - usedMb / 1024, 0).toFixed(2)} GB remaining ·{" "}
                      {fileCount} files
                    </p>
                  </div>

                  {(isNearLimit || overQuota) && (
                    <div
                      className={
                        overQuota
                          ? "flex items-start gap-3 rounded-lg border border-destructive/20 bg-destructive/10 p-4"
                          : "flex items-start gap-3 rounded-lg border border-warning/20 bg-warning/10 p-4"
                      }
                    >
                      <HardDrive
                        size={16}
                        className={
                          overQuota
                            ? "mt-0.5 shrink-0 text-destructive"
                            : "mt-0.5 shrink-0 text-warning"
                        }
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-medium">
                          {overQuota
                            ? "Over quota"
                            : isAtLimit
                              ? "Storage limit reached"
                              : "Storage almost full"}
                        </p>
                        <p className="mt-1 text-sm text-muted-foreground">
                          {overQuota
                            ? "New uploads are blocked, but every stored file stays available. Buy more storage or free space to resume uploading."
                            : "Buy a storage package to make more space available for projects and files."}
                        </p>
                      </div>
                    </div>
                  )}
                </>
              )}

              <div className="scroll-mt-24 border-t border-border/70 pt-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-foreground">
                      How this quota is built
                    </h3>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Base quota {limitMb - purchasedStorageMb > 0 ? `${(limitMb - purchasedStorageMb).toFixed(0)} MB` : "0 MB"}
                      {" · "}{purchasedStorageMb.toFixed(0)} MB of purchased add-ons
                      {expiringStorageMb > 0
                        ? ` · ${expiringStorageMb.toFixed(0)} MB expires ${
                            nextStorageExpiration ? dateFormatter.format(new Date(nextStorageExpiration)) : "soon"
                          }`
                        : ""}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    className="shrink-0 gap-2"
                    onClick={() => onNavigate?.("billing")}
                  >
                    <CreditCard size={14} />
                    Buy storage
                  </Button>
                </div>

                {overQuota && (
                  <div className="mt-3 flex items-start gap-3 rounded-lg border border-destructive/20 bg-destructive/10 p-4">
                    <HardDrive size={16} className="mt-0.5 shrink-0 text-destructive" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium">Over quota</p>
                      <p className="mt-1 text-sm text-muted-foreground">
                        Existing files stay available. New uploads pause until the quota grows
                        again, either by buying storage or by freeing space.
                      </p>
                    </div>
                  </div>
                )}

                <p className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
                  <ShieldCheck size={14} className="mt-0.5 shrink-0 text-primary" />
                  Storage packages are timed and priced from the billing catalog. Purchases are
                  activated by the server only after the payment is verified, and losing quota never
                  deletes files that are already stored.
                </p>
              </div>
            </CardContent>
          </Card>
        </DashboardSection>


        <DashboardSection title="Data export">
          <Card>
            <CardContent className="flex flex-col gap-3 pt-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-foreground">Download workspace data</h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Everything this workspace can read — projects, assets, quotes and invoices with
                  their line items, contacts, jobs, time &amp; expenses and survey runs — as one
                  JSON file, or as one CSV file per table for spreadsheets.
                </p>
                {exportError ? <p role="alert" className="mt-1 text-xs text-destructive">{exportError}</p> : null}
              </div>
              <div className="flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:flex-row">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full gap-2 sm:w-auto"
                  onClick={() => void handleExportData()}
                  disabled={exporting}
                >
                  {exporting ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}
                  {exporting ? "Exporting…" : "Export JSON"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full gap-2 sm:w-auto"
                  onClick={() => void handleExportCsv()}
                  disabled={exporting}
                  title="One CSV file per table (projects, quotes, invoices, contacts, jobs, …)"
                >
                  <FileSpreadsheet size={16} aria-hidden="true" />
                  Export CSV
                </Button>
              </div>
            </CardContent>
          </Card>
        </DashboardSection>

        </TabsContent>
        {canOpenSandbox() ? (
          <TabsContent value="sandbox" className="mt-4 flex flex-col gap-8">
            <DashboardSection title="Sandbox engine">
              <EngineSettingsSection />
            </DashboardSection>
          </TabsContent>
        ) : null}
      </Tabs>
    </DashboardShell>
  );
}
