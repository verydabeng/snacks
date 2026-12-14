/**
 * Route tests: the real Worker handler with an in-memory KV and a fake Apps Script that behaves
 * like Google's (including the 302 on POST). No network.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { handle, type Deps } from "../src/index";
import { resetMemoryCache } from "../src/cache";
import type { Env, RawShop } from "../src/types";
import { FakeKV, demoRaw, fakeCtx } from "./helpers";

const EXEC = "https://script.google.com/macros/s/SELLER/exec";
const SECRET = "0123456789abcdef0123456789abcdef";
const jsonRes = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

/** A stand-in for the seller's deployed Code.gs. */
function fakeScript(raw: RawShop, onOrder: (order: Record<string, unknown>, n: number) => Record<string, unknown> = () => ({ ok: true })) {
  const orders: Record<string, unknown>[] = [];
  const pending = new Map<string, unknown>();
  const calls: string[] = [];
  let posts = 0;
  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const u = new URL(url);
    calls.push((init?.method ?? "GET") + " " + u.pathname + u.search);
    if (init?.method === "POST") {
      const body = JSON.parse(init.body as string) as { secret: string; order: Record<string, unknown> };
      posts++;
      const result = body.secret !== SECRET ? { ok: false, code: "unauthorized", message: "Wrong secret" } : onOrder(body.order, posts);
      if (result.ok) orders.push(body.order);
      const key = "k" + posts;
      pending.set(key, result);
      // Like Google: the POST runs the script, then redirects to where the output waits.
      return new Response(null, { status: 302, headers: { location: "https://script.googleusercontent.com/macros/echo?user_content_key=" + key } });
    }
    if (u.hostname === "script.googleusercontent.com") return jsonRes(pending.get(u.searchParams.get("user_content_key")!));
    if (u.searchParams.get("action") === "image") return jsonRes({ ok: true, mime: "image/jpeg", base64: btoa("JPEGDATA") });
    return jsonRes({ ok: true, ...raw });
  };
  return { fetch, orders, calls, posts: () => posts };
}

let kv: FakeKV;
let env: Env;
let ipCounter = 0;

beforeEach(async () => {
  resetMemoryCache();
  kv = new FakeKV();
  env = { SHOP_KV: kv.asKV() };
  await kv.put("seller:demo", JSON.stringify({ mode: "demo" }));
  await kv.put("demo:data", JSON.stringify(demoRaw()));
  await kv.put("demo:img:PT-L", new Uint8Array([9, 9]), { metadata: { mime: "image/png" } });
  await kv.put("seller:mei", JSON.stringify({ mode: "apps_script", execUrl: EXEC, secret: SECRET }));
});

function sellerRaw(): RawShop {
  const raw = demoRaw();
  raw.tabs.Settings = raw.tabs.Settings.map((r) => (r.key === "whatsapp" ? { ...r, value: "+65 9123 4567" } : r));
  return raw;
}

