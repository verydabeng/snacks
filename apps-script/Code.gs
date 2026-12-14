/**
 * Sheet Shop - the seller's side. Paste this into Extensions > Apps Script of your copy of the
 * "Snack Shop Template" Sheet, then Deploy > New deployment > Web app
 * (Execute as: Me, Who has access: Anyone).
 *
 * It is a tiny JSON API that the Sheet Shop website calls:
 *   GET  ?action=shop          settings, products, deals and remaining stock (never the Orders tab)
 *   GET  ?action=image&sku=X   the photo for product X, as base64 (only photos listed in Products)
 *   GET  ?action=ping          health check
 *   POST {action:"order", secret, order}   append one order, after re-checking stock under a lock
 *
 * The script runs as you, so it can read photos in your private Drive folder. Your Orders tab is
 * never sent anywhere; the website only ever adds rows to it.
 */

var SHEETSHOP_VERSION = "1";
var PUBLIC_TABS = ["Settings", "Products", "Tiers", "Bundles", "Fulfilment", "AddOns", "Discounts"];
var ORDER_HEADERS = ["timestamp", "order_no", "name", "phone", "fulfilment", "address", "preferred_date", "items",
  "subtotal", "bundle_savings", "addons", "discount", "delivery_fee", "total", "customer_notes", "Status", "Notes"];
var MAX_IMAGE_BYTES = 4 * 1024 * 1024;

// ------------------------------------------------------------------------------------------
// Menu: lets the seller copy the two things Beng needs to connect the shop.
// ------------------------------------------------------------------------------------------

function onOpen() {
  SpreadsheetApp.getUi().createMenu("Sheet Shop")
    .addItem("Show connection details", "showConnectionDetails")
    .addItem("Make a new secret", "resetSecret")
    .addToUi();
}

function showConnectionDetails() {
  var url = ScriptApp.getService().getUrl() || "(not deployed yet: Deploy > New deployment > Web app)";
  SpreadsheetApp.getUi().alert("Send these to the person running Sheet Shop:\n\nWeb app URL:\n" + url + "\n\nSecret:\n" + getSecret_());
}

function resetSecret() {
  PropertiesService.getScriptProperties().deleteProperty("SHEETSHOP_SECRET");
  showConnectionDetails();
}

/** The shared secret that protects POST. Created on first use and kept in Script Properties. */
function getSecret_() {
  var props = PropertiesService.getScriptProperties();
  var s = props.getProperty("SHEETSHOP_SECRET");
  if (!s) {
    s = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, "");
    props.setProperty("SHEETSHOP_SECRET", s);
  }
  return s;
}

// ------------------------------------------------------------------------------------------
// HTTP entry points
// ------------------------------------------------------------------------------------------

function doGet(e) {
  var p = (e && e.parameter) || {};
  try {
    if (p.action === "ping") return json_({ ok: true, version: SHEETSHOP_VERSION });
    if (p.action === "image") return json_(readImage_(String(p.sku || "")));
    return json_(readShop_());
  } catch (err) {
    return json_({ ok: false, code: "error", message: String(err && err.message || err) });
  }
}

