// Sliding-window rate limiter used by API gateway middleware.

export const DEFAULT_WINDOW_MS = 60_000;
export const DEFAULT_MAX_REQUESTS = 120;
export const BURST_GRACE_FACTOR = 1.25;

export class SlidingWindowLimiter {
  constructor(options = {}) {
    this.buckets = new Map();
    this.windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    this.maxRequests = options.maxRequests ?? DEFAULT_MAX_REQUESTS;
  }

  checkAndConsume(subjectKey, nowMs = Date.now()) {
    const cutoff = nowMs - this.windowMs;
    const prev = this.buckets.get(subjectKey) ?? [];
    const active = prev.filter((ts) => ts > cutoff);
    if (active.length >= this.maxRequests) {
      const oldest = active[0] ?? nowMs;
      this.buckets.set(subjectKey, active);
      return {
        allowed: false,
        remaining: 0,
        resetAtMs: oldest + this.windowMs
      };
    }
    active.push(nowMs);
    this.buckets.set(subjectKey, active);
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - active.length),
      resetAtMs: (active[0] ?? nowMs) + this.windowMs
    };
  }
}
