/**
 * The pricing engine: pure functions, no I/O. It is the single source of truth for every total
 * the customer sees and every number written to the seller's Orders tab.
 *
 * The rules are always applied in this order:
 *   1. Bundles   (fixed sets and "any N for S$X"; we search combinations and keep the cheapest)
 *   2. Leftover units at the best quantity tier, else the unit price
 *   3. Add-ons   (per item or per order)
 *   4. Discounts (best single one, or every stackable one together, whichever saves more)
 *   5. Fulfilment fee (waived once the order after discounts reaches free_above)
 */
import type { AddOn, Bundle, Cents, Discount, Product, Shop, Tier } from "./types";
import { formatMoney } from "./money";

/** What the customer asked for. items is sku -> quantity. */
export interface CartRequest {
  items: Record<string, number>;
  addOns: string[];
  discountCode: string;
  fulfilment: string;
}

export interface BundleLine {
  bundleId: string;
  name: string;
  sets: number;
  /** Units consumed by all sets of this bundle. */
  units: { sku: string; qty: number }[];
  /** What the customer pays for these sets. */
  total: Cents;
  /** The same units at their plain unit prices. */
  listTotal: Cents;
}

export interface ItemLine {
  sku: string;
  label: string;
  qty: number;
  /** Price actually charged per unit (tier price when a tier applied). */
  unitPrice: Cents;
  listUnitPrice: Cents;
  total: Cents;
  /** min_qty of the tier used, or null when the plain unit price applied. */
  tierMinQty: number | null;
}

export interface AddOnLine { name: string; qty: number; unitPrice: Cents; total: Cents }
export interface DiscountLine { code: string | null; label: string; amount: Cents }

export interface Breakdown {
  /** Merged quantities per sku (what stock is checked against). */
  quantities: Record<string, number>;
  bundleLines: BundleLine[];
  itemLines: ItemLine[];
  /** Every unit at its plain unit price. */
  subtotal: Cents;
  bundleSavings: Cents;
  tierSavings: Cents;
  /** subtotal - bundleSavings - tierSavings. */
  itemsTotal: Cents;
  addOnLines: AddOnLine[];
  addOnsTotal: Cents;
  discountLines: DiscountLine[];
  discountTotal: Cents;
  fulfilment: { option: string; fee: Cents; waived: boolean } | null;
  deliveryFee: Cents;
  total: Cents;
  /** Friendly notes for the customer, e.g. "Code XYZ isn't valid". */
  messages: string[];
}

/** Thrown for carts that can never be priced (unknown sku, bad quantity...). */
export class PricingError extends Error {}

export const MAX_QTY_PER_ITEM = 99;
/** Upper bound on bundle combinations we explore before falling back to a greedy plan. */
const SEARCH_BUDGET = 5_000;

export const productLabel = (p: Product): string => (p.variant ? p.name + " (" + p.variant + ")" : p.name);

// ---------------------------------------------------------------------------------------------
// Step 2: tiers
// ---------------------------------------------------------------------------------------------

/** Best per-unit price for qty units of a product: the cheapest tier whose min_qty is met. */
export function unitPriceFor(product: Product, qty: number, tiers: Tier[]): { unitPrice: Cents; tierMinQty: number | null } {
  let best = { unitPrice: product.unitPrice, tierMinQty: null as number | null };
  for (const t of tiers) {
    if (t.sku === product.sku && qty >= t.minQty && t.unitPrice < best.unitPrice) {
      best = { unitPrice: t.unitPrice, tierMinQty: t.minQty };
    }
  }
  return best;
}

function priceLeftovers(counts: Map<string, number>, bySku: Map<string, Product>, tiers: Tier[]): { lines: ItemLine[]; total: Cents } {
  const lines: ItemLine[] = [];
  let total = 0;
  for (const [sku, qty] of counts) {
    if (qty <= 0) continue;
    const p = bySku.get(sku)!;
    const { unitPrice, tierMinQty } = unitPriceFor(p, qty, tiers);
    lines.push({ sku, label: productLabel(p), qty, unitPrice, listUnitPrice: p.unitPrice, total: unitPrice * qty, tierMinQty });
    total += unitPrice * qty;
  }
  return { lines, total };
}

// ---------------------------------------------------------------------------------------------
// Step 1: bundles
// ---------------------------------------------------------------------------------------------