function doPost(e) {
  var body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, code: "error", message: "Body must be JSON" });
  }
  if (!body || !safeEquals_(String(body.secret || ""), getSecret_())) {
    return json_({ ok: false, code: "unauthorized", message: "Wrong secret" });
  }
  try {
    if (body.action === "order") return json_(placeOrder_(body.order || {}));
    return json_({ ok: false, code: "error", message: "Unknown action" });
  } catch (err) {
    return json_({ ok: false, code: "error", message: String(err && err.message || err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Compare without stopping at the first different character. */
function safeEquals_(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ------------------------------------------------------------------------------------------
// Reading the Sheet
// ------------------------------------------------------------------------------------------

/** All rows of a tab as objects keyed by header, with _row = sheet row number. Dates -> YYYY-MM-DD. */
function readTab_(name) {
  var sheet = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sheet) return null;
  var values = sheet.getDataRange().getValues();
  if (values.length === 0) return [];
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var tz = Session.getScriptTimeZone();
  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var obj = { _row: r + 1 };
    var blank = true;
    for (var c = 0; c < headers.length; c++) {
      if (!headers[c]) continue;
      var v = values[r][c];
      if (v instanceof Date) v = Utilities.formatDate(v, tz, "yyyy-MM-dd");
      if (v !== "" && v !== null) blank = false;
      obj[headers[c]] = v === "" ? null : v;
    }
    if (!blank) rows.push(obj);
  }
  return rows;
}

function readShop_() {
  var tabs = {};
  PUBLIC_TABS.forEach(function (t) {
    var rows = readTab_(t);
    if (rows) tabs[t] = rows;
  });
  return { ok: true, version: SHEETSHOP_VERSION, tabs: tabs, remaining: computeRemaining_(tabs.Products || []) };
}

/** "PT-L x3, LL-M x1 | Bundles: ..." -> {"PT-L": 3, "LL-M": 1}. Only the part before the first "|". */
function parseItems_(text) {
  var out = {};
  var head = String(text || "").split("|")[0];
  var re = /([A-Za-z0-9][A-Za-z0-9_-]*)\s*[x×]\s*(\d+)/g;
  var m;
  while ((m = re.exec(head)) !== null) out[m[1]] = (out[m[1]] || 0) + Number(m[2]);
  return out;
}

/** Units ordered per sku across all orders that aren't cancelled. Seller edits to items count too. */
function orderedUnits_() {
  var rows = readTab_("Orders") || [];
  var used = {};
  rows.forEach(function (r) {
    var status = String(r.Status || "").trim().toLowerCase();
    if (status === "cancelled" || status === "canceled") return;
    var items = parseItems_(r.items);
    for (var sku in items) used[sku] = (used[sku] || 0) + items[sku];
  });
  return used;
}

/** sku -> stock minus ordered units, for products that have a stock number. */
function computeRemaining_(products) {
  var used = orderedUnits_();
  var remaining = {};
  products.forEach(function (p) {
    if (p.stock === null || p.stock === undefined || p.stock === "") return;
    var sku = String(p.sku).trim();
    remaining[sku] = Math.max(0, Number(p.stock) - (used[sku] || 0));
  });
  return remaining;
}

// ------------------------------------------------------------------------------------------
// Placing an order
// ------------------------------------------------------------------------------------------

/** Text that starts with = + - @ would become a formula in the Sheet; prefix it with ' to keep it text. */
function cellText_(v) {
  var s = String(v === null || v === undefined ? "" : v).slice(0, 500);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function placeOrder_(order) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000); // one order at a time, so two people can't both buy the last jar
  try {
    var ss = SpreadsheetApp.getActive();
    var sheet = ss.getSheetByName("Orders");
    if (!sheet) {
      sheet = ss.insertSheet("Orders");
      sheet.appendRow(ORDER_HEADERS);
    }

    // 1. Re-check stock against the Sheet as it is right now.
    var products = readTab_("Products") || [];
    var remaining = computeRemaining_(products);
    var names = {};
    products.forEach(function (p) { names[String(p.sku).trim()] = p.name + (p.variant ? " (" + p.variant + ")" : ""); });
    var qty = order.quantities || {};
    var short = [];
    for (var sku in qty) {
      if (!(sku in names)) return { ok: false, code: "error", message: "Unknown product " + sku };
      if (sku in remaining && Number(qty[sku]) > remaining[sku]) {
        short.push(remaining[sku] === 0 ? names[sku] + " is sold out." : "Only " + remaining[sku] + " left of " + names[sku] + ".");
      }
    }
    if (short.length) return { ok: false, code: "insufficient_stock", message: short.join(" ") };

    // 2. Order numbers must be unique.
    var existing = readTab_("Orders") || [];
    for (var i = 0; i < existing.length; i++) {
      if (String(existing[i].order_no) === String(order.order_no)) return { ok: false, code: "duplicate_order_no", message: "Duplicate order number" };
    }

    // 3. Append in whatever column order the seller's Orders tab has.
    var lastCol = Math.max(sheet.getLastColumn(), 1);
    var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).trim(); });
    var money = { subtotal: 1, bundle_savings: 1, addons: 1, discount: 1, delivery_fee: 1, total: 1 };
    var row = headers.map(function (h) {
      if (h === "timestamp") return new Date();
      if (h === "Status") return "New";
      if (h === "Notes") return "";
      if (money[h]) return Number(order[h]) || 0;
      return cellText_(order[h]);
    });
    sheet.appendRow(row);
    SpreadsheetApp.flush();
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

// ------------------------------------------------------------------------------------------
// Images
// ------------------------------------------------------------------------------------------

/** Folder from Settings.images_folder: a folder link, a folder id, or a folder name. */
function imagesFolder_() {
  var settings = readTab_("Settings") || [];
  var value = "";
  settings.forEach(function (r) { if (String(r.key).trim() === "images_folder") value = String(r.value || "").trim(); });
  if (!value) return null;
  var m = /folders\/([A-Za-z0-9_-]+)/.exec(value);
  if (m) return DriveApp.getFolderById(m[1]);
  if (/^[A-Za-z0-9_-]{20,}$/.test(value)) return DriveApp.getFolderById(value);
  var it = DriveApp.getFoldersByName(value);
  return it.hasNext() ? it.next() : null;
}

/**
 * Only photos named in the Products tab can be fetched, so this can't be used to read
 * anything else in your Drive.
 */
function readImage_(sku) {
  var products = readTab_("Products") || [];
  var product = null;
  products.forEach(function (p) { if (String(p.sku).trim() === sku) product = p; });
  if (!product || !product.image) return { ok: false, code: "not_found", message: "No image for " + sku };
  var ref = String(product.image).trim();

  var file = null;
  var idMatch = /\/d\/([A-Za-z0-9_-]+)/.exec(ref) || /[?&]id=([A-Za-z0-9_-]+)/.exec(ref);
  if (/^https:\/\/(drive|docs)\.google\.com\//.test(ref) && idMatch) {
    file = DriveApp.getFileById(idMatch[1]);
  } else if (/^https?:\/\//.test(ref)) {
    return { ok: false, code: "external", message: "Image is a web link; the website loads it directly" };
  } else {
    var folder = imagesFolder_();
    if (!folder) return { ok: false, code: "not_found", message: "Set images_folder in Settings" };
    var files = folder.getFilesByName(ref);
    if (files.hasNext()) file = files.next();
  }
  if (!file) return { ok: false, code: "not_found", message: "Photo '" + ref + "' not found" };
  var blob = file.getBlob();
  var bytes = blob.getBytes();
  if (bytes.length > MAX_IMAGE_BYTES) return { ok: false, code: "too_large", message: "Photo is over 4 MB; please use a smaller one" };
  return { ok: true, mime: blob.getContentType(), name: file.getName(), base64: Utilities.base64Encode(bytes) };
}
