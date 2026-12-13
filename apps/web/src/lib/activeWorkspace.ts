/**
 * Which workspace the browser is currently showing.
 *
 * The engine keeps one working directory per workspace, and it decides which
 * one a request touches. It could fall back to "your first membership", and for
 * most accounts that is the same thing — but an account that belongs to several
 * would then fetch into one workspace and read from another.
 *
 * So the app says which workspace it is showing, in a header, on every engine
 * call. The engine still checks that the caller is a member: this is a
 * statement of intent, never a grant.
 *
 * A module-level value because `fetch` headers are synchronous and this has to
 * be readable from the API client without threading a context through it. It is
 * set once by the app shell whenever the signed-in user's workspace changes.
 */

let current: string | null = null;

export function setEngineWorkspace(workspaceId: string | null | undefined): void {
  current = (workspaceId || "").trim() || null;
}

export function engineWorkspaceId(): string | null {
  return current;
}