async function call(path: string, opts: { method?: string; body?: unknown; deps?: Deps; ip?: string } = {}) {
  const ctx = fakeCtx();
  const req = new Request("https://snacks.example" + path, {
    method: opts.method ?? (opts.body ? "POST" : "GET"),
    headers: { "content-type": "application/json", "cf-connecting-ip": opts.ip ?? "10.0.0." + ++ipCounter },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const res = await handle(req, env, ctx, { now: () => new Date("2027-01-20T04:00:00Z"), ...opts.deps });
  await ctx.flush();
  return res;
}

const checkout = { items: { "PT-L": 2 }, name: "Mei", phone: "91234567", fulfilment: "Self pickup", preferredDate: "2027-02-01", notes: "" };

describe("basic routes", () => {
  it("landing page, health, robots", async () => {
    expect(await (await call("/")).text()).toContain("Sheet Shop");
    expect(await (await call("/healthz")).json()).toEqual({ ok: true });
    expect(await (await call("/robots.txt")).text()).toContain("Disallow");
  });
  it("404 for unknown and invalid shops", async () => {
    expect((await call("/nobody")).status).toBe(404);
    expect((await call("/Bad_Slug")).status).toBe(404);
    expect((await call("/demo/nothing-here")).status).toBe(404);
  });
});

describe("demo shop", () => {
  it("renders products, stock badges, deals and image URLs", async () => {
    const res = await call("/demo");
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain("Auntie Mei&#39;s CNY Goodies");
    expect(html).toContain("Demo shop: orders here are not sent to anyone.");
    expect(html).toContain("Sold out");
    expect(html).toContain("Only 5 left");
    expect(html).toMatch(/\/img\/demo\/PT-L\?v=[0-9a-f]{8}/);
    expect(html).toContain("Cookie trio: any 3 of Kueh bangkit, Almond cookies, Peanut cookies for <b>S$48.00</b>");
    expect(html).toContain("Order by 3 Feb 2027");
    expect(html).toContain('<meta name="robots" content="noindex">');
  });
  it("quotes a cart server-side", async () => {
    const res = await call("/demo/quote", { body: { items: { "PT-L": 1, "LL-M": 1 }, fulfilment: "Delivery" } });
    const body = (await res.json()) as { ok: boolean; total: string; lines: { label: string }[]; savings: string };
    expect(body.ok).toBe(true);
    expect(body.total).toBe("S$54.00");
    expect(body.lines[0]!.label).toBe("CNY Duo × 1");
    expect(body.savings).toBe("You save S$4.00");
  });
  it("quote reports stock problems and bad carts", async () => {
    const sold = (await (await call("/demo/quote", { body: { items: { "NG-1": 1 }, fulfilment: "Self pickup" } })).json()) as { messages: string[] };
    expect(sold.messages).toContain("Nian gao (Whole cake, 500 g) is sold out.");
    expect((await call("/demo/quote", { body: { items: { NOPE: 1 } } })).status).toBe(400);
    expect((await call("/demo/quote", { method: "POST" })).status).toBe(400);
  });
  it("accepts an order but only logs it, and offers a WhatsApp share link", async () => {
    const res = await call("/demo/order", { body: checkout });
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, demo: true, total: "S$56.00", shopName: "Auntie Mei's CNY Goodies" });
    expect(body.orderNo).toMatch(/^CNY-[2-9A-Z]{4}$/);
    expect(String(body.whatsappUrl)).toMatch(/^https:\/\/wa\.me\/\?text=/);
    expect(decodeURIComponent(String(body.whatsappUrl))).toContain(String(body.orderNo));
  });
  it("returns field errors", async () => {
    const res = await call("/demo/order", { body: { ...checkout, name: "", phone: "1" } });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { errors: Record<string, string> }).errors).toHaveProperty("phone");
  });
  it("serves demo images from KV", async () => {
    const res = await call("/img/demo/PT-L");
    expect(res.headers.get("content-type")).toBe("image/png");
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([9, 9]);
    expect((await call("/img/demo/NG-1")).status).toBe(404); // product without a photo
  });
});

