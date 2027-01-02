"use client";

/**
 * Browser-side image preparation for admin uploads.
 *
 * Produces the same responsive variants the migrated images already have:
 *   __w640/<key>   WebP, 640px wide  (quality ~0.76)
 *   __w1080/<key>  WebP, 1080px wide (quality ~0.80)
 * A variant is only produced when the source is strictly wider (never upscaled).
 * All resizing happens on the admin's device (canvas), so the Worker only stores bytes.
 */

export const VARIANT_WIDTHS = [640, 1080] as const;
export type VariantWidth = (typeof VARIANT_WIDTHS)[number];

/** Large originals (e.g. phone photos) are downscaled to this width and stored as WebP. */
export const MAX_ORIGINAL_WIDTH = 1920;
const ORIGINAL_WEBP_QUALITY = 0.85;
const VARIANT_QUALITY: Record<VariantWidth, number> = { 640: 0.76, 1080: 0.8 };

export interface PreparedVariant {
  width: VariantWidth;
  blob: Blob;
}

export interface PreparedUpload {
  /** File to store as the original (may be a normalized WebP). */
  file: Blob;
  fileName: string;
  variants: PreparedVariant[];
  sourceWidth: number;
  sourceHeight: number;
  normalized: boolean;
}

const RASTER_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

async function decode(file: Blob): Promise<ImageBitmap> {
  // "from-image" applies the EXIF orientation so phone photos are not stored sideways.
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return await createImageBitmap(file);
  }
}

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;

function makeCanvas(w: number, h: number): AnyCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

async function canvasToBlob(canvas: AnyCanvas, type: string, quality: number): Promise<Blob> {
  if (typeof OffscreenCanvas !== "undefined" && canvas instanceof OffscreenCanvas) {
    return canvas.convertToBlob({ type, quality });
  }
  return new Promise<Blob>((resolve, reject) => {
    (canvas as HTMLCanvasElement).toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Canvas encoding failed"))),
      type,
      quality
    );
  });
}

async function resizeToWidth(
  bitmap: ImageBitmap,
  targetWidth: number,
  type: string,
  quality: number
): Promise<Blob> {
  const w = Math.min(targetWidth, bitmap.width);
  const h = Math.max(1, Math.round((bitmap.height * w) / bitmap.width));
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext("2d", { alpha: true }) as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  if (!ctx) throw new Error("Canvas 2D not available");
  // Canvas starts fully transparent, so PNG/WebP alpha (logos) is preserved.
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  // Step down by halves for large reductions to avoid aliasing.
  let curW = bitmap.width;
  let curH = bitmap.height;
  let source: CanvasImageSource = bitmap;
  while (curW / 2 >= w * 1.0 && curW > w * 2) {
    const halfW = Math.max(w, Math.round(curW / 2));
    const halfH = Math.max(1, Math.round((curH * halfW) / curW));
    const half = makeCanvas(halfW, halfH);
    const hctx = half.getContext("2d", { alpha: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!hctx) break;
    hctx.imageSmoothingEnabled = true;
    hctx.imageSmoothingQuality = "high";
    hctx.drawImage(source, 0, 0, halfW, halfH);
    source = half as CanvasImageSource;
    curW = halfW;
    curH = halfH;
  }
  ctx.drawImage(source, 0, 0, w, h);
  const blob = await canvasToBlob(canvas, type, quality);
  if (blob.type !== type) throw new Error(`Browser cannot encode ${type}`);
  return blob;
}

function replaceExt(name: string, ext: string): string {
  return name.replace(/\.[a-z0-9]+$/i, "") + "." + ext;
}

/**
 * Prepare an image for upload. Never throws for unsupported formats: GIF/SVG/AVIF and
 * undecodable files are returned unchanged (no variants), so the upload still works.
 */
export async function prepareImageUpload(file: File): Promise<PreparedUpload> {
  const unchanged: PreparedUpload = {
    file,
    fileName: file.name,
    variants: [],
    sourceWidth: 0,
    sourceHeight: 0,
    normalized: false,
  };
  if (!RASTER_TYPES.has(file.type) || typeof createImageBitmap === "undefined") return unchanged;

  let bitmap: ImageBitmap;
  try {
    bitmap = await decode(file);
  } catch {
    return unchanged;
  }

  try {
    const sourceWidth = bitmap.width;
    const sourceHeight = bitmap.height;

    // Normalize very wide originals (desktop requests load the original).
    let outFile: Blob = file;
    let outName = file.name;
    let normalized = false;
    let basis: ImageBitmap = bitmap;
    if (sourceWidth > MAX_ORIGINAL_WIDTH) {
      try {
        const webp = await resizeToWidth(bitmap, MAX_ORIGINAL_WIDTH, "image/webp", ORIGINAL_WEBP_QUALITY);
        // Keep the original bytes if re-encoding did not save anything (e.g. already optimized).
        if (webp.size < file.size) {
          outFile = webp;
          outName = replaceExt(file.name, "webp");
          normalized = true;
        }
      } catch {
        /* keep original */
      }
    }

    const variants: PreparedVariant[] = [];
    for (const width of VARIANT_WIDTHS) {
      if (basis.width <= width) continue; // never upscale; skip if not wider
      try {
        const blob = await resizeToWidth(basis, width, "image/webp", VARIANT_QUALITY[width]);
        variants.push({ width, blob });
      } catch {
        /* variant skipped; the web falls back to the original */
      }
    }
    return { file: outFile, fileName: outName, variants, sourceWidth, sourceHeight, normalized };
  } finally {
    bitmap.close?.();
  }
}

/**
 * Upload an image (plus browser-generated variants) through /api/admin/media/upload.
 */
export async function uploadImageWithVariants(
  file: File,
  opts: { folder: string; prefix: string }
): Promise<{ url: string; path: string; variants?: Record<string, string>; prepared: PreparedUpload }> {
  const prepared = await prepareImageUpload(file);
  if (prepared.file.size > 5 * 1024 * 1024) {
    throw new Error("Image is still larger than 5MB after resizing");
  }
  const fd = new FormData();
  fd.append("file", prepared.file, prepared.fileName);
  fd.append("folder", opts.folder);
  fd.append("prefix", opts.prefix);
  for (const v of prepared.variants) {
    fd.append(`variant_${v.width}`, v.blob, `w${v.width}.webp`);
  }
  const res = await fetch("/api/admin/media/upload", { method: "POST", body: fd });
  const result = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(result.error || "Upload failed");
  return { ...result, prepared };
}