/**
 * Take one set of a bundle out of the cart. Returns the remaining counts plus the units used,
 * or null when the cart doesn't contain a full set.
 */
export function takeOneSet(
  bundle: Bundle,
  counts: Map<string, number>,
  bySku: Map<string, Product>,
): { rest: Map<string, number>; used: Map<string, number> } | null {
  const rest = new Map(counts);
  const used = new Map<string, number>();
  if (bundle.type === "fixed") {
    for (const { sku, qty } of bundle.items) {
      const have = rest.get(sku) ?? 0;
      if (have < qty) return null;
      rest.set(sku, have - qty);
      used.set(sku, (used.get(sku) ?? 0) + qty);
    }
    return { rest, used };
  }
  // pick_any: line up every eligible unit, sorted by unit price, and take the first qty of them.
  const pool = new Set(bundle.pool);
  const eligible = [...rest.entries()]
    .filter(([sku, n]) => pool.has(sku) && n > 0)
    .map(([sku, n]) => ({ sku, n, price: bySku.get(sku)!.unitPrice }))
    .sort((a, b) => (bundle.applyTo === "highest" ? b.price - a.price : a.price - b.price) || a.sku.localeCompare(b.sku));
  let need = bundle.qty;
  for (const e of eligible) {
    if (need === 0) break;
    const take = Math.min(e.n, need);
    rest.set(e.sku, e.n - take);
    used.set(e.sku, take);
    need -= take;
  }
  return need === 0 ? { rest, used } : null;
}

interface Plan { cost: Cents; sets: number[] }

/**
 * Exhaustive search over "how many sets of each bundle", keeping the cheapest total for the
 * customer. Applying zero sets is always an option, so bundles can never make an order dearer.
 * Memoised on (bundle index, remaining cart) and capped by SEARCH_BUDGET for safety.
 */
function bestPlan(shop: Shop, counts: Map<string, number>, bySku: Map<string, Product>): Plan {
  const bundles = shop.bundles;
  const memo = new Map<string, Plan>();
  let visits = 0;

  const key = (i: number, c: Map<string, number>) =>
    i + "|" + [...c.entries()].filter(([, n]) => n > 0).sort().map(([s, n]) => s + ":" + n).join(",");

  const search = (i: number, c: Map<string, number>): Plan => {
    if (i === bundles.length) return { cost: priceLeftovers(c, bySku, shop.tiers).total, sets: [] };
    const k = key(i, c);
    const hit = memo.get(k);
    if (hit) return hit;
    if (++visits > SEARCH_BUDGET) throw new BudgetExceeded();
    const b = bundles[i]!;
    let best: Plan | null = null;
    let cur: Map<string, number> | null = c;
    for (let n = 0; cur; n++) {
      const sub = search(i + 1, cur);
      const cost = n * b.price + sub.cost;
      if (!best || cost < best.cost) best = { cost, sets: [n, ...sub.sets] };
      cur = takeOneSet(b, cur, bySku)?.rest ?? null;
    }
    memo.set(k, best!);
    return best!;
  };

  try {
    return search(0, counts);
  } catch (e) {
    if (!(e instanceof BudgetExceeded)) throw e;
    return greedyPlan(shop, counts, bySku);
  }
}

class BudgetExceeded extends Error {}

/** Fallback for enormous carts: apply each bundle, in sheet order, while it still saves money. */
function greedyPlan(shop: Shop, counts: Map<string, number>, bySku: Map<string, Product>): Plan {
  let c = counts;
  const sets: number[] = [];
  let cost = 0;
  for (const b of shop.bundles) {
    let n = 0;
    for (;;) {
      const next = takeOneSet(b, c, bySku);
      if (!next) break;
      const before = priceLeftovers(c, bySku, shop.tiers).total;
      const after = priceLeftovers(next.rest, bySku, shop.tiers).total + b.price;
      if (after >= before) break;
      c = next.rest;
      cost += b.price;
      n++;
    }
    sets.push(n);
  }
  return { cost: cost + priceLeftovers(c, bySku, shop.tiers).total, sets };
}

// ---------------------------------------------------------------------------------------------
// Steps 3-5: add-ons, discounts, fulfilment
// ---------------------------------------------------------------------------------------------

