/**
 * A deliberately simple sliding-window rate limiter kept in the Worker isolate's memory.
 * It's "basic" by design: each isolate counts separately, so it slows down a script hammering
 * the order endpoint without needing any paid product. Pair it with the honeypot field.
 */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly limit: number, private readonly windowMs: number) {}

  /** Record a hit for key and say whether it's allowed. */
  allow(key: string, now: number = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    const ok = recent.length < this.limit;
    if (ok) recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 5000) this.prune(now); // keep memory bounded
    return ok;
  }

  private prune(now: number): void {
    for (const [k, ts] of this.hits) if (ts.every((t) => now - t >= this.windowMs)) this.hits.delete(k);
  }
}
