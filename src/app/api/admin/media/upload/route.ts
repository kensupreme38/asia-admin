import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { requireAuth } from "@/lib/auth/session";

export const runtime = "nodejs";

const EXT_BY_TYPE: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "image/avif": "avif",
};

/** Only allow simple folder paths such as "venues" or "venues/my-ktv". */
function sanitizeFolder(raw: string): string | null {
  const normalized = raw.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normalized) return "uploads";
  if (normalized.includes("..")) return null;
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length > 3) return null;
  if (!segments.every((s) => /^[a-z0-9][a-z0-9-]*$/i.test(s))) return null;
  return segments.join("/");
}

/** Upload an image to the public admin-media bucket and return its public URL. */
export async function POST(request: NextRequest) {
  try {
    await requireAuth();

    const supabase = createAdminClient();
    if (!supabase) {
      return NextResponse.json({ error: "Service role key required for media upload" }, { status: 500 });
    }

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

    const buffer = Buffer.from(await file.arrayBuffer());
    const filePath = folder + "/" + prefix + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8) + "." + ext;

    const { error } = await supabase.storage.from("admin-media").upload(filePath, buffer, {
      contentType: file.type,
      upsert: false,
    });
    if (error) {
      return NextResponse.json({ error: "Upload failed", details: error.message }, { status: 500 });
    }

    const { data: urlData } = supabase.storage.from("admin-media").getPublicUrl(filePath);
    return NextResponse.json({ url: urlData.publicUrl, path: filePath });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Internal server error";
    if (message === "Unauthorized") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
