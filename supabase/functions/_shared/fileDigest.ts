/**
 * What a workspace file actually says.
 *
 * The assistant could not read the customer's own files, so "summarise this
 * report" or "what is the CRS of this shapefile" were unanswerable. Handing a
 * model raw bytes is not an option (tokens, and a 4 MB shapefile will never
 * fit), so this module turns a file into a small, honest digest: headers and the
 * first rows of a CSV, a GeoJSON's bounds and property names, a shapefile's
 * shape type and extent, a .dbf's fields and first records, the opening text of
 * a PDF.
 *
 * Everything here is pure and size-capped by the caller, so it can be tested
 * with byte fixtures instead of a model or a bucket.
 */

export type DigestKind =
  | "csv"
  | "json"
  | "geojson"
  | "shapefile"
  | "dbf"
  | "pdf"
  | "text"
  | "binary";

export interface FileDigest {
  kind: DigestKind;
  /** One line a model can repeat to the reader. */
  summary: string;
  /** Structured facts the model can reason over. */
  details: Record<string, unknown>;
  /** Extract, already capped. */
  text?: string;
}

const TEXT_CAP = 6_000;
const CSV_MAX_ROWS = 20;
const DBF_MAX_RECORDS = 10;

export function digestKindFor(name: string, mime: string | null): DigestKind {
  const lower = name.toLowerCase();
  const type = (mime ?? "").toLowerCase();
  if (lower.endsWith(".csv") || lower.endsWith(".tsv") || type.includes("csv")) return "csv";
  if (lower.endsWith(".geojson")) return "geojson";
  if (lower.endsWith(".json") || type.includes("json")) return "json";
  if (lower.endsWith(".shp")) return "shapefile";
  if (lower.endsWith(".dbf")) return "dbf";
  if (lower.endsWith(".pdf") || type.includes("pdf")) return "pdf";
  if (
    type.startsWith("text/") ||
    [".txt", ".md", ".xml", ".kml", ".log", ".yaml", ".yml"].some((ext) => lower.endsWith(ext))
  ) {
    return "text";
  }
  return "binary";
}

/** Split one CSV/TSV document into rows, honouring quotes and doubled quotes. */
export function parseDelimited(text: string, delimiter = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.replace(/\r$/, ""));
    rows.push(row);
  }
  return rows.filter((entry) => entry.some((cell) => cell.trim() !== ""));
}

function digestCsv(text: string, delimiter: string): FileDigest {
  const rows = parseDelimited(text, delimiter);
  const header = rows[0] ?? [];
  const body = rows.slice(1);
  return {
    kind: "csv",
    summary: `${header.length} columns, ${body.length}${text.endsWith("\n") ? "" : "+"} rows`,
    details: {
      columns: header,
      row_count: body.length,
      sample_rows: body.slice(0, CSV_MAX_ROWS),
    },
    text: body
      .slice(0, CSV_MAX_ROWS)
      .map((row) => row.join(" | "))
      .join("\n")
      .slice(0, TEXT_CAP),
  };
}

export interface Bounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** Geographic bounds of a GeoJSON geometry, or null when it has no coordinates. */
export function geoJsonBounds(value: unknown): Bounds | null {
  const bounds: Bounds = { west: Infinity, south: Infinity, east: -Infinity, north: -Infinity };
  let seen = false;

  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      if (node.length >= 2 && typeof node[0] === "number" && typeof node[1] === "number") {
        const [lng, lat] = node as [number, number];
        if (Number.isFinite(lng) && Number.isFinite(lat)) {
          seen = true;
          bounds.west = Math.min(bounds.west, lng);
          bounds.east = Math.max(bounds.east, lng);
          bounds.south = Math.min(bounds.south, lat);
          bounds.north = Math.max(bounds.north, lat);
        }
        return;
      }
      for (const child of node) walk(child);
      return;
    }
    if (node && typeof node === "object") {
      for (const value of Object.values(node as Record<string, unknown>)) walk(value);
    }
  };

  walk(value);
  return seen ? bounds : null;
}

