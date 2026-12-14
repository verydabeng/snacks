/**
 * Golden orders against the demo shop (demo/demo-shop.json). Every expected number was worked out
 * by hand first; the comment above each case shows the working, so a failure tells you which
 * rule changed. Demo prices: PT-L 28 (3+ @26, 5+ @24), PT-S 16, LL-M 18, KB-M 20, AC-M 18,
 * PN-M 16. Bundles: CNY Duo = PT-L + LL-M for 42; Cookie trio = any 3 cookies for 48 (highest).
 * Delivery 12, free from 120. Gift wrap 2/item, Red packet card 1.50/order.
 * Discounts: auto 5% from 150; EARLYBIRD 8 off from 60.
 */
import { describe, expect, it } from "vitest";
import { priceOrder, type CartRequest } from "../src/pricing";
import { demoShop } from "./helpers";

const shop = demoShop();
const order = (items: Record<string, number>, o: Partial<CartRequest> = {}) =>
  priceOrder(shop, { items, addOns: [], discountCode: "", fulfilment: "Self pickup", ...o });

interface Golden {
  name: string;
  items: Record<string, number>;
  opts?: Partial<CartRequest>;
  expect: { subtotal: number; bundleSavings: number; tierSavings: number; addOns: number; discount: number; delivery: number; total: number };
}

const cases: Golden[] = [
  // 1 x 28 = 28
  { name: "one jar", items: { "PT-L": 1 }, expect: { subtotal: 2800, bundleSavings: 0, tierSavings: 0, addOns: 0, discount: 0, delivery: 0, total: 2800 } },
  // 3 x 28 = 84 list; tier 3+ -> 3 x 26 = 78 (save 6)
  { name: "tier at 3", items: { "PT-L": 3 }, expect: { subtotal: 8400, bundleSavings: 0, tierSavings: 600, addOns: 0, discount: 0, delivery: 0, total: 7800 } },
  // Duo 42 (list 46); delivery 12 because 42 < 120 -> 54
  { name: "duo with delivery", items: { "PT-L": 1, "LL-M": 1 }, opts: { fulfilment: "Delivery" }, expect: { subtotal: 4600, bundleSavings: 400, tierSavings: 0, addOns: 0, discount: 0, delivery: 1200, total: 5400 } },
  // Cookie trio: 20 + 18 + 16 = 54 list -> 48
  { name: "cookie trio", items: { "KB-M": 1, "AC-M": 1, "PN-M": 1 }, expect: { subtotal: 5400, bundleSavings: 600, tierSavings: 0, addOns: 0, discount: 0, delivery: 0, total: 4800 } },
  // 4 cookies KB KB AC PN: highest -> {KB,KB,AC} = 48 (list 58), PN 16 left -> 64 (list 74)
  { name: "trio takes the priciest", items: { "KB-M": 2, "AC-M": 1, "PN-M": 1 }, expect: { subtotal: 7400, bundleSavings: 1000, tierSavings: 0, addOns: 0, discount: 0, delivery: 0, total: 6400 } },
  // 2 PT-L + 2 LL-M: two duos 84 beats one duo + 28 + 18 = 88 and none 92. Delivery 12 -> 96
  { name: "two duos", items: { "PT-L": 2, "LL-M": 2 }, opts: { fulfilment: "Delivery" }, expect: { subtotal: 9200, bundleSavings: 800, tierSavings: 0, addOns: 0, discount: 0, delivery: 1200, total: 9600 } },
  // 4 PT-L + 1 LL-M: duo 42 + 3 PT-L @26 = 120 beats 4 @26 + 18 = 122.
  // list 130; bundle saves 4, tier saves 6. Gift wrap 5 units x 2 = 10 -> 130.
  // auto 5% needs 150 (no); EARLYBIRD 8 -> 122. Delivery free as 122 >= 120 -> 122
  { name: "everything at once", items: { "PT-L": 4, "LL-M": 1 }, opts: { fulfilment: "Delivery", addOns: ["Gift wrap"], discountCode: "earlybird" },
    expect: { subtotal: 13000, bundleSavings: 400, tierSavings: 600, addOns: 1000, discount: 800, delivery: 0, total: 12200 } },
  // 6 PT-L @24 = 144 (list 168). Gift wrap 12 + card 1.50 = 13.50 -> 157.50.
  // auto 5% = 7.875 -> 7.88; no code -> 149.62; free delivery
  { name: "automatic 5% with rounding", items: { "PT-L": 6 }, opts: { fulfilment: "Delivery", addOns: ["Gift wrap", "Red packet card"] },
    expect: { subtotal: 16800, bundleSavings: 0, tierSavings: 2400, addOns: 1350, discount: 788, delivery: 0, total: 14962 } },
  // same, but EARLYBIRD 8.00 beats 7.88 -> 149.50
  { name: "best single discount wins", items: { "PT-L": 6 }, opts: { fulfilment: "Delivery", addOns: ["Gift wrap", "Red packet card"], discountCode: "EARLYBIRD" },
    expect: { subtotal: 16800, bundleSavings: 0, tierSavings: 2400, addOns: 1350, discount: 800, delivery: 0, total: 14950 } },
  // EARLYBIRD needs 60: 2 x PT-S = 32 -> not applied, message shown
  { name: "code below minimum", items: { "PT-S": 2 }, opts: { discountCode: "EARLYBIRD" }, expect: { subtotal: 3200, bundleSavings: 0, tierSavings: 0, addOns: 0, discount: 0, delivery: 0, total: 3200 } },
];

describe("golden orders (demo shop)", () => {
  for (const c of cases) {
    it(c.name, () => {
      const b = order(c.items, c.opts);
      expect({
        subtotal: b.subtotal, bundleSavings: b.bundleSavings, tierSavings: b.tierSavings, addOns: b.addOnsTotal,
        discount: b.discountTotal, delivery: b.deliveryFee, total: b.total,
      }).toEqual(c.expect);
    });
  }
  it("explains the unmet minimum", () => {
    expect(order({ "PT-S": 2 }, { discountCode: "EARLYBIRD" }).messages).toEqual(["Code EARLYBIRD needs a minimum spend of S$60.00."]);
  });
});
