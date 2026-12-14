import { describe, expect, it } from "vitest";
import { validateShop } from "../src/validate";
import type { RawShop } from "../src/types";
import { demoRaw } from "./helpers";

/** Demo data with one tab replaced. */
const withTab = (tab: keyof RawShop["tabs"], rows: RawShop["tabs"]["Products"]): RawShop => {
  const raw = demoRaw();
  raw.tabs[tab] = rows;
  return raw;
};
const problems = (raw: RawShop): string[] => {
  const r = validateShop(raw);
  return r.ok ? [] : r.problems;
};

describe("validateShop: happy path", () => {
  it("accepts the demo sheet and converts money to cents", () => {
    const r = validateShop(demoRaw());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const s = r.shop;
    expect(s.settings).toMatchObject({ shopName: "Auntie Mei's CNY Goodies", whatsapp: null, cutoffDate: "2027-02-03", orderPrefix: "CNY" });
    expect(s.products.find((p) => p.sku === "PT-L")).toMatchObject({ unitPrice: 2800, stock: 40, remaining: 40 });
    expect(s.products.find((p) => p.sku === "PT-S")).toMatchObject({ stock: null, remaining: null });
    expect(s.tiers).toContainEqual({ sku: "LL-M", minQty: 4, unitPrice: 1650 });
    expect(s.bundles[1]).toEqual({ type: "pick_any", id: "TRIO", name: "Cookie trio", pool: ["KB-M", "AC-M", "PN-M"], qty: 3, price: 4800, applyTo: "highest" });
    expect(s.fulfilment.map((f) => [f.option, f.needsAddress])).toEqual([["Self pickup", false], ["Delivery", true]]);
    expect(s.discounts[1]).toEqual({ code: "EARLYBIRD", type: "amount", value: 800, minSpend: 6000, stackable: false });
  });
  it("skips blank rows and uses _row numbers from the script", () => {
    const raw = withTab("Tiers", [{ sku: null, min_qty: null, unit_price: null }, { sku: "PT-XL", min_qty: 3, unit_price: 1, _row: 7 }]);
    expect(problems(raw)).toEqual(["Tiers row 7: unknown sku PT-XL"]);
  });
  it("normalises a Singapore WhatsApp number", () => {
    const raw = demoRaw();
    raw.tabs.Settings.push({ key: "whatsapp", value: "9123 4567" });
    const r = validateShop(raw);
    expect(r.ok && r.shop.settings.whatsapp).toBe("6591234567");
  });
  it("counts stock remaining from the script, floored at 0", () => {
    const raw = demoRaw();
    raw.remaining = { "PT-L": -3 };
    const r = validateShop(raw);
    expect(r.ok && r.shop.products.find((p) => p.sku === "PT-L")!.remaining).toBe(0);
  });
  it("accepts fixed bundle items without a quantity (means x1) and pick_any pools of skus or ALL", () => {
    const raw = withTab("Bundles", [
      { bundle_id: "F", type: "fixed", name: "F", items: "PT-L, LL-M x2", price: 50 },
      { bundle_id: "S", type: "pick_any", name: "S", pool: "PT-L, PT-S", qty: 2, price: 30 },
      { bundle_id: "ALL", type: "pick_any", name: "All", pool: "ALL", qty: 4, price: 60, apply_to: "lowest" },
    ]);
    const r = validateShop(raw);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.shop.bundles[0]).toMatchObject({ items: [{ sku: "PT-L", qty: 1 }, { sku: "LL-M", qty: 2 }] });
    expect(r.shop.bundles[1]).toMatchObject({ pool: ["PT-L", "PT-S"] });
    expect(r.shop.bundles[2]).toMatchObject({ pool: ["PT-L", "PT-S", "LL-M", "KB-M", "AC-M", "PN-M", "NG-1"], applyTo: "lowest" });
  });
});

