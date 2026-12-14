/** Small helpers with no dependencies. */

/** Escape text for HTML element content and attribute values. */
export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** JSON that is safe inside <script type="application/json"> (no "<\/script>" breakouts). */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

/** "YYYY-MM-DD" for now in a time zone (Singapore by default). */
export function todayIn(timeZone = "Asia/Singapore", now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Orders close at the end of cutoff_date (inclusive). */
export const isClosed = (cutoffDate: string | null, today: string): boolean => cutoffDate !== null && today > cutoffDate;

/** Tiny stable hash (FNV-1a, hex) used to version image URLs: change the file name, get a new URL. */
export function shortHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Shop slugs: lower-case letters, digits and dashes, 2-32 chars, not a reserved word. */
export const RESERVED_SLUGS = new Set(["img", "healthz", "api", "admin", "assets", "static", "favicon.ico", "robots.txt"]);
export const isValidSlug = (s: string): boolean => /^[a-z0-9][a-z0-9-]{1,31}$/.test(s) && !RESERVED_SLUGS.has(s);

/** Drive share links (…/file/d/ID/…, ?id=ID) are fetched through the seller's script, not hot-linked. */
export const isDriveLink = (s: string): boolean => /^https:\/\/(drive|docs)\.google\.com\//.test(s);
