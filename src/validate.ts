/**
 * Turns the loose spreadsheet rows from the seller's Sheet into strict Shop types, collecting
 * every problem as a friendly message like "Tiers row 3: unknown sku PT-XL" so the seller can
 * fix them all in one go. Nothing downstream ever has to second-guess the data.
 */
import type { AddOn, Bundle, Cell, Discount, Fulfilment, Product, RawRow, RawShop, Settings, Shop, Tier } from "./types";
import { parseBool, parseInteger, parseMoney, parseNumber, type Parsed } from "./money";
import { normaliseWhatsapp } from "./whatsapp";

export type ValidationResult = { ok: true; shop: Shop } | { ok: false; problems: string[] };

const SKU_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const text = (c: Cell | undefined): string => (c === null || c === undefined ? "" : String(c).trim());
const isBlankRow = (r: RawRow): boolean => Object.entries(r).every(([k, v]) => k === "_row" || text(v) === "");
/** Sheet row number for messages: Code.gs sends _row; otherwise header is row 1. */
const rowNo = (r: RawRow, i: number): number => (typeof r._row === "number" ? r._row : i + 2);
/** "PT-L, LL-M" / "PT-L LL-M" -> ["PT-L", "LL-M"]. */
const list = (c: Cell | undefined): string[] => text(c).split(/[\s,;]+/).filter(Boolean);

