import { createLazyD1Client, type D1Client } from "@/lib/d1/client";

export async function createClient(): Promise<D1Client> {
  return createLazyD1Client();
}

export function createAdminClient(): D1Client {
  return createLazyD1Client();
}
