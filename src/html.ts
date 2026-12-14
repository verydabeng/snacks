/**
 * Server-rendered HTML. No framework: template strings, escaped with esc(), plus one small
 * vanilla JS file (client.ts) for the cart. Mobile-first and warm (CNY red and gold on cream).
 */
import type { Product, Shop } from "./types";
import { formatMoney } from "./money";
import { productLabel } from "./pricing";
import { esc, isDriveLink, jsonForScript, shortHash } from "./util";
import { CLIENT_JS } from "./client";

const CSS = `
:root{--red:#b3261e;--red-d:#8c1d17;--gold:#d4a017;--cream:#fff8ef;--ink:#2b1d14;--muted:#7a6656;--card:#fff;--line:#f0e2cf}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;font:16px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--cream);color:var(--ink)}
a{color:var(--red)}.wrap{max-width:860px;margin:0 auto;padding:0 16px}
.hero{background:linear-gradient(135deg,var(--red),var(--red-d));color:#fff;padding:28px 0 22px;border-bottom:4px solid var(--gold)}
.hero h1{margin:0 0 6px;font-size:1.7rem}.hero p{margin:4px 0;opacity:.95}.pill{display:inline-block;background:rgba(255,255,255,.18);border-radius:99px;padding:2px 10px;font-size:.85rem;margin-top:6px}
.demo{background:#fff3c4;color:#5a4300;text-align:center;padding:8px;font-size:.9rem;border-bottom:1px solid #f0d77a}
.deals{margin:16px 0;padding:12px 14px;background:#fff;border:1px dashed var(--gold);border-radius:12px}.deals h2{margin:0 0 6px;font-size:1rem}.deals ul{margin:0;padding-left:18px}
h2.cat{font-size:1.1rem;margin:22px 0 10px}
.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}@media(min-width:640px){.grid{grid-template-columns:repeat(3,1fr)}}
.card{background:var(--card);border-radius:14px;overflow:hidden;box-shadow:0 1px 3px rgba(80,40,10,.08);display:flex;flex-direction:column}
.card img,.ph{width:100%;aspect-ratio:1;object-fit:cover;background:#f7e6cf;display:block}
.ph{display:flex;align-items:center;justify-content:center;font-size:2.4rem;color:var(--red);font-weight:700}
.card .b{padding:10px;display:flex;flex-direction:column;gap:4px;flex:1}.card h3{margin:0;font-size:.98rem}.v{color:var(--muted);font-size:.85rem}
.price{font-weight:700}.badge{font-size:.78rem;color:var(--red);font-weight:600}.out{opacity:.55}
.step{display:flex;align-items:center;gap:8px;margin-top:auto}.step button{width:34px;height:34px;border-radius:50%;border:1px solid var(--line);background:#fff;font-size:1.2rem;color:var(--red);cursor:pointer}
.step button:disabled{opacity:.35}.step output{min-width:22px;text-align:center;font-weight:700}
section.box{background:#fff;border-radius:14px;padding:16px;margin:22px 0;box-shadow:0 1px 3px rgba(80,40,10,.08)}
.lines{width:100%;border-collapse:collapse}.lines td{padding:5px 0;border-bottom:1px solid var(--line);vertical-align:top}.lines td:last-child{text-align:right;white-space:nowrap;padding-left:10px}
.lines tr.total td{font-weight:700;font-size:1.1rem;border-bottom:0}.lines tr.discount td{color:#1d7a3a}.save{color:#1d7a3a;font-size:.9rem}.msg{color:var(--red);font-size:.9rem}
label{display:block;font-weight:600;margin:12px 0 4px;font-size:.92rem}input[type=text],input[type=tel],input[type=date],textarea{width:100%;padding:10px;border:1px solid #e3cfb4;border-radius:10px;font:inherit;background:#fffdf9}
.opt{display:flex;gap:8px;align-items:flex-start;font-weight:400;margin:6px 0}.opt small{color:var(--muted)}
.err{color:var(--red);font-size:.85rem;min-height:1em}.hp{position:absolute;left:-9999px;height:0;overflow:hidden}
.btn{display:block;width:100%;padding:14px;border:0;border-radius:12px;background:var(--red);color:#fff;font-size:1.05rem;font-weight:700;cursor:pointer;text-align:center;text-decoration:none;margin-top:14px}
.btn.wa{background:#1fa855}.btn:disabled{opacity:.6}.privacy{color:var(--muted);font-size:.8rem;margin-top:10px}
.bar{position:sticky;bottom:0;background:var(--ink);color:#fff;padding:12px 16px;display:flex;justify-content:space-between;align-items:center;gap:12px}
.bar a{background:var(--gold);color:var(--ink);padding:8px 14px;border-radius:10px;text-decoration:none;font-weight:700}
.done{text-align:center}.done .lines td{text-align:left}.done .lines td:last-child{text-align:right}.done .no{font-size:2rem;font-weight:800;letter-spacing:2px;color:var(--red);margin:6px 0}
.problems li{margin:4px 0}footer{color:var(--muted);font-size:.8rem;text-align:center;padding:24px 0 80px}
`;

