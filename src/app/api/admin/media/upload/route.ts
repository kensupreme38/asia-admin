import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth/session";
import { putMediaObject } from "@/lib/media/store";
import { readWebpSize } from "@/lib/media/webp-header";

const EXT_BY_TYPE: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "image/avif": "avif",
};

/** Responsive variants generated in the admin's browser (see lib/media/client-image-variants.ts). */
const VARIANT_WIDTHS = [640, 1080] as const;
const MAX_VARIANT_BYTES = 3 * 1024 * 1024;

function sanitizeFolder(raw: string): string | null {
  const normalized = raw.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normalized) return "uploads";
  if (normalized.includes("..")) return null;
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length > 3) return null;
  if (!segments.every((s) => /^[a-z0-9][a-z0-9-]*$/i.test(s))) return null;
  return segments.join("/");
}

export async function POST(request: NextRequest) {
  try {
    await requireAuth();

    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const folder = sanitizeFolder((formData.get("folder") as string) || "");
    const prefixRaw = ((formData.get("prefix") as string) || "upload").toLowerCase();
    const prefix = /^[a-z0-9-]{1,30}$/.test(prefixRaw) ? prefixRaw : "upload";

    if (folder === null) {
      return NextResponse.json({ error: "Invalid folder path" }, { status: 400 });
    }
    if (!file) {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }
    const ext = EXT_BY_TYPE[file.type];
    if (!ext) {
      return NextResponse.json({ error: "Only PNG, JPG, WebP, GIF, SVG or AVIF images allowed" }, { status: 400 });
    }
    if (file.size > 5 * 1024 * 1024) {
      return NextResponse.json({ error: "File too large (max 5MB)" }, { status: 400 });
    }

    // Validate optional variants before writing anything.
    const variants: { width: number; bytes: Uint8Array }[] = [];
    for (const width of VARIANT_WIDTHS) {
      const v = formData.get(`variant_${width}`);
      if (!v || typeof v === "string") continue;
      if (v.type !== "image/webp") {
        return NextResponse.json({ error: `Variant ${width} must be WebP` }, { status: 400 });
      }
      if (v.size > MAX_VARIANT_BYTES) {
        return NextResponse.json({ error: `Variant ${width} too large` }, { status: 400 });
      }
      const bytes = new Uint8Array(await v.arrayBuffer());
      const size = readWebpSize(bytes);
      if (!size) {
        return NextResponse.json({ error: `Variant ${width} is not a valid WebP` }, { status: 400 });
      }
      if (size.width !== width) {
        return NextResponse.json(
          { error: `Variant ${width} has width ${size.width}, expected ${width}` },
          { status: 400 }
        );
      }
      variants.push({ width, bytes });
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const filePath = folder + "/" + prefix + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8) + "." + ext;

    // Store variants first: a request for __w640/<key> that arrives before the variant exists
    // would be served (and edge-cached for a year) as the original via the fallback.
    const storedVariants: Record<string, string> = {};
    for (const v of variants) {
      const key = `__w${v.width}/` + filePath;
      storedVariants[`w${v.width}`] = await putMediaObject(key, v.bytes, "image/webp");
    }
    const url = await putMediaObject(filePath, bytes, file.type);
    return NextResponse.json({ url, path: filePath, variants: storedVariants });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Internal server error";
    if (message === "Unauthorized") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    return NextResponse.json({ error: "Upload failed", details: message }, { status: 500 });
  }
}
