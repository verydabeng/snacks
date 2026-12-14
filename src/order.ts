/**
 * Checks the checkout form the browser posts and turns it into an OrderPayload for the Sheet.
 * Collects the minimum personal data needed to fulfil an order (PDPA): name, phone, address only
 * when delivering, a date and optional notes.
 */
import type { Shop } from "./types";
import type { CartRequest, Breakdown } from "./pricing";
import type { OrderPayload } from "./backend";
import { toDollars } from "./money";

export interface CheckoutForm extends CartRequest {
  name: string;
  phone: string;
  address: string;
  preferredDate: string;
  notes: string;
  /** Honeypot: hidden from people, bots fill it in. */
  website: string;
}

export type FormResult = { ok: true; form: CheckoutForm } | { ok: false; errors: Record<string, string> };

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Parse the cart part only (used by /quote, where the customer hasn't filled the form yet). */
export function parseCart(body: Record<string, unknown>): CartRequest {
  const items: Record<string, number> = {};
  if (body.items && typeof body.items === "object") {
    for (const [sku, q] of Object.entries(body.items as Record<string, unknown>)) {
      const n = typeof q === "number" ? q : Number(q);
      if (Number.isFinite(n)) items[sku.slice(0, 32)] = n;
    }
  }
  const addOns = Array.isArray(body.addOns) ? body.addOns.filter((a): a is string => typeof a === "string").slice(0, 20) : [];
  return { items, addOns, discountCode: str(body.discountCode, 32), fulfilment: str(body.fulfilment, 80) };
}

/** today is "YYYY-MM-DD" in the shop's time zone (passed in so tests are deterministic). */
export function parseCheckout(body: Record<string, unknown>, shop: Shop, today: string): FormResult {
  const cart = parseCart(body);
  const form: CheckoutForm = {
    ...cart,
    name: str(body.name, 80),
    phone: str(body.phone, 30),
    address: str(body.address, 300),
    preferredDate: str(body.preferredDate, 10),
    notes: str(body.notes, 500),
    website: str(body.website, 200),
  };
  const errors: Record<string, string> = {};
  if (!form.name) errors.name = "Please enter your name.";
  const digits = form.phone.replace(/[^\d]/g, "");
  if (digits.length < 8 || digits.length > 15) errors.phone = "Please enter a phone number we can WhatsApp.";
  const f = shop.fulfilment.find((x) => x.option === form.fulfilment);
  if (shop.fulfilment.length && !f) errors.fulfilment = "Please choose pickup or delivery.";
  if (f?.needsAddress && form.address.length < 6) errors.address = "Please enter a delivery address.";
  if (!f?.needsAddress) form.address = ""; // don't keep data we don't need
  if (form.preferredDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.preferredDate)) errors.preferredDate = "Please pick a date.";
    else if (form.preferredDate < today) errors.preferredDate = "Please pick a date from today onwards.";
  }
  if (!Object.values(cart.items).some((q) => q > 0)) errors.items = "Your cart is empty.";
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, form };
}

/** "PT-L x3, LL-M x1 | Bundles: CNY Duo x1 | Add-ons: Gift wrap | Code: EARLYBIRD". The script reads stock from the part before the first "|". */
export function itemsText(b: Breakdown, form: CartRequest): string {
  const parts = [Object.entries(b.quantities).map(([sku, q]) => sku + " x" + q).join(", ")];
  if (b.bundleLines.length) parts.push("Bundles: " + b.bundleLines.map((l) => l.name + " x" + l.sets).join(", "));
  if (b.addOnLines.length) parts.push("Add-ons: " + b.addOnLines.map((l) => l.name).join(", "));
  if (form.discountCode && b.discountLines.some((d) => d.code === form.discountCode.toUpperCase())) parts.push("Code: " + form.discountCode.toUpperCase());
  return parts.join(" | ");
}

export function toPayload(orderNo: string, form: CheckoutForm, b: Breakdown): OrderPayload {
  return {
    order_no: orderNo,
    name: form.name,
    phone: form.phone,
    fulfilment: form.fulfilment,
    address: form.address,
    preferred_date: form.preferredDate,
    items: itemsText(b, form),
    quantities: b.quantities,
    subtotal: toDollars(b.subtotal),
    bundle_savings: toDollars(b.bundleSavings + b.tierSavings),
    addons: toDollars(b.addOnsTotal),
    discount: toDollars(b.discountTotal),
    delivery_fee: toDollars(b.deliveryFee),
    total: toDollars(b.total),
    customer_notes: form.notes,
  };
}

/** The message prefilled in WhatsApp after ordering. */
export function whatsappMessage(shop: Shop, orderNo: string, form: CheckoutForm, lines: { label: string; amount: string }[]): string {
  const out = ["Hi! I just placed order " + orderNo + " with " + shop.settings.shopName + ":", ""];
  for (const l of lines) out.push("• " + l.label + ": " + l.amount);
  out.push("", "Name: " + form.name, form.fulfilment ? "Fulfilment: " + form.fulfilment : "");
  if (form.preferredDate) out.push("Preferred date: " + form.preferredDate);
  if (form.notes) out.push("Notes: " + form.notes);
  return out.filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n").trim();
}
