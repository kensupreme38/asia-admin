import { getCloudflareContext } from "@opennextjs/cloudflare";

const MIME_BY_EXT: Record<string, string> = {
  webp: "image/webp",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  svg: "image/svg+xml",
  avif: "image/avif",
  ico: "image/x-icon",
};

export function guessContentType(key: string): string {
  const ext = key.split(".").pop()?.toLowerCase() || "";
  return MIME_BY_EXT[ext] || "application/octet-stream";
}

export interface MediaObject {
  body: ArrayBuffer | Uint8Array | ReadableStream;
  contentType: string;
  source: "r2" | "kv" | "d1" | "assets";
}

interface KVNamespaceLike {
  getWithMetadata<M = unknown>(key: string, type: "arrayBuffer"): Promise<{ value: ArrayBuffer | null; metadata: M | null }>;
  put(key: string, value: ArrayBuffer | string, options?: { metadata?: unknown }): Promise<void>;
  delete(key: string): Promise<void>;
}
interface R2BucketLike {
  get(key: string): Promise<{ body: ReadableStream; httpMetadata?: { contentType?: string } } | null>;
  put(key: string, value: ArrayBuffer | Uint8Array, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  delete(key: string): Promise<void>;
}
interface FetcherLike {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}
interface D1Like {
  prepare(q: string): {
    bind(...v: unknown[]): {
      first<T = Record<string, unknown>>(): Promise<T | null>;
      run(): Promise<unknown>;
    };
  };
}
interface CfMediaEnv {
  MEDIA_BACKEND?: string;
  DB?: D1Like;
  ANL_MEDIA_KV?: KVNamespaceLike;
  ANL_MEDIA_R2?: R2BucketLike;
  MEDIA_SERVICE?: FetcherLike;
}

export async function getMediaObject(key: string): Promise<MediaObject | null> {
  const { env } = await getCloudflareContext({ async: true });
  const cfEnv = env as unknown as CfMediaEnv;
  const backend = (cfEnv.MEDIA_BACKEND || "d1").toLowerCase();

  if (backend === "r2" && cfEnv.ANL_MEDIA_R2) {
    let obj = await cfEnv.ANL_MEDIA_R2.get(key);
    if (!obj) {
      // Admin uploads have no pre-generated __w640/__w1080 variants: serve the original instead.
      const origKey = key.replace(/^__w(?:640|1080)\//, "");
      if (origKey !== key) obj = await cfEnv.ANL_MEDIA_R2.get(origKey);
    }
    if (obj) {
      return {
        body: obj.body,
        contentType: obj.httpMetadata?.contentType || guessContentType(key),
        source: "r2",
      };
    }
  } else if (backend === "kv" && cfEnv.ANL_MEDIA_KV) {
    const kvObj = await cfEnv.ANL_MEDIA_KV.getWithMetadata<{ contentType?: string }>(key, "arrayBuffer");
    if (kvObj.value) {
      return {
        body: kvObj.value,
        contentType: kvObj.metadata?.contentType || guessContentType(key),
        source: "kv",
      };
    }
  } else if (cfEnv.DB) {
    const row = await cfEnv.DB
      .prepare("SELECT content_type, data FROM media_objects WHERE key = ?")
      .bind(key)
      .first<{ content_type: string; data: number[] | ArrayBuffer | Uint8Array }>();
    if (row && row.data) {
      const bytes = row.data instanceof Uint8Array
        ? row.data
        : row.data instanceof ArrayBuffer
          ? new Uint8Array(row.data)
          : new Uint8Array(row.data);
      return {
        body: bytes,
        contentType: row.content_type || guessContentType(key),
        source: "d1",
      };
    }
  }

  if (cfEnv.MEDIA_SERVICE) {
    const res = await cfEnv.MEDIA_SERVICE.fetch(`https://anl-media.internal/media/${encodeURI(key)}`);
    if (res.ok && res.body) {
      return {
        body: res.body,
        contentType: res.headers.get("Content-Type") || guessContentType(key),
        source: "assets",
      };
    }
  }

  return null;
}

export async function putMediaObject(
  key: string,
  data: ArrayBuffer | Uint8Array,
  contentType: string
): Promise<string> {
  const { env } = await getCloudflareContext({ async: true });
  const cfEnv = env as unknown as CfMediaEnv;
  const backend = (cfEnv.MEDIA_BACKEND || "d1").toLowerCase();
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);

  if (backend === "r2" && cfEnv.ANL_MEDIA_R2) {
    await cfEnv.ANL_MEDIA_R2.put(key, bytes, { httpMetadata: { contentType } });
    return `/media/${key}`;
  }
  if (backend === "kv" && cfEnv.ANL_MEDIA_KV) {
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    await cfEnv.ANL_MEDIA_KV.put(key, buf, { metadata: { contentType } });
    return `/media/${key}`;
  }
  if (cfEnv.DB) {
    await cfEnv.DB
      .prepare("INSERT OR REPLACE INTO media_objects (key, content_type, data, size, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(key, contentType, bytes, bytes.byteLength, new Date().toISOString())
      .run();
    return `/media/${key}`;
  }
  throw new Error("No media storage binding configured");
}

export async function deleteMediaObject(key: string): Promise<void> {
  const { env } = await getCloudflareContext({ async: true });
  const cfEnv = env as unknown as CfMediaEnv;
  const backend = (cfEnv.MEDIA_BACKEND || "d1").toLowerCase();

  if (backend === "r2" && cfEnv.ANL_MEDIA_R2) {
    await cfEnv.ANL_MEDIA_R2.delete(key);
  } else if (backend === "kv" && cfEnv.ANL_MEDIA_KV) {
    await cfEnv.ANL_MEDIA_KV.delete(key);
  } else if (cfEnv.DB) {
    await cfEnv.DB.prepare("DELETE FROM media_objects WHERE key = ?").bind(key).run();
  }
}
