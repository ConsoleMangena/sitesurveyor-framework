// Test helpers: mock fetch plus stateful in-memory fakes of the S3 and
// Supabase Storage APIs. No test in this directory performs real network
// calls; every client is constructed with these injected fetch functions.

export interface RecordedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Buffer;
}

export interface MockResponse {
  status?: number;
  body?: string | Buffer | Uint8Array;
  headers?: Record<string, string>;
}

export type MockHandler = (req: RecordedRequest) => MockResponse | Promise<MockResponse>;

export interface MockFetch {
  fetchImpl: typeof fetch;
  requests: RecordedRequest[];
}

export function createMockFetch(handler: MockHandler): MockFetch {
  const requests: RecordedRequest[] = [];
  const fetchImpl = (async (input: unknown, init?: Record<string, unknown>) => {
    const url =
      typeof input === "string"
        ? input
        : ((input as { url?: string }).url ?? String(input));
    const method = String((init?.method as string | undefined) ?? "GET").toUpperCase();
    const headers: Record<string, string> = {};
    const rawHeaders = init?.headers;
    if (rawHeaders instanceof Headers) {
      rawHeaders.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    } else if (rawHeaders && typeof rawHeaders === "object") {
      for (const [key, value] of Object.entries(rawHeaders)) {
        headers[key.toLowerCase()] = String(value);
      }
    }
    let body = Buffer.alloc(0);
    const rawBody = init?.body;
    if (rawBody !== undefined && rawBody !== null) {
      body = Buffer.isBuffer(rawBody)
        ? rawBody
        : Buffer.from(rawBody as string | Uint8Array);
    }
    const req: RecordedRequest = { method, url, headers, body };
    requests.push(req);
    const res = await handler(req);
    return new Response(res.body ?? "", {
      status: res.status ?? 200,
      headers: res.headers,
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, requests };
}

/* ------------------------------------------------------------------ */
/* Fake S3                                                             */
/* ------------------------------------------------------------------ */

export interface FakeS3 {
  store: Map<string, Buffer>;
  handler: MockHandler;
}

function xmlEscape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function xmlUnescape(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/**
 * In-memory S3-compatible bucket. Keys are stored raw (no prefix stripping);
 * the handler speaks path-style URLs (/<bucket>/<key>) and ListObjectsV2 with
 * encoding-type=url, mirroring what lib/s3.ts sends.
 */
export function createFakeS3(
  bucket: string,
  initial?: Record<string, Buffer | string>,
): FakeS3 {
  const store = new Map<string, Buffer>();
  for (const [key, value] of Object.entries(initial ?? {})) {
    store.set(key, Buffer.isBuffer(value) ? value : Buffer.from(value));
  }

  const listXml = (params: URLSearchParams): string => {
    const prefix = params.get("prefix") ?? "";
    const delimiter = params.get("delimiter");
    const matches = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
    const contents: string[] = [];
    const common = new Set<string>();
    for (const key of matches) {
      if (delimiter) {
        const rest = key.slice(prefix.length);
        const idx = rest.indexOf(delimiter);
        if (idx !== -1) {
          common.add(prefix + rest.slice(0, idx + delimiter.length));
          continue;
        }
      }
      contents.push(
        `<Contents><Key>${encodeURIComponent(key)}</Key>` +
          `<Size>${store.get(key)!.length}</Size></Contents>`,
      );
    }
    const commonXml = [...common]
      .sort()
      .map((p) => `<CommonPrefixes><Prefix>${encodeURIComponent(p)}</Prefix></CommonPrefixes>`)
      .join("");
    return (
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">` +
      `<Name>${xmlEscape(bucket)}</Name><Prefix>${xmlEscape(prefix)}</Prefix>` +
      `<IsTruncated>false</IsTruncated>${contents.join("")}${commonXml}` +
      `</ListBucketResult>`
    );
  };

  const handler: MockHandler = (req) => {
    const url = new URL(req.url);
    const pathname = decodeURIComponent(url.pathname);
    const prefix = `/${bucket}/`;
    if (pathname === `/${bucket}` || pathname === `/${bucket}/`) {
      if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
        return { status: 200, body: listXml(url.searchParams) };
      }
      if (req.method === "POST" && url.searchParams.has("delete")) {
        const keys = [...req.body.toString("utf8").matchAll(/<Key>([\s\S]*?)<\/Key>/g)].map(
          (m) => xmlUnescape(m[1]),
        );
        for (const key of keys) store.delete(key);
        return {
          status: 200,
          body: `<DeleteResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"></DeleteResult>`,
        };
      }
      return { status: 405, body: "method not allowed" };
    }
    if (!pathname.startsWith(prefix)) return { status: 404, body: "NoSuchBucket" };
    const key = pathname.slice(prefix.length);
    if (req.method === "PUT") {
      store.set(key, req.body);
      return { status: 200 };
    }
    if (req.method === "GET") {
      const data = store.get(key);
      return data
        ? { status: 200, body: data }
        : { status: 404, body: "<Error><Code>NoSuchKey</Code></Error>" };
    }
    return { status: 405, body: "method not allowed" };
  };

  return { store, handler };
}

/* ------------------------------------------------------------------ */
/* Fake Supabase Storage                                               */
/* ------------------------------------------------------------------ */

export interface FakeSupabase {
  buckets: Map<string, { id: string; public: boolean }>;
  /** Full key is "<bucket>/<object key>". */
  objects: Map<string, Buffer>;
  contentTypes: Map<string, string>;
  handler: MockHandler;
}

export interface FakeSupabaseOptions {
  buckets: { id: string; public: boolean }[];
  objects?: Record<string, Buffer | string>;
  contentTypes?: Record<string, string>;
}

/**
 * In-memory Supabase Storage API (storage/v1). Mirrors the semantics
 * lib/supabase.ts relies on: list returns one level with `id: null` for
 * "folders", limit/offset pagination, duplicate upload rejected unless
 * x-upsert: true.
 */
export function createFakeSupabase(options: FakeSupabaseOptions): FakeSupabase {
  const buckets = new Map(options.buckets.map((b) => [b.id, { id: b.id, public: b.public }]));
  const objects = new Map<string, Buffer>();
  const contentTypes = new Map<string, string>();
  for (const [key, value] of Object.entries(options.objects ?? {})) {
    objects.set(key, Buffer.isBuffer(value) ? value : Buffer.from(value));
  }
  for (const [key, value] of Object.entries(options.contentTypes ?? {})) {
    contentTypes.set(key, value);
  }

  const listChildren = (bucket: string, prefix: string) => {
    const files = new Map<string, number>();
    const folders = new Set<string>();
    const bucketPrefix = `${bucket}/`;
    for (const [full, data] of objects) {
      if (!full.startsWith(bucketPrefix)) continue;
      const key = full.slice(bucketPrefix.length);
      if (!key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      if (rest === "") continue;
      const slash = rest.indexOf("/");
      if (slash === -1) files.set(rest, data.length);
      else folders.add(rest.slice(0, slash));
    }
    const entries = [
      ...[...folders].map((name) => ({
        name,
        id: null,
        updated_at: "2025-01-01T00:00:00.000Z",
        metadata: null,
      })),
      ...[...files].map(([name, size]) => ({
        name,
        id: `uuid-${bucket}-${prefix}${name}`,
        updated_at: "2025-01-01T00:00:00.000Z",
        metadata: {
          size,
          mimetype: contentTypes.get(`${bucket}/${prefix}${name}`) ?? "application/octet-stream",
        },
      })),
    ];
    entries.sort((a, b) => a.name.localeCompare(b.name));
    return entries;
  };

  const handler: MockHandler = (req) => {
    const url = new URL(req.url);
    const path = decodeURIComponent(url.pathname);
    const json = (body: unknown, status = 200): MockResponse => ({
      status,
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });

    if (req.method === "GET" && path === "/storage/v1/bucket") {
      return json([...buckets.values()].map((b) => ({ id: b.id, name: b.id, public: b.public })));
    }
    if (req.method === "POST" && path === "/storage/v1/bucket") {
      const body = JSON.parse(req.body.toString("utf8")) as { id: string; public?: boolean };
      if (buckets.has(body.id)) return json({ message: "Duplicate" }, 400);
      buckets.set(body.id, { id: body.id, public: body.public === true });
      return json({ id: body.id, name: body.id });
    }
    const listMatch = path.match(/^\/storage\/v1\/object\/list\/([^/]+)$/);
    if (req.method === "POST" && listMatch) {
      const bucket = listMatch[1];
      if (!buckets.has(bucket)) return json({ message: "Bucket not found" }, 404);
      const body = JSON.parse(req.body.toString("utf8")) as {
        prefix?: string;
        limit?: number;
        offset?: number;
      };
      const entries = listChildren(bucket, body.prefix ?? "");
      const offset = body.offset ?? 0;
      const limit = body.limit ?? 1000;
      return json(entries.slice(offset, offset + limit));
    }
    const objectMatch = path.match(/^\/storage\/v1\/object\/([^/]+)\/(.+)$/);
    if (objectMatch) {
      const bucket = objectMatch[1];
      const key = objectMatch[2];
      const full = `${bucket}/${key}`;
      if (!buckets.has(bucket)) return json({ message: "Bucket not found" }, 404);
      if (req.method === "GET") {
        const data = objects.get(full);
        return data ? { status: 200, body: data } : json({ message: "Object not found" }, 404);
      }
      if (req.method === "POST") {
        const upsert = req.headers["x-upsert"] === "true";
        if (objects.has(full) && !upsert) {
          return json({ statusCode: "400", error: "Duplicate", message: "Duplicate" }, 400);
        }
        objects.set(full, req.body);
        const contentType = req.headers["content-type"];
        if (contentType) contentTypes.set(full, contentType);
        return json({ Key: full });
      }
    }
    return json({ message: "not found" }, 404);
  };

  return { buckets, objects, contentTypes, handler };
}

/* ------------------------------------------------------------------ */
/* Shared fixtures                                                     */
/* ------------------------------------------------------------------ */

export const FIXED_NOW = new Date("2025-12-28T01:59:00.000Z");
// Millisecond-precision id produced by formatBackupId(FIXED_NOW).
export const FIXED_BACKUP_ID = "20251228T015900.000Z";

export const TEST_SUPABASE_URL = "https://project.supabase.co";
export const TEST_SERVICE_KEY = "service-role-key";

export const TEST_S3_SETTINGS = {
  endpoint: "https://s3.example.com",
  region: "us-east-1",
  bucket: "backups",
  accessKeyId: "AKIDEXAMPLE",
  secretAccessKey: "secret-example",
  prefix: "supabase-storage-backups",
};

export const LOGO_PNG = Buffer.from("fake-png-bytes-0001");
export const TEAM_PHOTO = Buffer.from("fake-jpeg-bytes-0002");
export const Q4_PDF = Buffer.from("fake-pdf-bytes-0003");

/** Source project fixture: two buckets, nested keys, a key with a space. */
export function sourceFixture() {
  return createFakeSupabase({
    buckets: [
      { id: "portfolio-media", public: true },
      { id: "survey-deliverables", public: false },
    ],
    objects: {
      "portfolio-media/logo.png": LOGO_PNG,
      "portfolio-media/photos/team photo.jpg": TEAM_PHOTO,
      "survey-deliverables/reports/q4.pdf": Q4_PDF,
    },
    contentTypes: {
      "portfolio-media/logo.png": "image/png",
      "portfolio-media/photos/team photo.jpg": "image/jpeg",
      "survey-deliverables/reports/q4.pdf": "application/pdf",
    },
  });
}
