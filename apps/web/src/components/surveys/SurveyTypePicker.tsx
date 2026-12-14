import { Droplets, FlaskConical, Gem, Mountain, ShieldAlert } from "lucide-react";

import { cn } from "@/lib/utils.ts";
import type { SurveyCategory } from "../../lib/repositories/satelliteSurveys.ts";
import {
  CATEGORY_LABELS,
  SURVEY_CATEGORY_OPTIONS,
} from "../../lib/surveys/labels.ts";

const CATEGORY_ICONS: Record<string, typeof Droplets> = {
  water: Droplets,
  minerals: Gem,
  soil: Mountain,
  hazard: ShieldAlert,
};

/** Pill labels: short enough to sit four-across without truncating. */
const SHORT_LABELS: Record<SurveyCategory, string> = {
  water: "Water",
  minerals: "Minerals",
  soil: "Soil",
  hazard: "Hazard",
};

interface SurveyTypePickerProps {
  /** Currently selected survey type (queue id). */
  value: SurveyCategory;
  onChange: (id: SurveyCategory) => void;
  disabled?: boolean;
  /**
   * Offer "Open Sandbox" — the Earth Observation sandbox — as a separate action
   * under the choices. Selecting it does NOT change the survey type.
   */
  onOpenSandbox?: () => void;
}

/**
 * The one survey-type selector used across the EO engine: four plain pills
 * (icon + short name), selected one highlighted. No dropdown, no search,
 * no explanatory paragraphs — the names are the meaning, and the guided
 * form around the picker carries the detail that matters.
 */
export default function SurveyTypePicker({
  value,
  onChange,
  disabled = false,
  onOpenSandbox,
}: SurveyTypePickerProps) {
  return (
    <div>
      <div
        role="radiogroup"
        aria-label="Survey type"
        className="grid grid-cols-2 gap-1.5 sm:grid-cols-4"
      >
        {SURVEY_CATEGORY_OPTIONS.map((option) => {
          const Icon = CATEGORY_ICONS[option.id] ?? Droplets;
          const isSelected = option.id === value;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              disabled={disabled}
              onClick={() => onChange(option.id)}
              title={CATEGORY_LABELS[option.dossier].name}
              className={cn(
                "flex h-9 items-center justify-center gap-1.5 rounded-md border px-2 text-[13px] font-medium transition-colors sm:text-xs",
                isSelected
                  ? "border-primary/60 bg-primary/10 text-primary"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
                disabled && "pointer-events-none opacity-50",
              )}
            >
              <Icon className="size-4 shrink-0" aria-hidden="true" />
              <span className="truncate">{SHORT_LABELS[option.id]}</span>
            </button>
          );
        })}
      </div>
      {onOpenSandbox ? (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onOpenSandbox()}
          className={cn(
            "mt-1.5 flex h-8 w-full items-center justify-center gap-1.5 rounded-md text-[12px] font-medium text-primary hover:bg-primary/5 sm:text-[11px]",
            disabled && "pointer-events-none opacity-50",
          )}
        >
          <FlaskConical className="size-3.5" aria-hidden="true" />
          Open Sandbox
        </button>
      ) : null}
    </div>
  );
}