function digestJson(text: string): FileDigest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: "json", summary: "Not valid JSON", details: { parse_error: true }, text: text.slice(0, 1_000) };
  }

  const isGeo =
    Boolean(parsed) &&
    typeof parsed === "object" &&
    ["FeatureCollection", "Feature", "GeometryCollection", "Point", "LineString", "Polygon", "MultiPolygon"].includes(
      String((parsed as { type?: unknown }).type ?? ""),
    );

  if (isGeo) {
    const object = parsed as {
      type?: string;
      features?: unknown[];
      geometry?: unknown;
      coordinates?: unknown;
    };
    const features = Array.isArray(object.features) ? object.features : [];
    const bounds = geoJsonBounds(object.coordinates ?? object.features ?? object.geometry);
    const propertyKeys = new Set<string>();
    for (const feature of features.slice(0, 50)) {
      const properties = (feature as { properties?: Record<string, unknown> })?.properties;
      for (const key of Object.keys(properties ?? {})) propertyKeys.add(key);
    }
    return {
      kind: "geojson",
      summary: `${object.type ?? "GeoJSON"}${features.length ? `, ${features.length} features` : ""}${
        bounds ? `, bounds ${bounds.west.toFixed(3)},${bounds.south.toFixed(3)} → ${bounds.east.toFixed(3)},${bounds.north.toFixed(3)}` : ""
      }`,
      details: {
        type: object.type ?? null,
        feature_count: features.length,
        property_keys: [...propertyKeys],
        bounds,
        crs:
          (parsed as { crs?: { properties?: { name?: string } } }).crs?.properties?.name ?? "WGS84 (assumed)",
      },
    };
  }

  if (Array.isArray(parsed)) {
    const first = parsed[0];
    return {
      kind: "json",
      summary: `JSON array with ${parsed.length} items`,
      details: {
        item_count: parsed.length,
        item_keys: first && typeof first === "object" ? Object.keys(first) : [],
        sample: parsed.slice(0, 3),
      },
    };
  }

  const keys = parsed && typeof parsed === "object" ? Object.keys(parsed as object) : [];
  return {
    kind: "json",
    summary: `JSON object with ${keys.length} keys`,
    details: { keys },
    text: JSON.stringify(parsed).slice(0, TEXT_CAP),
  };
}

const SHAPE_TYPES: Record<number, string> = {
  0: "Null",
  1: "Point",
  3: "PolyLine",
  5: "Polygon",
  8: "MultiPoint",
  11: "PointZ",
  13: "PolyLineZ",
  15: "PolygonZ",
  18: "MultiPointZ",
  21: "PointM",
  23: "PolyLineM",
  25: "PolygonM",
  28: "MultiPointM",
  31: "MultiPatch",
};

