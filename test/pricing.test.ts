/**
 * Unit tests, one describe per pricing block. Prices in the shop() fixture: A=S$10, B=S$6, C=S$4.
 */
import { describe, expect, it } from "vitest";
import { chooseDiscounts, priceOrder, PricingError, stockProblems, summaryLines, takeOneSet, unitPriceFor, type CartRequest } from "../src/pricing";
import type { Discount } from "../src/types";
import { product, shop } from "./helpers";

const cart = (items: Record<string, number>, extra: Partial<CartRequest> = {}): CartRequest => ({ items, addOns: [], discountCode: "", fulfilment: "", ...extra });

describe("plain unit prices", () => {
  it("multiplies quantity by unit price", () => {
    const b = priceOrder(shop(), cart({ A: 2, C: 1 }));
    expect(b.total).toBe(2400);
    expect(b.subtotal).toBe(2400);
    expect(b.itemLines.map((l) => [l.sku, l.qty, l.total])).toEqual([["A", 2, 2000], ["C", 1, 400]]);
  });
  it("ignores zero quantities and prices an empty cart at 0", () => {
    expect(priceOrder(shop(), cart({ A: 0 })).total).toBe(0);
  });
});

describe("cart validation", () => {
  it.each([
    [{ Z: 1 }, /Unknown product Z/],
    [{ A: -1 }, /Quantity/],
    [{ A: 1.5 }, /Quantity/],
    [{ A: 100 }, /Quantity/],
  ])("%j is rejected", (items, msg) => expect(() => priceOrder(shop(), cart(items))).toThrow(msg));
  it("rejects unavailable products", () => {
    const s = shop({ products: [product("A", 10, { available: false })] });
    expect(() => priceOrder(s, cart({ A: 1 }))).toThrow(PricingError);
  });
  it("rejects unknown add-ons", () => expect(() => priceOrder(shop(), cart({ A: 1 }, { addOns: ["Nope"] }))).toThrow(/add-on/));
});

describe("tiers", () => {
  const tiers = [{ sku: "A", minQty: 3, unitPrice: 900 }, { sku: "A", minQty: 5, unitPrice: 800 }];
  it("picks the best tier whose min_qty is met", () => {
    const p = product("A", 10);
    expect(unitPriceFor(p, 2, tiers)).toEqual({ unitPrice: 1000, tierMinQty: null });
    expect(unitPriceFor(p, 3, tiers)).toEqual({ unitPrice: 900, tierMinQty: 3 });
    expect(unitPriceFor(p, 7, tiers)).toEqual({ unitPrice: 800, tierMinQty: 5 });
  });
  it("never uses a tier that is dearer than the unit price", () => {
    expect(unitPriceFor(product("A", 10), 5, [{ sku: "A", minQty: 2, unitPrice: 1200 }]).unitPrice).toBe(1000);
  });
  it("records tier savings in the breakdown", () => {
    const b = priceOrder(shop({ tiers }), cart({ A: 5 }));
    expect(b.total).toBe(4000);
    expect(b.tierSavings).toBe(1000);
    expect(b.itemsTotal).toBe(b.subtotal - b.tierSavings);
  });
});

describe("fixed bundles", () => {
  const duo = { type: "fixed" as const, id: "D", name: "Duo", items: [{ sku: "A", qty: 1 }, { sku: "B", qty: 1 }], price: 1400 };
  it("applies when the full set is in the cart", () => {
    const b = priceOrder(shop({ bundles: [duo] }), cart({ A: 1, B: 1 }));
    expect(b.total).toBe(1400);
    expect(b.bundleLines).toEqual([{ bundleId: "D", name: "Duo", sets: 1, units: [{ sku: "A", qty: 1 }, { sku: "B", qty: 1 }], total: 1400, listTotal: 1600 }]);
    expect(b.bundleSavings).toBe(200);
  });
  it("does not apply to a partial set", () => {
    expect(priceOrder(shop({ bundles: [duo] }), cart({ A: 2 })).bundleLines).toEqual([]);
  });
  it("applies several sets and prices the leftovers", () => {
    const b = priceOrder(shop({ bundles: [duo] }), cart({ A: 3, B: 2 }));
    expect(b.bundleLines[0]!.sets).toBe(2);
    expect(b.total).toBe(2 * 1400 + 1000);
  });
  it("is skipped when it would cost more than buying separately", () => {
    const dear = { ...duo, price: 2000 };
    expect(priceOrder(shop({ bundles: [dear] }), cart({ A: 1, B: 1 })).total).toBe(1600);
  });
  it("takeOneSet returns null without a full set", () => {
    const bySku = new Map(shop().products.map((p) => [p.sku, p]));
    expect(takeOneSet(duo, new Map([["A", 1]]), bySku)).toBeNull();
  });
});

