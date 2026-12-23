# Sheet Shop

Turn any seller's Google Sheet into a small, fast order-taking shop. Built first for a friend who sells homemade Chinese New Year snacks in Singapore.

- **Live demo:** https://snacks.verydabeng.com/demo (sample data, orders are only logged)
- **One Worker, many sellers:** `https://snacks.verydabeng.com/{slug}`
- **The seller's Sheet is the database:** products, prices, deals and stock come from it, and orders are appended to it.
- **No payments:** after ordering, the customer sees an order number, the price breakdown and a WhatsApp button. Payment, confirmation and changes stay between the seller and the customer (Status and Notes columns).

## Architecture

```mermaid
flowchart LR
  C[Customer's phone] -->|GET /slug| W[Cloudflare Worker<br/>snacks.verydabeng.com]
  W -->|seller:slug| KV[(KV<br/>slug → exec URL + secret<br/>image cache, demo data)]
  W -->|GET ?action=shop<br/>cached 5 min| AS[Seller's Apps Script<br/>web app, runs as seller]
  C -->|POST /slug/quote| W
  C -->|POST /slug/order| W
  W -->|POST order + secret<br/>302 → GET result| AS
  W -->|GET ?action=image&sku=X<br/>once, then KV| AS
  AS --> S[(Seller's Google Sheet<br/>Settings · Products · Tiers · Bundles<br/>Fulfilment · AddOns · Discounts · Orders)]
  AS --> D[(Seller's Drive<br/>photos folder)]
  W -.->|wa.me link with order| WA[WhatsApp to seller]
```

**Request flow for an order**

1. The browser keeps the cart and asks `POST /{slug}/quote` for prices whenever it changes. The Worker does all the pricing, so the browser never computes totals.
2. `POST /{slug}/order` checks the form (honeypot, per-IP rate limit, cut-off date, PDPA-minimal fields), prices the order again, and pre-checks stock against the cached Sheet.
3. The Worker POSTs `{action:"order", secret, order}` to the seller's `/exec` URL. Apps Script answers a POST with a **302** to `script.googleusercontent.com`. The script has already run by then, so the Worker follows with a **GET** (done by hand with `redirect: "manual"`, and tested).
4. Code.gs takes a **LockService** lock, recalculates the remaining stock from the Orders tab (rows not Cancelled), rejects the order if there isn't enough, otherwise appends the row with Status **New**. The lock means two people can't both buy the last jar.
5. The customer sees **Order received · CNY-7K3F**, the breakdown, and a wa.me button with the order typed in.

**Why it's built this way:** the seller already knows Google Sheets, so they don't need a dashboard. Their data stays in their own account. You fix bugs in one place (the Worker), and Code.gs stays small and simple.

## Pricing rules (src/pricing.ts)

Pure functions, money in integer cents. The Worker is the single source of truth: the Sheet stores the breakdown the Worker sends. Rules are applied in this order:

1. **Bundles.** `fixed` means an exact set. `pick_any` means any N units from a pool (sku list, `ALL` or `category:X`). Units are sorted by price (`highest` or `lowest` first) and grouped into sets. A memoised search tries every number of sets for each bundle and keeps the **cheapest total for the customer**. Using zero sets is always an option, so a bundle can never make an order more expensive. The search is capped, with a greedy fallback for huge carts.
2. **Leftover units** are priced at the best matching **tier**, or at the unit price if no tier applies.
3. **Add-ons** are charged per item (matching units) or once per order.
4. **Discounts** apply to items plus add-ons. The best single discount is used, unless all the *stackable* ones together save more. A discount can never exceed the order.
5. **Fulfilment fee.** It is waived when the order total after discounts reaches `free_above`.

## Files

| Path | What it is |
|---|---|
| `src/index.ts` | Router and request handlers (shop page, quote, order, image proxy, refresh) |
| `src/pricing.ts` | The pricing engine, stock pre-check, and summary lines |
| `src/validate.ts` | Turns raw Sheet rows into typed data, listing friendly problems such as "Tiers row 3: unknown sku PT-XL" |
| `src/backend.ts` | `AppsScriptBackend` (fetch, 302 handling, image base64) and `DemoBackend` (KV) |
| `src/order.ts` | Checkout form parsing, the Sheet payload, and the WhatsApp message |
| `src/html.ts`, `src/client.ts` | Server-rendered HTML/CSS, plus the small vanilla JS cart |
| `src/cache.ts` | Shop data cache (30 s in memory, then 5 min in the Cache API) and image KV keys |
| `src/money.ts`, `src/orderno.ts`, `src/whatsapp.ts`, `src/ratelimit.ts`, `src/util.ts` | Small helpers |
| `apps-script/Code.gs` | The seller's script: GET shop, GET image, POST order (secret and lock) |
| `demo/` | Demo seller data (`demo-shop.json`) and placeholder photos |
| `template/Snack Shop Template.xlsx` | Template Sheet (header notes, dropdowns, Summary formulas), built by `scripts/make-template.py` |
| `scripts/` | `register-seller.mjs`, `seed-demo.sh`, `check-apps-script.mjs`, template and image generators |
| `docs/SELLER-SETUP.md` | Guide for sellers, plus how to register a slug |
| `test/` | Vitest tests (see below) |

## Tests

