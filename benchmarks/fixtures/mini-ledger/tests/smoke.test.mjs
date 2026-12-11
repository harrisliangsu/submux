import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SlidingWindowLimiter } from "../src/rate-limiter.mjs";
import { shouldRetryStatus, computeBackoffMs } from "../src/http-retry.mjs";

describe("mini-ledger smoke", () => {
  it("rate limiter allows up to maxRequests within window", () => {
    const lim = new SlidingWindowLimiter({ windowMs: 1000, maxRequests: 2 });
    assert.equal(lim.checkAndConsume("u1", 100).allowed, true);
    assert.equal(lim.checkAndConsume("u1", 200).allowed, true);
    assert.equal(lim.checkAndConsume("u1", 300).allowed, false);
  });

  it("retry helper classifies 429 vs 400", () => {
    assert.equal(shouldRetryStatus(429), true);
    assert.equal(shouldRetryStatus(400), false);
    assert.ok(computeBackoffMs(0, 0.5) > 0);
  });
});