describe("pick_any bundles", () => {
  const any3 = (applyTo: "highest" | "lowest") => ({ type: "pick_any" as const, id: "M3", name: "Any 3", pool: ["A", "B", "C"], qty: 3, price: 1500, applyTo });
  it("charges the set price for each group of qty units", () => {
    const b = priceOrder(shop({ bundles: [any3("highest")] }), cart({ A: 1, B: 1, C: 1 }));
    expect(b.total).toBe(1500);
  });
  it("highest puts the priciest units into the deal", () => {
    // 4 units: A A B C. highest -> set {A,A,B} = 15, leftover C = 4 -> 19
    const b = priceOrder(shop({ bundles: [any3("highest")] }), cart({ A: 2, B: 1, C: 1 }));
    expect(b.total).toBe(1900);
    expect(b.itemLines.map((l) => l.sku)).toEqual(["C"]);
  });
  it("lowest puts the cheapest units into the deal (protects margin)", () => {
    // 4 units: A B C C... use A A B C: lowest -> set {C,B,A} = 15, leftover A = 10 -> 25 vs no deal 30
    const b = priceOrder(shop({ bundles: [any3("lowest")] }), cart({ A: 2, B: 1, C: 1 }));
    expect(b.total).toBe(2500);
    expect(b.itemLines.map((l) => l.sku)).toEqual(["A"]);
  });
  it("groups 7 units into 2 sets plus 1 leftover", () => {
    const b = priceOrder(shop({ bundles: [any3("highest")] }), cart({ A: 7 }));
    expect(b.bundleLines[0]!.sets).toBe(2);
    expect(b.total).toBe(2 * 1500 + 1000);
  });
  it("only uses skus in the pool", () => {
    const pool = { ...any3("highest"), pool: ["B", "C"] };
    const b = priceOrder(shop({ bundles: [pool] }), cart({ A: 3 }));
    expect(b.bundleLines).toEqual([]);
  });
});

