/**
 * The command palette: one keystroke onto every action the sandbox has.
 *
 * The rows are the caller's `PaletteCommand[]` — grouped, filtered here and
 * nothing more — so a new command is a line in `paletteCommands.ts`, never a
 * change to this file. Selecting a row closes the palette *before* running the
 * command: a command that opens another surface (the editor, a dialog) would
 * otherwise be fighting a still-mounted dialog that holds the focus trap.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import { filterCommands, groupCommands, type PaletteCommand } from "./paletteCommands";

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  commands: PaletteCommand[];
}

function reportFailure(command: PaletteCommand, error: unknown): void {
  // The palette has already closed, so a command that throws cannot leave it
  // stuck open; all that is left is to name the command that failed.
  console.error(`Command "${command.id}" failed`, error);
}

function PaletteBody({
  commands,
  onSelect,
}: {
  commands: PaletteCommand[];
  onSelect: (command: PaletteCommand) => void;
}) {
  // The query lives in the body, which unmounts with the dialog, so the next
  // open starts from an empty box without an effect resetting state.
  const [query, setQuery] = useState("");
  const groups = useMemo(
    () => groupCommands(filterCommands(commands, query)),
    [commands, query],
  );

  return (
    <>
      <CommandInput
        placeholder="Type a command or search…"
        aria-label="Search commands"
        onValueChange={setQuery}
      />
      <CommandList>
        <CommandEmpty>No matching command</CommandEmpty>
        {groups.map((group) => (
          <CommandGroup
            key={group.group}
            heading={group.group}
            className="**:[[cmdk-group-heading]]:text-[10px] **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wider"
          >
            {group.commands.map((command) => (
              <CommandItem
                key={command.id}
                value={command.title}
                onSelect={() => onSelect(command)}
              >
                <span className="truncate">{command.title}</span>
                {command.hint ? (
                  <CommandShortcut className="text-[11px] tracking-wider">
                    {command.hint}
                  </CommandShortcut>
                ) : null}
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
    </>
  );
}

export default function CommandPalette({ open, onOpenChange, commands }: CommandPaletteProps) {
  const restoreRef = useRef<HTMLElement | null>(null);

  // A layout effect, because the dialog's focus trap moves focus into the
  // input from a passive one: by the time effects run, the element that opened
  // the palette is already gone from `document.activeElement`.
  useLayoutEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    restoreRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
  }, [open]);

  useEffect(() => {
    if (open) return;
    const target = restoreRef.current;
    restoreRef.current = null;
    // Focus goes back where the palette took it from — the chord or the button
    // that opened it — instead of being dropped on the body.
    if (target?.isConnected) target.focus();
  }, [open]);

  const runCommand = useCallback(
    (command: PaletteCommand) => {
      onOpenChange(false);
      try {
        const result = command.run();
        void Promise.resolve(result).catch((error: unknown) => reportFailure(command, error));
      } catch (error) {
        reportFailure(command, error);
      }
    },
    [onOpenChange],
  );

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Command palette"
      description="Run a sandbox command without hunting through the panels."
      showCloseButton={false}
    >
      <PaletteBody commands={commands} onSelect={runCommand} />
    </CommandDialog>
  );
}
