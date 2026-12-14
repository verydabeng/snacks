import { describe, expect, it } from "vitest";
import { itemsText, parseCart, parseCheckout, toPayload, whatsappMessage } from "../src/order";
import { priceOrder, summaryLines } from "../src/pricing";
import { demoShop } from "./helpers";

const shop = demoShop();
const good = { items: { "PT-L": 2 }, name: "Mei", phone: "9123 4567", fulfilment: "Self pickup", preferredDate: "2027-02-01", notes: "less sweet" };

describe("parseCart", () => {
  it("keeps numeric quantities and string add-ons only", () => {
    expect(parseCart({ items: { A: "2", B: "x", C: 1 }, addOns: ["Wrap", 5], discountCode: " eb ", fulfilment: "Pickup" })).toEqual({
      items: { A: 2, C: 1 }, addOns: ["Wrap"], discountCode: "eb", fulfilment: "Pickup",
    });
  });
  it("copes with junk", () => expect(parseCart({ items: "nope" })).toEqual({ items: {}, addOns: [], discountCode: "", fulfilment: "" }));
});

describe("parseCheckout", () => {
  it("accepts a good form and drops the address for pickup (PDPA: keep only what we need)", () => {
    const r = parseCheckout({ ...good, address: "Blk 1" }, shop, "2027-01-20");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.form.address).toBe("");
  });
  it("lists every problem", () => {
    const r = parseCheckout({ items: {}, name: "", phone: "12", fulfilment: "Teleport", preferredDate: "2027-01-01" }, shop, "2027-01-20");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["fulfilment", "items", "name", "phone", "preferredDate"]);
  });
  it("needs an address for delivery", () => {
    const r = parseCheckout({ ...good, fulfilment: "Delivery", address: "" }, shop, "2027-01-20");
    expect(!r.ok && r.errors.address).toBeTruthy();
  });
  it("trims long input", () => {
    const r = parseCheckout({ ...good, name: "x".repeat(500) }, shop, "2027-01-20");
    expect(r.ok && r.form.name.length).toBe(80);
  });
});

describe("what goes to the Sheet", () => {
  it("items text lists units, bundles, add-ons and the code", () => {
    const req = { items: { "PT-L": 4, "LL-M": 1 }, addOns: ["Gift wrap"], discountCode: "earlybird", fulfilment: "Delivery" };
    const b = priceOrder(shop, req);
    expect(itemsText(b, req)).toBe("PT-L x4, LL-M x1 | Bundles: CNY Duo x1 | Add-ons: Gift wrap | Code: EARLYBIRD");
  });
  it("payload carries dollars for the money columns", () => {
    const r = parseCheckout({ ...good, items: { "PT-L": 3 } }, shop, "2027-01-20");
    if (!r.ok) throw new Error("form");
    const p = toPayload("CNY-ABCD", r.form, priceOrder(shop, r.form));
    expect(p).toMatchObject({ order_no: "CNY-ABCD", subtotal: 84, bundle_savings: 6, total: 78, delivery_fee: 0, quantities: { "PT-L": 3 }, customer_notes: "less sweet" });
  });
  it("WhatsApp message has the order number, lines and details", () => {
    const r = parseCheckout(good, shop, "2027-01-20");
    if (!r.ok) throw new Error("form");
    const msg = whatsappMessage(shop, "CNY-ABCD", r.form, summaryLines(priceOrder(shop, r.form)));
    expect(msg).toContain("order CNY-ABCD");
    expect(msg).toContain("• Pineapple tarts (Large jar, 50 pcs) × 2: S$56.00");
    expect(msg).toContain("• Total: S$56.00");
    expect(msg).toContain("Notes: less sweet");
    expect(msg).not.toContain("9123"); // phone isn't repeated back
  });
});
