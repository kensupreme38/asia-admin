export async function triggerWebRevalidate(slug?: string): Promise<void> {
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
    console.warn("Web revalidation request failed:", err);
  }
}
