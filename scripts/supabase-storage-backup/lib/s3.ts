// Minimal S3-compatible client with AWS Signature Version 4 signing,
// implemented from scratch on node:crypto (no AWS SDK dependency).
//
// Design notes:
// - Path-style URLs (https://endpoint/bucket/key) because that is what every
//   S3-compatible provider (AWS S3, Cloudflare R2, Backblaze B2, MinIO)
//   accepts; virtual-hosted style is not universal.
// - The request URL is built from the exact canonical URI/query strings that
//   are signed, so the signature cannot drift from the request actually sent.
// - ListObjectsV2 responses are requested with encoding-type=url so keys are
//   percent-encoded in the XML and cannot be broken by XML entities.
// - `fetch` is injectable: tests substitute a mock and no network is touched.

import { createHash, createHmac } from "node:crypto";

export interface S3Settings {
  /** Base endpoint, e.g. https://s3.us-east-1.amazonaws.com (no bucket in it). */
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  /** Key prefix for all backups, default "supabase-storage-backups". */
  prefix: string;
}

export interface SignInput {
  method: string;
  /** Raw (decoded) path, e.g. "/my-bucket/a b/c.txt". */
  path: string;
  /** Raw query name/value pairs. */
  query: [string, string][];
  /** Lower-cased header names; must include host. */
  headers: Record<string, string>;
  payloadHash: string;
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  now: Date;
}

/** RFC 3986 encoding as required by SigV4 (encodeURIComponent plus !'()*). */
export function awsUrlencode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) =>
    "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

