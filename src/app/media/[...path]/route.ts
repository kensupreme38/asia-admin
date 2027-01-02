import { NextRequest, NextResponse } from "next/server";
import { getMediaObject } from "@/lib/media/store";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path: segments } = await params;
  const key = segments.map((s) => decodeURIComponent(s)).join("/");
  if (!key || key.includes("..")) {
    return new NextResponse("Not Found", { status: 404 });
  }

  // Check Cloudflare Edge Cache API
  const cache = (typeof caches !== "undefined" ? (caches as unknown as { default?: Cache }).default : undefined);
  const cacheKey = new Request(`https://asianightlife-media-r2.cache/${encodeURI(key)}`, { method: "GET" });
  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  const obj = await getMediaObject(key);
  if (!obj) {
    return new NextResponse("Not Found", { status: 404 });
  }

  const headers = new Headers({
    "Content-Type": obj.contentType,
    "Cache-Control": "public, max-age=31536000, immutable",
    "Access-Control-Allow-Origin": "*",
    "X-Media-Source": obj.source,
  });

  const response = new NextResponse(obj.body as BodyInit, { status: 200, headers });
  if (cache) {
    try {
      await cache.put(cacheKey, response.clone());
    } catch {
      // Ignore cache put errors in non-edge environments
    }
  }
  return response;
}

export async function HEAD(
  request: NextRequest,
  ctx: { params: Promise<{ path: string[] }> }
) {
  const res = await GET(request, ctx);
  return new NextResponse(null, { status: res.status, headers: res.headers });
}