function layout(title: string, body: string, opts: { noindex?: boolean } = {}): string {
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    (opts.noindex !== false ? '<meta name="robots" content="noindex">' : "") +
    '<link rel="icon" href="data:,">' +
    "<title>" + esc(title) + "</title><style>" + CSS + "</style></head><body>" + body + "</body></html>"
  );
}

/** Where the browser loads a product photo from: direct https links as-is, Drive photos via our proxy. */
export function imageSrc(slug: string, p: Product): string | null {
  if (!p.image) return null;
  if (p.image.startsWith("https://") && !isDriveLink(p.image)) return p.image;
  return "/img/" + encodeURIComponent(slug) + "/" + encodeURIComponent(p.sku) + "?v=" + shortHash(p.image);
}

function dealLines(shop: Shop): string[] {
  const bySku = new Map(shop.products.map((p) => [p.sku, p]));
  const out: string[] = [];
  for (const b of shop.bundles) {
    if (b.type === "fixed") {
      const what = b.items.map((i) => (i.qty > 1 ? i.qty + " × " : "") + productLabel(bySku.get(i.sku)!)).join(" + ");
      out.push(esc(b.name) + ": " + esc(what) + " for <b>" + formatMoney(b.price) + "</b>");
    } else {
      const all = b.pool.length === shop.products.length;
      out.push(esc(b.name) + ": any " + b.qty + (all ? "" : " of " + esc(b.pool.map((s) => bySku.get(s)!.name).filter((n, i, a) => a.indexOf(n) === i).join(", "))) + " for <b>" + formatMoney(b.price) + "</b>");
    }
  }
  for (const t of shop.tiers) out.push("Buy " + t.minQty + "+ " + esc(productLabel(bySku.get(t.sku)!)) + ": <b>" + formatMoney(t.unitPrice) + "</b> each");
  for (const d of shop.discounts) {
    if (d.code) continue; // codes are for people who were given them
    out.push((d.type === "percent" ? d.value + "% off" : formatMoney(d.value) + " off") + (d.minSpend ? " orders from " + formatMoney(d.minSpend) : " every order"));
  }
  return out;
}

function productCard(slug: string, p: Product, closed: boolean): string {
  const src = imageSrc(slug, p);
  const soldOut = !p.available || p.remaining === 0;
  const badge = !p.available ? "Not available" : p.remaining === 0 ? "Sold out" : p.remaining !== null && p.remaining <= 10 ? "Only " + p.remaining + " left" : "";
  const img = src
    ? '<img src="' + esc(src) + '" alt="' + esc(productLabel(p)) + '" loading="lazy" width="400" height="400">'
    : '<div class="ph" aria-hidden="true">' + esc(p.name.slice(0, 1)) + "</div>";
  const stepper = soldOut || closed
    ? ""
    : '<div class="step"><button type="button" data-dec="' + esc(p.sku) + '" aria-label="Remove one" disabled>−</button><output data-qty="' + esc(p.sku) + '">0</output><button type="button" data-inc="' + esc(p.sku) + '" aria-label="Add one">+</button></div>';
  return (
    '<article class="card' + (soldOut ? " out" : "") + '">' + img + '<div class="b"><h3>' + esc(p.name) + "</h3>" +
    (p.variant ? '<div class="v">' + esc(p.variant) + "</div>" : "") +
    '<div class="price">' + formatMoney(p.unitPrice) + "</div>" + (badge ? '<div class="badge">' + esc(badge) + "</div>" : "") + stepper + "</div></article>"
  );
}

