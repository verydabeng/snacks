/**
 * Sheet Shop Worker: one Worker, many sellers.
 *
 *   GET  /                    landing page
 *   GET  /{slug}              the seller's shop (products from their Sheet, cached ~5 min)
 *   GET  /{slug}/refresh      drop the cache after the seller edits the Sheet
 *   POST /{slug}/quote        price a cart (JSON) - the browser never does pricing itself
 *   POST /{slug}/order        validate, price, and append the order to the seller's Sheet
 *   GET  /img/{slug}/{sku}    product photo, fetched once from the seller's Drive and kept in KV
 *   GET  /healthz             liveness
 */
import type { Env, RawShop, Shop } from "./types";
import { backendFor, parseSellerConfig, BackendError, type FetchFn, type SellerBackend } from "./backend";
import { getCachedShop, putCachedShop, purgeShop, imageKey, IMAGE_TTL_SECONDS } from "./cache";
import { validateShop } from "./validate";
import { priceOrder, stockProblems, summaryLines, PricingError, type Breakdown } from "./pricing";
import { parseCart, parseCheckout, toPayload, whatsappMessage } from "./order";
import { makeOrderNo } from "./orderno";
import { whatsappLink } from "./whatsapp";
import { formatMoney } from "./money";
import { html, landingPage, messagePage, problemsPage, shopPage } from "./html";
import { RateLimiter } from "./ratelimit";
import { isClosed, isValidSlug, shortHash, todayIn } from "./util";

/** Per-isolate limits: generous for people, annoying for scripts. */
const orderLimiter = new RateLimiter(5, 10 * 60_000);
const quoteLimiter = new RateLimiter(120, 60_000);

