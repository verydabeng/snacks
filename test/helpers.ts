import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Product, RawShop, Shop } from "../src/types";
import { validateShop } from "../src/validate";

/** The demo seller's raw Sheet data (same JSON that is loaded into KV for /demo). */
export function demoRaw(): RawShop {
  return JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../demo/demo-shop.json"), "utf8")) as RawShop;
}

export function demoShop(): Shop {
  const r = validateShop(demoRaw());
  if (!r.ok) throw new Error("demo data invalid: " + r.problems.join("; "));
  return r.shop;
}

export const product = (sku: string, dollars: number, extra: Partial<Product> = {}): Product => ({
  sku, name: sku, variant: "", category: "", unitPrice: Math.round(dollars * 100), image: "", available: true, stock: null, remaining: null, ...extra,
});

/** A minimal shop for unit tests: override just the blocks a test cares about. */
export function shop(over: Partial<Shop> = {}): Shop {
  return {
    settings: { shopName: "Test", whatsapp: null, cutoffDate: null, currency: "SGD", notice: "", orderPrefix: "T" },
    products: [product("A", 10), product("B", 6), product("C", 4)],
    tiers: [], bundles: [], fulfilment: [], addOns: [], discounts: [],
    ...over,
  };
}

/** In-memory KVNamespace with the handful of methods the Worker uses. */
export class FakeKV {
  store = new Map<string, { value: string | ArrayBuffer; metadata: unknown }>();
  puts = 0;
  async get(key: string, type?: string): Promise<unknown> {
    const e = this.store.get(key);
    if (!e) return null;
    if (type === "json") return JSON.parse(e.value as string);
    if (type === "arrayBuffer") return e.value instanceof ArrayBuffer ? e.value : new TextEncoder().encode(e.value).buffer;
    return typeof e.value === "string" ? e.value : new TextDecoder().decode(e.value);
  }
  async getWithMetadata(key: string, type?: string): Promise<{ value: unknown; metadata: unknown }> {
    const e = this.store.get(key);
    return { value: e ? await this.get(key, type) : null, metadata: e?.metadata ?? null };
  }
  async put(key: string, value: string | ArrayBuffer | Uint8Array, opts: { metadata?: unknown } = {}): Promise<void> {
    this.puts++;
    const v = value instanceof Uint8Array ? value.slice().buffer : value;
    this.store.set(key, { value: v, metadata: opts.metadata ?? null });
  }
  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
  asKV(): KVNamespace {
    return this as unknown as KVNamespace;
  }
}

/** ExecutionContext stand-in that remembers waitUntil promises so tests can await them. */
export function fakeCtx(): ExecutionContext & { flush(): Promise<void> } {
  const pending: Promise<unknown>[] = [];
  return {
    waitUntil: (p: Promise<unknown>) => void pending.push(p),
    passThroughOnException: () => {},
    props: {},
    flush: async () => void (await Promise.all(pending)),
  } as unknown as ExecutionContext & { flush(): Promise<void> };
}

/** Deterministic "random" bytes for order numbers. */
export const seqRandom = (start = 0) => {
  let i = start;
  return (n: number) => Uint8Array.from({ length: n }, () => i++ % 256);
};