describe("several bundles: the search keeps the cheapest combination", () => {
  it("prefers the better deal when both could apply", () => {
    const duo = { type: "fixed" as const, id: "D", name: "Duo", items: [{ sku: "A", qty: 1 }, { sku: "B", qty: 1 }], price: 1500 };
    const any2 = { type: "pick_any" as const, id: "P2", name: "Any 2", pool: ["A", "B", "C"], qty: 2, price: 1200, applyTo: "highest" as const };
    // A + B: Duo 15 vs Any2 12 -> 12
    expect(priceOrder(shop({ bundles: [duo, any2] }), cart({ A: 1, B: 1 })).total).toBe(1200);
  });
  it("mixes bundles when that is cheapest", () => {
    const duo = { type: "fixed" as const, id: "D", name: "Duo", items: [{ sku: "A", qty: 1 }, { sku: "B", qty: 1 }], price: 1300 };
    const cc = { type: "fixed" as const, id: "CC", name: "Two C", items: [{ sku: "C", qty: 2 }], price: 600 };
    const b = priceOrder(shop({ bundles: [duo, cc] }), cart({ A: 1, B: 1, C: 2 }));
    expect(b.total).toBe(1900);
    expect(b.bundleLines.map((l) => l.bundleId)).toEqual(["D", "CC"]);
  });
  it("considers tiers on leftovers when deciding (bundle skipped if tiers beat it)", () => {
    const tiers = [{ sku: "A", minQty: 2, unitPrice: 500 }];
    const duo = { type: "fixed" as const, id: "D", name: "Duo", items: [{ sku: "A", qty: 2 }], price: 1200 };
    expect(priceOrder(shop({ tiers, bundles: [duo] }), cart({ A: 2 })).total).toBe(1000);
  });
  it("stays fast on a big cart with many bundles", () => {
    const products = "ABCDEFGH".split("").map((s, i) => product(s, 5 + i));
    const bundles = products.map((_, i) => ({ type: "pick_any" as const, id: "P" + i, name: "P" + i, pool: products.map((x) => x.sku), qty: 2 + (i % 3), price: 900 + i * 100, applyTo: "highest" as const }));
    const items = Object.fromEntries(products.map((p) => [p.sku, 99]));
    const t0 = Date.now();
    const b = priceOrder(shop({ products, bundles }), cart(items));
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(b.total).toBeGreaterThan(0);
    expect(b.total).toBeLessThanOrEqual(b.subtotal);
  });
});

describe("add-ons", () => {
  const addOns = [
    { name: "Gift wrap", price: 200, per: "item" as const, appliesTo: null },
    { name: "Card", price: 150, per: "order" as const, appliesTo: null },
    { name: "Ribbon", price: 100, per: "item" as const, appliesTo: ["A"] },
  ];
  it("per item multiplies by matching units", () => {
    const b = priceOrder(shop({ addOns }), cart({ A: 2, B: 1 }, { addOns: ["Gift wrap"] }));
    expect(b.addOnLines).toEqual([{ name: "Gift wrap", qty: 3, unitPrice: 200, total: 600 }]);
    expect(b.total).toBe(2600 + 600);
  });
  it("per order is charged once", () => {
    expect(priceOrder(shop({ addOns }), cart({ A: 3 }, { addOns: ["card"] })).addOnsTotal).toBe(150);
  });
  it("applies_to limits which products count", () => {
    expect(priceOrder(shop({ addOns }), cart({ A: 1, B: 4 }, { addOns: ["Ribbon"] })).addOnsTotal).toBe(100);
  });
  it("is dropped when no product matches", () => {
    expect(priceOrder(shop({ addOns }), cart({ B: 1 }, { addOns: ["Ribbon"] })).addOnLines).toEqual([]);
  });
});

describe("discounts", () => {
  const d = (o: Partial<Discount>): Discount => ({ code: null, type: "percent", value: 10, minSpend: 0, stackable: false, ...o });
  it("applies an automatic discount", () => {
    expect(chooseDiscounts([d({})], 5000, "").total).toBe(500);
  });
  it("respects min_spend", () => {
    expect(chooseDiscounts([d({ minSpend: 6000 })], 5000, "").total).toBe(0);
  });
  it("needs the right code (case-insensitive)", () => {
    const list = [d({ code: "HUAT", type: "amount", value: 800 })];
    expect(chooseDiscounts(list, 5000, "").total).toBe(0);
    expect(chooseDiscounts(list, 5000, "huat").total).toBe(800);
  });
  it("picks the single best non-stackable discount", () => {
    const list = [d({ value: 5 }), d({ code: "EB", type: "amount", value: 800 })];
    const r = chooseDiscounts(list, 10000, "EB");
    expect(r.lines.map((l) => l.code)).toEqual(["EB"]);
    expect(r.total).toBe(800);
  });
  it("stacks stackable discounts when together they beat the best single", () => {
    const list = [d({ value: 5, stackable: true }), d({ code: "X", type: "amount", value: 300, stackable: true }), d({ value: 7 })];
    // stack: 500 + 300 = 800 vs best single 700
    expect(chooseDiscounts(list, 10000, "X").total).toBe(800);
  });
  it("never discounts more than the order", () => {
    expect(chooseDiscounts([d({ type: "amount", value: 99999 })], 1000, "").total).toBe(1000);
    const stack = [d({ type: "amount", value: 800, stackable: true }), d({ type: "amount", value: 800, stackable: true })];
    const r = chooseDiscounts(stack, 1000, "");
    expect(r.total).toBe(1000);
    expect(r.lines.reduce((n, l) => n + l.amount, 0)).toBe(1000);
  });
  it("rounds percentages to the nearest cent", () => {
    expect(chooseDiscounts([d({ value: 5 })], 15750, "").total).toBe(788);
  });
  it("explains an invalid code, an unmet minimum, and a better deal", () => {
    expect(chooseDiscounts([], 1000, "nope").messages).toEqual(["Code NOPE isn't valid."]);
    expect(chooseDiscounts([d({ code: "BIG", minSpend: 5000 })], 1000, "big").messages[0]).toContain("minimum spend of S$50.00");
    expect(chooseDiscounts([d({ value: 20 }), d({ code: "SMALL", value: 5 })], 1000, "small").messages).toEqual(["A better deal was applied instead of code SMALL."]);
  });
});

