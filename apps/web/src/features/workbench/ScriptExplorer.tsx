/**
 * The script list beside the editor: the single-file scripts the workspace
 * holds, the Cargo bins under `scripts/src/bin/`, and the flow that creates
 * one.
 *
 * It used to be a column inside `ScriptEditor`, which meant it could only be
 * shown where the code was. The documents now live in `scriptStore`, so the
 * explorer is a view of its own — the sidebar shows it while the editor group
 * shows whichever document is active — and it reads and calls the store
 * instead of taking props.
 */

import { useEffect, useState } from "react";
import { FileCode2, FilePlus2, Plus, RefreshCw, Trash2 } from "lucide-react";

import { cn } from "@/lib/utils";
import { groupScriptPaths, isTabDirty, isValidScriptName, scriptBaseName } from "./scriptEditorModel";
import { lastScriptError, useScriptStore } from "./scriptStore";
import { useWorkspaceLayout } from "./workspaceLayout";

/** The name rule, said the way the operator can act on it. */
const NAME_HINT = "A script name is one word: letters, digits, - and _";

export default function ScriptExplorer() {
  const scripts = useScriptStore((s) => s.scripts);
  const tabs = useScriptStore((s) => s.tabs);
  const activePath = useScriptStore((s) => s.activePath);
  const draft = useScriptStore((s) => s.draft);
  const refreshScripts = useScriptStore((s) => s.refreshScripts);
  const openScript = useScriptStore((s) => s.openScript);
  const deleteScript = useScriptStore((s) => s.deleteScript);
  const createScript = useScriptStore((s) => s.createScript);
  const setDraft = useScriptStore((s) => s.setDraft);

  const [message, setMessage] = useState<string | null>(null);
  // Set in catch blocks only, so a script merely NAMED "failed.rs" never
  // paints a success message red.
  const [failed, setFailed] = useState(false);

  // The editor's restore lists the workspace as well; only ask when nothing is
  // known yet, so opening the sidebar beside a restored editor is not a second
  // round trip. Refresh covers the folder that gained a file since.
  useEffect(() => {
    if (scripts.length > 0) return;
    void refreshScripts();
  }, [refreshScripts, scripts.length]);

  const grouped = groupScriptPaths(scripts);
  const tabByPath = new Map(tabs.map((tab) => [tab.path, tab]));

  const open = async (path: string) => {
    setMessage(null);
    await openScript(path);
    const error = lastScriptError();
    if (error) {
      setFailed(true);
      setMessage(error);
      return;
    }
    // Opening a script is asking to read it: the map, or whatever document the
    // editor group held, gives way to it the way it does from the tab strip.
    useWorkspaceLayout.getState().setScreen("editor");
  };

  const remove = async (path: string) => {
    if (
      !window.confirm(
        `Delete ${path} from the workspace? An open tab's unsaved changes are lost.`,
      )
    ) {
      return;
    }
    setMessage(null);
    await deleteScript(path);
    const error = lastScriptError();
    if (error) {
      setFailed(true);
      setMessage(error);
      return;
    }
    setFailed(false);
    setMessage(`deleted ${path}`);
  };

  const submit = async (kind: "single" | "cargo") => {
    const name = (draft?.name ?? "").trim();
    if (!isValidScriptName(name)) {
      // A rejected name is the input's own business, not an engine failure:
      // it never paints the row red.
      setFailed(false);
      setMessage(NAME_HINT);
      return;
    }
    setMessage(null);
    const path = await createScript(kind, name);
    const error = lastScriptError();
    if (!path) {
      setFailed(true);
      setMessage(error ?? `could not create ${name}.rs`);
      return;
    }
    setFailed(false);
  };

  const renderGroup = (title: string, kind: "single" | "cargo", items: string[]) => (
    <div className="mb-1">
      <div className="flex items-center gap-1 px-2 pt-2 pb-1">
        <span className="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
          {title}
        </span>
        <button
          type="button"
          aria-label={kind === "cargo" ? "New Cargo bin script" : "New script"}
          title={kind === "cargo" ? "New Cargo bin (scripts/src/bin/)" : "New script (scripts/)"}
          className="ms-auto rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={() => setDraft({ kind, name: "" })}
        >
          <Plus className="size-3.5" aria-hidden="true" />
        </button>
      </div>
      {draft?.kind === kind ? (
        <form
          className="flex items-center gap-1 px-2 pb-1"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(kind);
          }}
        >
          <FilePlus2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            autoFocus
            aria-label="New script name"
            placeholder="name"
            value={draft.name}
            onChange={(event) => setDraft({ kind, name: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Escape") setDraft(null);
            }}
            className="h-5 min-w-0 flex-1 rounded border border-border bg-background px-1 text-[11px]"
          />
          <span className="text-[10px] text-muted-foreground">.rs</span>
        </form>
      ) : null}
      {items.length === 0 && draft?.kind !== kind ? (
        <p className="px-2 pb-1 text-[10px] text-muted-foreground">none yet</p>
      ) : null}
      {items.map((path) => {
        const tab = tabByPath.get(path);
        const dirty = tab ? isTabDirty(tab) : false;
        const isActive = path === activePath;
        return (
          <div
            key={path}
            className={cn(
              "group flex items-center gap-1 rounded px-2 py-1 text-[11px]",
              isActive ? "bg-accent font-medium" : "hover:bg-accent/60",
            )}
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              title={path}
              aria-current={isActive ? "true" : undefined}
              onClick={() => void open(path)}
            >
              <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="truncate">{scriptBaseName(path)}</span>
              {dirty ? (
                <span
                  className="size-1.5 shrink-0 rounded-full bg-amber-500"
                  title="Unsaved changes"
                />
              ) : null}
            </button>
            <button
              type="button"
              aria-label={`Delete ${scriptBaseName(path)}`}
              title={`Delete ${path}`}
              className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-destructive/10 hover:text-destructive"
              onClick={() => void remove(path)}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );

  return (
    <div
      aria-label="Script explorer"
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
    >
      {/* The sidebar's header already says "Scripts"; this row carries the
          view's own action, the way an editor's explorer header does. */}
      <div className="flex items-center justify-end border-b border-border px-1.5 py-1">
        <span className="sr-only">Scripts</span>
        <button
          type="button"
          aria-label="Refresh the script list"
          title="Refresh the script list"
          className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={() => void refreshScripts()}
        >
          <RefreshCw className="size-3" aria-hidden="true" />
        </button>
      </div>
      <div className="px-1 pb-2">
        {renderGroup("scripts/", "single", grouped.single)}
        {renderGroup("src/bin — Cargo", "cargo", grouped.bins)}
      </div>
      <p
        role="status"
        aria-live="polite"
        className={cn(
          "px-2 pb-1 text-[10px] leading-snug break-words",
          message === null && "sr-only",
          failed && "text-destructive",
        )}
      >
        {message}
      </p>
      <p className="mt-auto border-t border-border px-2 py-1.5 text-[10px] leading-snug text-muted-foreground">
        Single files run on bare rustc (std only); Cargo bins use the seeded project&apos;s crates.
      </p>
    </div>
  );
}
