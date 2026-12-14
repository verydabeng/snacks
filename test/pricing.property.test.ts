/**
 * Property-based tests: fast-check generates thousands of random shops and carts and checks rules
 * that must hold for all of them, which catches edge cases nobody thinks to write by hand.
 */
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { priceOrder } from "../src/pricing";
import type { Bundle, Discount, Shop, Tier } from "../src/types";
import { product, shop as baseShop } from "./helpers";

const SKUS = ["A", "B", "C", "D"];

const arbShop: fc.Arbitrary<Shop> = fc
  .record({
    prices: fc.array(fc.integer({ min: 50, max: 5000 }), { minLength: 4, maxLength: 4 }),
    tiers: fc.array(fc.record({ sku: fc.constantFrom(...SKUS), minQty: fc.integer({ min: 2, max: 6 }), unitPrice: fc.integer({ min: 0, max: 5000 }) }), { maxLength: 3 }),
    fixed: fc.array(fc.record({ items: fc.uniqueArray(fc.record({ sku: fc.constantFrom(...SKUS), qty: fc.integer({ min: 1, max: 3 }) }), { minLength: 1, maxLength: 3, selector: (i) => i.sku }), price: fc.integer({ min: 1, max: 15000 }) }), { maxLength: 2 }),
    pick: fc.array(fc.record({ pool: fc.uniqueArray(fc.constantFrom(...SKUS), { minLength: 1 }), qty: fc.integer({ min: 2, max: 4 }), price: fc.integer({ min: 1, max: 15000 }), applyTo: fc.constantFrom("highest" as const, "lowest" as const) }), { maxLength: 2 }),
    discounts: fc.array(fc.record({ code: fc.constantFrom(null, "X"), type: fc.constantFrom("percent" as const, "amount" as const), value: fc.integer({ min: 1, max: 100 }), minSpend: fc.integer({ min: 0, max: 20000 }), stackable: fc.boolean() }), { maxLength: 3 }),
    fee: fc.integer({ min: 0, max: 2000 }),
    freeAbove: fc.option(fc.integer({ min: 0, max: 20000 })),
  })
  .map(({ prices, tiers, fixed, pick, discounts, fee, freeAbove }) => {
    const bundles: Bundle[] = [
      ...fixed.map((f, i) => ({ type: "fixed" as const, id: "F" + i, name: "F" + i, ...f })),
      ...pick.map((p, i) => ({ type: "pick_any" as const, id: "P" + i, name: "P" + i, ...p })),
    ];
    return baseShop({
      products: SKUS.map((s, i) => product(s, prices[i]! / 100)),
      tiers: tiers as Tier[],
      bundles,
      discounts: discounts.map((d) => ({ ...d, value: d.type === "amount" ? d.value * 50 : d.value })) as Discount[],
      fulfilment: [{ option: "Ship", fee, freeAbove, note: "", needsAddress: true }],
      addOns: [{ name: "Wrap", price: 100, per: "item", appliesTo: null }],
    });
  });

const arbCart = fc.record({
  items: fc.record(Object.fromEntries(SKUS.map((s) => [s, fc.integer({ min: 0, max: 12 })]))) as fc.Arbitrary<Record<string, number>>,
  wrap: fc.boolean(),
  code: fc.constantFrom("", "X", "nope"),
});

type Cart = { items: Record<string, number>; wrap: boolean; code: string };
const price = (s: Shop, c: Cart) =>
  priceOrder(s, { items: c.items, addOns: c.wrap ? ["Wrap"] : [], discountCode: c.code, fulfilment: "Ship" });

describe("pricing invariants", () => {
  it("total is never negative and adds up from its parts", () => {
    fc.assert(fc.property(arbShop, arbCart, (s, c) => {
      const b = price(s, c);
      expect(b.total).toBeGreaterThanOrEqual(0);
      expect(b.total).toBe(b.itemsTotal + b.addOnsTotal - b.discountTotal + b.deliveryFee);
      expect(b.itemsTotal).toBe(b.subtotal - b.bundleSavings - b.tierSavings);
      expect(Number.isInteger(b.total)).toBe(true);
    }), { numRuns: 400 });
  });

  it("bundles never make the items dearer than buying them without bundles", () => {
    fc.assert(fc.property(arbShop, arbCart, (s, c) => {
      const withBundles = price(s, c).itemsTotal;
      const without = price({ ...s, bundles: [] }, c).itemsTotal;
      expect(withBundles).toBeLessThanOrEqual(without);
    }), { numRuns: 400 });
  });

  it("items never cost more than the plain unit-price subtotal", () => {
    fc.assert(fc.property(arbShop, arbCart, (s, c) => {
      const b = price(s, c);
      expect(b.itemsTotal).toBeLessThanOrEqual(b.subtotal);
    }), { numRuns: 300 });
  });

  it("discounts never exceed what they apply to", () => {
    fc.assert(fc.property(arbShop, arbCart, (s, c) => {
      const b = price(s, c);
      expect(b.discountTotal).toBeGreaterThanOrEqual(0);
      expect(b.discountTotal).toBeLessThanOrEqual(b.itemsTotal + b.addOnsTotal);
    }), { numRuns: 300 });
  });

  it("every unit in the cart is priced exactly once (bundled or leftover)", () => {
    fc.assert(fc.property(arbShop, arbCart, (s, c) => {
      const b = price(s, c);
      const counted: Record<string, number> = {};
      for (const l of b.bundleLines) for (const u of l.units) counted[u.sku] = (counted[u.sku] ?? 0) + u.qty;
      for (const l of b.itemLines) counted[l.sku] = (counted[l.sku] ?? 0) + l.qty;
      const expected = Object.fromEntries(Object.entries(c.items).filter(([, q]) => q > 0));
      expect(counted).toEqual(expected);
      expect(b.quantities).toEqual(expected);
    }), { numRuns: 300 });
  });

  it("adding one more unit never lowers the subtotal", () => {
    fc.assert(fc.property(arbShop, arbCart, fc.constantFrom(...SKUS), (s, c, sku) => {
      const more = { ...c, items: { ...c.items, [sku]: (c.items[sku] ?? 0) + 1 } };
      expect(price(s, more).subtotal).toBeGreaterThan(price(s, c).subtotal);
    }), { numRuns: 200 });
  });

  it("is deterministic", () => {
    fc.assert(fc.property(arbShop, arbCart, (s, c) => {
      expect(price(s, c)).toEqual(price(s, c));
    }), { numRuns: 100 });
  });
});
