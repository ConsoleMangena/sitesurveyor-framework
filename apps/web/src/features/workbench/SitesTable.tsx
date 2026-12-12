/**
 * The attribute table: candidate sites the engines produced, straight from
 * their CSVs. Clicking a row flies the canvas to that site.
 */

import { Check, MapPin, X } from "lucide-react";
import { useWorkbenchStore } from "./workbench-store";

/** Map a candidate-table filename to its ledger category + outcome kind. */
function outcomeKindFor(tableName: string): { category: string; kind: string } {
  const name = tableName.toLowerCase();
  if (name.includes("borehole")) return { category: "water", kind: "borehole_yield" };
  if (name.includes("mineral")) return { category: "minerals", kind: "assay" };
  if (name.includes("land") || name.includes("soil")) return { category: "soil", kind: "soil_test" };
  if (name.includes("safest") || name.includes("hazard")) return { category: "hazard", kind: "construction" };
  return { category: "water", kind: "field_outcome" };
}

export default function SitesTable() {
  const sites = useWorkbenchStore((s) => s.sites);
  const requestFlyTo = useWorkbenchStore((s) => s.requestFlyTo);
  const api = useWorkbenchStore((s) => s.api);
  const appendLog = useWorkbenchStore((s) => s.appendLog);

  const recordOutcome = async (
    tableName: string,
    row: Record<string, string>,
    observed: boolean,
  ) => {
    if (!api) return;
    const lat = Number(row.latitude);
    const lon = Number(row.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const { category, kind } = outcomeKindFor(tableName);
    try {
      await api.recordOutcome({
        category,
        latitude: lat,
        longitude: lon,
        observed,
        kind,
        predicted_positive: true,
        source: "workbench_sites_table",
        notes: tableName,
      });
      appendLog(
        `outcome recorded: ${category} at ${lat.toFixed(5)}, ${lon.toFixed(5)} — ${observed ? "hit" : "miss"}`,
      );
    } catch (error) {
      appendLog(`!! outcome record failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  if (sites.length === 0) {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="text-xs text-muted-foreground">
          No candidate tables yet — they appear here after a survey run.
        </p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto">
      {sites.map((table) => (
        <div key={table.name} className="min-w-full">
          <p className="sticky top-0 bg-background px-3 py-1 font-mono text-[11px] font-semibold">
            {table.name} · {table.count} sites
          </p>
          <table className="w-full border-collapse text-[11px]">
            <thead>
              <tr className="border-b border-border text-left text-muted-foreground">
                {table.columns.map((column) => (
                  <th key={column} className="whitespace-nowrap px-2 py-1 font-medium">
                    {column}
                  </th>
                ))}
                <th className="px-2 py-1" aria-label="actions" />
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, index) => {
                const lat = Number(row.latitude);
                const lon = Number(row.longitude);
                const locate = Number.isFinite(lat) && Number.isFinite(lon);
                return (
                  <tr
                    key={index}
                    className="cursor-pointer border-b border-border/40 hover:bg-accent"
                    onClick={() => locate && requestFlyTo(lat, lon)}
                  >
                    {table.columns.map((column) => (
                      <td key={column} className="whitespace-nowrap px-2 py-1 font-mono tabular-nums">
                        {row[column]}
                      </td>
                    ))}
                    <td className="px-2 py-1">
                      <div className="flex items-center gap-0.5">
                        {locate && <MapPin className="h-3 w-3 text-muted-foreground" aria-hidden />}
                        {locate ? (
                          <>
                            <button
                              type="button"
                              aria-label={`Record hit for site ${index + 1} in ${table.name}`}
                              title="Field-verified: the predicted feature was there (records a hit in the validation ledger)"
                              onClick={(event) => {
                                event.stopPropagation();
                                void recordOutcome(table.name, row, true);
                              }}
                              className="rounded p-0.5 text-green-600 hover:bg-accent dark:text-green-400"
                            >
                              <Check className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Record miss for site ${index + 1} in ${table.name}`}
                              title="Field-verified: the predicted feature was not there (records a miss in the validation ledger)"
                              onClick={(event) => {
                                event.stopPropagation();
                                void recordOutcome(table.name, row, false);
                              }}
                              className="rounded p-0.5 text-red-600 hover:bg-accent dark:text-red-400"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}
