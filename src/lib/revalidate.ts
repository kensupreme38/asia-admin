import { getD1 } from "@/lib/d1/client";

export async function triggerWebRevalidate(slug?: string): Promise<void> {
  // 1. Directly purge/stale D1 page_cache (both apps share the same D1 database)
  try {
    const db = await getD1();
    if (slug) {
      await db.prepare("DELETE FROM page_cache WHERE cache_key LIKE ?").bind(`%/${slug}`).run();
      await db
        .prepare(
          "UPDATE page_cache SET is_stale = 1 WHERE cache_key IN ('/', '/vi', '/zh', '/id', '/ja', '/ko', '/ru', '/th', '/sitemap.xml') OR cache_key LIKE '%-nightlife%' OR cache_key LIKE '/countries/%' OR cache_key LIKE '/categories/%'"
        )
        .run();
    } else {
      await db.prepare("UPDATE page_cache SET is_stale = 1").run();
    }
  } catch (err) {
    console.warn("Direct D1 page_cache invalidation failed:", err);
  }

  // 2. Also notify public web /api/revalidate for Next.js internal cache (best-effort)
  const baseUrl = process.env.PUBLIC_WEB_URL;
  const secret = process.env.REVALIDATE_SECRET;
  if (!baseUrl || !secret) return;
  try {
    await fetch(`${baseUrl.replace(/\/+$/, "")}/api/revalidate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-revalidate-secret": secret,
      },
      body: JSON.stringify({ slug }),
    });
  } catch (err) {
    console.warn("Web revalidation HTTP request failed:", err);
  }
}
