/** A token bucket per socket and message kind: `perSecond` messages a second, bursts up to the same number. */
export class RateLimit {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  take(kind: string, perSecond: number, now = Date.now()): boolean {
    const bucket = this.buckets.get(kind) ?? { tokens: perSecond, at: now };
    bucket.tokens = Math.min(perSecond, bucket.tokens + ((now - bucket.at) / 1000) * perSecond);
    bucket.at = now;
    this.buckets.set(kind, bucket);
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }
}
