import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FileCode2, Loader2, Play, Save } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useWorkbenchStore } from "./workbench-store";
import { runScript } from "./engineApi";


const STARTER = `// A custom algorithm for the Sandbox.
// The shell compiles this with rustc and runs it with the workspace
// as its working directory, so read/write files under out/, raw/, scripts/.
fn main() {
    println!("hello from the Sandbox");
}
`;

/**
 * The Rust editor in the Sandbox's bottom panel.
 *
 * Scripts live in the workspace's scripts/ folder (served by the engine's
 * /ws endpoints, so they survive and sync with the project). Running one is
 * a desktop-shell command: the shell compiles it with the host's rustc and
 * runs the binary with the workspace as cwd — the engine container stays
 * toolchain-free. Output streams into the console log.
 */
export default function ScriptEditor({ onShowLog }: { onShowLog?: () => void }) {
  const api = useWorkbenchStore((s) => s.api);
  const connection = useWorkbenchStore((s) => s.connection);
  const appendLog = useWorkbenchStore((s) => s.appendLog);

  const [scripts, setScripts] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<"save" | "run" | "new" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);

  const listScripts = useCallback(async () => {
    if (!api) return;
    try {
      const listing = await api.listWorkspaceDir("scripts");
      setScripts(
        (listing.entries ?? [])
          .filter((entry) => entry.kind !== "dir" && entry.name.endsWith(".rs"))
          .map((entry) => entry.name),
      );
    } catch {
      /* the folder appears on first save */
    }
  }, [api]);

  // The list is fetched async on mount and after New; the effect body itself
  // never calls setState synchronously.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- listScripts only sets state after an await
    void listScripts();
  }, [listScripts]);

  const open = useCallback(
    async (name: string) => {
      if (!api) return;
      setBusy(null);
      setMessage(null);
      try {
        const file = await api.readWorkspaceText(`scripts/${name}`);
        setSelected(name);
        setText(file.text ?? "");
        setDirty(false);
      } catch (error) {
        setMessage(error instanceof Error ? error.message : String(error));
      }
    },
    [api],
  );

  const save = useCallback(async () => {
    if (!api || !selected) return;
    setBusy("save");
    setMessage(null);
    try {
      await api.saveWorkspaceText(`scripts/${selected}`, text);
      setDirty(false);
      setMessage(`saved scripts/${selected}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }, [api, selected, text]);

  const create = useCallback(async () => {
    if (!api) return;
    const name = window.prompt("New script name (without .rs):", "analyse");
    if (!name || !/^[\w-]+$/.test(name)) return;
    setBusy("new");
    setMessage(null);
    try {
      await api.createWorkspaceText(`scripts/${name}.rs`, STARTER);
      await listScripts();
      await open(`${name}.rs`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }, [api, listScripts, open]);

  const run = useCallback(async () => {
    if (!selected) return;
    if (dirty) {
      setMessage("save before running");
      return;
    }
    setBusy("run");
    setMessage(null);
    onShowLog?.();
    try {
      const summary = await runScript(`scripts/${selected}`, appendLog);
      setMessage(summary);
    } catch (error) {
      appendLog(`!! ${error instanceof Error ? error.message : String(error)}`);
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }, [selected, dirty, appendLog, onShowLog]);

  const lineCount = useMemo(() => text.split("\n").length, [text]);

  if (connection !== "ready" || !api) {
    return (
      <p className="p-4 text-xs text-muted-foreground">
        The editor opens once the engine is connected.
      </p>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-1.5">
        <FileCode2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
        <select
          aria-label="Script"
          className="rounded border border-border bg-background px-1.5 py-0.5 text-[11px]"
          value={selected ?? ""}
          onChange={(event) => void open(event.target.value)}
        >
          {scripts.length === 0 ? <option value="">no scripts yet</option> : null}
          {scripts.map((name) => (
            <option key={name} value={name}>
              scripts/{name}
            </option>
          ))}
        </select>
        <Button size="sm" variant="outline" className="h-6 gap-1 px-2 text-[11px]" onClick={() => void create()} disabled={busy !== null}>
          New
        </Button>
        <Button size="sm" variant="outline" className="h-6 gap-1 px-2 text-[11px]" onClick={() => void save()} disabled={busy !== null || !selected || !dirty}>
          {busy === "save" ? <Loader2 className="size-3 animate-spin" /> : <Save className="size-3" />}
          Save{dirty ? " •" : ""}
        </Button>
        <Button size="sm" className="h-6 gap-1 px-2 text-[11px]" onClick={() => void run()} disabled={busy !== null || !selected}>
          {busy === "run" ? <Loader2 className="size-3 animate-spin" /> : <Play className="size-3" />}
          Run
        </Button>
        <span className={cn("ms-auto truncate text-[11px]", message?.startsWith("!!") || message?.includes("failed") ? "text-destructive" : "text-muted-foreground")}>
          {message ?? (selected ? `scripts/${selected}` : "pick or create a script")}
        </span>
      </div>
      <div className="flex min-h-0 flex-1">
        <div
          ref={gutterRef}
          aria-hidden="true"
          className="w-9 shrink-0 select-none overflow-hidden border-r border-border bg-muted/30 py-2 text-right font-mono text-[11px] leading-relaxed text-muted-foreground"
        >
          {Array.from({ length: lineCount }, (_, i) => (
            <div key={i} className="pr-1.5">{i + 1}</div>
          ))}
        </div>
        <textarea
          ref={textareaRef}
          aria-label="Rust source"
          spellCheck={false}
          value={text}
          disabled={!selected}
          onChange={(event) => {
            setText(event.target.value);
            setDirty(true);
          }}
          onScroll={() => {
            if (gutterRef.current && textareaRef.current) {
              gutterRef.current.scrollTop = textareaRef.current.scrollTop;
            }
          }}
          className="min-h-0 flex-1 resize-none overflow-auto whitespace-pre bg-background p-2 font-mono text-[11px] leading-relaxed text-foreground outline-none"
          placeholder={selected ? "" : "Create a script to start writing Rust…"}
        />
      </div>
    </div>
  );
}
