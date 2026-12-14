/**
 * Tests for apps-script/Code.gs. The file is plain JavaScript for Google's runtime, so we load it
 * into a Node vm with small fakes of SpreadsheetApp, LockService, DriveApp and friends.
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../apps-script/Code.gs"), "utf8");
type Row = unknown[];

class FakeSheet {
  constructor(public rows: Row[]) {}
  getDataRange() { return { getValues: () => this.rows.map((r) => [...r]) }; }
  getLastColumn() { return Math.max(0, ...this.rows.map((r) => r.length)); }
  getRange(_r: number, _c: number, _nr: number, nc: number) { return { getValues: () => [(this.rows[0] ?? []).slice(0, nc)] }; }
  appendRow(row: Row) { this.rows.push(row); }
}

function load(tabs: Record<string, Row[]>, opts: { files?: Record<string, { bytes: number[]; mime: string }> } = {}) {
  const sheets = new Map(Object.entries(tabs).map(([k, v]) => [k, new FakeSheet(v)]));
  const lock = { held: false, waits: 0 };
  const props = new Map<string, string>([["SHEETSHOP_SECRET", "s3cret"]]);
  const files = opts.files ?? {};
  const fileObj = (name: string) => ({
    getName: () => name,
    getBlob: () => ({ getBytes: () => files[name]!.bytes, getContentType: () => files[name]!.mime }),
  });
  const iter = <T,>(items: T[]) => { let i = 0; return { hasNext: () => i < items.length, next: () => items[i++]! }; };
  const ctx = vm.createContext({
    Date, // share the host Date so instanceof checks work across the vm boundary
    SpreadsheetApp: {
      getActive: () => ({
        getSheetByName: (n: string) => sheets.get(n) ?? null,
        insertSheet: (n: string) => { const s = new FakeSheet([]); sheets.set(n, s); return s; },
      }),
      flush: () => {},
    },
    LockService: { getScriptLock: () => ({ waitLock: () => { lock.waits++; lock.held = true; }, releaseLock: () => { lock.held = false; } }) },
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: (s: string) => ({ body: s, setMimeType() { return this; } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k: string) => props.get(k) ?? null, setProperty: (k: string, v: string) => props.set(k, v), deleteProperty: (k: string) => props.delete(k) }) },
    Utilities: {
      formatDate: (d: Date) => d.toISOString().slice(0, 10),
      getUuid: () => "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      base64Encode: (b: number[]) => btoa(String.fromCharCode(...b.slice(0, 1000))),
    },
    Session: { getScriptTimeZone: () => "Asia/Singapore" },
    DriveApp: {
      getFoldersByName: (n: string) => iter(n === "Photos" ? [{ getFilesByName: (f: string) => iter(files[f] ? [fileObj(f)] : []) }] : []),
      getFolderById: () => ({ getFilesByName: (f: string) => iter(files[f] ? [fileObj(f)] : []) }),
      getFileById: (id: string) => fileObj(id),
    },
  });
  vm.runInContext(SRC, ctx);
  const g = ctx as unknown as Record<string, (...a: unknown[]) => { body: string }>;
  return {
    get: (params: Record<string, string>) => JSON.parse(g.doGet!({ parameter: params }).body),
    post: (body: unknown) => JSON.parse(g.doPost!({ postData: { contents: typeof body === "string" ? body : JSON.stringify(body) } }).body),
    sheets, lock, props,
  };
}

const ORDER_HEADERS = ["timestamp", "order_no", "name", "phone", "fulfilment", "address", "preferred_date", "items", "subtotal", "bundle_savings", "addons", "discount", "delivery_fee", "total", "customer_notes", "Status", "Notes"];
const orderRow = (no: string, items: string, status = "New") => ORDER_HEADERS.map((h) => (h === "order_no" ? no : h === "items" ? items : h === "Status" ? status : ""));

const baseTabs = () => ({
  Settings: [["key", "value"], ["shop_name", "Mei"], ["cutoff_date", new Date("2027-02-03T00:00:00Z")], ["images_folder", "Photos"]],
  Products: [["sku", "name", "variant", "unit_price", "image", "available", "stock"], ["PT-L", "Pineapple tarts", "Large", 28, "pt.jpg", true, 5], ["LL-M", "Love letters", "", 18, "https://drive.google.com/file/d/FILEID/view", true, ""], ["", "", "", "", "", "", ""]],
  Orders: [ORDER_HEADERS, orderRow("CNY-AAAA", "PT-L x2, LL-M x1 | Bundles: CNY Duo x1"), orderRow("CNY-BBBB", "PT-L x1", "Cancelled")],
});
const order = (o: Record<string, unknown> = {}) => ({ action: "order", secret: "s3cret", order: { order_no: "CNY-CCCC", name: "Ann", phone: "91234567", items: "PT-L x1", quantities: { "PT-L": 1 }, total: 28, ...o } });

describe("Code.gs GET", () => {
  it("returns public tabs with _row numbers, dates as YYYY-MM-DD, blank rows dropped, and remaining stock", () => {
    const res = load(baseTabs()).get({ action: "shop" });
    expect(res.ok).toBe(true);
    expect(res.tabs.Orders).toBeUndefined(); // never leaks orders
    expect(res.tabs.Settings[1]).toEqual({ _row: 3, key: "cutoff_date", value: "2027-02-03" });
    expect(res.tabs.Products).toHaveLength(2);
    expect(res.tabs.Products[1]).toMatchObject({ _row: 3, sku: "LL-M", stock: null });
    // stock 5 - 2 ordered (the cancelled order doesn't count); LL-M has no stock number
    expect(res.remaining).toEqual({ "PT-L": 3 });
  });
  it("ping", () => expect(load(baseTabs()).get({ action: "ping" })).toEqual({ ok: true, version: "1" }));
});

describe("Code.gs POST order", () => {
  it("rejects a wrong secret and bad JSON", () => {
    const s = load(baseTabs());
    expect(s.post({ ...order(), secret: "nope" })).toMatchObject({ ok: false, code: "unauthorized" });
    expect(s.post("not json")).toMatchObject({ ok: false });
  });
  it("appends the order under the lock with Status New", () => {
    const s = load(baseTabs());
    expect(s.post(order())).toEqual({ ok: true });
    const rows = s.sheets.get("Orders")!.rows;
    const last = rows[rows.length - 1]!;
    expect(last[1]).toBe("CNY-CCCC");
    expect(last[0]).toBeInstanceOf(Date);
    expect(last[13]).toBe(28);
    expect(last[15]).toBe("New");
    expect(s.lock.waits).toBe(1);
    expect(s.lock.held).toBe(false);
  });
  it("re-checks stock and rejects when there isn't enough", () => {
    const s = load(baseTabs());
    const res = s.post(order({ quantities: { "PT-L": 4 } }));
    expect(res).toEqual({ ok: false, code: "insufficient_stock", message: "Only 3 left of Pineapple tarts (Large)." });
    expect(s.sheets.get("Orders")!.rows).toHaveLength(3);
    expect(s.lock.held).toBe(false); // released even on the early return
  });
  it("counts orders already placed, so the last jar can't be sold twice", () => {
    const s = load(baseTabs());
    expect(s.post(order({ order_no: "CNY-DDDD", items: "PT-L x3", quantities: { "PT-L": 3 } }))).toEqual({ ok: true });
    expect(s.post(order({ order_no: "CNY-EEEE", items: "PT-L x1", quantities: { "PT-L": 1 } }))).toMatchObject({ code: "insufficient_stock", message: "Pineapple tarts (Large) is sold out." });
  });
  it("rejects duplicate order numbers and unknown skus", () => {
    const s = load(baseTabs());
    expect(s.post(order({ order_no: "CNY-AAAA" }))).toMatchObject({ code: "duplicate_order_no" });
    expect(s.post(order({ quantities: { ZZ: 1 } }))).toMatchObject({ ok: false, message: "Unknown product ZZ" });
  });
  it("stops customer text from becoming a formula", () => {
    const s = load(baseTabs());
    s.post(order({ name: "=IMPORTXML(1)", customer_notes: "+1 jar" }));
    const last = s.sheets.get("Orders")!.rows.at(-1)!;
    expect(last[2]).toBe("'=IMPORTXML(1)");
    expect(last[14]).toBe("'+1 jar");
  });
  it("follows the seller's own column order and creates Orders if missing", () => {
    const tabs = baseTabs();
    tabs.Orders = [["order_no", "Status", "total", "My column"]];
    const s = load(tabs);
    s.post(order());
    expect(s.sheets.get("Orders")!.rows[1]).toEqual(["CNY-CCCC", "New", 28, ""]);
    const t2 = baseTabs() as Record<string, Row[]>;
    delete t2.Orders;
    const s2 = load(t2);
    expect(s2.post(order())).toEqual({ ok: true });
    expect(s2.sheets.get("Orders")!.rows[0]).toEqual(ORDER_HEADERS);
  });
});

describe("Code.gs images", () => {
  const files = { "pt.jpg": { bytes: [1, 2, 3], mime: "image/jpeg" }, FILEID: { bytes: [4], mime: "image/png" } };
  it("finds a file by name in the images folder", () => {
    expect(load(baseTabs(), { files }).get({ action: "image", sku: "PT-L" })).toEqual({ ok: true, mime: "image/jpeg", name: "pt.jpg", base64: "AQID" });
  });
  it("reads a Drive share link by its file id", () => {
    expect(load(baseTabs(), { files }).get({ action: "image", sku: "LL-M" })).toMatchObject({ ok: true, mime: "image/png", base64: "BA==" });
  });
  it("only serves photos listed in Products", () => {
    expect(load(baseTabs(), { files }).get({ action: "image", sku: "SECRET" })).toMatchObject({ ok: false, code: "not_found" });
  });
  it("reports a missing photo and an oversized one", () => {
    expect(load(baseTabs(), { files: {} }).get({ action: "image", sku: "PT-L" })).toMatchObject({ ok: false, message: "Photo 'pt.jpg' not found" });
    const big = { "pt.jpg": { bytes: new Array(4 * 1024 * 1024 + 1).fill(0), mime: "image/jpeg" } };
    expect(load(baseTabs(), { files: big }).get({ action: "image", sku: "PT-L" })).toMatchObject({ code: "too_large" });
  });
});