function priceAddOns(selected: AddOn[], quantities: Record<string, number>): AddOnLine[] {
  const lines: AddOnLine[] = [];
  for (const a of selected) {
    const qty =
      a.per === "order"
        ? 1
        : Object.entries(quantities).reduce((n, [sku, q]) => n + (a.appliesTo === null || a.appliesTo.includes(sku) ? q : 0), 0);
    if (qty > 0) lines.push({ name: a.name, qty, unitPrice: a.price, total: qty * a.price });
  }
  return lines;
}

const discountAmount = (d: Discount, base: Cents): Cents =>
  Math.min(base, d.type === "percent" ? Math.round((base * d.value) / 100) : d.value);

const discountLabel = (d: Discount): string =>
  (d.code ? d.code + ": " : "") + (d.type === "percent" ? d.value + "% off" : formatMoney(d.value) + " off");

/** Pick the best discount(s) for base (= items + add-ons). Never returns more than base. */
export function chooseDiscounts(discounts: Discount[], base: Cents, code: string): { lines: DiscountLine[]; total: Cents; messages: string[] } {
  const messages: string[] = [];
  const wanted = code.trim().toUpperCase();
  const candidates = discounts.filter((d) => d.code === null || d.code === wanted);
  const eligible = candidates.filter((d) => base >= d.minSpend);

  if (wanted) {
    const coded = discounts.find((d) => d.code === wanted);
    if (!coded) messages.push("Code " + wanted + " isn't valid.");
    else if (base < coded.minSpend) messages.push("Code " + wanted + " needs a minimum spend of " + formatMoney(coded.minSpend) + ".");
  }

  const single = eligible
    .map((d) => ({ d, amount: discountAmount(d, base) }))
    .sort((a, b) => b.amount - a.amount)[0];
  const stack = eligible.filter((d) => d.stackable);
  const stackTotal = Math.min(base, stack.reduce((n, d) => n + discountAmount(d, base), 0));

  let chosen: Discount[] = [];
  if (stack.length > 1 && stackTotal > (single?.amount ?? 0)) chosen = stack;
  else if (single && single.amount > 0) chosen = [single.d];

  if (wanted && eligible.some((d) => d.code === wanted) && !chosen.some((d) => d.code === wanted)) {
    messages.push("A better deal was applied instead of code " + wanted + ".");
  }

  const lines = chosen.map((d) => ({ code: d.code, label: discountLabel(d), amount: discountAmount(d, base) }));
  // Stacked amounts are each capped at base, so cap the sum too (and trim the last line to match).
  let total = lines.reduce((n, l) => n + l.amount, 0);
  if (total > base) {
    const last = lines[lines.length - 1]!;
    last.amount -= total - base;
    total = base;
  }
  return { lines, total, messages };
}

// ---------------------------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------------------------

/** Check and normalise the cart; throws PricingError for anything a well-behaved page can't send. */
export function normaliseCart(shop: Shop, req: CartRequest): Map<string, number> {
  const bySku = new Map(shop.products.map((p) => [p.sku, p]));
  const counts = new Map<string, number>();
  for (const [sku, qty] of Object.entries(req.items)) {
    if (qty === 0) continue;
    const p = bySku.get(sku);
    if (!p) throw new PricingError("Unknown product " + sku + ".");
    if (!Number.isInteger(qty) || qty < 0 || qty > MAX_QTY_PER_ITEM) throw new PricingError("Quantity for " + productLabel(p) + " must be 0-" + MAX_QTY_PER_ITEM + ".");
    if (!p.available) throw new PricingError(productLabel(p) + " isn't available right now.");
    counts.set(sku, qty);
  }
  return counts;
}

