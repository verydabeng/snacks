import type { Cell, Cents } from "./types";

/** Result of parsing a cell: blank cells are "empty" (not an error), garbage is "invalid". */
export type Parsed<T> = { kind: "ok"; value: T } | { kind: "empty" } | { kind: "invalid" };

const isBlank = (c: Cell | undefined): boolean => c === null || c === undefined || String(c).trim() === "";

/**
 * Parse a money cell into cents. Accepts 28, 28.5, "28.50", "S$28.50", "$1,200".
 * Rounds to the nearest cent because spreadsheets happily store 0.1 + 0.2.
 */
export function parseMoney(c: Cell | undefined): Parsed<Cents> {
  if (isBlank(c)) return { kind: "empty" };
  if (typeof c === "boolean") return { kind: "invalid" };
  const s = typeof c === "number" ? "" : String(c).replace(/^\s*S?\$/i, "").replace(/,/g, "").trim();
  if (typeof c !== "number" && s === "") return { kind: "invalid" }; // e.g. just "S$"
  const n = typeof c === "number" ? c : Number(s);
  if (!Number.isFinite(n)) return { kind: "invalid" };
  return { kind: "ok", value: Math.round(n * 100) };
}

/** Parse a whole number cell (quantities, stock). Rejects 2.5. */
export function parseInteger(c: Cell | undefined): Parsed<number> {
  if (isBlank(c)) return { kind: "empty" };
  const n = typeof c === "number" ? c : Number(String(c).trim());
  if (!Number.isInteger(n)) return { kind: "invalid" };
  return { kind: "ok", value: n };
}

/** Parse a plain number (percent values). */
export function parseNumber(c: Cell | undefined): Parsed<number> {
  if (isBlank(c)) return { kind: "empty" };
  const n = typeof c === "number" ? c : Number(String(c).replace(/%$/, "").trim());
  if (!Number.isFinite(n)) return { kind: "invalid" };
  return { kind: "ok", value: n };
}

/** TRUE/FALSE checkboxes, plus the yes/no/y/n people type by hand. */
export function parseBool(c: Cell | undefined): Parsed<boolean> {
  if (isBlank(c)) return { kind: "empty" };
  if (typeof c === "boolean") return { kind: "ok", value: c };
  const s = String(c).trim().toLowerCase();
  if (["true", "yes", "y", "1"].includes(s)) return { kind: "ok", value: true };
  if (["false", "no", "n", "0"].includes(s)) return { kind: "ok", value: false };
  return { kind: "invalid" };
}

/** 2850 -> "S$28.50"; -800 -> "-S$8.00". */
export function formatMoney(cents: Cents): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100).toLocaleString("en-SG");
  return sign + "S$" + dollars + "." + String(abs % 100).padStart(2, "0");
}

/** Cents -> plain dollars number for spreadsheet cells (2850 -> 28.5). */
export const toDollars = (cents: Cents): number => cents / 100;
