import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  S3Client,
  awsUrlencode,
  canonicalRequestString,
  parseListObjectsXml,
  signV4,
} from "../lib/s3.ts";
import { createMockFetch } from "./helpers.ts";

const SETTINGS = {
  endpoint: "https://s3.example.com",
  region: "us-east-1",
  bucket: "backups",
  accessKeyId: "AKIDEXAMPLE",
  secretAccessKey: "secret-example",
  prefix: "supabase-storage-backups",
};

test("SigV4 matches the AWS documented example (GET test.txt, 2013-05-24)", () => {
  // Independent known-answer vector from the AWS Signature Version 4
  // documentation ("Examples of the complete Version 4 signing process"):
  // GET https://examplebucket.s3.amazonaws.com/test.txt with Range: bytes=0-9,
  // credentials AKIAIOSFODNN7EXAMPLE / wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY.
  // The documented signature is f0e8bdb8...6bdb41; a correct implementation
  // must reproduce it exactly.
  const headers = signV4({
    method: "GET",
    path: "/test.txt",
    query: [],
    headers: {
      host: "examplebucket.s3.amazonaws.com",
      range: "bytes=0-9",
    },
    payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    region: "us-east-1",
    service: "s3",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    now: new Date("2013-05-24T00:00:00.000Z"),
  });
  assert.equal(headers["x-amz-date"], "20130524T000000Z");
  const authorization = headers["authorization"];
  assert.match(
    authorization,
    /Credential=AKIAIOSFODNN7EXAMPLE\/20130524\/us-east-1\/s3\/aws4_request/,
  );
  assert.match(authorization, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date/);
  assert.match(
    authorization,
    /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41/,
  );
});

test("canonical request sorts query params and encodes per RFC 3986", () => {
  const canonical = canonicalRequestString({
    method: "GET",
    path: "/bucket/a b/!*.txt",
    query: [
      ["prefix", "x y"],
      ["list-type", "2"],
    ],
    headers: { host: "example.com" },
    payloadHash: "abc",
  });
  const lines = canonical.split("\n");
  assert.equal(lines[1], "/bucket/a%20b/%21%2A.txt");
  assert.equal(lines[2], "list-type=2&prefix=x%20y");
  // Canonical headers block ends with a newline, so the join produces an
  // empty line before the signed-headers line.
  assert.equal(lines[3], "host:example.com");
  assert.equal(lines[4], "");
  assert.equal(lines[5], "host");
  assert.equal(lines[6], "abc");
});

test("awsUrlencode encodes the RFC 3986 exceptions", () => {
  assert.equal(awsUrlencode("a b!'()*~"), "a%20b%21%27%28%29%2A~");
});

test("S3Client refuses endpoints with a path component (defense in depth)", () => {
  // Config validation rejects these first; the constructor must never allow
  // an endpoint whose path would diverge from the signed path.
  assert.throws(
    () => new S3Client({ ...SETTINGS, endpoint: "https://s3.example.com/base" }),
    { message: /must not contain a path component/ },
  );
  // Host-only endpoints with ports are accepted.
  const client = new S3Client({ ...SETTINGS, endpoint: "https://minio.local:9000/" });
  assert.ok(client);
});

