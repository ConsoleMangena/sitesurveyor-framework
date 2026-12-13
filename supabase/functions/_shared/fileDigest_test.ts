import { assertEquals } from "jsr:@std/assert@1";
import {
  digestDbf,
  digestFile,
  digestKindFor,
  digestShapefile,
  extractPdfText,
  geoJsonBounds,
  parseDelimited,
} from "./fileDigest.ts";

const encoder = new TextEncoder();

Deno.test("the file kind is read from the extension, then the mime type", () => {
  assertEquals(digestKindFor("sites.csv", null), "csv");
  assertEquals(digestKindFor("bounds.geojson", null), "geojson");
  assertEquals(digestKindFor("export", "application/pdf"), "pdf");
  assertEquals(digestKindFor("plot.shp", null), "shapefile");
  assertEquals(digestKindFor("attributes.dbf", null), "dbf");
  assertEquals(digestKindFor("notes.md", null), "text");
  assertEquals(digestKindFor("archive.zip", "application/zip"), "binary");
});

Deno.test("a CSV keeps its quotes and reports columns and rows", async () => {
  const csv = 'name,notes\n"Delta, Corp","He said ""hi"""\nEcho,fine\n';
  const rows = parseDelimited(csv);
  assertEquals(rows[1], ["Delta, Corp", 'He said "hi"']);

  const digest = await digestFile({ name: "clients.csv", mime: "text/csv", bytes: encoder.encode(csv) });
  assertEquals(digest.kind, "csv");
  assertEquals(digest.summary, "2 columns, 2 rows");
  assertEquals((digest.details.columns as string[])[0], "name");
  assertEquals(digest.text?.includes("Delta, Corp"), true);
});

Deno.test("a GeoJSON reports features, property names and bounds", async () => {
  const geojson = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { name: "Borehole 1", depth_m: 42 },
        geometry: { type: "Point", coordinates: [31.05, -17.82] },
      },
      {
        type: "Feature",
        properties: { name: "Borehole 2" },
        geometry: { type: "Point", coordinates: [31.09, -17.79] },
      },
    ],
  };
  const digest = await digestFile({
    name: "sites.geojson",
    mime: "application/geo+json",
    bytes: encoder.encode(JSON.stringify(geojson)),
  });
  assertEquals(digest.kind, "geojson");
  assertEquals(digest.details.feature_count, 2);
  assertEquals(digest.details.property_keys, ["name", "depth_m"]);
  assertEquals(digest.details.bounds, { west: 31.05, south: -17.82, east: 31.09, north: -17.79 });
  assertEquals(digest.summary.includes("2 features"), true);
  assertEquals(geoJsonBounds([[1, 2], [3, 4]]), { west: 1, south: 2, east: 3, north: 4 });
  assertEquals(geoJsonBounds("nope"), null);
});

Deno.test("a shapefile header gives the shape type and extent", () => {
  const bytes = new Uint8Array(100);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, 9994, false);
  view.setInt32(24, 50, false);
  view.setInt32(32, 5, true); // Polygon
  view.setFloat64(36, 31.1, true);
  view.setFloat64(44, -17.9, true);
  view.setFloat64(52, 31.4, true);
  view.setFloat64(60, -17.6, true);

  const digest = digestShapefile(bytes);
  assertEquals(digest.details.shape_type, "Polygon");
  assertEquals(digest.details.valid_header, true);
  assertEquals(digest.details.declared_bytes, 100);
  assertEquals(digest.details.bounds, { west: 31.1, south: -17.9, east: 31.4, north: -17.6 });
});

Deno.test("a .dbf gives its fields and first records", () => {
  // One field "NAME" (10 chars) and one record, laid out as a real .dbf is.
  const headerLength = 32 + 32 + 1;
  const recordLength = 1 + 10;
  const bytes = new Uint8Array(headerLength + recordLength);
  const view = new DataView(bytes.buffer);
  bytes[0] = 0x03;
  view.setUint32(4, 1, true); // one record
  view.setUint16(8, headerLength, true);
  view.setUint16(10, recordLength, true);
  const fieldAt = 32;
  "NAME".split("").forEach((char, index) => {
    bytes[fieldAt + index] = char.charCodeAt(0);
  });
  bytes[fieldAt + 11] = "C".charCodeAt(0);
  bytes[fieldAt + 16] = 10;
  bytes[headerLength - 1] = 0x0d;
  bytes[headerLength] = 0x20; // not deleted
  "Harare".split("").forEach((char, index) => {
    bytes[headerLength + 1 + index] = char.charCodeAt(0);
  });

  const digest = digestDbf(bytes);
  assertEquals(digest.summary, "1 fields, 1 records");
  assertEquals((digest.details.fields as { name: string }[])[0]?.name, "NAME");
  assertEquals((digest.details.sample_records as Record<string, string>[])[0], { NAME: "Harare" });
});

Deno.test("PDF text is extracted, including a compressed content stream", async () => {
  const plain = "%PDF-1.4\n4 0 obj\n<< >>\nstream\nBT (Hello surveyor) Tj ET\nendstream\nendobj\n";
  assertEquals((await extractPdfText(encoder.encode(plain))).includes("Hello surveyor"), true);

  const compressed = encoder.encode("BT (Compressed page) Tj ET");
  const zlib = new Uint8Array(
    await new Response(
      new Blob([compressed.slice().buffer as ArrayBuffer])
        .stream()
        .pipeThrough(new CompressionStream("deflate")),
    ).arrayBuffer(),
  );
  const head = encoder.encode("%PDF-1.5\n5 0 obj\n<< /Filter /FlateDecode >>\nstream\n");
  const tail = encoder.encode("\nendstream\nendobj\n");
  const pdf = new Uint8Array(head.length + zlib.length + tail.length);
  pdf.set(head, 0);
  pdf.set(zlib, head.length);
  pdf.set(tail, head.length + zlib.length);

  const text = await extractPdfText(pdf);
  assertEquals(text.includes("Compressed page"), true);
});
