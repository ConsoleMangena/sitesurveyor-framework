import { useState } from "react";
import { ThumbsUp } from "lucide-react";

import { Button } from "@/components/ui/button.tsx";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover.tsx";
import { cn } from "@/lib/utils";
import {
  REACTIONS,
  REACTION_EMOJI,
  type MarketReactionKind,
  type Reaction,
} from "../../lib/repositories/marketReactions.ts";
import { useMarketReactions } from "../../lib/hooks/useMarketReactions.ts";

interface ReactionBarProps {
  kind: MarketReactionKind;
  id: string;
  /** Compact trigger for cards and rows; the full bar is used in the detail dialog. */
  compact?: boolean;
  label?: string;
}

/**
 * Like / react control for a public market item. The trigger shows the total
 * reactions; the popover offers the emoji set, with the visitor's own
 * reaction highlighted. Works signed-out via a per-browser device key.
 */
export function ReactionBar({ kind, id, compact = false, label }: ReactionBarProps) {
  const { counts, mine, toggle, total } = useMarketReactions(kind, id);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const pick = async (reaction: Reaction) => {
    if (busy) return;
    setBusy(true);
    try {
      await toggle(reaction);
      setOpen(false);
    } catch {
      /* the store already reverted; keep the popover open so they can retry */
    } finally {
      setBusy(false);
    }
  };

  const trigger = (
    <Button
      type="button"
      variant={mine ? "secondary" : "outline"}
      size="sm"
      disabled={busy}
      aria-label="React to this item"
      title={label ? `React to ${label}` : "React to this item"}
      aria-expanded={open}
      className={cn(
        "gap-1.5 rounded-full border-border/70 bg-background/95 backdrop-blur-md shadow-xs",
        compact ? "h-7 px-2 text-xs" : "h-8 px-3 text-xs",
        mine && "border-primary/50 text-primary",
      )}
    >
      <ThumbsUp
        className={cn("size-3.5", mine === "like" && "fill-current")}
        aria-hidden="true"
      />
      <span className="font-mono tabular-nums">{total > 0 ? total : ""}</span>
      {mine && mine !== "like" ? (
        <span aria-hidden="true">{REACTION_EMOJI[mine]}</span>
      ) : null}
    </Button>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-auto rounded-full p-1.5"
        aria-label="Choose a reaction"
      >
        <div className="flex items-center gap-1">
          {REACTIONS.map((reaction) => (
            <button
              key={reaction}
              type="button"
              disabled={busy}
              onClick={() => void pick(reaction)}
              aria-pressed={mine === reaction}
              aria-label={`${reaction}${counts[reaction] ? ` (${counts[reaction]})` : ""}`}
              title={`${reaction}${counts[reaction] ? ` — ${counts[reaction]}` : ""}`}
              className={cn(
                "flex size-9 items-center justify-center rounded-full text-lg transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
                mine === reaction && "bg-primary/15 ring-1 ring-primary/50",
              )}
            >
              <span aria-hidden="true">{REACTION_EMOJI[reaction]}</span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
