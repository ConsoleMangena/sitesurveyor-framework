import { useEffect, useState } from "react";

import {
  surveySurfaceAreaKm2,
  type SurveyCategory,
} from "../repositories/satelliteSurveys.ts";
import { footprintOf, type SurveyFootprint } from "../surveys/footprint.ts";

export interface SurveyFootprintRequest {
  categories: SurveyCategory[];
  halfDeg: number;
  latitude: number;
}

const CATEGORY_IDS: readonly string[] = ["water", "minerals", "soil", "hazard"];

/**
 * How much ground a survey of this specification covers.
 *
 * The measurement comes from the platform rather than being worked out here, because
 * the engine that reads the rasters measures its box the same way — a form that
 * disagreed with the engine about the area would be describing a different survey.
 *
 * It is asked for on a delay because a specification is typed, and every keystroke
 * would otherwise be a measurement request. The answer is keyed to the specification
 * that asked for it, so a reply for a specification the reader has already moved on
 * from is discarded rather than shown against the new one.
 *
 * The effect depends on the specification's parts rather than on the object that
 * carries them: the caller builds that object afresh on every render, and depending on
 * it would start a measurement per render.
 */
export function useSurveyFootprint(request: SurveyFootprintRequest | null): {
  footprint: SurveyFootprint | null;
  loading: boolean;
} {
  const [state, setState] = useState<{ key: string; footprint: SurveyFootprint | null } | null>(
    null,
  );

  const categoriesKey = request?.categories.join(",") ?? "";
  const halfDeg = request?.halfDeg ?? 0;
  const latitude = request?.latitude ?? 0;
  const key = request === null ? null : `${categoriesKey}:${halfDeg}:${latitude}`;

  useEffect(() => {
    if (key === null) return;
    let active = true;
    const categories = categoriesKey
      .split(",")
      .filter((id) => CATEGORY_IDS.includes(id)) as SurveyCategory[];
    const timer = window.setTimeout(() => {
      void surveySurfaceAreaKm2({ halfDeg, latitude })
        .then((areaKm2) => {
          if (!active) return;
          setState({
            key,
            footprint: areaKm2 === null ? null : footprintOf(categories, halfDeg, latitude, areaKm2),
          });
        })
        .catch(() => {
          if (active) setState({ key, footprint: null });
        });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [key, categoriesKey, halfDeg, latitude]);

  const footprint = state !== null && state.key === key ? state.footprint : null;
  return { footprint, loading: key !== null && state?.key !== key };
}
