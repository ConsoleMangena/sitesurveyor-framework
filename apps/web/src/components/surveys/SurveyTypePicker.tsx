import { useState } from "react";
import { Check, ChevronDown, Droplets, Gem, Mountain, ShieldAlert } from "lucide-react";

import { Button } from "@/components/ui/button.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.tsx";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command.tsx";
import { cn } from "@/lib/utils.ts";
import type { SurveyCategory } from "../../lib/repositories/satelliteSurveys.ts";
import {
  CATEGORY_LABELS,
  SURVEY_CATEGORY_OPTIONS,
  toDossierCategory,
} from "../../lib/surveys/labels.ts";

const CATEGORY_ICONS: Record<string, typeof Droplets> = {
  water: Droplets,
  minerals: Gem,
  soil: Mountain,
  hazard: ShieldAlert,
};

interface SurveyTypePickerProps {
  /** Currently selected survey type (queue id). */
  value: SurveyCategory;
  onChange: (id: SurveyCategory) => void;
  /** Extra classes for the trigger button. */
  triggerClassName?: string;
  /** Label prefix on the trigger, e.g. "Process:". */
  triggerPrefix?: string;
  align?: "start" | "end" | "center";
  disabled?: boolean;
}

/**
 * The one survey-type selector used across the EO engine: a searchable,
 * keyboard-navigable command palette (Popover + Command) instead of a row of
 * bare label buttons. Each option shows what the domain answers and what it
 * produces, so the choice is made from meaning, not a short label.
 */
export default function SurveyTypePicker({
  value,
  onChange,
  triggerClassName,
  triggerPrefix,
  align = "start",
  disabled = false,
}: SurveyTypePickerProps) {
  const [open, setOpen] = useState(false);
  const selected = SURVEY_CATEGORY_OPTIONS.find((option) => option.id === value) ?? SURVEY_CATEGORY_OPTIONS[0];
  const selectedMeta = CATEGORY_LABELS[toDossierCategory(selected.id)];
  const SelectedIcon = CATEGORY_ICONS[selected.id] ?? Droplets;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label="Choose the survey type"
          disabled={disabled}
          className={cn(
            "justify-between gap-2 font-medium",
            triggerClassName ?? "w-full",
          )}
        >
          <span className="flex min-w-0 items-center gap-2">
            <SelectedIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
            <span className="truncate">
              {triggerPrefix ? `${triggerPrefix} ` : ""}
              {selectedMeta.short}
            </span>
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align={align} className="w-[min(22rem,calc(100vw-2rem))] p-0">
        <Command>
          <CommandInput placeholder="Search survey types…" />
          <CommandList>
            <CommandEmpty>No survey type matches that search.</CommandEmpty>
            {SURVEY_CATEGORY_OPTIONS.map((option) => {
              const meta = CATEGORY_LABELS[option.dossier];
              const Icon = CATEGORY_ICONS[option.id] ?? Droplets;
              const isSelected = option.id === value;
              return (
                <CommandItem
                  key={option.id}
                  value={`${option.id} ${meta.name} ${meta.short} ${option.blurb}`}
                  onSelect={() => {
                    onChange(option.id);
                    setOpen(false);
                  }}
                  className="flex items-start gap-3 py-2.5"
                >
                  <Icon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-foreground">{meta.name}</span>
                    <span className="block text-xs leading-snug text-muted-foreground">
                      {option.blurb}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                      produces {meta.noun}
                    </span>
                    {isSelected ? (
                      <Check className="size-4 text-primary" aria-label="Selected" />
                    ) : null}
                  </span>
                </CommandItem>
              );
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
