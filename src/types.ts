/**
 * Domain types shared by the whole Worker.
 *
 * Two layers:
 *  - Raw*  : what the seller's Apps Script (or the demo JSON) sends: loose spreadsheet cells.
 *  - Shop  : the same data after validate.ts has checked it and converted money to integer cents.
 * Everything after validation (pricing, HTML) only ever sees the strict Shop types.
 */

/** Money is always integer cents (S$28.50 -> 2850) so we never hit floating point rounding bugs. */
export type Cents = number;

/** A single spreadsheet cell as Apps Script serialises it (dates arrive as "YYYY-MM-DD" strings). */
export type Cell = string | number | boolean | null;

/** One sheet row keyed by its header. _row is the 1-based sheet row number, used in error messages. */
export type RawRow = Record<string, Cell> & { _row?: number };

/** The JSON body returned by Code.gs for GET ?action=shop. */
export interface RawShop {
  tabs: {
    Settings: RawRow[];
    Products: RawRow[];
    Tiers?: RawRow[];
    Bundles?: RawRow[];
    Fulfilment?: RawRow[];
    AddOns?: RawRow[];
    Discounts?: RawRow[];
  };
  /** sku -> units still available (only for products with a stock number). */
  remaining?: Record<string, number>;
}

export interface Settings {
  shopName: string;
  /** Digits only with country code, e.g. "6591234567"; null hides the WhatsApp button. */
  whatsapp: string | null;
  /** Last day orders are accepted (inclusive, in the shop's time zone), "YYYY-MM-DD". */
  cutoffDate: string | null;
  currency: "SGD";
  notice: string;
  /** Order numbers look like CNY-7K3F; this is the "CNY" part. */
  orderPrefix: string;
}

export interface Product {
  sku: string;
  name: string;
  variant: string;
  category: string;
  unitPrice: Cents;
  /** File name in the seller's Drive images folder, a Drive link, a full https URL, or "". */
  image: string;
  available: boolean;
  /** Total units the seller can make; null = unlimited. */
  stock: number | null;
  /** stock minus units already ordered (from the Apps Script); null = unlimited. */
  remaining: number | null;
}

export interface Tier {
  sku: string;
  minQty: number;
  unitPrice: Cents;
}

export interface FixedBundle {
  type: "fixed";
  id: string;
  name: string;
  /** Exact units that make one set, e.g. PT-L x1 + LL-M x1. */
  items: { sku: string; qty: number }[];
  price: Cents;
}

export interface PickAnyBundle {
  type: "pick_any";
  id: string;
  name: string;
  /** Skus that may go into the set (ALL / category:X already expanded by validation). */
  pool: string[];
  /** Units per set ("any 3 for S$70" -> 3). */
  qty: number;
  price: Cents;
  /** highest = the priciest units go into the deal (best for the customer); lowest protects margin. */
  applyTo: "highest" | "lowest";
}

export type Bundle = FixedBundle | PickAnyBundle;

export interface Fulfilment {
  option: string;
  fee: Cents;
  /** Fee is waived when the order (after discounts) reaches this amount; null = never waived. */
  freeAbove: Cents | null;
  note: string;
  needsAddress: boolean;
}

export interface AddOn {
  name: string;
  price: Cents;
  /** item = charged per matching unit in the cart; order = charged once. */
  per: "item" | "order";
  /** Skus the add-on applies to; null = every product. */
  appliesTo: string[] | null;
}

export interface Discount {
  /** null = automatic (applies without a code). Stored upper-case. */
  code: string | null;
  type: "percent" | "amount";
  /** percent: 0-100; amount: cents. */
  value: number;
  minSpend: Cents;
  stackable: boolean;
}

export interface Shop {
  settings: Settings;
  products: Product[];
  tiers: Tier[];
  bundles: Bundle[];
  fulfilment: Fulfilment[];
  addOns: AddOn[];
  discounts: Discount[];
}

/** Per-seller config stored in KV under "seller:{slug}". */
export type SellerConfig =
  | { mode: "apps_script"; execUrl: string; secret: string }
  | { mode: "demo" };

/** Worker bindings (see wrangler.jsonc). */
export interface Env {
  SHOP_KV: KVNamespace;
}
