/**
 * Coercion and grouping for the geodetic readings the engine publishes.
 *
 * Kept out of the panel component so the panel exports nothing but a component
 * (fast refresh) and so the rules can be tested without a render: a reading is
 * geodetic, it carries a datum, and "not compared with imagery" is a different
 * statement from "disagrees with imagery".
 */

import { GEODETIC_OVERLAYS } from "@/lib/surveys/geodetic";

export interface GeodeticReadingView {
  source: string;
  label: string;
  metric: string;
  value: number | null;
  unit: string | null;
  datum: string | null;
  geoidM: number | null;
  geoidSource: string | null;
  /** True/false when it was judged against the imagery; null when not compared. */
  judged: boolean | null;
  note: string | null;
}

export interface GeodeticReadingGroup {
  source: string;
  label: string;
  readings: GeodeticReadingView[];
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** Coerces `result.readings` (engine-owned JSON) into what the sidebar renders. */
export function parseGeodeticReadings(rows: unknown): GeodeticReadingView[] {
  if (!Array.isArray(rows)) return [];
  const readings: GeodeticReadingView[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const entry = row as Record<string, unknown>;
    const source = text(entry.source);
    const metric = text(entry.metric);
    if (!source || !metric) continue;
    readings.push({
      source,
      label: GEODETIC_OVERLAYS.find((overlay) => overlay.id === source)?.label ?? source,
      metric,
      value: typeof entry.value === "number" && Number.isFinite(entry.value) ? entry.value : null,
      unit: text(entry.unit),
      datum: text(entry.datum),
      geoidM:
        typeof entry.geoid_m === "number" && Number.isFinite(entry.geoid_m) ? entry.geoid_m : null,
      geoidSource: text(entry.geoid_source),
      judged: typeof entry.consistent_with_imagery === "boolean" ? entry.consistent_with_imagery : null,
      note: text(entry.note),
    });
  }
  return readings;
}

/** One card per source, in the order the engine returned them. */
export function groupReadings(readings: GeodeticReadingView[]): GeodeticReadingGroup[] {
  const groups: GeodeticReadingGroup[] = [];
  for (const reading of readings) {
    const existing = groups.find((group) => group.source === reading.source);
    if (existing) {
      existing.readings.push(reading);
    } else {
      groups.push({ source: reading.source, label: reading.label, readings: [reading] });
    }
  }
  return groups;
}

export function formatValue(reading: GeodeticReadingView): string {
  if (reading.value === null) return "—";
  return `${reading.value}${reading.unit ? ` ${reading.unit}` : ""}`;
}

/** The datum, and the geoid that was removed to reach it. */
export function datumLine(reading: GeodeticReadingView): string {
  if (!reading.datum) return "datum not stated";
  if (reading.geoidM === null) return reading.datum;
  return `${reading.datum} (N ${reading.geoidM.toFixed(1)} m removed)`;
}

export function agreement(group: GeodeticReadingView[]): string {
  const judged = group.filter((reading) => reading.judged !== null);
  if (judged.length === 0) return "not compared with imagery";
  const agreed = judged.filter((reading) => reading.judged === true).length;
  return `agrees with imagery ${agreed}/${judged.length}`;
}
