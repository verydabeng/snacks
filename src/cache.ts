/**
 * Caching, all on free products:
 *  - Shop data: a 30 s in-memory copy per isolate, then the Cache API for 5 minutes.
 *    (The Cache API works on custom domains; on *.workers.dev it silently does nothing.)
 *  - Images: KV, keyed by slug + sku + a hash of the image name, so each photo is fetched from
 *    Drive once and a renamed/replaced photo gets a fresh key automatically.
 */
import type { RawShop } from "./types";

export const SHOP_TTL_SECONDS = 300;
const MEMORY_TTL_MS = 30_000;
export const IMAGE_TTL_SECONDS = 30 * 24 * 3600;

const memory = new Map<string, { at: number; data: RawShop }>();
const cacheUrl = (slug: string) => "https://sheetshop.cache/shop/" + slug;
const edgeCache = (): Cache | null => (typeof caches !== "undefined" ? (caches as unknown as { default: Cache }).default : null);

export async function getCachedShop(slug: string, now: number = Date.now()): Promise<RawShop | null> {
  const m = memory.get(slug);
  if (m && now - m.at < MEMORY_TTL_MS) return m.data;
  const hit = await edgeCache()?.match(cacheUrl(slug));
  if (!hit) return null;
  const data = (await hit.json()) as RawShop;
  memory.set(slug, { at: now, data });
  return data;
}

export async function putCachedShop(slug: string, data: RawShop, now: number = Date.now()): Promise<void> {
  memory.set(slug, { at: now, data });
  const res = new Response(JSON.stringify(data), {
    headers: { "content-type": "application/json", "cache-control": "max-age=" + SHOP_TTL_SECONDS },
  });
  await edgeCache()?.put(cacheUrl(slug), res);
}

export async function purgeShop(slug: string): Promise<void> {
  memory.delete(slug);
  await edgeCache()?.delete(cacheUrl(slug));
}

export const imageKey = (slug: string, sku: string, version: string) => "img:" + slug + ":" + sku + ":" + version;

/** Tests only: forget the in-memory copies. */
export function resetMemoryCache(): void {
  memory.clear();
}
