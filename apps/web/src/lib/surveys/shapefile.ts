/**
 * Shapefile AOI upload: read the bounding box of a zipped (or bare) shapefile
 * and turn it into the survey's centre + extent.
 *
 * The engine's AOI is a lat/lon square, so a shapefile area becomes its bounding
 * box — the honest conversion, stated to the user in the form. Only the `.shp`
 * header is parsed (file magic 9994, then the little-endian Xmin/Ymin/Xmax/Ymax
 * doubles at byte 36), so no full geometry parser is needed. The zip reader is
 * ~60 lines and uses the platform's native DecompressionStream for deflate
 * entries, so no new dependency was added.
 */

export interface ShapefileBounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

export interface ShapefileAoi extends ShapefileBounds {
  /** Original file name, shown back to the user. */
  name: string;
  latitude: number;
  longitude: number;
  halfDeg: number;
}

/** Same limits as the satellite-survey edge function (0 < halfDeg <= 0.5). */
export const MIN_HALF_DEG = 0.005;
export const MAX_HALF_DEG = 0.5;

const SHP_MAGIC = 9994;

/** The bounding box recorded in a .shp file header, or null when unreadable. */
export function shapefileBounds(shp: Uint8Array): ShapefileBounds | null {
  if (shp.byteLength < 100) return null;
  const view = new DataView(shp.buffer, shp.byteOffset, shp.byteLength);
  // File magic is big-endian; the bounding box doubles are little-endian.
  if (view.getInt32(0) !== SHP_MAGIC) return null;
  const west = view.getFloat64(36, true);
  const south = view.getFloat64(44, true);
  const east = view.getFloat64(52, true);
  const north = view.getFloat64(60, true);
  if (![west, south, east, north].every(Number.isFinite)) return null;
  if (west > east || south > north) return null;
  if (west < -180 || east > 180 || south < -90 || north > 90) return null;
  return { west, south, east, north };
}

/** Centre + clamped half-extent of a bounding box — what a survey runs on. */
export function aoiFromBounds(bounds: ShapefileBounds): {
  latitude: number;
  longitude: number;
  halfDeg: number;
} {
  const latitude = (bounds.south + bounds.north) / 2;
  const longitude = (bounds.west + bounds.east) / 2;
  const half = Math.max(bounds.north - bounds.south, bounds.east - bounds.west) / 2;
  const halfDeg = Math.min(MAX_HALF_DEG, Math.max(MIN_HALF_DEG, half));
  return { latitude, longitude, halfDeg };
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  // Response(...).body is a web ReadableStream in both browsers and Node >= 18,
  // unlike Blob.stream(), which jsdom does not implement.
  const stream = new Response(data.slice().buffer as ArrayBuffer).body!.pipeThrough(new DecompressionStream("deflate-raw"));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

/**
 * Reads one entry out of a zip archive by name suffix (".shp"). Handles stored
 * (method 0) and deflated (method 8) entries; anything else returns null.
 */
export async function readZipEntry(zip: Uint8Array, suffix: string): Promise<Uint8Array | null> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const len = zip.byteLength;

  // End of central directory: scan back from the end for its signature.
  let eocd = -1;
  for (let i = len - 22; i >= Math.max(0, len - 22 - 65536); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const entryCount = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);

  for (let n = 0; n < entryCount; n++) {
    if (view.getUint32(offset, true) !== 0x02014b50) return null;
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = new TextDecoder().decode(zip.subarray(offset + 46, offset + 46 + nameLen));
    if (name.toLowerCase().endsWith(suffix.toLowerCase())) {
      // Local file header: data starts after its own name + extra fields.
      if (view.getUint32(localOffset, true) !== 0x04034b50) return null;
      const localNameLen = view.getUint16(localOffset + 26, true);
      const localExtraLen = view.getUint16(localOffset + 28, true);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      const data = zip.subarray(dataStart, dataStart + compressedSize);
      if (method === 0) return data;
      if (method === 8) return await inflateRaw(data);
      return null;
    }
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

function looksLikeZip(data: Uint8Array): boolean {
  return data[0] === 0x50 && data[1] === 0x4b; // "PK"
}

/**
 * Reads a shapefile (.zip containing a .shp, or a bare .shp) into the AOI it
 * defines. Throws a readable error when the file is not a usable shapefile.
 */
export async function aoiFromShapefile(
  file: Blob,
  name: string,
): Promise<ShapefileAoi> {
  const buffer = new Uint8Array(await file.arrayBuffer());
  let shp: Uint8Array | null;
  if (looksLikeZip(buffer)) {
    shp = await readZipEntry(buffer, ".shp");
    if (!shp) {
      throw new Error(
        "The zip contains no .shp file — a shapefile upload needs the .shp (with .shx/.dbf alongside).",
      );
    }
  } else {
    shp = buffer;
  }
  const bounds = shapefileBounds(shp);
  if (!bounds) {
    throw new Error("Could not read shapefile bounds — is this a valid .shp or .zip of one?");
  }
  return { ...bounds, ...aoiFromBounds(bounds), name };
}
