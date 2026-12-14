/**
 * Where a seller's data lives. Two implementations behind one interface:
 *  - AppsScriptBackend: the seller's own Google Sheet, via the Apps Script web app they deployed.
 *  - DemoBackend:       sample data in KV, so /demo works without anyone's Google account.
 */
import type { RawShop, SellerConfig } from "./types";

/** What the Worker sends to the Sheet for one order (money already in dollars for the cells). */
export interface OrderPayload {
  order_no: string;
  name: string;
  phone: string;
  fulfilment: string;
  address: string;
  preferred_date: string;
  /** "PT-L x3, LL-M x1 | Bundles: CNY Duo x1 | Add-ons: Gift wrap | Code: EARLYBIRD" */
  items: string;
  /** sku -> units, re-checked against stock by the script under a lock. */
  quantities: Record<string, number>;
  subtotal: number;
  bundle_savings: number;
  addons: number;
  discount: number;
  delivery_fee: number;
  total: number;
  customer_notes: string;
}

export type PlaceOrderResult =
  | { ok: true }
  | { ok: false; code: "insufficient_stock" | "duplicate_order_no" | "unauthorized" | "error"; message: string };

export interface ImageData { mime: string; bytes: Uint8Array }

export interface SellerBackend {
  readonly demo: boolean;
  getShop(): Promise<RawShop>;
  placeOrder(order: OrderPayload): Promise<PlaceOrderResult>;
  getImage(sku: string): Promise<ImageData | null>;
}

/** Something went wrong talking to the seller's script; message is safe to show the seller. */
export class BackendError extends Error {}

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 20_000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Read an Apps Script response as JSON, turning Google's HTML sign-in/error pages into clear errors. */
async function readJson(res: Response): Promise<Record<string, unknown>> {
  const body = await res.text();
  if (!res.ok) throw new BackendError("The seller's Apps Script answered HTTP " + res.status + ".");
  try {
    const data: unknown = JSON.parse(body);
    if (data && typeof data === "object") return data as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  if (/<html/i.test(body)) {
    throw new BackendError("The seller's Apps Script returned a web page instead of data. Check it is deployed as a web app with access 'Anyone'.");
  }
  throw new BackendError("The seller's Apps Script returned something that isn't JSON.");
}

export class AppsScriptBackend implements SellerBackend {
  readonly demo = false;
  constructor(private readonly execUrl: string, private readonly secret: string, private readonly fetchFn: FetchFn = (i, init) => fetch(i, init)) {}

  private async get(params: Record<string, string>): Promise<Record<string, unknown>> {
    const url = new URL(this.execUrl);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    // GET redirects (script.google.com -> script.googleusercontent.com) are safe to follow automatically.
    const res = await this.fetchFn(url.toString(), { redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
    return readJson(res);
  }

  /**
   * Apps Script answers a POST with a 302 to script.googleusercontent.com, where the result waits.
   * The script has already run by then, so the follow-up must be a GET. We do it by hand
   * (redirect: "manual") so the behaviour is explicit and testable rather than runtime-dependent.
   */
  private async post(body: unknown): Promise<Record<string, unknown>> {
    const res = await this.fetchFn(this.execUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) throw new BackendError("The seller's Apps Script redirected without a location.");
      const next = await this.fetchFn(new URL(location, this.execUrl).toString(), { method: "GET", redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
      return readJson(next);
    }
    return readJson(res);
  }

  async getShop(): Promise<RawShop> {
    const data = await this.get({ action: "shop" });
    if (data.ok !== true || typeof data.tabs !== "object") throw new BackendError(String(data.message ?? "The seller's Apps Script didn't return shop data."));
    return { tabs: data.tabs as RawShop["tabs"], remaining: (data.remaining ?? {}) as Record<string, number> };
  }

  async placeOrder(order: OrderPayload): Promise<PlaceOrderResult> {
    const data = await this.post({ action: "order", secret: this.secret, order });
    if (data.ok === true) return { ok: true };
    const code = data.code;
    const known = ["insufficient_stock", "duplicate_order_no", "unauthorized"] as const;
    return {
      ok: false,
      code: known.find((c) => c === code) ?? "error",
      message: typeof data.message === "string" ? data.message : "The order couldn't be saved.",
    };
  }

  async getImage(sku: string): Promise<ImageData | null> {
    const data = await this.get({ action: "image", sku });
    if (data.ok !== true || typeof data.base64 !== "string" || typeof data.mime !== "string") return null;
    if (!data.mime.startsWith("image/")) return null;
    const bytes = base64ToBytes(data.base64);
    return bytes.length > MAX_IMAGE_BYTES ? null : { mime: data.mime, bytes };
  }
}

/** KV keys used by the demo seller. */
export const DEMO_DATA_KEY = "demo:data";
export const demoImageKey = (sku: string) => "demo:img:" + sku;

export class DemoBackend implements SellerBackend {
  readonly demo = true;
  constructor(private readonly kv: KVNamespace, private readonly log: (msg: string) => void = console.log) {}

  async getShop(): Promise<RawShop> {
    const data = await this.kv.get<RawShop>(DEMO_DATA_KEY, "json");
    if (!data) throw new BackendError("Demo data is missing from KV (key " + DEMO_DATA_KEY + ").");
    return data;
  }

  /** Demo orders are accepted but only logged: nothing is stored and nobody is contacted. */
  async placeOrder(order: OrderPayload): Promise<PlaceOrderResult> {
    this.log("[demo order] " + order.order_no + " " + order.items + " total " + order.total);
    return { ok: true };
  }

  async getImage(sku: string): Promise<ImageData | null> {
    const { value, metadata } = await this.kv.getWithMetadata<{ mime?: string }>(demoImageKey(sku), "arrayBuffer");
    if (!value) return null;
    return { mime: metadata?.mime ?? "image/jpeg", bytes: new Uint8Array(value) };
  }
}

export function backendFor(config: SellerConfig, kv: KVNamespace, fetchFn?: FetchFn): SellerBackend {
  return config.mode === "demo" ? new DemoBackend(kv) : new AppsScriptBackend(config.execUrl, config.secret, fetchFn);
}

/** Parse the KV value for "seller:{slug}" defensively; null means "no such shop". */
export function parseSellerConfig(value: unknown): SellerConfig | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (v.mode === "demo") return { mode: "demo" };
  if (typeof v.execUrl === "string" && /^https:\/\/script\.google\.com\//.test(v.execUrl) && typeof v.secret === "string" && v.secret.length >= 16) {
    return { mode: "apps_script", execUrl: v.execUrl, secret: v.secret };
  }
  return null;
}