```bash
npm install
npm run check        # typecheck (strict TS) + Code.gs lint + all tests
npm test             # tests only
```

| File | Covers |
|---|---|
| `pricing.test.ts` | One describe block per rule: tiers, fixed and pick_any bundles, bundle search, add-ons, discounts, fulfilment, stock |
| `golden.test.ts` | 10 demo-shop orders with totals worked out by hand (the working is in the comments) |
| `pricing.property.test.ts` | fast-check invariants: total ≥ 0 and adds up, bundles never more expensive than buying without them, discount ≤ base, every unit priced once, deterministic |
| `validate.test.ts` | Sheet validation and the exact friendly messages |
| `worker.test.ts` | Real routes with in-memory KV and a fake Apps Script that does Google's 302 (caching, refresh, stock rejection, duplicate order numbers, honeypot, rate limit, cut-off, image KV cache) |
| `backend.test.ts` | The POST→302→GET flow, HTML sign-in page detection, image decoding |
| `apps-script.test.ts` | Code.gs in a Node vm with fakes for SpreadsheetApp, LockService and DriveApp (secret, stock under lock, formula injection, column order, photo lookup) |
| `order.test.ts`, `money.test.ts`, `small-modules.test.ts` | Forms, money parsing, order numbers, WhatsApp links, rate limiter and utilities |

## Run locally

```bash
scripts/seed-demo.sh --local     # loads the demo seller into local KV
npx wrangler dev                 # http://localhost:8787/demo
```

## Deploy

```bash
npx wrangler login               # once
npm run deploy                   # runs all checks, then wrangler deploy
scripts/seed-demo.sh --remote    # only needed if the demo data changes
```

`wrangler.jsonc` binds KV namespace `sheetshop-SHOP_KV` and the custom domain `snacks.verydabeng.com`. The first deploy was made through the Cloudflare API with the same settings, so `wrangler deploy` takes over cleanly.

## Adding a seller

See [docs/SELLER-SETUP.md](docs/SELLER-SETUP.md). In short, the seller copies the template, pastes Code.gs, deploys it as a web app (Execute as me, access Anyone) and sends you the URL and secret from the **Sheet Shop** menu. Then you run:

```bash
npm run register -- auntie-mei "https://script.google.com/macros/s/XXXX/exec" "<secret>"
```

## KV keys

| Key | Value |
|---|---|
| `seller:{slug}` | `{"mode":"apps_script","execUrl":"…/exec","secret":"…"}` or `{"mode":"demo"}` |
| `demo:data` | The demo seller's raw Sheet JSON |
| `demo:img:{sku}` | Demo photos (metadata `{mime}`) |
| `img:{slug}:{sku}:{hash}` | Cached seller photos. The hash comes from the image name, so a new photo gets a new key. Expires after 30 days |

## Security and privacy notes

- POST to the seller's script needs the shared secret, which lives in the script's Script Properties and in KV. GET only returns public tabs, never Orders. The image endpoint only serves photos listed in Products.
- Customer text is prefixed with `'` when it starts with `= + - @`, so it can't become a Sheet formula.
- Collected data is kept to name, phone, address (only for delivery), date and notes. Each seller remains responsible for their customers' data under the PDPA.
- Spam defences are a honeypot field, a per-isolate rate limit (5 orders per 10 min per IP), and pre-checks that orders aren't real until the seller confirms them. Turnstile can be added later.
- Pages are `noindex`, so shops are shared by link.

## Limitations

- The Cache API only works on the custom domain (on `*.workers.dev` only the 30 s memory cache applies). `/refresh` clears the cache in the visitor's data centre, and other data centres catch up within 5 minutes.
- Photos are served at their original size (no resizing without paid Cloudflare Images), so sellers should keep them under 2 MB.
- Apps Script has daily quotas and adds about 1 to 2 seconds per uncached call. That's fine for a home bakery.
- Bundles are tried in Sheet order (bundle 1, then 2…). The search covers every count of each bundle but not every possible way of assigning units across overlapping pools.

## Colophon

Sheet Shop is a small order-taking site for home bakers. Each seller's shop runs on her own Google Sheet: she manages products, prices, bundles, stock and orders in the Sheet, and the website just displays them.

- **Data and backend:** a Google Sheet for each seller, with a short bound Apps Script (`Code.gs`) that serves the shop data, saves orders with a lock so stock can't be oversold, and supplies product photos from a Drive folder.
- **Website:** one Cloudflare Worker written in TypeScript serves every shop at `snacks.verydabeng.com/{shop}`. Workers KV stores each seller's connection details and caches photos for 30 days.
- **Pricing:** worked out on the server in cents, applying bundles first, then tiers or the unit price, add-ons, discounts and finally the delivery fee.
- **Front end:** plain HTML, CSS and a little TypeScript with no framework. It uses the device's own system fonts in a red-and-gold CNY palette, and it's built for phones first.
- **Payments:** none, on purpose. Each seller arranges payment and confirms orders directly with her customers.
- **Tooling:** esbuild for bundling, Wrangler for deploys, and Vitest with fast-check for property-based tests on the pricing. There are 168 tests across 1,337 lines.
- **Made by:** Beng Chung Chan in Singapore, for a friend's Chinese New Year snacks, December 2026. Built with an AI pair programmer.
