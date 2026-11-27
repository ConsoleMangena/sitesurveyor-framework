/**
 * Offline basemap tile cache for the desktop shell.
 *
 * Field work happens where connectivity doesn't. In the desktop app, every
 * Leaflet tile request is served cache-first from the app cache directory and
 * written back on miss, so a visited area keeps its basemap offline. In the
 * browser this module is inert and tiles load straight from the network.
 */

import L from "leaflet";

import { isTauri, loadFs, loadPath } from "./tauri.ts";

const TILE_DIR = "tiles";
let installed = false;

async function tilePath(url: string): Promise<string> {
  const { appCacheDir } = await loadPath();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  const dir = await appCacheDir();
  return `${dir}${TILE_DIR}/${hex}.tile`;
}

/** Cache-first fetch of a tile; resolves to an object URL usable as img src. */
export async function cachedTileUrl(url: string): Promise<string> {
  const fs = await loadFs();
  const path = await tilePath(url);
  try {
    const cached = await fs.readFile(path);
    return URL.createObjectURL(new Blob([cached], { type: "image/png" }));
  } catch {
    // miss — fetch below
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`tile ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  try {
    const { BaseDirectory } = await loadPath();
    await fs.mkdir(TILE_DIR, { baseDir: BaseDirectory.AppCache, recursive: true });
    await fs.writeFile(path, bytes);
  } catch {
    // cache write is best-effort
  }
  return URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
}

/**
 * Patch Leaflet's tile creation once so every tile layer (market globe,
 * transport map, EO workbench) is served through the cache in the desktop app.
 */
export function installTileCache(): void {
  if (!isTauri() || installed) return;
  installed = true;
  const proto = L.TileLayer.prototype as L.TileLayer & {
    createTile?: (coords: L.Coords, done: L.DoneCallback) => HTMLElement;
  };
  const original = proto.createTile?.bind(proto);
  proto.createTile = function (this: L.TileLayer, coords: L.Coords, done: L.DoneCallback) {
    const tile = L.DomUtil.create("img", "leaflet-tile") as HTMLImageElement;
    tile.alt = "";
    tile.setAttribute("role", "presentation");
    const url = this.getTileUrl(coords);
    cachedTileUrl(url)
      .then((objectUrl) => {
        tile.src = objectUrl;
        done(undefined, tile);
      })
      .catch(() => {
        // Offline and not cached: fall back to the direct URL (which will
        // error visibly) or the original behaviour.
        if (original) {
          original(coords, done);
        } else {
          tile.src = url;
          done(undefined, tile);
        }
      });
    return tile;
  };
}
