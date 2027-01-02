import { useState } from "react";
import { Globe, Loader2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useAsyncAction } from "../../../hooks/useAsyncAction.ts";
import { getProfessionalByWorkspace } from "../../../lib/repositories/professionals.ts";
import { setProfessionalListed } from "../../../lib/repositories/findDirectory.ts";

interface ProfessionalFindListingControlProps {
  workspaceId: string;
}

/**
 * Publishes this workspace's professional profile to Find, or takes it down.
 *
 * Listing is one flag on the profile row, so the control loads the profile
 * itself instead of accepting it from the editor beside it. The editor holds an
 * unsaved draft of the same row, and handing that draft over would let a
 * half-typed form decide what Find shows.
 */
export function ProfessionalFindListingControl({
  workspaceId,
}: ProfessionalFindListingControlProps) {
  const [professionalId, setProfessionalId] = useState<string | null>(null);
  const [listed, setListed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadListing = async () => {
    setLoading(true);
    setError(null);
    try {
      const profile = await getProfessionalByWorkspace(workspaceId);
      setProfessionalId(profile?.id ?? null);
      setListed(profile?.is_listed ?? false);
    } catch (err: unknown) {
      // The row's state is unknown after a failed read, and "Not listed" would
      // be a guess about a profile that may well be live — say so instead.
      setError(err instanceof Error ? err.message : "Failed to check your Find listing.");
    } finally {
      setLoading(false);
    }
  };

  useAsyncAction(loadListing, [workspaceId]);

  const handleToggle = async (next: boolean) => {
    if (!professionalId || saving) return;
    setSaving(true);
    setError(null);
    try {
      await setProfessionalListed(professionalId, next);
      setListed(next);
    } catch (err: unknown) {
      // Leave the switch where it was: the row did not change, so moving it
      // would tell the owner they are listed when they are not.
      setError(err instanceof Error ? err.message : "Failed to update your Find listing.");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 size={13} className="animate-spin" aria-hidden="true" />
        Checking your Find listing...
      </p>
    );
  }

  // No profile means there is nothing to list yet, and an offer to list an empty
  // profile only sends the owner looking for a form that is not there.
  if (!professionalId && !error) return null;

  return (
    <Card className="gap-3">
      <CardContent>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Globe size={14} className="text-primary" aria-hidden="true" />
              <p className="text-sm font-medium text-foreground">Find listing</p>
              <Badge variant={listed ? "success" : "outline"}>
                {listed ? "Listed in Find" : "Not listed"}
              </Badge>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Listed profiles appear in Find for any signed-in account. Your profile
              stays editable here, and you can take it down at any time.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2 sm:pt-0.5">
            {saving && (
              <Loader2
                size={14}
                className="animate-spin text-muted-foreground"
                aria-hidden="true"
              />
            )}
            <Switch
              id="find-listing"
              aria-label="Listed in Find"
              checked={listed}
              onCheckedChange={(next) => void handleToggle(next)}
              disabled={saving || !professionalId}
            />
          </div>
        </div>
        {error && (
          <p
            role="alert"
            className="mt-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[13px] text-destructive"
          >
            {error}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