describe("a real seller (Apps Script)", () => {
  it("fetches the Sheet once, caches it, and refresh drops the cache", async () => {
    const script = fakeScript(sellerRaw());
    const deps = { fetch: script.fetch };
    expect((await call("/mei", { deps })).status).toBe(200);
    await call("/mei", { deps });
    expect(script.calls.filter((c) => c.includes("action=shop"))).toHaveLength(1);
    const r = await call("/mei/refresh", { deps });
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("https://snacks.example/mei");
    await call("/mei", { deps });
    expect(script.calls.filter((c) => c.includes("action=shop"))).toHaveLength(2);
  });

  it("places an order through the POST -> 302 -> GET flow and links WhatsApp to the seller", async () => {
    const script = fakeScript(sellerRaw());
    const res = await call("/mei/order", { body: { ...checkout, items: { "PT-L": 4, "LL-M": 1 }, fulfilment: "Delivery", address: "Blk 123 Tampines St 11", addOns: ["Gift wrap"], discountCode: "earlybird" }, deps: { fetch: script.fetch } });
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, demo: false, total: "S$122.00" });
    expect(String(body.whatsappUrl)).toMatch(/^https:\/\/wa\.me\/6591234567\?text=/);
    expect(script.calls.some((c) => c.startsWith("GET /macros/echo?user_content_key="))).toBe(true);
    expect(script.orders[0]).toMatchObject({
      order_no: body.orderNo, name: "Mei", phone: "91234567", fulfilment: "Delivery", address: "Blk 123 Tampines St 11",
      items: "PT-L x4, LL-M x1 | Bundles: CNY Duo x1 | Add-ons: Gift wrap | Code: EARLYBIRD",
      quantities: { "PT-L": 4, "LL-M": 1 }, subtotal: 130, bundle_savings: 10, addons: 10, discount: 8, delivery_fee: 0, total: 122,
    });
  });

  it("shows the script's stock rejection (the real check under the lock)", async () => {
    const script = fakeScript(sellerRaw(), () => ({ ok: false, code: "insufficient_stock", message: "Only 1 left of Pineapple tarts (Large jar, 50 pcs)." }));
    const res = await call("/mei/order", { body: checkout, deps: { fetch: script.fetch } });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("Only 1 left");
  });

  it("rolls a new order number when the script reports a duplicate", async () => {
    const script = fakeScript(sellerRaw(), (_o, n) => (n === 1 ? { ok: false, code: "duplicate_order_no", message: "dup" } : { ok: true }));
    const res = await call("/mei/order", { body: checkout, deps: { fetch: script.fetch } });
    expect(res.status).toBe(200);
    expect(script.posts()).toBe(2);
  });

  it("pre-checks stock from cached data without calling the script", async () => {
    const script = fakeScript(sellerRaw());
    const res = await call("/mei/order", { body: { ...checkout, items: { "PN-M": 6 } }, deps: { fetch: script.fetch } });
    expect(res.status).toBe(409);
    expect(script.posts()).toBe(0);
  });

  it("honeypot: pretends success but writes nothing", async () => {
    const script = fakeScript(sellerRaw());
    const res = await call("/mei/order", { body: { ...checkout, website: "http://spam" }, deps: { fetch: script.fetch } });
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
    expect(script.posts()).toBe(0);
  });

  it("rate limits orders per IP", async () => {
    const script = fakeScript(sellerRaw());
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await call("/mei/order", { body: checkout, deps: { fetch: script.fetch }, ip: "203.0.113.9" })).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it("closes the shop after cutoff_date (Singapore time)", async () => {
    const script = fakeScript(sellerRaw());
    const deps = { fetch: script.fetch, now: () => new Date("2027-02-03T16:00:00Z") }; // 4 Feb 00:00 SGT
    expect(await (await call("/mei", { deps })).text()).toContain("Orders are closed");
    expect((await call("/mei/order", { body: checkout, deps })).status).toBe(403);
    const open = { fetch: script.fetch, now: () => new Date("2027-02-03T15:59:00Z") };
    expect(await (await call("/mei", { deps: open })).text()).not.toContain("Orders are closed");
  });

  it("shows the seller a list of problems in their Sheet", async () => {
    const raw = sellerRaw();
    raw.tabs.Tiers = [{ sku: "PT-XL", min_qty: 3, unit_price: 20, _row: 3 }];
    const res = await call("/mei", { deps: { fetch: fakeScript(raw).fetch } });
    expect(res.status).toBe(500);
    expect(await res.text()).toContain("Tiers row 3: unknown sku PT-XL");
    expect((await call("/mei/quote", { body: { items: {} }, deps: { fetch: fakeScript(raw).fetch } })).status).toBe(503);
  });

  it("explains when the script can't be reached", async () => {
    const deps = { fetch: async () => new Response("<html>Sign in to continue</html>") };
    const res = await call("/mei", { deps });
    expect(res.status).toBe(502);
    expect(await res.text()).toContain("access &#39;Anyone&#39;");
  });

  it("reports a secret mismatch", async () => {
    await kv.put("seller:mei", JSON.stringify({ mode: "apps_script", execUrl: EXEC, secret: "wrong-secret-0000000000" }));
    const res = await call("/mei/order", { body: checkout, deps: { fetch: fakeScript(sellerRaw()).fetch } });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toContain("secret");
  });

  it("proxies a Drive photo once, then serves it from KV", async () => {
    const script = fakeScript(sellerRaw());
    const first = await call("/img/mei/PT-L", { deps: { fetch: script.fetch } });
    expect(first.headers.get("content-type")).toBe("image/jpeg");
    expect(await first.text()).toBe("JPEGDATA");
    expect([...kv.store.keys()].some((k) => k.startsWith("img:mei:PT-L:"))).toBe(true);
    const second = await call("/img/mei/PT-L", { deps: { fetch: script.fetch } });
    expect(await second.text()).toBe("JPEGDATA");
    expect(script.calls.filter((c) => c.includes("action=image"))).toHaveLength(1);
    expect((await call("/img/mei/NOPE", { deps: { fetch: script.fetch } })).status).toBe(404);
  });

  it("hot-links plain https photo URLs instead of proxying them", async () => {
    const raw = sellerRaw();
    raw.tabs.Products[0]!.image = "https://images.example.com/tarts.jpg";
    const html = await (await call("/mei", { deps: { fetch: fakeScript(raw).fetch } })).text();
    expect(html).toContain('src="https://images.example.com/tarts.jpg"');
  });
});