function sha256HexLocal(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

/** Format a Date as the SigV4 amz date: 20130524T000000Z. */
export function amzDateString(now: Date): string {
  return now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

export function canonicalRequestString(input: {
  method: string;
  path: string;
  query: [string, string][];
  headers: Record<string, string>;
  payloadHash: string;
}): string {
  const canonicalUri =
    input.path
      .split("/")
      .map((segment) => awsUrlencode(segment))
      .join("/") || "/";
  const canonicalQuery = input.query
    .map(([name, value]) => [awsUrlencode(name), awsUrlencode(value)] as [string, string])
    .sort((a, b) =>
      a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1,
    )
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
  const names = Object.keys(input.headers).sort();
  const canonicalHeaders = names
    .map((name) => `${name}:${input.headers[name].trim().replace(/\s+/g, " ")}\n`)
    .join("");
  const signedHeaders = names.join(";");
  return [
    input.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join("\n");
}

/**
 * Sign a request and return the complete header set to send, including
 * x-amz-date, x-amz-content-sha256 and authorization. The host header is
 * signed but stripped by the caller before sending (fetch sets it from the
 * URL, which is the same value).
 */
export function signV4(input: SignInput): Record<string, string> {
  const amzDate = amzDateString(input.now);
  const datestamp = amzDate.slice(0, 8);
  const headers: Record<string, string> = {
    ...input.headers,
    "x-amz-date": amzDate,
    "x-amz-content-sha256": input.payloadHash,
  };
  if (input.sessionToken) headers["x-amz-security-token"] = input.sessionToken;

  const canonical = canonicalRequestString({ ...input, headers });
  const scope = `${datestamp}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    sha256HexLocal(canonical),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${input.secretAccessKey}`, datestamp);
  const kRegion = hmacSha256(kDate, input.region);
  const kService = hmacSha256(kRegion, input.service);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");

  const signedHeaders = Object.keys(headers).sort().join(";");
  headers["authorization"] =
    `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return headers;
}

export interface ListedObject {
  key: string;
  size: number;
}

export interface ListResult {
  objects: ListedObject[];
  commonPrefixes: string[];
  /**
   * Present and true only when a bounded listing (maxPages) stopped before
   * the provider's listing was exhausted. Absent otherwise, so unbounded
   * results keep their exact previous shape.
   */
  truncated?: boolean;
}

export interface ListOptions {
  delimiter?: string;
  /** Provider-side per-page bound, sent as the S3 `max-keys` query parameter. */
  maxKeys?: number;
  /**
   * Hard cap on the number of list requests. When the cap is reached while
   * the provider still reports truncation, pagination stops and the result
   * is marked `truncated: true`. Without this option, listing follows
   * continuation tokens until complete (the historical behavior, kept for
   * backup/restore/retention which need complete listings).
   */
  maxPages?: number;
}

/** Bounds must be positive integers; validated before any request is sent. */
function validateListBound(name: string, value: number | undefined): void {
  if (value === undefined) return;
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`listObjects ${name} must be a positive integer, got ${value}`);
  }
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * Decode a key/prefix from a listing. Requests ask for encoding-type=url, but
 * a provider that ignores it can return raw keys containing "%", which would
 * make decodeURIComponent throw; fall back to entity-decoding in that case.
 */
function safeDecodeKey(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return decodeXmlEntities(text);
  }
}

/** Parse a ListObjectsV2 response fetched with encoding-type=url. */
export function parseListObjectsXml(xml: string): {
  objects: ListedObject[];
  commonPrefixes: string[];
  truncated: boolean;
  nextToken?: string;
} {
  const objects: ListedObject[] = [];
  for (const block of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const body = block[1];
    const key = body.match(/<Key>([\s\S]*?)<\/Key>/)?.[1];
    const size = body.match(/<Size>(\d+)<\/Size>/)?.[1];
    if (key !== undefined && size !== undefined) {
      objects.push({ key: safeDecodeKey(key), size: Number(size) });
    }
  }
  const commonPrefixes: string[] = [];
  for (const block of xml.matchAll(/<CommonPrefixes>([\s\S]*?)<\/CommonPrefixes>/g)) {
    const prefix = block[1].match(/<Prefix>([\s\S]*?)<\/Prefix>/)?.[1];
    if (prefix !== undefined) commonPrefixes.push(safeDecodeKey(prefix));
  }
  const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
  // The continuation token is opaque and NOT url-encoded in the response.
  const nextToken = xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/)?.[1];
  return { objects, commonPrefixes, truncated, nextToken: nextToken ? decodeXmlEntities(nextToken) : undefined };
}

function xmlEscape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export class S3Client {
  private settings: S3Settings;
  private fetchImpl: typeof fetch;

  constructor(settings: S3Settings, fetchImpl: typeof fetch = fetch) {
    // Defense in depth on top of config validation: signing covers only
    // /<bucket>/<key>, so an endpoint path component would make every
    // request's URL path differ from the signed path.
    const endpointUrl = new URL(settings.endpoint);
    if (endpointUrl.pathname !== "/" && endpointUrl.pathname !== "") {
      throw new Error(
        `S3 endpoint must not contain a path component (got "${endpointUrl.pathname}"); ` +
          `use a host-only endpoint`,
      );
    }
    this.settings = { ...settings, endpoint: settings.endpoint.replace(/\/+$/, "") };
    this.fetchImpl = fetchImpl;
  }

  private async request(
    method: string,
    rawPath: string,
    query: [string, string][],
    body: Buffer | null,
    extraHeaders: Record<string, string> = {},
  ): Promise<Response> {
    const payloadHash = body ? sha256HexLocal(body) : sha256HexLocal("");
    const url = new URL(this.settings.endpoint);
    const headers = signV4({
      method,
      path: rawPath,
      query,
      headers: { host: url.host, ...extraHeaders },
      payloadHash,
      region: this.settings.region,
      service: "s3",
      accessKeyId: this.settings.accessKeyId,
      secretAccessKey: this.settings.secretAccessKey,
      sessionToken: this.settings.sessionToken,
      now: new Date(),
    });
    // Rebuild the request URL from the same canonical strings that were
    // signed, so the signature always matches the request actually sent.
    const canonicalUri = rawPath
      .split("/")
      .map((segment) => awsUrlencode(segment))
      .join("/");
    const canonicalQuery = query
      .map(([name, value]) => `${awsUrlencode(name)}=${awsUrlencode(value)}`)
      .join("&");
    const requestUrl =
      this.settings.endpoint + canonicalUri + (canonicalQuery ? `?${canonicalQuery}` : "");
    const { host: _host, ...sendHeaders } = headers;
    const response = await this.fetchImpl(requestUrl, {
      method,
      headers: sendHeaders,
      body: body ?? undefined,
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(
        `S3 ${method} ${rawPath} failed: HTTP ${response.status} ${text.slice(0, 300)}`,
      );
    }
    return response;
  }

  private bucketPath(key: string): string {
    return `/${this.settings.bucket}/${key}`;
  }

  async putObject(key: string, body: Buffer, contentType?: string): Promise<void> {
    const extra: Record<string, string> = {};
    if (contentType) extra["content-type"] = contentType;
    await this.request("PUT", this.bucketPath(key), [], body, extra);
  }

  async getObject(key: string): Promise<Buffer> {
    const response = await this.request("GET", this.bucketPath(key), [], null);
    return Buffer.from(await response.arrayBuffer());
  }

  /**
   * List objects under a prefix, following continuation tokens until the
   * listing is complete. With delimiter set, commonPrefixes contains the
   * "folders" directly under the prefix.
   *
   * Bounded mode: pass maxKeys (provider-side per-page bound) and/or
   * maxPages (hard request cap). When maxPages stops the walk early, the
   * result carries `truncated: true` so the caller knows the listing is
   * partial; the continuation token is never followed past the cap.
   */
  async listObjects(prefix: string, options: ListOptions = {}): Promise<ListResult> {
    validateListBound("maxKeys", options.maxKeys);
    validateListBound("maxPages", options.maxPages);
    const objects: ListedObject[] = [];
    const commonPrefixes: string[] = [];
    let token: string | undefined;
    let pages = 0;
    let truncated = false;
    do {
      const query: [string, string][] = [
        ["list-type", "2"],
        ["prefix", prefix],
        ["encoding-type", "url"],
      ];
      if (options.delimiter) query.push(["delimiter", options.delimiter]);
      if (options.maxKeys !== undefined) {
        query.push(["max-keys", String(options.maxKeys)]);
      }
      if (token) query.push(["continuation-token", token]);
      const response = await this.request("GET", `/${this.settings.bucket}`, query, null);
      const xml = await response.text();
      const page = parseListObjectsXml(xml);
      objects.push(...page.objects);
      commonPrefixes.push(...page.commonPrefixes);
      pages++;
      token = page.truncated ? page.nextToken : undefined;
      if (page.truncated && !token) {
        throw new Error("S3 listing is truncated but returned no continuation token");
      }
      if (token && options.maxPages !== undefined && pages >= options.maxPages) {
        // Request cap reached: stop rather than following the continuation
        // token, and report the listing as partial.
        truncated = true;
        token = undefined;
      }
    } while (token);
    return truncated ? { objects, commonPrefixes, truncated: true } : { objects, commonPrefixes };
  }

  /** Delete up to 1000 keys per request, batching larger sets. */
  async deleteObjects(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 1000) {
      const batch = keys.slice(i, i + 1000);
      const body = Buffer.from(
        "<Delete>" +
          batch.map((key) => `<Object><Key>${xmlEscape(key)}</Key></Object>`).join("") +
          "</Delete>",
        "utf8",
      );
      const contentMd5 = createHash("md5").update(body).digest("base64");
      const response = await this.request("POST", `/${this.settings.bucket}`, [["delete", ""]], body, {
        "content-md5": contentMd5,
        "content-type": "application/xml",
      });
      const result = await response.text();
      const errors = [...result.matchAll(/<Error>[\s\S]*?<Key>([\s\S]*?)<\/Key>[\s\S]*?<\/Error>/g)];
      if (errors.length > 0) {
        throw new Error(
          `S3 delete failed for ${errors.length} key(s), first: ${decodeXmlEntities(errors[0][1])}`,
        );
      }
    }
  }
}
