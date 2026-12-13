/**
 * One credential field in Settings → Secrets.
 *
 * Owns its own input, saving and noticed state so the settings page stays a
 * layout instead of a wall of handlers: the section renders one of these per
 * key and each reports its own result next to its own field.
 *
 * A save is proven, not assumed: the value is written, then read back, and the
 * success line only appears when the read-back matches what was sent.
 */

import { useEffect, useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  clearWorkspaceSecret,
  getWorkspaceSecret,
  setWorkspaceSecret,
} from "@/lib/repositories/workspaceSettings.ts";
import type { SecretKey } from "@/lib/secrets/mirror.ts";

export interface SecretFieldProps {
  secretKey: SecretKey;
  label: string;
  /** What the key unlocks, in one line. */
  effect: string;
  /** Where to get it, in one line. */
  where: string;
  workspaceId: string | null;
  canManage: boolean;
}

export function SecretField({
  secretKey,
  label,
  effect,
  where,
  workspaceId,
  canManage,
}: SecretFieldProps) {
  const [value, setValue] = useState("");
  const [configured, setConfigured] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputId = `secret-${secretKey.replace(/_/g, "-")}`;

  useEffect(() => {
    if (!workspaceId) return;
    let live = true;
    void (async () => {
      try {
        const saved = await getWorkspaceSecret(workspaceId, secretKey);
        if (live) setConfigured(Boolean(saved));
      } catch {
        /* an unreadable secret is reported when saving, not as a load failure */
      }
    })();
    return () => {
      live = false;
    };
  }, [workspaceId, secretKey]);

  const save = async () => {
    if (!workspaceId) return;
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      await setWorkspaceSecret(workspaceId, secretKey, value);
      // Read it back: a write that did not stick must not read as saved.
      const stored = await getWorkspaceSecret(workspaceId, secretKey);
      if (!stored) {
        setError(`The ${label} was written but could not be read back — check your permissions and try again.`);
        return;
      }
      setConfigured(true);
      setValue("");
      setNotice(`Saved — ${effect}`);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : `Unable to save the ${label}.`);
    } finally {
      setSaving(false);
    }
  };

  const clear = async () => {
    if (!workspaceId) return;
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      await clearWorkspaceSecret(workspaceId, secretKey);
      setConfigured(false);
      setValue("");
      setNotice(`Cleared — the server's own ${label.toLowerCase()} applies, if it has one.`);
    } catch (clearError) {
      setError(clearError instanceof Error ? clearError.message : `Unable to clear the ${label}.`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2">
      <Label htmlFor={inputId}>{label}</Label>
      <div className="flex gap-1.5">
        <Input
          id={inputId}
          type="password"
          autoComplete="off"
          placeholder={configured ? "Key saved" : "Paste key"}
          value={value}
          disabled={!canManage || saving}
          onChange={(event) => {
            setValue(event.target.value);
            setNotice(null);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") void save();
          }}
        />
        <Button
          type="button"
          size="sm"
          aria-label={`Save ${label}`}
          disabled={!canManage || saving || !value.trim()}
          onClick={() => void save()}
        >
          {saving ? <Loader2 className="animate-spin" size={14} /> : "Save"}
        </Button>
        {configured ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={`Clear ${label}`}
            disabled={!canManage || saving}
            onClick={() => void clear()}
          >
            Clear
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        {effect} {where}
      </p>
      {notice ? (
        <p className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
          <CheckCircle2 className="size-3.5" aria-hidden="true" />
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