/** Options a test can override (fetch for the mocked Apps Script, clock, randomness). */
export interface Deps {
  fetch?: FetchFn;
  now?: () => Date;
  random?: (n: number) => Uint8Array;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

type Loaded =
  | { kind: "ok"; shop: Shop; backend: SellerBackend }
  | { kind: "missing" }
  | { kind: "problems"; problems: string[] }
  | { kind: "error"; message: string };

/** Look up the seller, fetch (or reuse cached) Sheet data, and validate it. */
async function loadShop(env: Env, slug: string, deps: Deps, ctx: ExecutionContext): Promise<Loaded> {
  const config = parseSellerConfig(await env.SHOP_KV.get("seller:" + slug, "json"));
  if (!config) return { kind: "missing" };
  const backend = backendFor(config, env.SHOP_KV, deps.fetch);
  let raw: RawShop | null = await getCachedShop(slug);
  if (!raw) {
    try {
      raw = await backend.getShop();
    } catch (e) {
      return { kind: "error", message: e instanceof BackendError ? e.message : "Couldn't reach the shop's Google Sheet." };
    }
    ctx.waitUntil(putCachedShop(slug, raw));
  }
  const result = validateShop(raw);
  return result.ok ? { kind: "ok", shop: result.shop, backend } : { kind: "problems", problems: result.problems };
}

/** Breakdown -> what the browser shows. */
function presentBreakdown(b: Breakdown) {
  const saved = b.bundleSavings + b.tierSavings + b.discountTotal + (b.fulfilment?.waived ? b.fulfilment.fee : 0);
  return {
    lines: summaryLines(b),
    total: formatMoney(b.total),
    savings: saved > 0 ? "You save " + formatMoney(saved) : "",
    messages: b.messages,
  };
}

async function readJsonBody(req: Request): Promise<Record<string, unknown> | null> {
  if (Number(req.headers.get("content-length") ?? 0) > 20_000) return null;
  try {
    const v: unknown = await req.json();
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function handleQuote(req: Request, loaded: Extract<Loaded, { kind: "ok" }>, ip: string): Promise<Response> {
  if (!quoteLimiter.allow(ip)) return json({ ok: false, error: "Too many requests, please slow down." }, 429);
  const body = await readJsonBody(req);
  if (!body) return json({ ok: false, error: "Bad request." }, 400);
  try {
    const b = priceOrder(loaded.shop, parseCart(body));
    const stock = stockProblems(loaded.shop, b.quantities);
    return json({ ok: true, ...presentBreakdown(b), messages: [...stock, ...b.messages] });
  } catch (e) {
    if (e instanceof PricingError) return json({ ok: false, error: e.message }, 400);
    throw e;
  }
}

async function handleOrder(req: Request, slug: string, loaded: Extract<Loaded, { kind: "ok" }>, ip: string, deps: Deps, ctx: ExecutionContext): Promise<Response> {
  const { shop, backend } = loaded;
  const today = todayIn("Asia/Singapore", deps.now?.());
  if (isClosed(shop.settings.cutoffDate, today)) return json({ ok: false, error: "Sorry, orders are closed." }, 403);
  if (!orderLimiter.allow(ip)) return json({ ok: false, error: "Too many orders from your connection. Please try again later." }, 429);
  const body = await readJsonBody(req);
  if (!body) return json({ ok: false, error: "Bad request." }, 400);

  const parsed = parseCheckout(body, shop, today);
  if (!parsed.ok) return json({ ok: false, errors: parsed.errors }, 400);
  const form = parsed.form;

  let b: Breakdown;
  try {
    b = priceOrder(shop, form);
  } catch (e) {
    if (e instanceof PricingError) return json({ ok: false, error: e.message }, 400);
    throw e;
  }
  const shown = presentBreakdown(b);
  const result = (orderNo: string) => ({
    ok: true,
    orderNo,
    shopName: shop.settings.shopName,
    demo: backend.demo,
    ...shown,
    whatsappUrl: shop.settings.whatsapp
      ? whatsappLink(shop.settings.whatsapp, whatsappMessage(shop, orderNo, form, shown.lines))
      : backend.demo // the demo has no real seller, so let the visitor pick any chat to try it
        ? "https://wa.me/?text=" + encodeURIComponent(whatsappMessage(shop, orderNo, form, shown.lines))
        : null,
  });

  // Honeypot filled in: a bot. Pretend it worked so it doesn't retry, but write nothing.
  if (form.website) return json(result(makeOrderNo(shop.settings.orderPrefix, deps.random)));

  const stock = stockProblems(shop, b.quantities);
  if (stock.length) return json({ ok: false, error: stock.join(" ") }, 409);

  // Order numbers are random; on the (very unlikely) clash the script rejects and we roll again.
  for (let attempt = 0; attempt < 3; attempt++) {
    const orderNo = makeOrderNo(shop.settings.orderPrefix, deps.random);
    let saved;
    try {
      saved = await backend.placeOrder(toPayload(orderNo, form, b));
    } catch (e) {
      return json({ ok: false, error: e instanceof BackendError ? "The shop's Sheet didn't respond. Please try again in a minute." : "Something went wrong." }, 502);
    }
    if (saved.ok) {
      if (!backend.demo) ctx.waitUntil(purgeShop(slug)); // stock changed: next page view re-reads the Sheet
      return json(result(orderNo));
    }
    if (saved.code === "duplicate_order_no") continue;
    if (saved.code === "insufficient_stock") {
      ctx.waitUntil(purgeShop(slug));
      return json({ ok: false, error: saved.message }, 409);
    }
    console.error("order rejected for " + slug + ": " + saved.code + " " + saved.message);
    return json({ ok: false, error: saved.code === "unauthorized" ? "This shop isn't set up correctly yet (secret mismatch)." : saved.message }, 502);
  }
  return json({ ok: false, error: "Please try again." }, 503);
}

async function handleImage(env: Env, slug: string, sku: string, loaded: Extract<Loaded, { kind: "ok" }>, ctx: ExecutionContext): Promise<Response> {
  const product = loaded.shop.products.find((p) => p.sku === sku);
  if (!product || !product.image) return new Response("Not found", { status: 404 });
  const headers = { "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff" };

  if (loaded.backend.demo) {
    const img = await loaded.backend.getImage(sku);
    return img ? new Response(img.bytes, { headers: { ...headers, "content-type": img.mime } }) : new Response("Not found", { status: 404 });
  }

  const key = imageKey(slug, sku, shortHash(product.image));
  const cached = await env.SHOP_KV.getWithMetadata<{ mime: string }>(key, "arrayBuffer");
  if (cached.value && cached.metadata) return new Response(cached.value, { headers: { ...headers, "content-type": cached.metadata.mime } });

  let img;
  try {
    img = await loaded.backend.getImage(sku);
  } catch {
    img = null;
  }
  if (!img) return new Response("Image unavailable", { status: 404, headers: { "cache-control": "max-age=60" } });
  ctx.waitUntil(env.SHOP_KV.put(key, img.bytes, { metadata: { mime: img.mime }, expirationTtl: IMAGE_TTL_SECONDS }));
  return new Response(img.bytes, { headers: { ...headers, "content-type": img.mime } });
}

export async function handle(req: Request, env: Env, ctx: ExecutionContext, deps: Deps = {}): Promise<Response> {
  const url = new URL(req.url);
  const parts = url.pathname.split("/").filter(Boolean).map((p) => decodeURIComponent(p));
  const ip = req.headers.get("cf-connecting-ip") ?? "local";

  if (parts.length === 0) return html(landingPage());
  if (parts[0] === "healthz") return json({ ok: true });
  if (parts[0] === "robots.txt") return new Response("User-agent: *\nDisallow: /\n", { headers: { "content-type": "text/plain" } });

  const isImage = parts[0] === "img";
  const slug = (isImage ? parts[1] : parts[0]) ?? "";
  const action = isImage ? "img" : (parts[1] ?? "");
  if (!isValidSlug(slug)) return messagePage("Shop not found", "There's no shop at this address.", 404);

  if (action === "refresh") {
    await purgeShop(slug);
    return Response.redirect(url.origin + "/" + slug, 302);
  }

  const loaded = await loadShop(env, slug, deps, ctx);
  if (loaded.kind === "missing") return messagePage("Shop not found", "There's no shop at this address.", 404);
  if (loaded.kind === "error") {
    return action === "" ? messagePage("Shop unavailable", loaded.message + " Please try again shortly.", 502) : json({ ok: false, error: loaded.message }, 502);
  }
  if (loaded.kind === "problems") {
    return action === "" ? html(problemsPage(slug, loaded.problems), 500) : json({ ok: false, error: "This shop is being set up." }, 503);
  }

  if (action === "" && req.method === "GET") {
    const today = todayIn("Asia/Singapore", deps.now?.());
    const page = shopPage(loaded.shop, slug, { demo: loaded.backend.demo, closed: isClosed(loaded.shop.settings.cutoffDate, today), today });
    return html(page, 200, { "cache-control": "no-store" });
  }
  if (action === "quote" && req.method === "POST") return handleQuote(req, loaded, ip);
  if (action === "order" && req.method === "POST") return handleOrder(req, slug, loaded, ip, deps, ctx);
  if (action === "img" && req.method === "GET" && parts[2]) return handleImage(env, slug, parts[2], loaded, ctx);
  return messagePage("Not found", "Nothing here.", 404);
}

export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handle(req, env, ctx).catch((e: unknown) => {
      console.error(e);
      return messagePage("Something went wrong", "Please try again in a moment.", 500);
    });
  },
} satisfies ExportedHandler<Env>;
