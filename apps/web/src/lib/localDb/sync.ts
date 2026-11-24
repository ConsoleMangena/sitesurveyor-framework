import { BehaviorSubject } from "rxjs";

export type OfflineSyncState = "idle" | "syncing" | "synced" | "error";

export interface OfflineSyncStatus {
  status: OfflineSyncState;
  lastError?: string;
}

export const offlineSyncStatus$ = new BehaviorSubject<OfflineSyncStatus>({
  status: "idle",
});

/** Workspace repositories currently query Supabase directly; no sync is started. */
export function startWorkspaceSync(..._args: unknown[]): void {
  offlineSyncStatus$.next({ status: "idle" });
}

export function stopAllSync(): void {
  offlineSyncStatus$.next({ status: "idle" });
}
