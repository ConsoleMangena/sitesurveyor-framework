/**
 * The attribute table: candidate sites the engines produced, straight from
 * their CSVs. Clicking a row flies the canvas to that site.
 */

import { MapPin } from "lucide-react";
import { useWorkbenchStore } from "./workbench-store";

export default function SitesTable() {
  const sites = useWorkbenchStore((s) => s.sites);
  const requestFlyTo = useWorkbenchStore((s) => s.requestFlyTo);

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
                      {locate && <MapPin className="h-3 w-3 text-muted-foreground" aria-hidden />}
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