describe("fulfilment", () => {
  const fulfilment = [
    { option: "Pickup", fee: 0, freeAbove: null, note: "", needsAddress: false },
    { option: "Delivery", fee: 1200, freeAbove: 3000, note: "", needsAddress: true },
  ];
  it("adds the delivery fee", () => {
    const b = priceOrder(shop({ fulfilment }), cart({ A: 1 }, { fulfilment: "Delivery" }));
    expect(b.deliveryFee).toBe(1200);
    expect(b.total).toBe(2200);
  });
  it("waives it at free_above, measured after discounts", () => {
    expect(priceOrder(shop({ fulfilment }), cart({ A: 3 }, { fulfilment: "Delivery" })).deliveryFee).toBe(0);
    const discounts: Discount[] = [{ code: null, type: "amount", value: 100, minSpend: 0, stackable: false }];
    expect(priceOrder(shop({ fulfilment, discounts }), cart({ A: 3 }, { fulfilment: "Delivery" })).deliveryFee).toBe(1200);
  });
  it("requires a known option when the shop has any", () => {
    expect(() => priceOrder(shop({ fulfilment }), cart({ A: 1 }, { fulfilment: "Teleport" }))).toThrow(/pickup or delivery/);
  });
});

describe("stock pre-check", () => {
  it("reports sold out and low stock", () => {
    const s = shop({ products: [product("A", 10, { stock: 5, remaining: 0 }), product("B", 6, { stock: 5, remaining: 2 }), product("C", 4)] });
    expect(stockProblems(s, { A: 1, B: 3, C: 50 })).toEqual(["A is sold out.", "Only 2 left of B."]);
    expect(stockProblems(s, { B: 2 })).toEqual([]);
  });
});

describe("summaryLines", () => {
  it("lists bundles, items, add-ons, discounts, fee and total", () => {
    const s = shop({
      bundles: [{ type: "fixed", id: "D", name: "Duo", items: [{ sku: "A", qty: 1 }, { sku: "B", qty: 1 }], price: 1400 }],
      addOns: [{ name: "Card", price: 150, per: "order", appliesTo: null }],
      discounts: [{ code: null, type: "amount", value: 100, minSpend: 0, stackable: false }],
      fulfilment: [{ option: "Pickup", fee: 0, freeAbove: null, note: "", needsAddress: false }],
    });
    const lines = summaryLines(priceOrder(s, cart({ A: 1, B: 1, C: 1 }, { addOns: ["Card"], fulfilment: "Pickup" })));
    expect(lines.map((l) => l.label + " " + l.amount)).toEqual([
      "Duo × 1 S$14.00", "C × 1 S$4.00", "Card S$1.50", "Discount (S$1.00 off) -S$1.00", "Pickup S$0.00", "Total S$18.50",
    ]);
  });
});
