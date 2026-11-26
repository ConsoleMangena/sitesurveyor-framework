/**
 * Test helpers for building synthetic shapefile zips — shared by the shapefile
 * lib tests and the form tests. Not imported by app code.
 */

/** A minimal valid .shp: magic 9994 (big-endian) + bbox doubles (little-endian). */
export function syntheticShp(bounds: {
  west: number;
  south: number;
  east: number;
  north: number;
}): Uint8Array {
  const buf = new ArrayBuffer(100);
  const view = new DataView(buf);
  view.setInt32(0, 9994); // file magic, big-endian
  view.setFloat64(36, bounds.west, true);
  view.setFloat64(44, bounds.south, true);
  view.setFloat64(52, bounds.east, true);
  view.setFloat64(60, bounds.north, true);
  return new Uint8Array(buf);
}

/** Builds a real zip archive around one entry, stored (0) or deflated (8). */
export async function buildZip(
  name: string,
  payload: Uint8Array,
  method: 0 | 8,
): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const nameBytes = encoder.encode(name);
  let data = payload;
  if (method === 8) {
    const stream = new Response(payload.slice().buffer as ArrayBuffer).body!.pipeThrough(new CompressionStream("deflate-raw"));
    data = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const crc = 0;
  const local = new Uint8Array(30 + nameBytes.length + data.length);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(4, 20, true);
  lv.setUint16(8, method, true);
  lv.setUint32(14, crc, true);
  lv.setUint32(18, data.length, true);
  lv.setUint32(22, payload.length, true);
  lv.setUint16(26, nameBytes.length, true);
  local.set(nameBytes, 30);
  local.set(data, 30 + nameBytes.length);

  const central = new Uint8Array(46 + nameBytes.length);
  const cv = new DataView(central.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(8, 20, true);
  cv.setUint16(10, method, true);
  cv.setUint32(16, crc, true);
  cv.setUint32(20, data.length, true);
  cv.setUint32(24, payload.length, true);
  cv.setUint16(28, nameBytes.length, true);
  cv.setUint32(42, 0, true);
  central.set(nameBytes, 46);

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 1, true);
  ev.setUint32(12, central.length, true);
  ev.setUint32(16, local.length, true);

  const out = new Uint8Array(local.length + central.length + eocd.length);
  out.set(local, 0);
  out.set(central, local.length);
  out.set(eocd, local.length + central.length);
  return out;
}
