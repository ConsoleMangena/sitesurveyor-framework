/**
 * The map canvas: basemap, the AOI, engine-rendered styled rasters, candidate
 * sites, and click-to-identify — the QGIS canvas over the real engine.
 *
 * Also: draw-a-polygon AOI mode (click vertices, double-click to finish --
 * the ring is stored and applied as the survey target), a measure tool
 * (click points, running distance), uploaded GeoJSON/KML vector layers,
 * and per-layer band/stretch/RGB tile URLs from the layer tree.
 */

import { ChevronsLeftRight, Download, Mountain, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import L from "leaflet";
import { fetchRequest, opticalSourceOf } from "./fetchSelection";
import "leaflet/dist/leaflet.css";
import {
  CircleMarker,
  GeoJSON,
  ImageOverlay,
  MapContainer,
  Polygon,
  Polyline,
  Popup,
  Rectangle,
  ScaleControl,
  TileLayer,
  useMap,
  useMapEvents,
} from "react-leaflet";
import {
  LOCAL_RELIEF_ATTRIBUTION,
  LOCAL_RELIEF_ID,
  LOCAL_RELIEF_LABEL,
  localReliefFor,
  workbenchGround,
} from "@/components/map/basemap";
import BasemapSwitcher from "@/components/map/BasemapSwitcher";
import { demLayer } from "./prepare";
import { NO_AOI_MESSAGE, useWorkbenchStore } from "./workbench-store";
import type { EngineApi } from "./engineApi";
import type {
  IdentifyResult,
  LayerInfo,
  LayerStyle,
  SiteTable,
} from "./types";
import { dropRepeatedCorners, ringAoi } from "./vectors";
import { lineLengthKm, ringAreaKm2, type LatLon } from "./measure";

const MAX_NATIVE_ZOOM = 14;
const SITE_ZOOM = 15;

interface Site {
  lat: number;
  lon: number;
  label: string;
  fields: Record<string, string>;
}

/** Popup content is built as HTML: property values must not be markup. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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

/** Tile URL for a layer under its current style (band/stretch or RGB). */
function tileUrlFor(
  api: EngineApi,
  layer: LayerInfo,
  style: LayerStyle,
): string {
  return style.rgb
    ? api.rgbTileUrl(layer.id)
    : api.tileUrl(layer.id, style.cmap, "2,98", {
        band: style.band,
        vmin: style.vmin ?? undefined,
        vmax: style.vmax ?? undefined,
      });
}

/**
 * The swipe-compare pane: the compare layer renders in its own Leaflet pane
 * (above the tile pane, below vector overlays) and the pane element itself is
 * clipped with a CSS clip-path, so only the strip left of the divider shows
 * the compare layer while the base stack renders full underneath.
 */
function ComparePane({ position }: { position: number }) {
  const map = useMap();
  const paneRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const pane = map.createPane("workbench-compare");
    // Above the tile pane (200), below the overlay pane (400) so AOI/vector
    // overlays stay on top of the compare layer.
    pane.style.zIndex = "300";
    paneRef.current = pane;
  }, [map]);

  useEffect(() => {
    if (paneRef.current) {
      // Keep only the left `position`% of the compare layer.
      paneRef.current.style.clipPath = `inset(0 ${100 - position}% 0 0)`;
    }
  }, [position]);

  return null;
}

