/**
 * Ground-truth validation for survey runs: field points (lng, lat, category)
 * compared against the run's detected targets, producing a confusion matrix
 * that the survey report prints. Pure functions, unit-tested.
 */

export interface GroundTruthPoint {
  lng: number;
  lat: number;
  category: string;
  label?: string;
}

/** Parses "lng,lat,category[,label]" lines (CSV-ish; # starts a comment). */
export function parseGroundTruthCsv(text: string): GroundTruthPoint[] {
  const points: GroundTruthPoint[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const cells = line.split(",").map((cell) => cell.trim());
    if (cells.length < 3) continue;
    const lng = Number(cells[0]);
    const lat = Number(cells[1]);
    const category = cells[2].toLowerCase();
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || !category) continue;
    if (lng < -180 || lng > 180 || lat < -90 || lat > 90) continue;
    points.push({ lng, lat, category, label: cells[3] || undefined });
  }
  return points;
}

export interface ConfusionCell {
  actual: string;
  predicted: string;
  count: number;
}

export interface ConfusionMatrix {
  /** Rows = ground truth, columns = predicted ("none" when nothing detected nearby). */
  categories: string[];
  matrix: number[][];
  cells: ConfusionCell[];
  accuracy: number;
  perCategory: Record<string, { recall: number; support: number }>;
  matched: number;
  total: number;
}

const EARTH_RADIUS_KM = 6371;

/** Great-circle distance in km between two lng/lat points. */
export function haversineKm(lng1: number, lat1: number, lng2: number, lat2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

/**
 * For each ground-truth point, finds the nearest detected target within
 * `maxDistanceKm` and scores category agreement. Targets with a null score are
 * still usable as presence detections.
 */
export function confusionMatrix(
  truth: readonly GroundTruthPoint[],
  targets: readonly { latitude: number; longitude: number; category: string; score?: number | null }[],
  maxDistanceKm = 0.25,
): ConfusionMatrix {
  const categories = [
    ...new Set([...truth.map((point) => point.category), ...targets.map((t) => t.category), "none"]),
  ].sort();
  const indexOf = new Map(categories.map((category, index) => [category, index]));
  const matrix = categories.map(() => categories.map(() => 0));

  let matched = 0;
  for (const point of truth) {
    let best: (typeof targets)[number] | null = null;
    let bestDistance = Infinity;
    for (const target of targets) {
      const distance = haversineKm(point.lng, point.lat, target.longitude, target.latitude);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = target;
      }
    }
    const predicted = best && bestDistance <= maxDistanceKm ? best.category : "none";
    matrix[indexOf.get(point.category)!][indexOf.get(predicted)!] += 1;
    if (predicted !== "none") matched += 1;
  }

  const total = truth.length;
  let correct = 0;
  const perCategory: ConfusionMatrix["perCategory"] = {};
  for (const category of categories) {
    if (category === "none") continue;
    const row = indexOf.get(category)!;
    const support = matrix[row].reduce((sum, count) => sum + count, 0);
    const recall = support === 0 ? 0 : matrix[row][row] / support;
    perCategory[category] = { recall, support };
    correct += matrix[row][row];
  }

  return {
    categories,
    matrix,
    cells: matrix.flatMap((row, rowIndex) =>
      row
        .map((count, colIndex) => ({
          actual: categories[rowIndex],
          predicted: categories[colIndex],
          count,
        }))
        .filter((cell) => cell.count > 0),
    ),
    accuracy: total === 0 ? 0 : correct / total,
    perCategory,
    matched,
    total,
  };
}

/**
 * Coerces the run's stored `ground_truth` jsonb (unknown[]) into typed points,
 * tolerating legacy shapes that used longitude/latitude key names.
 */
export function coerceGroundTruth(points: readonly unknown[] | null | undefined): GroundTruthPoint[] {
  const out: GroundTruthPoint[] = [];
  if (!Array.isArray(points)) return out;
  for (const point of points) {
    if (!point || typeof point !== "object") continue;
    const row = point as Record<string, unknown>;
    const lng = Number(row.lng ?? row.longitude);
    const lat = Number(row.lat ?? row.latitude);
    const category = typeof row.category === "string" ? row.category.toLowerCase() : "";
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || !category) continue;
    if (lng < -180 || lng > 180 || lat < -90 || lat > 90) continue;
    out.push({
      lng,
      lat,
      category,
      label: typeof row.label === "string" && row.label ? row.label : undefined,
    });
  }
  return out;
}
