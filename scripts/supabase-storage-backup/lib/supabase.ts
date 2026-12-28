// Supabase Storage REST client (storage/v1 API), zero dependencies.
//
// Uses the service role key so private buckets are readable and every bucket
// is visible. `fetch` is injectable: tests substitute a mock and no network
// is touched.
//
// Recursive listing mirrors the Supabase dashboard semantics: the list
// endpoint returns one level per call, entries with `id: null` are "folders"
// and are walked recursively; pages are followed with limit/offset until a
// short page comes back.

export interface SupabaseSettings {
  /** Project URL, e.g. https://xyz.supabase.co (trailing slash optional). */
  url: string;
  serviceRoleKey: string;
}

export interface BucketInfo {
  id: string;
  name: string;
  public: boolean;
}

export interface ObjectInfo {
  key: string;
  size: number;
  contentType?: string;
  lastModified?: string;
}

const LIST_PAGE_SIZE = 1000; // Supabase maximum per list call

interface ListPageEntry {
  name: string;
  id: string | null;
  updated_at?: string;
  metadata?: { size?: number; mimetype?: string } | null;
}

export class SupabaseStorageClient {
  private settings: SupabaseSettings;
  private fetchImpl: typeof fetch;

  constructor(settings: SupabaseSettings, fetchImpl: typeof fetch = fetch) {
    this.settings = { ...settings, url: settings.url.replace(/\/+$/, "") };
    this.fetchImpl = fetchImpl;
  }

  private authHeaders(): Record<string, string> {
    return {
      apikey: this.settings.serviceRoleKey,
      authorization: `Bearer ${this.settings.serviceRoleKey}`,
    };
  }

  private async request(
    method: string,
    path: string,
    options: { body?: Buffer | string; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    const response = await this.fetchImpl(`${this.settings.url}${path}`, {
      method,
      headers: { ...this.authHeaders(), ...options.headers },
      body: options.body,
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(
        `Supabase Storage ${method} ${path} failed: HTTP ${response.status} ${text.slice(0, 300)}`,
      );
    }
    return response;
  }

  private objectPath(bucket: string, key: string): string {
    const encodedKey = key.split("/").map(encodeURIComponent).join("/");
    return `/storage/v1/object/${encodeURIComponent(bucket)}/${encodedKey}`;
  }

  async listBuckets(): Promise<BucketInfo[]> {
    const response = await this.request("GET", "/storage/v1/bucket");
    const raw = (await response.json()) as { id: string; name: string; public?: boolean }[];
    return raw.map((b) => ({ id: b.id, name: b.name ?? b.id, public: b.public === true }));
  }

  async createBucket(id: string, isPublic: boolean): Promise<void> {
    await this.request("POST", "/storage/v1/bucket", {
      body: JSON.stringify({ id, name: id, public: isPublic }),
      headers: { "content-type": "application/json" },
    });
  }

  private async listPage(
    bucket: string,
    prefix: string,
    limit: number,
    offset: number,
  ): Promise<ListPageEntry[]> {
    const response = await this.request(
      "POST",
      `/storage/v1/object/list/${encodeURIComponent(bucket)}`,
      {
        body: JSON.stringify({
          prefix,
          limit,
          offset,
          sortBy: { column: "name", order: "asc" },
        }),
        headers: { "content-type": "application/json" },
      },
    );
    return (await response.json()) as ListPageEntry[];
  }

  /** Recursively list every object in a bucket, following folders and pages. */
  async listAllObjects(bucket: string): Promise<ObjectInfo[]> {
    const results: ObjectInfo[] = [];
    const walk = async (prefix: string): Promise<void> => {
      let offset = 0;
      for (;;) {
        const page = await this.listPage(bucket, prefix, LIST_PAGE_SIZE, offset);
        for (const entry of page) {
          if (entry.id === null || entry.id === undefined) {
            // "Folder" placeholder: walk into it.
            await walk(`${prefix}${entry.name}/`);
          } else {
            results.push({
              key: `${prefix}${entry.name}`,
              size: entry.metadata?.size ?? 0,
              contentType: entry.metadata?.mimetype,
              lastModified: entry.updated_at,
            });
          }
        }
        if (page.length < LIST_PAGE_SIZE) break;
        offset += page.length;
      }
    };
    await walk("");
    return results;
  }

  async download(bucket: string, key: string): Promise<Buffer> {
    const response = await this.request("GET", this.objectPath(bucket, key));
    return Buffer.from(await response.arrayBuffer());
  }

  /**
   * Upload one object. With upsert=false (the default) Supabase rejects an
   * existing key with a "Duplicate" error instead of overwriting it, which is
   * the behaviour the safe restore relies on.
   */
  async upload(
    bucket: string,
    key: string,
    body: Buffer,
    contentType: string,
    upsert: boolean,
  ): Promise<void> {
    await this.request("POST", this.objectPath(bucket, key), {
      body,
      headers: {
        "content-type": contentType,
        "x-upsert": upsert ? "true" : "false",
      },
    });
  }
}