function prettyDate(iso: string): string {
  const d = new Date(iso + "T00:00:00Z");
  return d.toLocaleDateString("en-SG", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export function shopPage(shop: Shop, slug: string, opts: { demo: boolean; closed: boolean; today: string }): string {
  const s = shop.settings;
  const cats = [...new Set(shop.products.map((p) => p.category || ""))];
  const grid = cats
    .map((c) => (c && cats.length > 1 ? '<h2 class="cat">' + esc(c) + "</h2>" : "") + '<div class="grid">' + shop.products.filter((p) => (p.category || "") === c).map((p) => productCard(slug, p, opts.closed)).join("") + "</div>")
    .join("");
  const deals = dealLines(shop);
  const hasCodes = shop.discounts.some((d) => d.code);

  const fulfilment = shop.fulfilment
    .map((f, i) => {
      const fee = f.fee === 0 ? "Free" : formatMoney(f.fee) + (f.freeAbove !== null ? ", free from " + formatMoney(f.freeAbove) : "");
      return '<label class="opt"><input type="radio" name="fulfilment" value="' + esc(f.option) + '" data-address="' + (f.needsAddress ? 1 : 0) + '"' + (i === 0 ? " checked" : "") + "><span>" + esc(f.option) + " <small>(" + esc(fee) + ")" + (f.note ? " · " + esc(f.note) : "") + "</small></span></label>";
    })
    .join("");
  const addOns = shop.addOns
    .map((a) => '<label class="opt"><input type="checkbox" name="addOns" value="' + esc(a.name) + '"><span>' + esc(a.name) + " <small>(" + formatMoney(a.price) + (a.per === "item" ? " per item" : "") + ")</small></span></label>")
    .join("");

  const form = opts.closed
    ? '<section class="box"><h2>Orders are closed</h2><p>' + esc(s.shopName) + " stopped taking orders on " + esc(prettyDate(s.cutoffDate!)) + ". Thank you!</p></section>"
    : '<section class="box" id="checkout"><h2>Your order</h2><div id="summary"><p class="v">Tap + on the snacks you want.</p></div>' +
      '<form id="order" novalidate>' +
      (fulfilment ? "<label>Pickup or delivery</label>" + fulfilment : "") +
      '<div id="addressWrap" hidden><label for="address">Delivery address</label><textarea id="address" name="address" rows="2" autocomplete="street-address"></textarea><div class="err" data-err="address"></div></div>' +
      (addOns ? "<label>Extras</label>" + addOns : "") +
      (hasCodes ? '<label for="discountCode">Promo code</label><input type="text" id="discountCode" name="discountCode" autocapitalize="characters">' : "") +
      '<label for="name">Your name</label><input type="text" id="name" name="name" autocomplete="name" required><div class="err" data-err="name"></div>' +
      '<label for="phone">Phone (WhatsApp)</label><input type="tel" id="phone" name="phone" autocomplete="tel" inputmode="tel" required><div class="err" data-err="phone"></div>' +
      '<label for="preferredDate">Preferred pickup / delivery date</label><input type="date" id="preferredDate" name="preferredDate" min="' + esc(opts.today) + '"><div class="err" data-err="preferredDate"></div>' +
      '<label for="notes">Notes for ' + esc(s.shopName) + ' <small>(optional)</small></label><textarea id="notes" name="notes" rows="2" placeholder="e.g. less sweet, mix flavours"></textarea>' +
      '<div class="hp" aria-hidden="true"><label>Website <input type="text" name="website" tabindex="-1" autocomplete="off"></label></div>' +
      '<div class="err" data-err="form"></div><button class="btn" type="submit" id="submit" disabled>Place order</button>' +
      '<p class="privacy">Your details go only to ' + esc(s.shopName) + " to prepare your order. Payment and confirmation are arranged directly with them.</p></form></section>";

  const data = {
    slug,
    demo: opts.demo,
    products: shop.products.map((p) => ({ sku: p.sku, max: p.available ? Math.min(p.remaining ?? 99, 99) : 0 })),
  };

  return layout(
    s.shopName,
    (opts.demo ? '<div class="demo">Demo shop: orders here are not sent to anyone.</div>' : "") +
      '<header class="hero"><div class="wrap"><h1>' + esc(s.shopName) + "</h1>" + (s.notice ? "<p>" + esc(s.notice) + "</p>" : "") +
      (s.cutoffDate && !opts.closed ? '<span class="pill">Order by ' + esc(prettyDate(s.cutoffDate)) + "</span>" : "") + "</div></header>" +
      '<main class="wrap" id="main">' + (deals.length ? '<div class="deals"><h2>Deals</h2><ul>' + deals.map((d) => "<li>" + d + "</li>").join("") + "</ul></div>" : "") +
      grid + form + "</main>" +
      (opts.closed ? "" : '<div class="bar" id="bar" hidden><span id="barText"></span><a href="#checkout">Checkout</a></div>') +
      "<footer>Orders are recorded in " + esc(s.shopName) + "'s own Google Sheet.</footer>" +
      '<script type="application/json" id="shop-data">' + jsonForScript(data) + "<\/script><script>" + CLIENT_JS + "<\/script>",
  );
}

export function problemsPage(slug: string, problems: string[]): string {
  return layout(
    "Shop setup needs a fix",
    '<header class="hero"><div class="wrap"><h1>This shop is almost ready</h1><p>The shop\'s Google Sheet has a few things to fix.</p></div></header>' +
      '<main class="wrap"><section class="box"><h2>For the seller</h2><p>Fix these in your Sheet, then open <a href="/' + esc(slug) + '/refresh">/' + esc(slug) + "/refresh</a>.</p>" +
      '<ul class="problems">' + problems.map((p) => "<li>" + esc(p) + "</li>").join("") + "</ul></section></main>",
  );
}

export function messagePage(title: string, message: string, status = 200): Response {
  return html(layout(title, '<header class="hero"><div class="wrap"><h1>' + esc(title) + '</h1></div></header><main class="wrap"><section class="box"><p>' + esc(message) + "</p></section></main>"), status);
}

export function landingPage(): string {
  return layout(
    "Sheet Shop",
    '<header class="hero"><div class="wrap"><h1>Sheet Shop</h1><p>Take orders from a Google Sheet. Built for home bakers.</p></div></header>' +
      '<main class="wrap"><section class="box"><p>Each seller gets a page like <a href="/demo">/demo</a>. Products, prices and deals come from their own Google Sheet, and orders land back in it.</p>' +
      '<a class="btn" href="/demo">See the demo shop</a></section></main>',
    { noindex: false },
  );
}

export function html(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", ...headers } });
}
