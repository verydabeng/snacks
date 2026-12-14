import { describe, expect, it } from "vitest";
import { formatMoney, parseBool, parseInteger, parseMoney, parseNumber, toDollars } from "../src/money";

describe("parseMoney", () => {
  it.each([
    [28, 2800], [28.5, 2850], ["28.50", 2850], ["S$28.50", 2850], ["$1,200", 120000], [" 3 ", 300], [0.1 + 0.2, 30], ["16.5", 1650],
  ])("%s -> %i cents", (input, cents) => expect(parseMoney(input)).toEqual({ kind: "ok", value: cents }));
  it("treats blanks as empty", () => {
    for (const v of [null, "", "  ", undefined]) expect(parseMoney(v)).toEqual({ kind: "empty" });
  });
  it("rejects garbage", () => {
    for (const v of ["abc", true, "12abc", "S$"]) expect(parseMoney(v).kind).toBe("invalid");
  });
});

describe("parseInteger / parseNumber / parseBool", () => {
  it("integers", () => {
    expect(parseInteger(3)).toEqual({ kind: "ok", value: 3 });
    expect(parseInteger("12")).toEqual({ kind: "ok", value: 12 });
    expect(parseInteger(2.5).kind).toBe("invalid");
    expect(parseInteger("").kind).toBe("empty");
  });
  it("numbers accept a trailing %", () => {
    expect(parseNumber("10%")).toEqual({ kind: "ok", value: 10 });
    expect(parseNumber("x").kind).toBe("invalid");
  });
  it("booleans accept checkboxes and words", () => {
    expect(parseBool(true)).toEqual({ kind: "ok", value: true });
    expect(parseBool("Yes")).toEqual({ kind: "ok", value: true });
    expect(parseBool("FALSE")).toEqual({ kind: "ok", value: false });
    expect(parseBool("n")).toEqual({ kind: "ok", value: false });
    expect(parseBool("maybe").kind).toBe("invalid");
    expect(parseBool(null).kind).toBe("empty");
  });
});

describe("formatMoney", () => {
  it.each([[0, "S$0.00"], [5, "S$0.05"], [2850, "S$28.50"], [-800, "-S$8.00"], [123456, "S$1,234.56"]])("%i -> %s", (c, s) => expect(formatMoney(c)).toBe(s));
  it("toDollars", () => expect(toDollars(2850)).toBe(28.5));
});