describe("validateShop: friendly problems", () => {
  it("missing tabs", () => {
    expect(problems({ tabs: {} } as unknown as RawShop)).toEqual(["Missing tab: Settings", "Missing tab: Products"]);
  });
  it("settings", () => {
    const raw = demoRaw();
    raw.tabs.Settings = [{ key: "whatsapp", value: "call me" }, { key: "cutoff_date", value: "next week" }, { key: "currency", value: "USD" }];
    expect(problems(raw)).toEqual([
      "Settings: shop_name is missing",
      "Settings: whatsapp 'call me' doesn't look like a phone number",
      "Settings: cutoff_date must be a date like 2027-01-31",
      "Settings: only currency SGD is supported for now",
    ]);
  });
  it("products", () => {
    const raw = withTab("Products", [
      { sku: "A 1", name: "x", unit_price: 1 },
      { sku: "B", name: "", unit_price: "abc", available: "maybe", stock: -1, image: "http://x.com/a.jpg" },
      { sku: "C", name: "c", unit_price: 0 },
      { sku: "C", name: "c2", unit_price: 1 },
      { sku: "", name: "no sku", unit_price: 1 },
    ]);
    raw.tabs.Tiers = []; raw.tabs.Bundles = []; raw.tabs.AddOns = [];
    expect(problems(raw)).toEqual([
      "Products row 2: sku 'A 1' may only use letters, numbers, - and _",
      "Products row 3: name is missing",
      "Products row 3: unit_price is not a valid number",
      "Products row 3: available must be TRUE or FALSE",
      "Products row 3: stock can't be negative",
      "Products row 3: image links must start with https://",
      "Products row 4: unit_price must be more than 0",
      "Products row 5: duplicate sku C",
      "Products row 6: sku is missing",
    ]);
  });
  it("tiers", () => {
    expect(problems(withTab("Tiers", [{ sku: "PT-XL", min_qty: 3, unit_price: 20 }, { sku: "PT-L", min_qty: 1, unit_price: 20 }, { sku: "PT-L", min_qty: "", unit_price: 20 }]))).toEqual([
      "Tiers row 2: unknown sku PT-XL", "Tiers row 3: min_qty must be 2 or more", "Tiers row 4: min_qty is missing",
    ]);
  });
  it("bundles", () => {
    expect(problems(withTab("Bundles", [
      { bundle_id: "A", type: "combo", price: 10 },
      { bundle_id: "B", type: "fixed", items: "PT-L x1, ZZ x1", price: 10 },
      { bundle_id: "C", type: "fixed", items: "", price: 10 },
      { bundle_id: "D", type: "pick_any", pool: "category:Nope", qty: 3, price: 10 },
      { bundle_id: "E", type: "pick_any", pool: "ALL", qty: 1, price: 10, apply_to: "middle" },
      { bundle_id: "F", type: "fixed", items: "PT-L x1", price: "" },
    ]))).toEqual([
      "Bundles row 2: type must be fixed or pick_any",
      "Bundles row 3: unknown sku ZZ",
      "Bundles row 4: fixed bundles need items like 'PT-L x1, LL-M x1'",
      "Bundles row 5: no products in category 'nope'",
      "Bundles row 6: apply_to must be highest or lowest",
      "Bundles row 6: qty must be 2 or more",
      "Bundles row 7: price is missing",
    ]);
  });
  it("fulfilment, add-ons and discounts", () => {
    const raw = demoRaw();
    raw.tabs.Fulfilment = [{ option: "", fee: 3 }, { option: "Pickup", fee: -1 }, { option: "Courier", fee: 5 }, { option: "Courier", fee: 6 }];
    raw.tabs.AddOns = [{ name: "", price: 1 }, { name: "Box", price: 1, per: "jar" }, { name: "Bow", price: 1, per: "item", applies_to: "PT-L, XX" }];
    raw.tabs.Discounts = [{ type: "percent", value: 120 }, { code: "A", type: "free", value: 1 }, { code: "B", type: "amount", value: 5 }, { code: "b", type: "amount", value: 5 }];
    expect(problems(raw)).toEqual([
      "Fulfilment row 2: option is missing",
      "Fulfilment row 3: fee can't be negative",
      "Fulfilment row 5: duplicate option Courier",
      "AddOns row 2: name is missing",
      "AddOns row 3: per must be item or order",
      "AddOns row 4: unknown sku XX",
      "Discounts row 2: value must be between 0 and 100",
      "Discounts row 3: type must be percent or amount",
      "Discounts row 5: duplicate code B",
    ]);
  });
  it("needs_address can override the 'deliver' guess", () => {
    const raw = demoRaw();
    raw.tabs.Fulfilment = [{ option: "Courier", fee: 5, needs_address: true }, { option: "Delivery to MRT", fee: 3, needs_address: "no" }];
    const r = validateShop(raw);
    expect(r.ok && r.shop.fulfilment.map((f) => f.needsAddress)).toEqual([true, false]);
  });
});