/** The 100-byte shapefile header: shape type, extent and declared length. */
export function digestShapefile(bytes: Uint8Array): FileDigest {
  if (bytes.length < 100) {
    return { kind: "shapefile", summary: "Truncated shapefile header", details: { bytes: bytes.length } };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fileCode = view.getInt32(0, false);
  const declaredWords = view.getInt32(24, false);
  const shapeType = view.getInt32(32, true);
  const bounds = {
    west: Number(view.getFloat64(36, true).toFixed(6)),
    south: Number(view.getFloat64(44, true).toFixed(6)),
    east: Number(view.getFloat64(52, true).toFixed(6)),
    north: Number(view.getFloat64(60, true).toFixed(6)),
  };
  const name = SHAPE_TYPES[shapeType] ?? `type ${shapeType}`;
  return {
    kind: "shapefile",
    summary: `${name} extent ${bounds.west},${bounds.south} → ${bounds.east},${bounds.north}`,
    details: {
      shape_type: name,
      bounds,
      declared_bytes: fileCode === 9994 ? declaredWords * 2 : null,
      valid_header: fileCode === 9994,
    },
  };
}

/** A .dbf: field definitions plus the first records, which is the attribute table. */
export function digestDbf(bytes: Uint8Array): FileDigest {
  if (bytes.length < 32) {
    return { kind: "dbf", summary: "Truncated .dbf header", details: { bytes: bytes.length } };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const recordCount = view.getUint32(4, true);
  const headerLength = view.getUint16(8, true);
  const recordLength = view.getUint16(10, true);

  const fields: { name: string; type: string; length: number }[] = [];
  let offset = 32;
  while (offset + 32 <= headerLength && bytes[offset] !== 0x0d) {
    let name = "";
    for (let index = 0; index < 11; index += 1) {
      const code = bytes[offset + index]!;
      if (code === 0) break;
      name += String.fromCharCode(code);
    }
    fields.push({
      name: name.trim(),
      type: String.fromCharCode(bytes[offset + 11]!),
      length: bytes[offset + 16]!,
    });
    offset += 32;
  }

  const decoder = new TextDecoder("utf-8", { fatal: false });
  const records: Record<string, string>[] = [];
  for (let record = 0; record < Math.min(recordCount, DBF_MAX_RECORDS); record += 1) {
    const start = headerLength + record * recordLength;
    if (start + recordLength > bytes.length) break;
    const row: Record<string, string> = {};
    let cursor = start + 1;
    for (const field of fields) {
      row[field.name] = decoder
        .decode(bytes.subarray(cursor, cursor + field.length))
        .replace(/ +$/, "")
        .trim();
      cursor += field.length;
    }
    records.push(row);
  }

  return {
    kind: "dbf",
    summary: `${fields.length} fields, ${recordCount} records`,
    details: { fields, record_count: recordCount, sample_records: records },
  };
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const buffer = bytes.slice().buffer as ArrayBuffer;
    const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}


/** Index of the next ASCII marker in a byte array, or -1. */
function indexOfBytes(bytes: Uint8Array, marker: string, from = 0): number {
  const needle = Array.from(marker, (char) => char.charCodeAt(0));
  outer: for (let index = from; index <= bytes.length - needle.length; index += 1) {
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (bytes[index + offset] !== needle[offset]) continue outer;
    }
    return index;
  }
  return -1;
}

/** The literal strings a PDF content stream would draw. */
function pdfTextFrom(content: string): string {
  const parts: string[] = [];
  for (const match of content.matchAll(/\(((?:\\.|[^\\()])*)\)/g)) {
    const raw = match[1] ?? "";
    parts.push(
      raw
        .replace(/\\([nrtbf])/g, " ")
        .replace(/\\([()\\])/g, "$1")
        .replace(/\\([0-7]{1,3})/g, (_all, octal: string) => String.fromCharCode(parseInt(octal, 8))),
    );
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * Best-effort PDF text. Each content stream is inflated when it is Flate
 * encoded (the common case) and the literal strings are kept — that is what a
 * reader would see. Scanned PDFs have no text layer, which the caller reports
 * rather than guessing.
 *
 * The scan runs over bytes, not a decoded string: latin1 does not round-trip
 * the high bytes of a compressed stream, and inflating the damaged bytes fails.
 */
export async function extractPdfText(bytes: Uint8Array, limit = 3_000): Promise<string> {
  const latin = new TextDecoder("latin1");
  const chunks: string[] = [];
  let collected = 0;
  let cursor = 0;

  while (collected < limit) {
    const marker = indexOfBytes(bytes, "stream", cursor);
    if (marker < 0) break;
    let bodyStart = marker + "stream".length;
    while (bodyStart < bytes.length && (bytes[bodyStart] === 0x0d || bytes[bodyStart] === 0x0a)) {
      bodyStart += 1;
    }
    const end = indexOfBytes(bytes, "endstream", bodyStart);
    if (end < 0) break;
    cursor = end + "endstream".length;

    let bodyEnd = end;
    while (bodyEnd > bodyStart && (bytes[bodyEnd - 1] === 0x0d || bytes[bodyEnd - 1] === 0x0a)) {
      bodyEnd -= 1;
    }
    const body = bytes.subarray(bodyStart, bodyEnd);
    let content = latin.decode(body);
    if (body.length > 1 && body[0] === 0x78) {
      const inflated = await inflate(body);
      if (inflated) content = latin.decode(inflated);
      else continue;
    }
    const text = pdfTextFrom(content);
    if (!text) continue;
    chunks.push(text);
    collected += text.length;
  }

  return chunks.join("\n").slice(0, limit);
}

/** Turn a file's bytes into the digest the `read_workspace_file` tool returns. */
export async function digestFile(input: {
  name: string;
  mime: string | null;
  bytes: Uint8Array;
}): Promise<FileDigest> {
  const kind = digestKindFor(input.name, input.mime);
  const bytes = input.bytes;

  if (kind === "csv") {
    const text = new TextDecoder().decode(bytes);
    return digestCsv(text, input.name.toLowerCase().endsWith(".tsv") ? "\t" : ",");
  }
  if (kind === "json" || kind === "geojson") {
    return digestJson(new TextDecoder().decode(bytes));
  }
  if (kind === "shapefile") return digestShapefile(bytes);
  if (kind === "dbf") return digestDbf(bytes);
  if (kind === "pdf") {
    const text = await extractPdfText(bytes);
    return {
      kind: "pdf",
      summary: text ? `PDF, ${text.length} characters of text extracted` : "PDF with no extractable text (scanned?)",
      details: { has_text_layer: Boolean(text) },
      text,
    };
  }
  if (kind === "text") {
    const text = new TextDecoder().decode(bytes).slice(0, TEXT_CAP);
    return {
      kind: "text",
      summary: `${text.split("\n").length} lines`,
      details: { characters: bytes.length },
      text,
    };
  }

  return {
    kind: "binary",
    summary: "Binary file — only metadata is available",
    details: { bytes: bytes.length },
  };
}