/** Watches the store's flyTo request (sites table row click). */
function FlyToController() {
  const map = useMap();
  const flyTo = useWorkbenchStore((s) => s.flyTo);
  const clearFlyTo = useWorkbenchStore((s) => s.clearFlyTo);

  useEffect(() => {
    if (!flyTo) return;
    map.flyTo([flyTo.lat, flyTo.lon], Math.max(map.getZoom(), SITE_ZOOM), {
      duration: 0.8,
    });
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

/**
 * Click → pixel values from every visible layer, shown as a small
 * absolutely-positioned card at the clicked point. Clicking elsewhere on the
 * map (or the card's X) closes it.
 */
function Identify({ enabled }: { enabled: boolean }) {
  const api = useWorkbenchStore((s) => s.api);
  const layers = useWorkbenchStore((s) => s.layers);
  const styles = useWorkbenchStore((s) => s.styles);
  const map = useMap();
  const [point, setPoint] = useState<{ lat: number; lon: number } | null>(null);
  const [results, setResults] = useState<IdentifyResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  // The card is positioned in container pixels, so pan/zoom must re-render it.
  const [, nudge] = useReducer((x: number) => x + 1, 0);

  const visibleIds = useMemo(
    () =>
      layers
        .filter((layer) => styles[layer.id]?.visible)
        .map((layer) => layer.id)
        .reverse(),
    [layers, styles],
  );

  const close = useCallback(() => {
    setPoint(null);
    setResults(null);
  }, []);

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
      if (!enabled) return;
      // A click while the card is open dismisses it instead of moving it.
      if (point) {
        close();
        return;
      }
      void onClick(event.latlng.lat, event.latlng.lng);
    },
    move() {
      nudge();
    },
    zoom() {
      nudge();
    },
    resize() {
      nudge();
    },
  });

  if (!point) return null;

  const pos = map.latLngToContainerPoint([point.lat, point.lon]);
  const size = map.getSize();
  // Keep the card inside the canvas: clamp horizontally, and flip it below
  // the point when there is no room above.
  const flip = pos.y < 170;
  return (
    <div
      className="absolute z-[600] w-60 rounded-md border border-border bg-background/95 p-2 font-mono text-xs shadow-xl"
      style={{
        left: Math.min(Math.max(pos.x, 72), Math.max(size.x - 72, 72)),
        top: pos.y,
        transform: flip
          ? "translate(-50%, 12px)"
          : "translate(-50%, calc(-100% - 12px))",
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="font-semibold">
          {point.lat.toFixed(5)}, {point.lon.toFixed(5)}
        </p>
        <button
          type="button"
          aria-label="Close identify"
          onClick={close}
          className="rounded p-0.5 text-muted-foreground hover:bg-accent"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
      <div className="space-y-1 pt-1">
        {busy && <p className="text-muted-foreground">sampling…</p>}
        {results?.length === 0 && !busy && (
          <p className="text-muted-foreground">no data here</p>
        )}
        {results?.map((result) => {
          // The engine may attach a unit to the payload; show it when present.
          const unit = (result as IdentifyResult & { unit?: string }).unit;
          return (
            <p key={result.id} className="flex justify-between gap-2">
              <span className="max-w-32 truncate" title={result.name}>
                {result.name}
              </span>
              <span className="tabular-nums">
                {result.value.toFixed(3)}
                {unit ? ` ${unit}` : ""}
              </span>
            </p>
          );
        })}
      </div>
    </div>
  );
}

type LatLngTuple = [number, number];

/** Draw-a-polygon AOI: click to add vertices, double-click to finish. */
function DrawPolygon({
  enabled,
  onDone,
}: {
  enabled: boolean;
  onDone: () => void;
}) {
  const setAoiPolygon = useWorkbenchStore((s) => s.setAoiPolygon);
  const applyTarget = useWorkbenchStore((s) => s.applyTarget);
  const health = useWorkbenchStore((s) => s.health);
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const [draft, setDraft] = useState<LatLngTuple[]>([]);
  const map = useMap();

  useMapEvents({
    click(event) {
      if (!enabled) return;
      setDraft((points) => [...points, [event.latlng.lat, event.latlng.lng]]);
    },
    dblclick(event) {
      if (!enabled || draft.length < 3) return;
      const ring: Array<[number, number]> = dropRepeatedCorners(
        draft.map(([lat, lon]) => [lon, lat]),
      );
      setAoiPolygon(ring);
      const fitted = ringAoi(ring);
      setDraft([]);
      appendLog(`polygon AOI drawn: ${ring.length} points`);
      void applyTarget({
        lat: fitted.lat,
        lon: fitted.lon,
        half_deg: fitted.halfDeg,
        client: health?.client ?? "",
        polygon: ring,
      }).catch((error) => {
        appendLog(
          `!! polygon AOI apply failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
      onDone();
      void event;
    },
  });

  useEffect(() => {
    map.doubleClickZoom.disable();
    return () => {
      map.doubleClickZoom.enable();
    };
  }, [map]);

  if (!enabled || draft.length === 0) return null;
  return (
    <>
      {draft.length >= 3 ? (
        <Polygon
          positions={draft}
          pathOptions={{
            color: "#d14141",
            weight: 1.5,
            dashArray: "4 4",
            fillOpacity: 0.08,
          }}
        />
      ) : (
        <Polyline
          positions={draft}
          pathOptions={{ color: "#d14141", weight: 1.5, dashArray: "4 4" }}
        />
      )}
      {draft.map((position, i) => (
        <CircleMarker
          key={i}
          center={position}
          radius={4}
          pathOptions={{ color: "#d14141", fillColor: "#fff", fillOpacity: 1 }}
        />
      ))}
    </>
  );
}

/**
 * Measure tool: click points for a running distance, or a closed polygon for
 * an area. The readout lives in the status bar, so the canvas stays clear --
 * one overlay chip would have to be dismissed before every second measurement.
 * Double-click finishes the ring; turning the tool off clears it.
 */
function Measure({
  mode,
  onMeasure = () => {},
}: {
  mode: "distance" | "area";
  onMeasure?: (readout: {
    distanceKm: number | null;
    areaKm2: number | null;
  }) => void;
}) {
  const [points, setPoints] = useState<LatLngTuple[]>([]);
  const [finished, setFinished] = useState(false);
  const map = useMap();

  // The parent re-renders on every readout, so the callback is held in a ref:
  // depending on its identity would restart this effect on each render.
  const report = useRef(onMeasure);
  useEffect(() => {
    report.current = onMeasure;
  });

  // Double-click closes a ring, so it must not also zoom the canvas.
  useEffect(() => {
    map.doubleClickZoom.disable();
    return () => {
      map.doubleClickZoom.enable();
    };
  }, [map]);

  const distanceKm = useMemo(
    () =>
      mode === "distance" && points.length > 1 ? lineLengthKm(points) : null,
    [mode, points],
  );
  const areaKm2 = useMemo(
    () => (mode === "area" && points.length >= 3 ? ringAreaKm2(points) : null),
    [mode, points],
  );

  useEffect(() => {
    report.current({ distanceKm, areaKm2 });
  }, [distanceKm, areaKm2]);

  useMapEvents({
    click(event) {
      // A finished ring is a result to read, not a scratchpad: the next click
      // starts the next measurement rather than growing the old one.
      if (finished) {
        setFinished(false);
        setPoints([[event.latlng.lat, event.latlng.lng]]);
        return;
      }
      setPoints((current) => [
        ...current,
        [event.latlng.lat, event.latlng.lng],
      ]);
    },
    dblclick() {
      if (mode === "area" && points.length >= 3) setFinished(true);
    },
  });

  if (points.length === 0) return null;
  if (mode === "area") {
    return (
      <>
        <Polygon
          positions={points}
          pathOptions={{
            color: "#2563eb",
            weight: 2,
            dashArray: finished ? undefined : "5 4",
            fillColor: "#2563eb",
            fillOpacity: 0.08,
          }}
        />
        {points.map((position, i) => (
          <CircleMarker
            key={i}
            center={position}
            radius={3.5}
            pathOptions={{
              color: "#2563eb",
              fillColor: "#fff",
              fillOpacity: 1,
            }}
          />
        ))}
      </>
    );
  }
  return (
    <>
      <Polyline
        positions={points}
        pathOptions={{ color: "#2563eb", weight: 2 }}
      />
      {points.map((position, i) => (
        <CircleMarker
          key={i}
          center={position}
          radius={4}
          pathOptions={{ color: "#2563eb", fillColor: "#fff", fillOpacity: 1 }}
        />
      ))}
    </>
  );
}

/**
 * The view's own readouts: pointer position and zoom level, pushed up to the
 * status bar. Kept as its own component because `useMapEvents` has to sit
 * inside the map container.
 */
function CanvasReadout({
  onCursor = () => {},
  onZoom = () => {},
}: {
  onCursor?: (cursor: LatLon | null) => void;
  onZoom?: (zoom: number) => void;
}) {
  const map = useMap();
  const cursor = useRef(onCursor);
  const zoom = useRef(onZoom);
  useEffect(() => {
    cursor.current = onCursor;
    zoom.current = onZoom;
  });

  useEffect(() => {
    zoom.current(map.getZoom());
  }, [map]);

  useMapEvents({
    mousemove(event) {
      cursor.current([event.latlng.lat, event.latlng.lng]);
    },
    mouseout() {
      cursor.current(null);
    },
    zoomend() {
      zoom.current(map.getZoom());
    },
  });

  return null;
}

export default function WorkbenchMap({
  identifyMode,
  drawMode = false,
  measureMode = null,
  onDrawDone,
  onMeasure,
  onCursor,
  onZoom,
  onOpenRunPanel,
}: {
  identifyMode: boolean;
  drawMode?: boolean;
  /** `null` when no measure tool is armed; the mode picks the readout. */
  measureMode?: "distance" | "area" | null;
  onDrawDone?: () => void;
  onMeasure?: (readout: {
    distanceKm: number | null;
    areaKm2: number | null;
  }) => void;
  onCursor?: (cursor: LatLon | null) => void;
  onZoom?: (zoom: number) => void;
  onOpenRunPanel?: () => void;
}) {
  const health = useWorkbenchStore((s) => s.health);
  const layers = useWorkbenchStore((s) => s.layers);
  const layerOrder = useWorkbenchStore((s) => s.layerOrder);
  const styles = useWorkbenchStore((s) => s.styles);
  const api = useWorkbenchStore((s) => s.api);
  const runSources = useWorkbenchStore((s) => s.runSources);
  const runComposite = useWorkbenchStore((s) => s.runComposite);
  const fetchSelection = useWorkbenchStore((s) => s.runFetch);
  const fetchRegistry = useWorkbenchStore((s) => s.sources);
  const mapFetchOptions = useMemo(
    () =>
      fetchRequest(fetchSelection, {
        sources: runSources,
        composite: runComposite,
        opticalSource: opticalSourceOf(runSources, fetchRegistry),
      }),
    [fetchSelection, runSources, runComposite, fetchRegistry],
  );
  const siteTables = useWorkbenchStore((s) => s.sites);
  const vectors = useWorkbenchStore((s) => s.vectors);
  const aoiPolygon = useWorkbenchStore((s) => s.aoiPolygon);
  const startJob = useWorkbenchStore((s) => s.startJob);
  const aoiDefined = useWorkbenchStore((s) => s.aoiDefined);
  const refresh = useWorkbenchStore((s) => s.refresh);
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  // The layer being swiped against the base stack (store contract).
  const compareWith = useWorkbenchStore((s) => s.compareWith);
  const setCompareWith = useWorkbenchStore((s) => s.setCompareWith);
  const sites = useMemo(() => parseSites(siteTables), [siteTables]);
  const rootRef = useRef<HTMLDivElement>(null);
  // The basemap is a viewing choice, not part of the session: remembered per
  // machine, so reopening the sandbox lands on the canvas you last read.
  const [basemapId, setBasemapId] = useState(() => {
    try {
      return localStorage.getItem("wb:basemap") ?? "light";
    } catch {
      return "light";
    }
  });
  // The field option: the workspace's own DEM, drawn by the engine, over that
  // layer's bounds. It is the same layer the terrain products read, so the
  // relief under the survey is the ground the survey is about.
  const reliefDem = useMemo(() => demLayer(layers), [layers]);
  const relief = useMemo(() => localReliefFor(api, reliefDem), [api, reliefDem]);
  const ground = workbenchGround(basemapId, relief);
  const reliefChosen = basemapId === LOCAL_RELIEF_ID;
  const changeBasemap = (id: string) => {
    setBasemapId(id);
    try {
      localStorage.setItem("wb:basemap", id);
    } catch {
      /* the choice still applies to this window */
    }
  };
  const [starterDismissed, setStarterDismissed] = useState(() => {
    try {
      return localStorage.getItem("wb:starter-dismissed") === "1";
    } catch {
      return false;
    }
  });

  const visible = useMemo(() => {
    const rank = (id: string) => {
      const index = layerOrder.indexOf(id);
      return index === -1 ? Number.MAX_SAFE_INTEGER : index;
    };
    return layers
      .filter((layer) => styles[layer.id]?.visible)
      .sort((a, b) => rank(a.id) - rank(b.id));
  }, [layers, styles, layerOrder]);

  // Swipe compare is active only when the named layer exists and is visible;
  // it then renders alone in the clipped compare pane, the rest full-stack.
  const compareLayer = useMemo(
    () =>
      compareWith
        ? (visible.find((layer) => layer.id === compareWith) ?? null)
        : null,
    [compareWith, visible],
  );
  const baseVisible = useMemo(
    () =>
      compareLayer
        ? visible.filter((layer) => layer.id !== compareLayer.id)
        : visible,
    [visible, compareLayer],
  );
  // Divider position as a percentage of the map width; 50% = half swiped.
  const [dividerPos, setDividerPos] = useState(50);
  const draggingDivider = useRef(false);

  const dividerFromClientX = (clientX: number) => {
    const root = rootRef.current;
    if (!root) return;
    const rect = root.getBoundingClientRect();
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setDividerPos(Math.min(98, Math.max(2, pct)));
  };
  const onDividerPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    draggingDivider.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onDividerPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (draggingDivider.current) dividerFromClientX(event.clientX);
  };
  const onDividerPointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    draggingDivider.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };
  /** Clear the store's compareWith so every view leaves compare mode. */
  const exitCompare = useCallback(() => {
    setCompareWith(null);
  }, [setCompareWith]);

  const dismissStarter = () => {
    setStarterDismissed(true);
    try {
      localStorage.setItem("wb:starter-dismissed", "1");
    } catch {
      /* convenience only */
    }
  };

  /** Composite the visible raster tiles into a downloadable PNG. */
  const exportPng = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const container = root.querySelector<HTMLElement>(".leaflet-container");
    if (!container) return;
    const width = Math.min(2000, container.clientWidth || 1200);
    const height = Math.round(
      (container.clientHeight || 800) *
        (width / (container.clientWidth || 1200)),
    );
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    // Match the app theme's ground instead of a hardcoded light grey.
    const paper = getComputedStyle(document.documentElement).getPropertyValue("--muted").trim();
    ctx.fillStyle = paper || "#f8f9fa";
    ctx.fillRect(0, 0, width, height);
    const scale = width / (container.clientWidth || width);
    // Only raster tiles are stitched onto the canvas. Vector overlays (AOI
    // ring, uploaded GeoJSON, site markers) live as SVG in the overlay pane
    // and are not captured by drawImage — the PNG is the raster view only. The
    // local-relief image is left out for the same reason a tile host without
    // CORS is: drawing it can taint the canvas and lose the whole export.
    const containerRect = container.getBoundingClientRect();
    let drawn = 0;
    root
      .querySelectorAll<HTMLImageElement>("img.leaflet-tile")
      .forEach((img) => {
        if (!img.complete || img.naturalWidth === 0) return;
        const rect = img.getBoundingClientRect();
        try {
          ctx.drawImage(
            img,
            (rect.left - containerRect.left) * scale,
            (rect.top - containerRect.top) * scale,
            rect.width * scale,
            rect.height * scale,
          );
          drawn += 1;
        } catch {
          // A tile host without CORS headers taints the canvas; skip its tiles.
        }
      });
    if (!drawn) {
      appendLog(
        "map export failed: no tiles could be drawn (a tile host blocks cross-origin export)",
      );
      return;
    }
    canvas.toBlob((blob) => {
      if (!blob) {
        appendLog(
          "map export failed: the browser blocked the canvas (cross-origin tiles)",
        );
        return;
      }
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "sandbox-map.png";
      anchor.click();
      URL.revokeObjectURL(url);
      appendLog(`map exported (${drawn} tiles)`);
    }, "image/png");
  }, [appendLog]);

  const onDrop = async (event: React.DragEvent) => {
    event.preventDefault();
    const file = Array.from(event.dataTransfer.files).find((f) =>
      /\.(tif|tiff|geotiff)$/i.test(f.name),
    );
    if (!file) {
      appendLog("drop a GeoTIFF (.tif) to import it as a layer");
      return;
    }
    if (!api) return;
    try {
      appendLog(`importing ${file.name}…`);
      await api.uploadRaster(file);
      await refresh();
      appendLog(`imported layer ${file.name} — toggle it in the layer tree`);
    } catch (error) {
      appendLog(
        `!! raster import failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  const aoi = health?.aoi;
  const bounds = aoi?.bbox_wgs84 ?? null;
  const polygonPositions: LatLngTuple[] | null = aoiPolygon
    ? aoiPolygon.map(([lon, lat]) => [lat, lon] as LatLngTuple)
    : null;

  return (
    <div
      ref={rootRef}
      className="relative h-full w-full"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => void onDrop(event)}
    >
      <MapContainer
        center={[aoi?.lat ?? -19.5, aoi?.lon ?? 29.85]}
        zoom={12}
        className="h-full w-full"
        attributionControl
        preferCanvas
      >
        {ground.relief ? (
          // One PNG across the DEM's own box: no tile service, no network, and
          // the attribution line says whose ground it is. It is drawn in the
          // tile pane, under the raster layers (which carry zIndex 100 and up)
          // — it stands where the basemap stood, not on top of the survey.
          <ImageOverlay
            key={ground.relief.url}
            url={ground.relief.url}
            bounds={ground.relief.bounds}
            attribution={LOCAL_RELIEF_ATTRIBUTION}
            pane="tilePane"
            zIndex={1}
          />
        ) : null}
        {ground.basemap ? (
          <>
            <TileLayer
              key={ground.basemap.id}
              url={ground.basemap.url}
              attribution={ground.basemap.attribution}
              maxNativeZoom={ground.basemap.maxNativeZoom}
              maxZoom={19}
              crossOrigin
            />
            {ground.basemap.labelsUrl ? (
              <TileLayer
                key={`${ground.basemap.id}-labels`}
                url={ground.basemap.labelsUrl}
                maxNativeZoom={ground.basemap.maxNativeZoom}
                maxZoom={19}
                crossOrigin
              />
            ) : null}
          </>
        ) : null}

        {compareLayer ? <ComparePane position={dividerPos} /> : null}

        {baseVisible.map((layer, index) => {
          const style = styles[layer.id];
          return (
            <TileLayer
              key={`${layer.id}-${style.rgb ? "rgb" : (style.band ?? "b1")}-${style.vmin ?? ""}-${style.vmax ?? ""}`}
              url={tileUrlFor(api!, layer, style)}
              opacity={style.opacity}
              zIndex={100 + index}
              maxNativeZoom={MAX_NATIVE_ZOOM}
              maxZoom={19}
              crossOrigin
            />
          );
        })}

        {/* The compare layer renders nowhere in the full stack: it lives in
            its own pane, clipped to the left of the divider (ComparePane). */}
        {compareLayer ? (
          <TileLayer
            key={`compare-${compareLayer.id}-${styles[compareLayer.id].rgb ? "rgb" : (styles[compareLayer.id].band ?? "b1")}-${styles[compareLayer.id].vmin ?? ""}-${styles[compareLayer.id].vmax ?? ""}`}
            url={tileUrlFor(api!, compareLayer, styles[compareLayer.id])}
            opacity={styles[compareLayer.id].opacity}
            pane="workbench-compare"
            zIndex={1}
            maxNativeZoom={MAX_NATIVE_ZOOM}
            maxZoom={19}
            crossOrigin
          />
        ) : null}

        {bounds && !polygonPositions ? (
          <Rectangle
            bounds={[
              [bounds[1], bounds[0]],
              [bounds[3], bounds[2]],
            ]}
            pathOptions={{
              color: "#d14141",
              weight: 1.5,
              dashArray: "6 4",
              fill: false,
            }}
          />
        ) : null}
        {polygonPositions && polygonPositions.length >= 3 ? (
          <Polygon
            positions={polygonPositions}
            pathOptions={{
              color: "#d14141",
              weight: 1.5,
              dashArray: "6 4",
              fillOpacity: 0.05,
            }}
          />
        ) : null}

        {vectors.map((vector) => (
          <GeoJSON
            key={vector.id}
            data={vector.data as never}
            pointToLayer={(_feature, latlng) =>
              L.circleMarker(latlng, {
                radius: 5,
                color: "#2563eb",
                fillColor: "#fff",
                fillOpacity: 0.9,
              })
            }
            onEachFeature={(feature, layer) => {
              const props = (feature?.properties ?? {}) as Record<
                string,
                unknown
              >;
              // Property values are data, not markup: escape before popup HTML.
              const rows = Object.entries(props)
                .slice(0, 8)
                .map(([k, v]) => `<div><b>${escapeHtml(k)}</b>: ${escapeHtml(String(v))}</div>`)
                .join("");
              if (rows)
                layer.bindPopup(
                  `<div class="font-mono text-[11px]">${rows}</div>`,
                );
            }}
          />
        ))}

        {sites.map((site, index) => (
          <CircleMarker
            key={`${site.label}-${index}`}
            center={[site.lat, site.lon]}
            radius={5}
            pathOptions={{
              color: "#d14141",
              fillColor: "#ffffff",
              fillOpacity: 0.9,
            }}
          >
            <Popup>
              <div className="min-w-56 space-y-0.5 font-mono text-[11px]">
                <p className="font-semibold">{site.label}</p>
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
        <CanvasReadout onCursor={onCursor} onZoom={onZoom} />
        {/* Remounting on a mode flip is what clears the previous clicks; the
            components keep no reset effect of their own. */}
        <Identify
          key={
            identifyMode && !drawMode && !measureMode
              ? "identify-on"
              : "identify-off"
          }
          enabled={identifyMode && !drawMode && !measureMode}
        />
        <DrawPolygon
          key={drawMode ? "draw-on" : "draw-off"}
          enabled={drawMode}
          onDone={() => onDrawDone?.()}
        />
        {measureMode ? (
          <Measure key={measureMode} mode={measureMode} onMeasure={onMeasure} />
        ) : null}
      </MapContainer>
      {compareLayer ? (
        <>
          <div
            title="Drag to swipe between the base and compare layers"
            className="absolute inset-y-0 z-[500] w-6 -translate-x-1/2 cursor-ew-resize touch-none select-none"
            style={{ left: `${dividerPos}%` }}
            onPointerDown={onDividerPointerDown}
            onPointerMove={onDividerPointerMove}
            onPointerUp={onDividerPointerEnd}
            onPointerCancel={onDividerPointerEnd}
          >
            <div className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-foreground/60" />
            <div className="absolute left-1/2 top-1/2 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-background/95 shadow-lg">
              <ChevronsLeftRight className="h-4 w-4" />
            </div>
          </div>
          <button
            type="button"
            onClick={exitCompare}
            className="absolute right-2 top-10 z-[500] flex items-center gap-1 rounded border border-border bg-background/90 px-2 py-1 text-[11px] shadow hover:bg-accent"
          >
            <X className="h-3.5 w-3.5" /> Exit compare
          </button>
        </>
      ) : null}
      {drawMode ? (
        <div className="pointer-events-none absolute left-1/2 top-2 z-[500] -translate-x-1/2 rounded bg-background/90 px-2.5 py-1 text-[11px] shadow">
          Click to add polygon corners — double-click to finish
        </div>
      ) : null}
      {measureMode ? (
        <div className="pointer-events-none absolute left-1/2 top-2 z-[500] -translate-x-1/2 rounded bg-background/90 px-2.5 py-1 text-[11px] shadow">
          {measureMode === "area"
            ? "Click an outline of the area — double-click to close it"
            : "Click points along the line — the distance adds up as you go"}
        </div>
      ) : null}
      <div className="absolute bottom-7 right-2 z-[500] flex flex-col items-end gap-1">
        {/* The field option says what it is doing, because a relief that could
            not be drawn must not look like a relief that was. */}
        {reliefChosen ? (
          <p
            role="status"
            className="max-w-64 rounded border border-border bg-background/92 px-2 py-1 text-[10px] leading-snug text-muted-foreground shadow-sm backdrop-blur-md"
          >
            {ground.relief
              ? "Local relief — this workspace's DEM, drawn from disk. No tiles, no network."
              : "Local relief needs a DEM — fetch elevation first. Showing the light canvas."}
          </p>
        ) : null}
        <div className="flex items-center gap-1">
          {/* A sibling of the tile styles, in their own styling: one more ground
              the map can stand on, and the only one that needs no network. */}
          <div className="flex items-center gap-0.5 rounded-xl border border-border/80 bg-background/92 p-0.5 shadow-sm backdrop-blur-md">
            <button
              type="button"
              aria-pressed={reliefChosen}
              onClick={() => changeBasemap(reliefChosen ? "light" : LOCAL_RELIEF_ID)}
              title="Draw this workspace's own DEM as shaded relief — no tiles, no network. Press again for the light canvas."
              className={
                reliefChosen
                  ? "flex h-8 items-center gap-1.5 rounded-lg bg-primary/12 px-2 text-[11px] font-semibold text-primary transition-colors"
                  : "flex h-8 items-center gap-1.5 rounded-lg px-2 text-[11px] font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              }
            >
              <Mountain className="h-3.5 w-3.5" aria-hidden="true" />
              {LOCAL_RELIEF_LABEL}
            </button>
          </div>
          <BasemapSwitcher value={ground.basemap?.id ?? ""} onChange={changeBasemap} />
        </div>
      </div>
      <button
        type="button"
        onClick={exportPng}
        title="Export the map (basemap + visible rasters) as PNG"
        className="absolute right-2 top-2 z-[500] flex items-center gap-1 rounded border border-border bg-background/90 px-2 py-1 text-[11px] shadow hover:bg-accent"
      >
        <Download className="h-3.5 w-3.5" /> PNG
      </button>
      {layers.length === 0 && !starterDismissed ? (
        <div className="absolute bottom-3 left-1/2 z-[500] w-[min(92vw,26rem)] -translate-x-1/2 rounded-lg border border-border bg-background/95 p-3 shadow-xl">
          <button
            type="button"
            aria-label="Dismiss starter"
            onClick={dismissStarter}
            className="absolute right-1.5 top-1.5 rounded p-1 text-muted-foreground hover:bg-accent"
          >
            <X className="h-3.5 w-3.5" />
          </button>
          <p className="text-sm font-semibold">Start anywhere</p>
          <p className="pt-0.5 text-[11px] leading-snug text-muted-foreground">
            A blank canvas — no preset survey. Three ways in:
          </p>
          <div className="space-y-1.5 pt-2">
            <button
              type="button"
              onClick={() => onOpenRunPanel?.()}
              className="w-full rounded border border-border px-2 py-1.5 text-left text-[12px] hover:bg-accent"
            >
              <span className="font-medium">1 · Set a place</span>
              <span className="block text-[10px] text-muted-foreground">
                Coordinates, drawn polygon, or an uploaded AOI.
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (!aoiDefined) return;
                void startJob(
                  (client) =>
                    client.fetch(fetchSelection.layers, mapFetchOptions),
                  "Fetch missing layers",
                  {
                    needsAoi: true,
                  },
                );
              }}
              disabled={!aoiDefined}
              title={aoiDefined ? undefined : NO_AOI_MESSAGE}
              className="w-full rounded border border-border px-2 py-1.5 text-left text-[12px] hover:bg-accent"
            >
              <span className="font-medium">2 · Fetch its layers</span>
              <span className="block text-[10px] text-muted-foreground">
                {aoiDefined
                  ? "Satellite rasters for that place — or drop your own GeoTIFF onto the map."
                  : "Set a place first — nothing is fetched until there is an AOI."}
              </span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
