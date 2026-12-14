import { describe, expect, it, vi } from "vitest";
import { AppsScriptBackend, BackendError, DemoBackend, base64ToBytes, parseSellerConfig, type OrderPayload } from "../src/backend";
import { FakeKV } from "./helpers";

const EXEC = "https://script.google.com/macros/s/ABC/exec";
const jsonRes = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });
const order = { order_no: "CNY-ABCD", quantities: { A: 1 } } as unknown as OrderPayload;

describe("AppsScriptBackend.getShop", () => {
  it("GETs ?action=shop and returns tabs + remaining", async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => jsonRes({ ok: true, tabs: { Settings: [], Products: [] }, remaining: { A: 2 } }));
    const b = new AppsScriptBackend(EXEC, "s".repeat(32), fetchFn);
    expect(await b.getShop()).toEqual({ tabs: { Settings: [], Products: [] }, remaining: { A: 2 } });
    expect(fetchFn.mock.calls[0]![0]).toBe(EXEC + "?action=shop");
  });
  it("explains Google's HTML sign-in page (access not set to Anyone)", async () => {
    const b = new AppsScriptBackend(EXEC, "s", async () => new Response("<html>Sign in</html>", { status: 200 }));
    await expect(b.getShop()).rejects.toThrow(/access 'Anyone'/);
  });
  it("reports HTTP errors and script errors", async () => {
    await expect(new AppsScriptBackend(EXEC, "s", async () => new Response("x", { status: 500 })).getShop()).rejects.toThrow(BackendError);
    await expect(new AppsScriptBackend(EXEC, "s", async () => jsonRes({ ok: false, message: "Boom" })).getShop()).rejects.toThrow("Boom");
    await expect(new AppsScriptBackend(EXEC, "s", async () => new Response("plain")).getShop()).rejects.toThrow(/isn't JSON/);
  });
});

describe("AppsScriptBackend.placeOrder: the 302 dance", () => {
  it("POSTs with redirect manual, then GETs the Location to read the result", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchFn = async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (calls.length === 1) return new Response(null, { status: 302, headers: { location: "https://script.googleusercontent.com/macros/echo?user_content_key=XYZ" } });
      return jsonRes({ ok: true });
    };
    const b = new AppsScriptBackend(EXEC, "secret-secret-secret", fetchFn);
    expect(await b.placeOrder(order)).toEqual({ ok: true });
    expect(calls[0]!.init).toMatchObject({ method: "POST", redirect: "manual" });
    expect(JSON.parse(calls[0]!.init!.body as string)).toEqual({ action: "order", secret: "secret-secret-secret", order });
    expect(calls[1]!.url).toBe("https://script.googleusercontent.com/macros/echo?user_content_key=XYZ");
    expect(calls[1]!.init!.method).toBe("GET");
  });
  it("resolves a relative Location", async () => {
    const urls: string[] = [];
    const b = new AppsScriptBackend(EXEC, "s", async (url) => {
      urls.push(url);
      return urls.length === 1 ? new Response(null, { status: 302, headers: { location: "/macros/echo?k=1" } }) : jsonRes({ ok: true });
    });
    await b.placeOrder(order);
    expect(urls[1]).toBe("https://script.google.com/macros/echo?k=1");
  });
  it("works if the runtime answers directly without a redirect", async () => {
    expect(await new AppsScriptBackend(EXEC, "s", async () => jsonRes({ ok: true })).placeOrder(order)).toEqual({ ok: true });
  });
  it("passes through the script's rejection codes", async () => {
    const b = (body: unknown) => new AppsScriptBackend(EXEC, "s", async () => jsonRes(body));
    expect(await b({ ok: false, code: "insufficient_stock", message: "Only 2 left" }).placeOrder(order)).toEqual({ ok: false, code: "insufficient_stock", message: "Only 2 left" });
    expect(await b({ ok: false, code: "unauthorized", message: "Wrong secret" }).placeOrder(order)).toMatchObject({ code: "unauthorized" });
    expect(await b({ ok: false, code: "weird" }).placeOrder(order)).toMatchObject({ code: "error", message: "The order couldn't be saved." });
  });
  it("fails clearly on a redirect without Location", async () => {
    await expect(new AppsScriptBackend(EXEC, "s", async () => new Response(null, { status: 302 })).placeOrder(order)).rejects.toThrow(/location/);
  });
});

describe("AppsScriptBackend.getImage", () => {
  it("decodes base64 into bytes", async () => {
    const b = new AppsScriptBackend(EXEC, "s", async (url) => {
      expect(url).toBe(EXEC + "?action=image&sku=PT-L");
      return jsonRes({ ok: true, mime: "image/png", base64: btoa("\x89PNG") });
    });
    const img = await b.getImage("PT-L");
    expect(img!.mime).toBe("image/png");
    expect([...img!.bytes]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });
  it("refuses non-images and missing files", async () => {
    expect(await new AppsScriptBackend(EXEC, "s", async () => jsonRes({ ok: true, mime: "text/html", base64: "" })).getImage("A")).toBeNull();
    expect(await new AppsScriptBackend(EXEC, "s", async () => jsonRes({ ok: false })).getImage("A")).toBeNull();
  });
  it("base64ToBytes round-trips", () => expect([...base64ToBytes(btoa("abc"))]).toEqual([97, 98, 99]));
});

describe("DemoBackend", () => {
  it("reads data and images from KV and only logs orders", async () => {
    const kv = new FakeKV();
    await kv.put("demo:data", JSON.stringify({ tabs: { Settings: [], Products: [] } }));
    await kv.put("demo:img:A", new Uint8Array([1, 2]), { metadata: { mime: "image/jpeg" } });
    const logs: string[] = [];
    const b = new DemoBackend(kv.asKV(), (m) => logs.push(m));
    expect((await b.getShop()).tabs.Products).toEqual([]);
    expect([...(await b.getImage("A"))!.bytes]).toEqual([1, 2]);
    expect(await b.getImage("B")).toBeNull();
    const putsBefore = kv.puts;
    expect(await b.placeOrder({ ...order, items: "A x1", total: 10 } as OrderPayload)).toEqual({ ok: true });
    expect(kv.puts).toBe(putsBefore);
    expect(logs[0]).toContain("[demo order] CNY-ABCD");
  });
  it("errors clearly when demo data is missing", async () => {
    await expect(new DemoBackend(new FakeKV().asKV()).getShop()).rejects.toThrow(/Demo data is missing/);
  });
});

describe("parseSellerConfig", () => {
  it("accepts demo and well-formed Apps Script configs only", () => {
    expect(parseSellerConfig({ mode: "demo" })).toEqual({ mode: "demo" });
    expect(parseSellerConfig({ execUrl: EXEC, secret: "x".repeat(16) })).toEqual({ mode: "apps_script", execUrl: EXEC, secret: "x".repeat(16) });
    expect(parseSellerConfig({ execUrl: "https://evil.example/exec", secret: "x".repeat(16) })).toBeNull();
    expect(parseSellerConfig({ execUrl: EXEC, secret: "short" })).toBeNull();
    expect(parseSellerConfig(null)).toBeNull();
  });
});
