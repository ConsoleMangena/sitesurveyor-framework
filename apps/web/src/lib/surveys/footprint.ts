/**
 * The ground a survey covers, and nothing about what it costs.
 *
 * Earth Observation analysis is free: the platform measures the study area so the
 * form can say what is being surveyed, and that measurement is all this module
 * describes. There is no price here, no balance and no rate card, because there is
 * nothing to pay for.
 */

import type { SurveyCategory } from "../repositories/satelliteSurveys.ts";

export interface SurveyFootprint {
  /** Ground covered in square kilometres, measured the way the engine measures it. */
  surfaceAreaKm2: number;
  /** The same ground in hectares, the unit land work is described in. */
  surfaceAreaHa: number;
  /** Half the box, in degrees each way. */
  halfDeg: number;
  /** Latitude of the target, which is what makes the box's width real. */
  latitude: number;
  categories: SurveyCategory[];
}

/** Build a footprint from the platform's measurement and the specification asked for. */
export function footprintOf(
  categories: SurveyCategory[],
  halfDeg: number,
  latitude: number,
  surfaceAreaKm2: number,
): SurveyFootprint {
  return {
    surfaceAreaKm2,
    surfaceAreaHa: surfaceAreaKm2 * 100,
    halfDeg,
    latitude,
    categories,
  };
}

/** The ground a survey covers, in the units a reader thinks in. */
export function areaText(footprint: SurveyFootprint | null): string {
  if (!footprint) return "—";
  const km2 = footprint.surfaceAreaKm2;
  if (km2 >= 100) {
    return `${Math.round(km2).toLocaleString()} km² (${Math.round(footprint.surfaceAreaHa).toLocaleString()} ha)`;
  }
  return `${km2.toLocaleString(undefined, { maximumFractionDigits: 1 })} km² (${Math.round(footprint.surfaceAreaHa).toLocaleString()} ha)`;
}