export function priceOrder(shop: Shop, req: CartRequest): Breakdown {
  const bySku = new Map(shop.products.map((p) => [p.sku, p]));
  const counts = normaliseCart(shop, req);
  const quantities = Object.fromEntries(counts);

  // 1. Bundles: find the cheapest plan, then replay it to build readable lines.
  const plan = bestPlan(shop, counts, bySku);
  const bundleLines: BundleLine[] = [];
  let rest = counts;
  shop.bundles.forEach((b, i) => {
    const sets = plan.sets[i] ?? 0;
    if (sets === 0) return;
    const used = new Map<string, number>();
    for (let n = 0; n < sets; n++) {
      const step = takeOneSet(b, rest, bySku)!;
      rest = step.rest;
      for (const [sku, q] of step.used) used.set(sku, (used.get(sku) ?? 0) + q);
    }
    const units = [...used.entries()].map(([sku, qty]) => ({ sku, qty }));
    const listTotal = units.reduce((n, u) => n + u.qty * bySku.get(u.sku)!.unitPrice, 0);
    bundleLines.push({ bundleId: b.id, name: b.name, sets, units, total: sets * b.price, listTotal });
  });

  // 2. Leftover units at tier or unit price.
  const leftovers = priceLeftovers(rest, bySku, shop.tiers);

  const subtotal = [...counts.entries()].reduce((n, [sku, q]) => n + q * bySku.get(sku)!.unitPrice, 0);
  const bundleSavings = bundleLines.reduce((n, l) => n + (l.listTotal - l.total), 0);
  const tierSavings = leftovers.lines.reduce((n, l) => n + (l.listUnitPrice - l.unitPrice) * l.qty, 0);
  const itemsTotal = subtotal - bundleSavings - tierSavings;

  // 3. Add-ons.
  const selected = req.addOns.map((name) => {
    const a = shop.addOns.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!a) throw new PricingError("Unknown add-on " + name + ".");
    return a;
  });
  const addOnLines = priceAddOns(selected, quantities);
  const addOnsTotal = addOnLines.reduce((n, l) => n + l.total, 0);

  // 4. Discounts on items + add-ons.
  const disc = chooseDiscounts(shop.discounts, itemsTotal + addOnsTotal, req.discountCode);
  const afterDiscount = itemsTotal + addOnsTotal - disc.total;

  // 5. Fulfilment.
  let fulfilment: Breakdown["fulfilment"] = null;
  if (shop.fulfilment.length > 0) {
    const f = shop.fulfilment.find((x) => x.option === req.fulfilment);
    if (!f) throw new PricingError("Please choose pickup or delivery.");
    const waived = f.fee > 0 && f.freeAbove !== null && afterDiscount >= f.freeAbove;
    fulfilment = { option: f.option, fee: f.fee, waived };
  }
  const deliveryFee = fulfilment && !fulfilment.waived ? fulfilment.fee : 0;

  return {
    quantities, bundleLines, itemLines: leftovers.lines, subtotal, bundleSavings, tierSavings, itemsTotal,
    addOnLines, addOnsTotal, discountLines: disc.lines, discountTotal: disc.total, fulfilment, deliveryFee,
    total: afterDiscount + deliveryFee, messages: disc.messages,
  };
}

/** Pre-check stock against the (possibly cached) remaining counts. The Apps Script re-checks under a lock. */
export function stockProblems(shop: Shop, quantities: Record<string, number>): string[] {
  const problems: string[] = [];
  for (const p of shop.products) {
    const want = quantities[p.sku] ?? 0;
    if (want > 0 && p.remaining !== null && want > p.remaining) {
      problems.push(p.remaining === 0 ? productLabel(p) + " is sold out." : "Only " + p.remaining + " left of " + productLabel(p) + ".");
    }
  }
  return problems;
}

/** Human readable lines for the page and the WhatsApp message. */
export function summaryLines(b: Breakdown): { label: string; amount: string; kind: "item" | "addon" | "discount" | "fee" | "total" }[] {
  const out: ReturnType<typeof summaryLines> = [];
  for (const l of b.bundleLines) out.push({ label: l.name + " × " + l.sets, amount: formatMoney(l.total), kind: "item" });
  for (const l of b.itemLines) {
    const each = l.tierMinQty !== null ? " @ " + formatMoney(l.unitPrice) + " (buy " + l.tierMinQty + "+)" : "";
    out.push({ label: l.label + " × " + l.qty + each, amount: formatMoney(l.total), kind: "item" });
  }
  for (const l of b.addOnLines) out.push({ label: l.name + (l.qty > 1 ? " × " + l.qty : ""), amount: formatMoney(l.total), kind: "addon" });
  for (const l of b.discountLines) out.push({ label: "Discount (" + l.label + ")", amount: formatMoney(-l.amount), kind: "discount" });
  if (b.fulfilment) {
    out.push({ label: b.fulfilment.option + (b.fulfilment.waived ? " (free)" : ""), amount: formatMoney(b.deliveryFee), kind: "fee" });
  }
  out.push({ label: "Total", amount: formatMoney(b.total), kind: "total" });
  return out;
}
