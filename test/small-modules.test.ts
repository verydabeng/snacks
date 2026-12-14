import { describe, expect, it } from "vitest";
import { makeOrderNo, ORDER_ALPHABET, ORDER_NO_RE } from "../src/orderno";
import { normaliseWhatsapp, whatsappLink } from "../src/whatsapp";
import { RateLimiter } from "../src/ratelimit";
import { esc, isClosed, isDriveLink, isValidSlug, jsonForScript, shortHash, todayIn } from "../src/util";
import { seqRandom } from "./helpers";

describe("order numbers", () => {
  it("look like CNY-7K3F", () => {
    for (let i = 0; i < 200; i++) expect(makeOrderNo("CNY")).toMatch(ORDER_NO_RE);
  });
  it("avoid look-alike characters", () => {
    expect(ORDER_ALPHABET).not.toMatch(/[01ILOU]/);
  });
  it("skip biased bytes (rejection sampling)", () => {
    // bytes 240..255 are rejected (240 = 8 * 30), so the first usable byte after them is used
    const bytes = [250, 251, 0, 29, 1, 2];
    const no = makeOrderNo("X", (n) => Uint8Array.from({ length: n }, (_, i) => bytes[i] ?? 0));
    expect(no).toBe("X-" + ORDER_ALPHABET[0] + ORDER_ALPHABET[29] + ORDER_ALPHABET[1] + ORDER_ALPHABET[2]);
  });
  it("are deterministic with a seeded source", () => {
    expect(makeOrderNo("T", seqRandom(0))).toBe(makeOrderNo("T", seqRandom(0)));
  });
  it("spread across the alphabet", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) for (const ch of makeOrderNo("A").slice(2)) seen.add(ch);
    expect(seen.size).toBe(ORDER_ALPHABET.length);
  });
});

describe("whatsapp", () => {
  it.each([
    ["+65 9123 4567", "6591234567"], ["91234567", "6591234567"], ["6591234567", "6591234567"], ["+60 12-345 6789", "60123456789"],
    ["1234", null], ["hello", null], ["12345678", null],
  ])("%s -> %s", (input, out) => expect(normaliseWhatsapp(input)).toBe(out));
  it("builds a wa.me link with the message encoded", () => {
    expect(whatsappLink("6591234567", "Hi & bye\nok")).toBe("https://wa.me/6591234567?text=Hi%20%26%20bye%0Aok");
  });
});

describe("rate limiter", () => {
  it("allows up to the limit in the window, then blocks, then recovers", () => {
    const rl = new RateLimiter(2, 1000);
    expect(rl.allow("ip", 0)).toBe(true);
    expect(rl.allow("ip", 10)).toBe(true);
    expect(rl.allow("ip", 20)).toBe(false);
    expect(rl.allow("other", 20)).toBe(true);
    expect(rl.allow("ip", 1011)).toBe(true);
  });
});

describe("util", () => {
  it("escapes HTML", () => expect(esc("<a href=\"x\">'&'</a>")).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;"));
  it("makes JSON safe inside a script tag", () => {
    expect(jsonForScript({ s: "<\/script><b>&" })).not.toMatch(/<|>|&/);
    expect(JSON.parse(jsonForScript({ s: "<\/script>" }))).toEqual({ s: "<\/script>" });
  });
  it("todayIn uses the Singapore date", () => {
    expect(todayIn("Asia/Singapore", new Date("2027-01-31T16:30:00Z"))).toBe("2027-02-01");
    expect(todayIn("Asia/Singapore", new Date("2027-01-31T15:59:00Z"))).toBe("2027-01-31");
  });
  it("cutoff is inclusive", () => {
    expect(isClosed("2027-02-03", "2027-02-03")).toBe(false);
    expect(isClosed("2027-02-03", "2027-02-04")).toBe(true);
    expect(isClosed(null, "2099-01-01")).toBe(false);
  });
  it("slugs", () => {
    for (const ok of ["demo", "auntie-mei", "a1"]) expect(isValidSlug(ok)).toBe(true);
    for (const bad of ["", "a", "Demo", "img", "-x", "a_b", "x".repeat(33)]) expect(isValidSlug(bad)).toBe(false);
  });
  it("drive links and hashes", () => {
    expect(isDriveLink("https://drive.google.com/file/d/abc/view")).toBe(true);
    expect(isDriveLink("https://example.com/a.jpg")).toBe(false);
    expect(shortHash("a")).toMatch(/^[0-9a-f]{8}$/);
    expect(shortHash("a")).not.toBe(shortHash("b"));
  });
});