export function validateShop(raw: RawShop): ValidationResult {
  const problems: string[] = [];
  const tabs = raw.tabs ?? ({} as RawShop["tabs"]);
  if (!Array.isArray(tabs.Settings)) problems.push("Missing tab: Settings");
  if (!Array.isArray(tabs.Products)) problems.push("Missing tab: Products");
  if (problems.length) return { ok: false, problems };

  // Small helper so each tab reads like a checklist: at(tab, row)("column", parser, rule).
  const rows = (name: keyof RawShop["tabs"]) =>
    (tabs[name] ?? []).map((r, i) => ({ r, n: rowNo(r, i) })).filter(({ r }) => !isBlankRow(r));
  const err = (tab: string, n: number, msg: string) => problems.push(tab + " row " + n + ": " + msg);

  /** Read a numeric column, reporting blanks (when required) and garbage. */
  function num<T>(tab: string, n: number, col: string, p: Parsed<T>, required: boolean): T | null {
    if (p.kind === "ok") return p.value;
    if (p.kind === "invalid") err(tab, n, col + " is not a valid number");
    else if (required) err(tab, n, col + " is missing");
    return null;
  }

  // --- Settings (key/value rows) ------------------------------------------------------------
  const kv = new Map<string, string>();
  for (const { r } of rows("Settings")) kv.set(text(r.key).toLowerCase(), text(r.value));
  const shopName = kv.get("shop_name") ?? "";
  if (!shopName) problems.push("Settings: shop_name is missing");
  const waRaw = kv.get("whatsapp") ?? "";
  const whatsapp = waRaw ? normaliseWhatsapp(waRaw) : null;
  if (waRaw && !whatsapp) problems.push("Settings: whatsapp '" + waRaw + "' doesn't look like a phone number");
  const cutoffDate = kv.get("cutoff_date") || null;
  if (cutoffDate && !DATE_RE.test(cutoffDate)) problems.push("Settings: cutoff_date must be a date like 2027-01-31");
  const currency = (kv.get("currency") || "SGD").toUpperCase();
  if (currency !== "SGD") problems.push("Settings: only currency SGD is supported for now");
  const orderPrefix = (kv.get("order_prefix") || "ORD").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6) || "ORD";
  const settings: Settings = { shopName, whatsapp, cutoffDate, currency: "SGD", notice: kv.get("notice") ?? "", orderPrefix };

  // --- Products -----------------------------------------------------------------------------
  const products: Product[] = [];
  const remaining = raw.remaining ?? {};
  for (const { r, n } of rows("Products")) {
    const sku = text(r.sku);
    if (!SKU_RE.test(sku)) { err("Products", n, sku ? "sku '" + sku + "' may only use letters, numbers, - and _" : "sku is missing"); continue; }
    if (products.some((p) => p.sku === sku)) { err("Products", n, "duplicate sku " + sku); continue; }
    const name = text(r.name);
    if (!name) err("Products", n, "name is missing");
    const unitPrice = num("Products", n, "unit_price", parseMoney(r.unit_price), true);
    if (unitPrice !== null && unitPrice <= 0) err("Products", n, "unit_price must be more than 0");
    const avail = parseBool(r.available);
    if (avail.kind === "invalid") err("Products", n, "available must be TRUE or FALSE");
    const stock = num("Products", n, "stock", parseInteger(r.stock), false);
    if (stock !== null && stock < 0) err("Products", n, "stock can't be negative");
    const image = text(r.image);
    if (image.startsWith("http://")) err("Products", n, "image links must start with https://");
    const rem = remaining[sku];
    products.push({
      sku, name, variant: text(r.variant), category: text(r.category), unitPrice: unitPrice ?? 0, image,
      available: avail.kind === "ok" ? avail.value : true, stock,
      remaining: stock === null ? null : Math.max(0, typeof rem === "number" ? rem : stock),
    });
  }
  if (products.length === 0) problems.push("Products: add at least one product");
  const known = new Set(products.map((p) => p.sku));
  const checkSku = (tab: string, n: number, sku: string): boolean => {
    if (known.has(sku)) return true;
    err(tab, n, sku ? "unknown sku " + sku : "sku is missing");
    return false;
  };

  // --- Tiers --------------------------------------------------------------------------------
  const tiers: Tier[] = [];
  for (const { r, n } of rows("Tiers")) {
    const sku = text(r.sku);
    const minQty = num("Tiers", n, "min_qty", parseInteger(r.min_qty), true);
    const unitPrice = num("Tiers", n, "unit_price", parseMoney(r.unit_price), true);
    if (!checkSku("Tiers", n, sku) || minQty === null || unitPrice === null) continue;
    if (minQty < 2) { err("Tiers", n, "min_qty must be 2 or more"); continue; }
    if (unitPrice < 0) { err("Tiers", n, "unit_price can't be negative"); continue; }
    tiers.push({ sku, minQty, unitPrice });
  }

  // --- Bundles ------------------------------------------------------------------------------
  const bundles: Bundle[] = [];
  for (const { r, n } of rows("Bundles")) {
    const id = text(r.bundle_id) || "row" + n;
    const type = text(r.type).toLowerCase();
    const name = text(r.name) || id;
    const price = num("Bundles", n, "price", parseMoney(r.price), true);
    if (price === null) continue;
    if (price <= 0) { err("Bundles", n, "price must be more than 0"); continue; }
    if (type === "fixed") {
      const items: { sku: string; qty: number }[] = [];
      let bad = false;
      for (const part of text(r.items).split(",").map((s) => s.trim()).filter(Boolean)) {
        const m = /^(\S+)\s+[x×*]\s*(\d+)$/i.exec(part) ?? /^(\S+)$/.exec(part);
        const sku = m?.[1] ?? "";
        const qty = m?.[2] ? Number(m[2]) : 1;
        if (!m) { err("Bundles", n, "can't read item '" + part + "' (write it like PT-L x1)"); bad = true; continue; }
        if (!checkSku("Bundles", n, sku)) { bad = true; continue; }
        if (qty < 1) { err("Bundles", n, "quantity must be at least 1 in '" + part + "'"); bad = true; continue; }
        items.push({ sku, qty });
      }
      if (!bad && items.length === 0) { err("Bundles", n, "fixed bundles need items like 'PT-L x1, LL-M x1'"); bad = true; }
      if (!bad) bundles.push({ type: "fixed", id, name, items, price });
    } else if (type === "pick_any") {
      const qty = num("Bundles", n, "qty", parseInteger(r.qty), true);
      const poolText = text(r.pool);
      let pool: string[] = [];
      if (!poolText || poolText.toUpperCase() === "ALL") pool = [...known];
      else if (/^category:/i.test(poolText)) {
        const cat = poolText.slice(poolText.indexOf(":") + 1).trim().toLowerCase();
        pool = products.filter((p) => p.category.toLowerCase() === cat).map((p) => p.sku);
        if (pool.length === 0) err("Bundles", n, "no products in category '" + cat + "'");
      } else pool = list(poolText).filter((sku) => checkSku("Bundles", n, sku));
      const applyTo = (text(r.apply_to) || "highest").toLowerCase();
      if (applyTo !== "highest" && applyTo !== "lowest") err("Bundles", n, "apply_to must be highest or lowest");
      if (qty !== null && qty < 2) err("Bundles", n, "qty must be 2 or more");
      if (qty !== null && qty >= 2 && pool.length > 0 && (applyTo === "highest" || applyTo === "lowest")) {
        bundles.push({ type: "pick_any", id, name, pool, qty, price, applyTo });
      }
    } else err("Bundles", n, "type must be fixed or pick_any");
  }

  // --- Fulfilment ---------------------------------------------------------------------------
  const fulfilment: Fulfilment[] = [];
  for (const { r, n } of rows("Fulfilment")) {
    const option = text(r.option);
    if (!option) { err("Fulfilment", n, "option is missing"); continue; }
    if (fulfilment.some((f) => f.option === option)) { err("Fulfilment", n, "duplicate option " + option); continue; }
    const fee = num("Fulfilment", n, "fee", parseMoney(r.fee), false) ?? 0;
    const freeAbove = num("Fulfilment", n, "free_above", parseMoney(r.free_above), false);
    if (fee < 0) { err("Fulfilment", n, "fee can't be negative"); continue; }
    const na = parseBool(r.needs_address);
    // Default: anything that says "deliver" needs an address.
    const needsAddress = na.kind === "ok" ? na.value : /deliver/i.test(option);
    fulfilment.push({ option, fee, freeAbove, note: text(r.note), needsAddress });
  }

  // --- AddOns -------------------------------------------------------------------------------
  const addOns: AddOn[] = [];
  for (const { r, n } of rows("AddOns")) {
    const name = text(r.name);
    if (!name) { err("AddOns", n, "name is missing"); continue; }
    const price = num("AddOns", n, "price", parseMoney(r.price), true);
    const per = (text(r.per) || "order").toLowerCase();
    if (per !== "item" && per !== "order") { err("AddOns", n, "per must be item or order"); continue; }
    const skus = list(r.applies_to);
    const okSkus = skus.every((s) => checkSku("AddOns", n, s));
    if (price === null || !okSkus) continue;
    if (price < 0) { err("AddOns", n, "price can't be negative"); continue; }
    addOns.push({ name, price, per, appliesTo: skus.length ? skus : null });
  }

  // --- Discounts ----------------------------------------------------------------------------
  const discounts: Discount[] = [];
  for (const { r, n } of rows("Discounts")) {
    const code = text(r.code).toUpperCase() || null;
    if (code && discounts.some((d) => d.code === code)) { err("Discounts", n, "duplicate code " + code); continue; }
    const type = text(r.type).toLowerCase();
    if (type !== "percent" && type !== "amount") { err("Discounts", n, "type must be percent or amount"); continue; }
    const value = type === "percent" ? num("Discounts", n, "value", parseNumber(r.value), true) : num("Discounts", n, "value", parseMoney(r.value), true);
    const minSpend = num("Discounts", n, "min_spend", parseMoney(r.min_spend), false) ?? 0;
    const st = parseBool(r.stackable);
    if (value === null) continue;
    if (value <= 0 || (type === "percent" && value > 100)) { err("Discounts", n, type === "percent" ? "value must be between 0 and 100" : "value must be more than 0"); continue; }
    discounts.push({ code, type, value, minSpend, stackable: st.kind === "ok" && st.value });
  }

  if (problems.length) return { ok: false, problems };
  return { ok: true, shop: { settings, products, tiers, bundles, fulfilment, addOns, discounts } };
}