test("putObject sends a signed path-style PUT with the payload hash", async () => {
  const mock = createMockFetch(() => ({ status: 200 }));
  const client = new S3Client(SETTINGS, mock.fetchImpl);
  const body = Buffer.from("hello");
  await client.putObject("prefix/a b.txt", body, "text/plain");
  assert.equal(mock.requests.length, 1);
  const req = mock.requests[0];
  assert.equal(req.method, "PUT");
  assert.equal(req.url, "https://s3.example.com/backups/prefix/a%20b.txt");
  assert.equal(
    req.headers["x-amz-content-sha256"],
    createHash("sha256").update(body).digest("hex"),
  );
  assert.equal(req.headers["content-type"], "text/plain");
  assert.match(req.headers["authorization"], /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//);
  assert.match(req.headers["authorization"], /\/us-east-1\/s3\/aws4_request/);
  // host is signed but not sent explicitly (fetch sets it from the URL).
  assert.equal(req.headers["host"], undefined);
  assert.deepEqual(req.body, body);
});

test("getObject returns the stored bytes", async () => {
  const mock = createMockFetch(() => ({ status: 200, body: Buffer.from("data") }));
  const client = new S3Client(SETTINGS, mock.fetchImpl);
  const data = await client.getObject("prefix/object.bin");
  assert.deepEqual(data, Buffer.from("data"));
  assert.equal(mock.requests[0].method, "GET");
});

test("non-2xx responses throw with status and body", async () => {
  const mock = createMockFetch(() => ({ status: 403, body: "AccessDenied" }));
  const client = new S3Client(SETTINGS, mock.fetchImpl);
  await assert.rejects(() => client.putObject("k", Buffer.from("x")), {
    message: /HTTP 403 AccessDenied/,
  });
});

test("listObjects follows continuation tokens and decodes url-encoded keys", async () => {
  const pages = [
    "<?xml version=\"1.0\"?><ListBucketResult>" +
      "<Contents><Key>a%20b.txt</Key><Size>3</Size></Contents>" +
      "<IsTruncated>true</IsTruncated><NextContinuationToken>tok en</NextContinuationToken>" +
      "</ListBucketResult>",
    "<?xml version=\"1.0\"?><ListBucketResult>" +
      "<Contents><Key>c.txt</Key><Size>5</Size></Contents>" +
      "<IsTruncated>false</IsTruncated>" +
      "</ListBucketResult>",
  ];
  let call = 0;
  const mock = createMockFetch(() => ({ status: 200, body: pages[call++] }));
  const client = new S3Client(SETTINGS, mock.fetchImpl);
  const result = await client.listObjects("prefix/");
  assert.deepEqual(result.objects, [
    { key: "a b.txt", size: 3 },
    { key: "c.txt", size: 5 },
  ]);
  // Unbounded listings keep their exact previous shape (no truncated flag).
  assert.equal(result.truncated, undefined);
  assert.equal(mock.requests.length, 2);
  const secondUrl = new URL(mock.requests[1].url);
  assert.equal(secondUrl.searchParams.get("continuation-token"), "tok en");
  assert.equal(secondUrl.searchParams.get("encoding-type"), "url");
  assert.equal(secondUrl.searchParams.get("list-type"), "2");
});

test("listObjects with delimiter returns common prefixes", async () => {
  const xml =
    "<?xml version=\"1.0\"?><ListBucketResult>" +
    "<CommonPrefixes><Prefix>supabase-storage-backups%2F20250101T000000Z%2F</Prefix></CommonPrefixes>" +
    "<CommonPrefixes><Prefix>supabase-storage-backups%2F20250601T000000Z%2F</Prefix></CommonPrefixes>" +
    "<IsTruncated>false</IsTruncated></ListBucketResult>";
  const mock = createMockFetch(() => ({ status: 200, body: xml }));
  const client = new S3Client(SETTINGS, mock.fetchImpl);
  const result = await client.listObjects("supabase-storage-backups/", { delimiter: "/" });
  assert.deepEqual(result.commonPrefixes, [
    "supabase-storage-backups/20250101T000000Z/",
    "supabase-storage-backups/20250601T000000Z/",
  ]);
  const url = new URL(mock.requests[0].url);
  assert.equal(url.searchParams.get("delimiter"), "/");
});

test("listObjects sends maxKeys as the max-keys query parameter", async () => {
  const mock = createMockFetch(() => ({
    status: 200,
    body: "<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>",
  }));
  const client = new S3Client(SETTINGS, mock.fetchImpl);
  const result = await client.listObjects("prefix/", { maxKeys: 1000 });
  assert.equal(mock.requests.length, 1);
  const url = new URL(mock.requests[0].url);
  assert.equal(url.searchParams.get("max-keys"), "1000");
  assert.equal(result.truncated, undefined);
});

test("listObjects maxPages bounds the request count and never follows pagination", async () => {
  // The provider always reports more pages; a bounded client must stop.
  let call = 0;
  const mock = createMockFetch(() => {
    call++;
    return {
      status: 200,
      body:
        "<?xml version=\"1.0\"?><ListBucketResult>" +
        `<Contents><Key>key-${call}.txt</Key><Size>1</Size></Contents>` +
        "<IsTruncated>true</IsTruncated>" +
        `<NextContinuationToken>tok-${call}</NextContinuationToken>` +
        "</ListBucketResult>",
    };
  });
  const client = new S3Client(SETTINGS, mock.fetchImpl);
  const result = await client.listObjects("prefix/", { maxKeys: 1000, maxPages: 1 });
  assert.equal(mock.requests.length, 1, "pagination must not be followed past the cap");
  assert.equal(result.truncated, true);
  assert.deepEqual(result.objects, [{ key: "key-1.txt", size: 1 }]);
  const url = new URL(mock.requests[0].url);
  assert.equal(url.searchParams.has("continuation-token"), false);
  assert.equal(url.searchParams.get("max-keys"), "1000");
});

test("listObjects maxPages=2 stops after two requests on an endless listing", async () => {
  let call = 0;
  const mock = createMockFetch(() => {
    call++;
    return {
      status: 200,
      body:
        "<ListBucketResult>" +
        `<Contents><Key>key-${call}.txt</Key><Size>1</Size></Contents>` +
        "<IsTruncated>true</IsTruncated>" +
        `<NextContinuationToken>tok-${call}</NextContinuationToken>` +
        "</ListBucketResult>",
    };
  });
  const client = new S3Client(SETTINGS, mock.fetchImpl);
  const result = await client.listObjects("prefix/", { maxPages: 2 });
  assert.equal(mock.requests.length, 2);
  assert.equal(result.truncated, true);
  assert.deepEqual(result.objects, [
    { key: "key-1.txt", size: 1 },
    { key: "key-2.txt", size: 1 },
  ]);
  // The second request carried the first page's continuation token.
  assert.equal(
    new URL(mock.requests[1].url).searchParams.get("continuation-token"),
    "tok-1",
  );
});

test("listObjects completing within the bound is not marked truncated", async () => {
  const mock = createMockFetch(() => ({
    status: 200,
    body:
      "<ListBucketResult>" +
      "<Contents><Key>a.txt</Key><Size>1</Size></Contents>" +
      "<IsTruncated>false</IsTruncated></ListBucketResult>",
  }));
  const client = new S3Client(SETTINGS, mock.fetchImpl);
  const result = await client.listObjects("prefix/", { maxKeys: 1000, maxPages: 1 });
  assert.equal(mock.requests.length, 1);
  assert.equal(result.truncated, undefined);
  assert.deepEqual(result.objects, [{ key: "a.txt", size: 1 }]);
});

test("listObjects rejects invalid bounds before sending any request", async () => {
  const mock = createMockFetch(() => ({ status: 200, body: "<ListBucketResult/>" }));
  const client = new S3Client(SETTINGS, mock.fetchImpl);
  await assert.rejects(
    () => client.listObjects("p/", { maxKeys: 0 }),
    /maxKeys must be a positive integer/,
  );
  await assert.rejects(
    () => client.listObjects("p/", { maxKeys: 1.5 }),
    /maxKeys must be a positive integer/,
  );
  await assert.rejects(
    () => client.listObjects("p/", { maxPages: -1 }),
    /maxPages must be a positive integer/,
  );
  await assert.rejects(
    () => client.listObjects("p/", { maxPages: 0 }),
    /maxPages must be a positive integer/,
  );
  assert.equal(mock.requests.length, 0);
});

test("parseListObjectsXml tolerates raw percent signs in keys", () => {
  const parsed = parseListObjectsXml(
    "<ListBucketResult><Contents><Key>100%.txt</Key><Size>1</Size></Contents>" +
      "<IsTruncated>false</IsTruncated></ListBucketResult>",
  );
  assert.deepEqual(parsed.objects, [{ key: "100%.txt", size: 1 }]);
});

test("deleteObjects sends Content-MD5, escapes XML and batches at 1000", async () => {
  const mock = createMockFetch(() => ({
    status: 200,
    body: "<DeleteResult xmlns=\"http://s3.amazonaws.com/doc/2006-03-01/\"></DeleteResult>",
  }));
  const client = new S3Client(SETTINGS, mock.fetchImpl);
  const keys = Array.from({ length: 1001 }, (_, i) => `prefix/key-${i}.txt`);
  keys[0] = "prefix/a&b.txt";
  await client.deleteObjects(keys);
  assert.equal(mock.requests.length, 2);
  const first = mock.requests[0];
  assert.equal(first.method, "POST");
  assert.equal(new URL(first.url).searchParams.has("delete"), true);
  const expectedMd5 = createHash("md5").update(first.body).digest("base64");
  assert.equal(first.headers["content-md5"], expectedMd5);
  assert.match(first.body.toString("utf8"), /<Key>prefix\/a&amp;b\.txt<\/Key>/);
  assert.equal(mock.requests[1].body.toString("utf8").match(/<Key>/g)?.length, 1);
});

test("deleteObjects surfaces per-key errors from the response", async () => {
  const mock = createMockFetch(() => ({
    status: 200,
    body: "<DeleteResult><Error><Key>prefix/bad.txt</Key><Code>AccessDenied</Code></Error></DeleteResult>",
  }));
  const client = new S3Client(SETTINGS, mock.fetchImpl);
  await assert.rejects(() => client.deleteObjects(["prefix/bad.txt"]), {
    message: /prefix\/bad\.txt/,
  });
});
