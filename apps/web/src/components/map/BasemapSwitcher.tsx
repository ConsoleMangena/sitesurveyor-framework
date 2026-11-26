import { PUBLIC_BASEMAPS } from "./basemap.ts";

interface BasemapSwitcherProps {
  value: string;
  onChange: (id: string) => void;
}

/**
 * A compact basemap style switcher, shared by the public market globe and the
 * transport map so both surfaces offer the same styles from the same control.
 * Renders as a segmented pill row; each segment shows the style's swatch.
 */
export default function BasemapSwitcher({ value, onChange }: BasemapSwitcherProps) {
  return (
    <div
      role="group"
      aria-label="Basemap style"
      className="flex items-center gap-0.5 rounded-xl border border-border/80 bg-background/92 p-0.5 shadow-sm backdrop-blur-md"
    >
      {PUBLIC_BASEMAPS.map((basemap) => {
        const active = value === basemap.id;
        return (
          <button
            key={basemap.id}
            type="button"
            onClick={() => onChange(basemap.id)}
            aria-pressed={active}
            title={basemap.label}
            className={`flex h-8 items-center gap-1.5 rounded-lg px-2 text-[11px] font-semibold transition-colors ${
              active
                ? "bg-primary/12 text-primary"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
          >
            <span
              className="size-3 shrink-0 rounded-full border border-border/60"
              style={{ background: basemap.swatch }}
              aria-hidden="true"
            />
            <span className="hidden md:inline">{basemap.short}</span>
          </button>
        );
      })}
    </div>
  );
}
