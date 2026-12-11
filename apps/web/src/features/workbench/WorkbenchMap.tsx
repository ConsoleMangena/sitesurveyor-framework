/**
 * The map canvas: basemap, the AOI, engine-rendered styled rasters, candidate
 * sites, and click-to-identify — the QGIS canvas over the real Python engine.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  CircleMarker,
  MapContainer,
  Popup,
  Rectangle,
  ScaleControl,
  TileLayer,
  useMap,
  useMapEvents,
} from "react-leaflet";
import {
  BASEMAP_ATTRIBUTION,
  BASEMAP_BASE_URL,
  BASEMAP_LABELS_URL,
} from "@/components/map/basemap";
import { useWorkbenchStore } from "./workbench-store";
import type { IdentifyResult, SiteTable } from "./types";

const MAX_NATIVE_ZOOM = 14;
const SITE_ZOOM = 15;

interface Site {
  lat: number;
  lon: number;
  label: string;
  fields: Record<string, string>;
}

function parseSites(tables: SiteTable[]): Site[] {
  const sites: Site[] = [];
  for (const table of tables) {
    for (const row of table.rows) {
      const lat = Number(row.latitude);
      const lon = Number(row.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      sites.push({
        lat,
        lon,
        label: table.name,
        fields: row,
      });
    }
  }
  return sites;
}

/** Watches the store's flyTo request (sites table row click). */
function FlyToController() {
  const map = useMap();
  const flyTo = useWorkbenchStore((s) => s.flyTo);
  const clearFlyTo = useWorkbenchStore((s) => s.clearFlyTo);

  useEffect(() => {
    if (!flyTo) return;
    map.flyTo([flyTo.lat, flyTo.lon], Math.max(map.getZoom(), SITE_ZOOM), { duration: 0.8 });
    clearFlyTo();
  }, [flyTo, map, clearFlyTo]);

  return null;
}

/** Fits the AOI once the health payload arrives. */
function FitAoi({ bounds }: { bounds: [number, number, number, number] }) {
  const map = useMap();
  const fitted = useRef(false);

  useEffect(() => {
    if (fitted.current) return;
    const corner = L.latLngBounds(
      L.latLng(bounds[1], bounds[0]),
      L.latLng(bounds[3], bounds[2]),
    );
    if (corner.isValid()) {
      map.fitBounds(corner, { padding: [24, 24] });
      fitted.current = true;
    }
  }, [bounds, map]);

  return null;
}

/** Click → pixel values from every visible layer. */
function Identify({ enabled }: { enabled: boolean }) {
  const api = useWorkbenchStore((s) => s.api);
  const layers = useWorkbenchStore((s) => s.layers);
  const styles = useWorkbenchStore((s) => s.styles);
  const [point, setPoint] = useState<{ lat: number; lon: number } | null>(null);
  const [results, setResults] = useState<IdentifyResult[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setPoint(null);
    setResults(null);
  }, [enabled]);

  const visibleIds = useMemo(
    () =>
      layers
        .filter((layer) => styles[layer.id]?.visible)
        .map((layer) => layer.id)
        .reverse(), // topmost layer's value first
    [layers, styles],
  );

  const onClick = useCallback(
    async (lat: number, lon: number) => {
      if (!api || visibleIds.length === 0) return;
      setPoint({ lat, lon });
      setResults(null);
      setBusy(true);
      try {
        setResults(await api.identify(visibleIds, lat, lon));
      } catch {
        setResults([]);
      } finally {
        setBusy(false);
      }
    },
    [api, visibleIds],
  );

  useMapEvents({
    click(event) {
      if (enabled) void onClick(event.latlng.lat, event.latlng.lng);
    },
  });

  if (!point) return null;

  return (
    <Popup position={[point.lat, point.lon]}>
      <div className="min-w-48 space-y-1 font-mono text-xs">
        <p className="font-semibold">
          {point.lat.toFixed(5)}, {point.lon.toFixed(5)}
        </p>
        {busy && <p className="text-muted-foreground">sampling…</p>}
        {results?.length === 0 && !busy && <p className="text-muted-foreground">no data here</p>}
        {results?.map((result) => (
          <p key={result.id} className="flex justify-between gap-2">
            <span className="max-w-32 truncate" title={result.name}>
              {result.name}
            </span>
            <span className="tabular-nums">{result.value.toFixed(3)}</span>
          </p>
        ))}
      </div>
    </Popup>
  );
}

export default function WorkbenchMap({ identifyMode }: { identifyMode: boolean }) {
  const health = useWorkbenchStore((s) => s.health);
  const layers = useWorkbenchStore((s) => s.layers);
  const styles = useWorkbenchStore((s) => s.styles);
  const api = useWorkbenchStore((s) => s.api);
  const siteTables = useWorkbenchStore((s) => s.sites);
  const sites = useMemo(() => parseSites(siteTables), [siteTables]);

  const visible = useMemo(
    () =>
      layers.filter((layer) => styles[layer.id]?.visible),
    [layers, styles],
  );

  const aoi = health?.aoi;
  const bounds = aoi?.bbox_wgs84 ?? null;

  return (
    <div className="relative h-full w-full">
      <MapContainer
        center={[aoi?.lat ?? -19.5, aoi?.lon ?? 29.85]}
        zoom={12}
        className="h-full w-full"
        attributionControl
        preferCanvas
      >
        <TileLayer url={BASEMAP_BASE_URL} attribution={BASEMAP_ATTRIBUTION} maxZoom={19} />
        <TileLayer url={BASEMAP_LABELS_URL} maxZoom={19} />

        {visible.map((layer, index) => (
          <TileLayer
            key={layer.id}
            url={api!.tileUrl(layer.id, styles[layer.id].cmap, "2,98")}
            opacity={styles[layer.id].opacity}
            zIndex={100 + index}
            maxNativeZoom={MAX_NATIVE_ZOOM}
            maxZoom={19}
          />
        ))}

        {bounds && (
          <Rectangle
            bounds={[
              [bounds[1], bounds[0]],
              [bounds[3], bounds[2]],
            ]}
            pathOptions={{ color: "#d14141", weight: 1.5, dashArray: "6 4", fill: false }}
          />
        )}

        {sites.map((site, index) => (
          <CircleMarker
            key={`${site.label}-${index}`}
            center={[site.lat, site.lon]}
            radius={5}
            pathOptions={{ color: "#d14141", weight: 2, fillColor: "#ffffff", fillOpacity: 0.9 }}
          >
            <Popup>
              <div className="min-w-56 space-y-0.5 font-mono text-[11px]">
                <p className="mb-1 font-semibold">{site.label}</p>
                {Object.entries(site.fields)
                  .filter(([, value]) => value !== "" && value !== undefined)
                  .slice(0, 12)
                  .map(([key, value]) => (
                    <p key={key} className="flex justify-between gap-3">
                      <span className="text-muted-foreground">{key}</span>
                      <span className="tabular-nums">{value}</span>
                    </p>
                  ))}
              </div>
            </Popup>
          </CircleMarker>
        ))}

        <ScaleControl position="bottomleft" imperial={false} />
        <FitAoi bounds={bounds ?? [29.7, -19.6, 30, -19.4]} />
        <FlyToController />
        <Identify enabled={identifyMode} />
      </MapContainer>
    </div>
  );
}
