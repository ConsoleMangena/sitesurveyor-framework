import { test } from "node:test";
import assert from "node:assert/strict";
import { SupabaseStorageClient } from "../lib/supabase.ts";
import { createFakeSupabase, createMockFetch } from "./helpers.ts";

const SETTINGS = { url: "https://project.supabase.co/", serviceRoleKey: "service-key" };

test("listBuckets maps ids and public flags", async () => {
  const fake = createFakeSupabase({
    buckets: [
      { id: "a", public: true },
      { id: "b", public: false },
    ],
  });
  const mock = createMockFetch(fake.handler);
  const client = new SupabaseStorageClient(SETTINGS, mock.fetchImpl);
  const buckets = await client.listBuckets();
  assert.deepEqual(buckets, [
    { id: "a", name: "a", public: true },
    { id: "b", name: "b", public: false },
  ]);
  // Service role key is sent as both apikey and Bearer token.
  assert.equal(mock.requests[0].headers["apikey"], "service-key");
  assert.equal(mock.requests[0].headers["authorization"], "Bearer service-key");
});

test("listAllObjects walks folders recursively and encodes keys on download", async () => {
  const fake = createFakeSupabase({
    buckets: [{ id: "media", public: true }],
    objects: {
      "media/a.txt": "a",
      "media/photos/b.jpg": "bb",
      "media/photos/deep/c.png": "ccc",
      "media/photos/team photo.jpg": "dddd",
    },
  });
  const mock = createMockFetch(fake.handler);
  const client = new SupabaseStorageClient(SETTINGS, mock.fetchImpl);
  const objects = await client.listAllObjects("media");
  assert.deepEqual(
    objects.map((o) => o.key).sort(),
    ["a.txt", "photos/b.jpg", "photos/deep/c.png", "photos/team photo.jpg"],
  );
  const byKey = new Map(objects.map((o) => [o.key, o]));
  assert.equal(byKey.get("photos/deep/c.png")?.size, 3);

  const data = await client.download("media", "photos/team photo.jpg");
  assert.deepEqual(data, Buffer.from("dddd"));
  const downloadReq = mock.requests[mock.requests.length - 1];
  assert.match(downloadReq.url, /\/storage\/v1\/object\/media\/photos\/team%20photo\.jpg$/);
});

test("listAllObjects follows limit/offset pagination", async () => {
  // Script the list endpoint: first page full (1000), second page short.
  const mock = createMockFetch((req) => {
    const body = JSON.parse(req.body.toString("utf8")) as { offset: number; limit: number };
    if (body.offset === 0) {
      const page = Array.from({ length: 1000 }, (_, i) => ({
        name: `file-${String(i).padStart(4, "0")}.txt`,
        id: `uuid-${i}`,
        metadata: { size: 1, mimetype: "text/plain" },
      }));
      return { status: 200, body: JSON.stringify(page) };
    }
    return {
      status: 200,
      body: JSON.stringify([
        { name: "last.txt", id: "uuid-last", metadata: { size: 2, mimetype: "text/plain" } },
      ]),
    };
  });
  const client = new SupabaseStorageClient(SETTINGS, mock.fetchImpl);
  const objects = await client.listAllObjects("media");
  assert.equal(objects.length, 1001);
  assert.equal(objects[1000].key, "last.txt");
  const offsets = mock.requests.map(
    (r) => (JSON.parse(r.body.toString("utf8")) as { offset: number }).offset,
  );
  assert.deepEqual(offsets, [0, 1000]);
});

test("upload sends x-upsert and surfaces duplicate errors", async () => {
  const fake = createFakeSupabase({
    buckets: [{ id: "media", public: false }],
    objects: { "media/exists.txt": "old" },
  });
  const mock = createMockFetch(fake.handler);
  const client = new SupabaseStorageClient(SETTINGS, mock.fetchImpl);

  // No upsert: existing key is rejected, content untouched.
  await assert.rejects(
    () => client.upload("media", "exists.txt", Buffer.from("new"), "text/plain", false),
    { message: /HTTP 400/ },
  );
  assert.deepEqual(fake.objects.get("media/exists.txt"), Buffer.from("old"));
  assert.equal(mock.requests[mock.requests.length - 1].headers["x-upsert"], "false");

  // Upsert: replaced.
  await client.upload("media", "exists.txt", Buffer.from("new"), "text/plain", true);
  assert.deepEqual(fake.objects.get("media/exists.txt"), Buffer.from("new"));
  assert.equal(mock.requests[mock.requests.length - 1].headers["x-upsert"], "true");

  // New key without upsert succeeds.
  await client.upload("media", "fresh.txt", Buffer.from("f"), "text/plain", false);
  assert.deepEqual(fake.objects.get("media/fresh.txt"), Buffer.from("f"));
});

test("createBucket posts id, name and public flag", async () => {
  const fake = createFakeSupabase({ buckets: [] });
  const mock = createMockFetch(fake.handler);
  const client = new SupabaseStorageClient(SETTINGS, mock.fetchImpl);
  await client.createBucket("new-bucket", true);
  const req = mock.requests[0];
  assert.equal(req.method, "POST");
  assert.match(req.url, /\/storage\/v1\/bucket$/);
  assert.deepEqual(JSON.parse(req.body.toString("utf8")), {
    id: "new-bucket",
    name: "new-bucket",
    public: true,
  });
  assert.deepEqual(fake.buckets.get("new-bucket"), { id: "new-bucket", public: true });
});

test("API errors throw with status and message", async () => {
  const mock = createMockFetch(() => ({ status: 401, body: "Invalid JWT" }));
  const client = new SupabaseStorageClient(SETTINGS, mock.fetchImpl);
  await assert.rejects(() => client.listBuckets(), { message: /HTTP 401 Invalid JWT/ });
});
