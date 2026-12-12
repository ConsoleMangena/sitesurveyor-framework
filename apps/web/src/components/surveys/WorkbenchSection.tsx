import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils.ts";

interface WorkbenchSectionProps {
  /** The block's name, in the pane's one heading style. */
  title: ReactNode;
  /** Chip beside the title: how many rows, systems or coverages the block holds. */
  count?: ReactNode;
  /**
   * What the block keeps telling the reader while it is folded. Shown only when
   * the block is closed, in mono, aligned to the end of the heading row.
   */
  summary?: string;
  /** Title-row controls that belong to the block rather than to its content. */
  actions?: ReactNode;
  /** Padding the block had before it folded, passed through to the block itself. */
  padding?: string;
  /** Layout for the content, since the content no longer sits directly in the block. */
  bodyClassName?: string;
  children: ReactNode;
}

/**
 * One block of a workbench pane, folded from its own heading.
 *
 * Contents and Analysis are both long stacks of blocks, so each block is a
 * disclosure rather than a fixed slab: the heading carries a caret, the count
 * the block is about, and -- while the block is closed -- the one line that
 * matters from inside it. Folding the legend or the attribute table costs the
 * reader the height, never the readout.
 *
 * Open by default. A pane that hid its own content on load would be a puzzle,
 * not a workstation.
 */
export function WorkbenchSection({
  title,
  count,
  summary,
  actions,
  padding = "px-4 py-3.5",
  bodyClassName,
  children,
}: WorkbenchSectionProps) {
  const [open, setOpen] = useState(true);

  return (
    <section className={cn("sw-block", padding)}>
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            className="flex w-full items-center gap-1.5 text-left text-[11px] sm:text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground hover:text-foreground"
          >
            <ChevronDown
              aria-hidden="true"
              className={cn("size-3 shrink-0 transition-transform", !open && "-rotate-90")}
            />
            <span className="truncate">{title}</span>
            {count === undefined ? null : (
              <span className="sw-mono shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10.5px] sm:text-[9.5px] font-semibold text-muted-foreground">
                {count}
              </span>
            )}
            {!open && summary ? (
              <span className="ms-auto min-w-0 truncate font-mono text-[10.5px] sm:text-[9.5px] font-normal normal-case tracking-normal tabular-nums text-muted-foreground/80">
                {summary}
              </span>
            ) : null}
          </button>
        </h2>
        {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
      </div>

      {open ? <div className={bodyClassName}>{children}</div> : null}
    </section>
  );
}

export default WorkbenchSection;
