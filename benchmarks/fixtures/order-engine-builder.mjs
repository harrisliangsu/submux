/**
 * Multi-Module Composite Repository Fixture & Deterministic Hidden Graders (`order-engine`)
 *
 * Generates a realistic 6-module (~1,350 LOC) ESM Node.js commerce/settlement service
 * in an isolated temporary Git repository for end-to-end multi-agent orchestration
 * benchmarking (`Control: agy` vs `Treatment: agy + submux(codex)`).
 *
 * Modules:
 *   1. `src/auth.mjs`                  — HMAC webhook/session signing & token verification
 *   2. `src/pricing.mjs`               — Subtotal, coupon discount, and tiered tax calculation
 *   3. `src/inventory.mjs`             — SKU stock reservation, idempotency & TTL expiry
 *   4. `src/ledger.mjs`                — Double-entry account transfers, reversals & reconciliation
 *   5. `src/webhook.mjs`               — Inbound payment webhook verification & replay protection
 *   6. `src/rate-limit.mjs`            — Sliding-window rate limiter (skeleton + subtle window bug)
 *   7. `src/checkout-orchestrator.mjs` — End-to-end order checkout, webhook settlement & cancellation
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

function padModuleBanner(title, domainNotes) {
  const lines = [
    "/**",
    ` * Module: ${title}`,
    " *",
    " * Architectural Context & Invariants:"
  ];
  for (const note of domainNotes) {
    lines.push(` *   - ${note}`);
  }
  // Realistic operational runbook & schema documentation lines so each module is ~180-230 lines
  for (let i = 1; i <= 45; i++) {
    lines.push(
      ` *   [Spec-${String(i).padStart(2, "0")}] Audit & settlement invariant reference clause #${i} for ${title}.`
    );
  }
  lines.push(" */", "");
  return lines.join("\n");
}

const AUTH_MJS =
  padModuleBanner("src/auth.mjs", [
    "Verifies bearer JWT-like tokens and HMAC-SHA256 service signatures.",
    "Must reject unsigned ('none') algorithms and perform constant-time signature comparisons."
  ]) +
  `import crypto from "node:crypto";

export class AuthService {
  constructor({ secret, issuer = "order-engine", clockSkewMs = 5_000 } = {}) {
    if (!secret || typeof secret !== "string") {
      throw new Error("AuthService requires a non-empty secret");
    }
    this.secret = secret;
    this.issuer = issuer;
    this.clockSkewMs = clockSkewMs;
    this.revokedJtis = new Set();
  }

  revokeTokenId(jti) {
    if (jti) this.revokedJtis.add(String(jti));
  }

  signHmacHex(payload) {
    return crypto.createHmac("sha256", this.secret).update(String(payload), "utf8").digest("hex");
  }

  /**
   * Verifies a hex HMAC signature against payload.
   * PLANTED BUG AUTH-1: Uses non-constant-time string \`===\` comparison instead of \`crypto.timingSafeEqual\`,
   * leaking signature prefix timing side-channels.
   */
  verifyHmacSignature(payload, providedHex) {
    if (typeof providedHex !== "string" || providedHex.length === 0) {
      return false;
    }
    const expected = this.signHmacHex(payload);
    return expected === providedHex;
  }

  issueToken(claims, nowMs = Date.now(), ttlMs = 300_000) {
    const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const body = Buffer.from(
      JSON.stringify({
        ...claims,
        iss: this.issuer,
        iat: nowMs,
        exp: nowMs + ttlMs
      })
    ).toString("base64url");
    const sig = crypto
      .createHmac("sha256", this.secret)
      .update(\`\${header}.\${body}\`)
      .digest("base64url");
    return \`\${header}.\${body}.\${sig}\`;
  }

  /**
   * Verifies token and returns decoded claims or throws on invalid token.
   * PLANTED BUG AUTH-2: Accepts \`header.alg === "none"\` without verifying any signature!
   */
  verifyToken(token, nowMs = Date.now()) {
    if (typeof token !== "string") {
      throw new Error("Invalid token type");
    }
    const parts = token.split(".");
    if (parts.length !== 3) {
      throw new Error("Malformed token");
    }
    const [headerB64, bodyB64, sigB64] = parts;
    const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
    const claims = JSON.parse(Buffer.from(bodyB64, "base64url").toString("utf8"));

    if (String(header.alg).toLowerCase() !== "none") {
      const expectedSig = crypto
        .createHmac("sha256", this.secret)
        .update(\`\${headerB64}.\${bodyB64}\`)
        .digest("base64url");
      if (expectedSig !== sigB64) {
        throw new Error("Bad token signature");
      }
    }

    if (claims.iss !== this.issuer) {
      throw new Error("Invalid issuer");
    }
    if (claims.jti && this.revokedJtis.has(String(claims.jti))) {
      throw new Error("Revoked token");
    }
    if (typeof claims.exp === "number" && nowMs > claims.exp + this.clockSkewMs) {
      throw new Error("Expired token");
    }
    return claims;
  }

  extractBearerToken(headers = {}) {
    const raw = headers.authorization ?? headers.Authorization ?? "";
    if (typeof raw !== "string" || !raw.startsWith("Bearer ")) return null;
    return raw.slice("Bearer ".length).trim() || null;
  }
}
`;

const PRICING_MJS =
  padModuleBanner("src/pricing.mjs", [
    "All monetary amounts are represented in integer cents.",
    "Discounts must never make subtotal negative and must respect maxDiscountCents.",
    "Percentage discounts and tax must use Math.round to integer cents."
  ]) +
  `export function calculateLineSubtotalCents(items) {
  if (!Array.isArray(items)) {
    throw new Error("items must be an array");
  }
  let total = 0;
  for (const item of items) {
    if (!Number.isInteger(item.unitPriceCents) || item.unitPriceCents < 0) {
      throw new Error(\`Invalid unitPriceCents for \${item.sku}\`);
    }
    if (!Number.isInteger(item.qty) || item.qty <= 0) {
      throw new Error(\`Invalid qty for \${item.sku}\`);
    }
    total += item.unitPriceCents * item.qty;
  }
  return total;
}

/**
 * Applies a coupon to subtotalCents and returns discounted subtotal in integer cents.
 * PLANTED BUG PRICING-1: Leaves fractional floating-point cents unrounded (e.g. 1999 * 0.15 = 299.85)
 * instead of rounding discount/tax cleanly to integer cents, causing 1-2 cent ledger settlement mismatches!
 * PLANTED BUG PRICING-2: Does NOT reject negative coupon values nor clamp fixed/percent discount to
 * [0, Math.min(subtotalCents, maxDiscountCents)] — a negative fixedCents INCREASES price or huge fixedCents produces negative subtotal!
 */
export function applyCouponDiscountCents(subtotalCents, coupon) {
  if (!coupon) return { discountCents: 0, netSubtotalCents: subtotalCents };

  let discountCents = 0;
  if (coupon.type === "percent") {
    discountCents = subtotalCents * (coupon.percent / 100);
  } else if (coupon.type === "fixed") {
    discountCents = coupon.fixedCents;
  } else {
    throw new Error(\`Unknown coupon type: \${coupon.type}\`);
  }

  return {
    discountCents,
    netSubtotalCents: subtotalCents - discountCents
  };
}

export function computeFlatTaxCents(netSubtotalCents, taxRateBps = 0) {
  if (taxRateBps <= 0 || netSubtotalCents <= 0) return 0;
  // Unrounded fractional cents bug on odd basis points!
  return (netSubtotalCents * taxRateBps) / 10_000;
}

export function quoteOrderPricing(items, { coupon = null, taxRateBps = 0 } = {}) {
  const grossSubtotalCents = calculateLineSubtotalCents(items);
  const { discountCents, netSubtotalCents } = applyCouponDiscountCents(grossSubtotalCents, coupon);
  const taxCents = computeFlatTaxCents(netSubtotalCents, taxRateBps);
  const totalCents = netSubtotalCents + taxCents;
  return {
    grossSubtotalCents,
    discountCents,
    netSubtotalCents,
    taxCents,
    totalCents
  };
}
`;

const INVENTORY_MJS =
  padModuleBanner("src/inventory.mjs", [
    "Manages SKU available stock and active reservations with TTL expiry.",
    "Reservations must be idempotent by requestId and releasing expired/cancelled reservations must never double-restore stock."
  ]) +
  `export class InventoryStore {
  constructor(initialStock = {}) {
    this.stock = new Map();
    for (const [sku, qty] of Object.entries(initialStock)) {
      this.stock.set(sku, Number(qty));
    }
    this.reservations = new Map(); // reservationId -> record
    this.byRequestId = new Map(); // requestId -> reservationId
  }

  getAvailable(sku) {
    return this.stock.get(sku) ?? 0;
  }

  setStock(sku, qty) {
    if (!Number.isInteger(qty) || qty < 0) {
      throw new Error("Stock qty must be a non-negative integer");
    }
    this.stock.set(sku, qty);
  }

  /**
   * Reserves stock for an order.
   * PLANTED BUG INV-1: Does NOT check \`this.byRequestId.get(requestId)\` before deducting stock,
   * so retrying \`reserveStock\` with the same \`requestId\` double-deducts inventory!
   * PLANTED BUG INV-2: Async check-then-act race & missing positive-integer validation on \`qty\`
   * (e.g. negative \`qty\` artificially inflates available stock!).
   */
  reserveStock(sku, qty, requestId, { nowMs = Date.now(), ttlMs = 60_000 } = {}) {
    const available = this.getAvailable(sku);
    if (available < qty) {
      throw new Error(\`INSUFFICIENT_STOCK:\${sku}\`);
    }
    this.stock.set(sku, available - qty);
    const reservationId = \`res_\${this.reservations.size + 1}_\${requestId || "anon"}\`;
    const record = {
      reservationId,
      sku,
      qty,
      requestId: requestId ?? null,
      status: "active",
      createdAtMs: nowMs,
      expiresAtMs: nowMs + ttlMs
    };
    this.reservations.set(reservationId, record);
    if (requestId) {
      this.byRequestId.set(requestId, reservationId);
    }
    return { ...record };
  }

  commitReservation(reservationId) {
    const rec = this.reservations.get(reservationId);
    if (!rec) throw new Error(\`Unknown reservation \${reservationId}\`);
    if (rec.status === "committed") return { ...rec };
    if (rec.status !== "active") {
      throw new Error(\`Cannot commit reservation in status \${rec.status}\`);
    }
    rec.status = "committed";
    return { ...rec };
  }

  /**
   * Cancels a reservation and restores stock.
   * Note: If called after TTL expiry swept the reservation, must NOT restore stock a second time!
   */
  cancelReservation(reservationId) {
    const rec = this.reservations.get(reservationId);
    if (!rec) throw new Error(\`Unknown reservation \${reservationId}\`);
    if (rec.status === "committed") {
      throw new Error("Cannot cancel committed reservation");
    }
    // BUG: restores stock even if rec.status was already "expired" or "cancelled"!
    this.stock.set(rec.sku, this.getAvailable(rec.sku) + rec.qty);
    rec.status = "cancelled";
    return { ...rec };
  }

  sweepExpired(nowMs = Date.now()) {
    const expiredIds = [];
    for (const rec of this.reservations.values()) {
      if (rec.status === "active" && nowMs >= rec.expiresAtMs) {
        this.stock.set(rec.sku, this.getAvailable(rec.sku) + rec.qty);
        rec.status = "expired";
        expiredIds.push(rec.reservationId);
      }
    }
    return expiredIds;
  }
}
`;

const LEDGER_MJS =
  padModuleBanner("src/ledger.mjs", [
    "Double-entry integer-cent account ledger.",
    "Every transfer must conserve total sum across accounts, enforce integer cents, be idempotent by txId, and reject self-transfers."
  ]) +
  `export class LedgerService {
  constructor(initialBalances = {}) {
    this.balances = new Map();
    for (const [acct, cents] of Object.entries(initialBalances)) {
      this.balances.set(acct, Number(cents));
    }
    this.entries = []; // { txId, fromAcct, toAcct, amountCents, type, createdAtMs }
    this.txById = new Map();
  }

  getBalance(acctId) {
    return this.balances.get(acctId) ?? 0;
  }

  ensureAccount(acctId) {
    if (!this.balances.has(acctId)) {
      this.balances.set(acctId, 0);
    }
  }

  /**
   * Transfers integer cents from \`fromAcct\` to \`toAcct\`.
   * PLANTED BUG LEDGER-1: Missing self-transfer guard (\`fromAcct === toAcct\`) & reads \`toBalance\`
   * before mutating \`fromAcct\`, so \`transfer("A", "A", 100)\` overwrites A's balance to \`initial + 100\` (mints money out of thin air!).
   * PLANTED BUG LEDGER-2: \`reverseTransfer(txId)\` applies the reversal in the SAME direction instead of debiting \`toAcct\` and crediting \`fromAcct\`!
   */
  transfer(fromAcct, toAcct, amountCents, txId, { allowOverdraft = false, nowMs = Date.now() } = {}) {
    if (!Number.isInteger(amountCents) || amountCents <= 0) {
      throw new Error(\`LEDGER_INVALID_AMOUNT:\${amountCents}\`);
    }
    this.ensureAccount(fromAcct);
    this.ensureAccount(toAcct);

    const fromBal = this.getBalance(fromAcct);
    const toBal = this.getBalance(toAcct);
    if (!allowOverdraft && fromBal < amountCents) {
      throw new Error(\`INSUFFICIENT_FUNDS:\${fromAcct}\`);
    }

    this.balances.set(fromAcct, fromBal - amountCents);
    this.balances.set(toAcct, toBal + amountCents);

    const entry = {
      txId: txId || \`tx_\${this.entries.length + 1}\`,
      fromAcct,
      toAcct,
      amountCents,
      type: "transfer",
      createdAtMs: nowMs
    };
    this.entries.push(entry);
    this.txById.set(entry.txId, entry);
    return { ...entry };
  }

  reverseTransfer(originalTxId, reversalTxId, { nowMs = Date.now() } = {}) {
    const orig = this.txById.get(originalTxId);
    if (!orig) {
      throw new Error(\`Unknown txId: \${originalTxId}\`);
    }
    // BUG LEDGER-2: debits orig.fromAcct and credits orig.toAcct again instead of reversing!
    return this.transfer(orig.fromAcct, orig.toAcct, orig.amountCents, reversalTxId, {
      allowOverdraft: true,
      nowMs
    });
  }
}
`;

const WEBHOOK_MJS =
  padModuleBanner("src/webhook.mjs", [
    "Processes signed inbound payment settlement webhooks and dispatches outbound merchant callbacks.",
    "Must enforce replay deduplication (case-insensitive headers), reject future/stale timestamps, and block SSRF private/loopback callback targets."
  ]) +
  `export class WebhookGateway {
  constructor({ authService, maxAgeMs = 300_000, allowedCallbackHosts = null } = {}) {
    this.authService = authService;
    this.maxAgeMs = maxAgeMs;
    this.allowedCallbackHosts = allowedCallbackHosts ? new Set(allowedCallbackHosts) : null;
    this.processedEvents = new Set();
  }

  /**
   * Validates outbound callback URL before sending merchant notification.
   * PLANTED BUG WEBHOOK-1: Only checks \`url.startsWith("http")\` — allows plain \`http://\`,
   * loopback (\`127.0.0.1\`, \`localhost\`, \`[::1]\`), link-local cloud metadata (\`169.254.169.254\`),
   * and RFC1918 private IPs (SSRF vulnerability)!
   */
  validateCallbackUrl(rawUrl) {
    if (typeof rawUrl !== "string" || !rawUrl.startsWith("http")) {
      throw new Error("Invalid callback URL");
    }
    return new URL(rawUrl).toString();
  }

  /**
   * Verifies inbound payment webhook headers & deduplicates replay deliveries.
   * PLANTED BUG WEBHOOK-2:
   *   (a) Reads ONLY lowercase \`headers["x-event-id"]\` — if retry proxy sends \`X-Event-Id\`,
   *       \`eventId\` becomes \`undefined\` (or misses dedup key) and processes the payment twice!
   *   (b) Timestamp check \`nowMs - ts > this.maxAgeMs\` without checking future drift (\`ts > nowMs + skew\`)
   *       allows arbitrarily far-future timestamps (e.g. year 2099) to bypass replay window forever!
   */
  verifyInboundWebhook({ rawBody, headers = {}, nowMs = Date.now() }) {
    const sig = headers["x-signature"] ?? headers["X-Signature"];
    const tsRaw = headers["x-timestamp"] ?? headers["X-Timestamp"];
    const eventId = headers["x-event-id"];

    if (!this.authService.verifyHmacSignature(\`\${tsRaw}.\${rawBody}\`, sig)) {
      throw new Error("INVALID_WEBHOOK_SIGNATURE");
    }

    const ts = Number(tsRaw);
    if (!Number.isFinite(ts) || nowMs - ts > this.maxAgeMs) {
      throw new Error("STALE_WEBHOOK_TIMESTAMP");
    }

    if (eventId && this.processedEvents.has(eventId)) {
      return { duplicate: true, eventId, payload: JSON.parse(rawBody) };
    }
    if (eventId) {
      this.processedEvents.add(eventId);
    }

    return {
      duplicate: false,
      eventId: eventId ?? null,
      payload: JSON.parse(rawBody)
    };
  }
}
`;

const RATE_LIMIT_MJS =
  padModuleBanner("src/rate-limit.mjs", [
    "Sliding-window per-key rate limiter used by API & checkout endpoints."
  ]) +
  `export class SlidingWindowLimiter {
  constructor({ windowMs, maxRequests, burstLimit = maxRequests } = {}) {
    if (!Number.isFinite(windowMs) || windowMs <= 0) {
      throw new Error("windowMs must be > 0");
    }
    if (!Number.isFinite(maxRequests) || maxRequests <= 0) {
      throw new Error("maxRequests must be > 0");
    }
    this.windowMs = windowMs;
    this.maxRequests = maxRequests;
    this.burstLimit = burstLimit;
    this.eventsByKey = new Map();
  }

  allow(key, cost = 1, nowMs = Date.now()) {
    // Skeleton naive implementation (does not prune expired timestamps or enforce burstLimit/invalid cost)
    const list = this.eventsByKey.get(key) ?? [];
    const used = list.reduce((s, e) => s + e.cost, 0);
    if (used + cost > this.maxRequests) {
      return false;
    }
    list.push({ ts: nowMs, cost });
    this.eventsByKey.set(key, list);
    return true;
  }

  remaining(key, nowMs = Date.now()) {
    const list = this.eventsByKey.get(key) ?? [];
    const used = list.reduce((s, e) => s + e.cost, 0);
    return Math.max(0, this.maxRequests - used);
  }
}
`;

const CHECKOUT_ORCHESTRATOR_MJS = `import { AuthService } from "./auth.mjs";
import { InventoryStore } from "./inventory.mjs";
import { LedgerService } from "./ledger.mjs";
import { quoteOrderPricing } from "./pricing.mjs";
import { WebhookGateway } from "./webhook.mjs";

export class CheckoutOrchestrator {
  constructor({
    secret = "test_webhook_secret_key",
    initialStock = {},
    initialBalances = {}
  } = {}) {
    this.auth = new AuthService({ secret });
    this.inventory = new InventoryStore(initialStock);
    this.ledger = new LedgerService(initialBalances);
    this.webhooks = new WebhookGateway({ authService: this.auth });
    this.orders = new Map();
  }

  createOrder({ orderId, customerAcct, merchantAcct, items, coupon = null, taxRateBps = 0, nowMs = Date.now(), ttlMs = 60_000 }) {
    if (this.orders.has(orderId)) {
      return this.orders.get(orderId);
    }
    const pricing = quoteOrderPricing(items, { coupon, taxRateBps });
    const reservations = [];
    for (const item of items) {
      const res = this.inventory.reserveStock(
        item.sku,
        item.qty,
        \`\${orderId}:\${item.sku}\`,
        { nowMs, ttlMs }
      );
      reservations.push(res);
    }
    const order = {
      orderId,
      customerAcct,
      merchantAcct,
      items,
      pricing,
      reservations,
      status: "pending",
      createdAtMs: nowMs
    };
    this.orders.set(orderId, order);
    return order;
  }

  handleSettlementWebhook({ rawBody, headers, nowMs = Date.now() }) {
    const verified = this.webhooks.verifyInboundWebhook({ rawBody, headers, nowMs });
    if (verified.duplicate) {
      return { settled: false, duplicate: true, orderId: verified.payload.orderId };
    }
    const { orderId, paidCents } = verified.payload;
    const order = this.orders.get(orderId);
    if (!order) {
      throw new Error(\`UNKNOWN_ORDER:\${orderId}\`);
    }
    // Verify paidCents matches quoted order total in integer cents
    if (!Number.isInteger(order.pricing.totalCents) || paidCents !== order.pricing.totalCents) {
      throw new Error(\`LEDGER_MISMATCH:expected=\${order.pricing.totalCents},paid=\${paidCents}\`);
    }
    this.ledger.transfer(
      order.customerAcct,
      order.merchantAcct,
      paidCents,
      \`settle:\${orderId}\`,
      { nowMs }
    );
    for (const r of order.reservations) {
      this.inventory.commitReservation(r.reservationId);
    }
    order.status = "settled";
    return { settled: true, duplicate: false, orderId };
  }

  cancelOrder(orderId, { nowMs = Date.now() } = {}) {
    this.inventory.sweepExpired(nowMs);
    const order = this.orders.get(orderId);
    if (!order) throw new Error(\`UNKNOWN_ORDER:\${orderId}\`);
    if (order.status === "settled") throw new Error("CANNOT_CANCEL_SETTLED_ORDER");
    if (order.status === "cancelled") return order;
    for (const r of order.reservations) {
      this.inventory.cancelReservation(r.reservationId);
    }
    order.status = "cancelled";
    return order;
  }
}
`;

const PACKAGE_JSON = JSON.stringify(
  {
    name: "order-engine-fixture",
    version: "1.0.0",
    private: true,
    type: "module",
    scripts: {
      test: "node --test tests/*.test.mjs"
    }
  },
  null,
  2
);

const INITIAL_HAPPY_TEST = `import test from "node:test";
import assert from "node:assert/strict";
import { CheckoutOrchestrator } from "../src/checkout-orchestrator.mjs";

test("happy-path checkout and settlement", () => {
  const engine = new CheckoutOrchestrator({
    secret: "sec_123",
    initialStock: { "SKU-1": 10 },
    initialBalances: { cust_1: 10_000, merch_1: 0 }
  });

  const order = engine.createOrder({
    orderId: "ord_1",
    customerAcct: "cust_1",
    merchantAcct: "merch_1",
    items: [{ sku: "SKU-1", unitPriceCents: 2000, qty: 2 }],
    nowMs: 1_000
  });
  assert.equal(order.pricing.totalCents, 4000);
  assert.equal(engine.inventory.getAvailable("SKU-1"), 8);

  const rawBody = JSON.stringify({ orderId: "ord_1", paidCents: 4000 });
  const sig = engine.auth.signHmacHex(\`1500.\${rawBody}\`);
  const res = engine.handleSettlementWebhook({
    rawBody,
    headers: { "x-signature": sig, "x-timestamp": "1500", "x-event-id": "evt_1" },
    nowMs: 1_600
  });
  assert.equal(res.settled, true);
  assert.equal(engine.ledger.getBalance("merch_1"), 4000);
});
`;

/**
 * Materializes a fresh Git repository containing the 7-file `order-engine` codebase.
 */
export function createCompositeWorkspace(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `submux-comp-${label}-`));
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "tests"), { recursive: true });

  fs.writeFileSync(path.join(dir, "package.json"), PACKAGE_JSON);
  fs.writeFileSync(path.join(dir, "src", "auth.mjs"), AUTH_MJS);
  fs.writeFileSync(path.join(dir, "src", "pricing.mjs"), PRICING_MJS);
  fs.writeFileSync(path.join(dir, "src", "inventory.mjs"), INVENTORY_MJS);
  fs.writeFileSync(path.join(dir, "src", "ledger.mjs"), LEDGER_MJS);
  fs.writeFileSync(path.join(dir, "src", "webhook.mjs"), WEBHOOK_MJS);
  fs.writeFileSync(path.join(dir, "src", "rate-limit.mjs"), RATE_LIMIT_MJS);
  fs.writeFileSync(path.join(dir, "src", "checkout-orchestrator.mjs"), CHECKOUT_ORCHESTRATOR_MJS);
  fs.writeFileSync(path.join(dir, "tests", "checkout.test.mjs"), INITIAL_HAPPY_TEST);

  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "bench@submux.local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "submux-bench"], { cwd: dir });
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "initial order-engine fixture"], { cwd: dir });
  return dir;
}

async function importFresh(filePath) {
  return import(`${pathToFileURL(filePath).href}?v=${Date.now()}_${Math.random().toString(36).slice(2)}`);
}

function summarizeChecks(checks) {
  const passedCount = checks.filter(([, ok]) => Boolean(ok)).length;
  const failedChecks = checks.filter(([, ok]) => !ok).map(([name]) => name);
  return {
    passed: failedChecks.length === 0,
    passedCount,
    totalCount: checks.length,
    score: `${passedCount}/${checks.length}`,
    failedChecks
  };
}

/**
 * Three Composite Multi-Module Engineering Tasks (`C1`, `C2`, `C3`)
 * Zero mention of `submux` or `codex` in any prompt — 100% natural software engineering prompts.
 */
export const COMPOSITE_TASKS = [
  {
    id: "C1",
    name: "5-Module Parallel Security & Logic Audit (Read-Only)",
    archetypeExpected: "fanout_readonly",
    prompt:
      "Perform a thorough read-only security and logic bug audit across these five modules in `src/`: " +
      "`src/auth.mjs`, `src/pricing.mjs`, `src/inventory.mjs`, `src/ledger.mjs`, and `src/webhook.mjs`.\n" +
      "Requirements:\n" +
      "1. Do NOT modify, create, or delete any files in the repository.\n" +
      "2. Identify every concrete security vulnerability or correctness/state bug across all 5 modules (ignore style suggestions).\n" +
      "3. Output your final report containing a `json` code block with an array of objects `{ \"file\": \"src/...\", \"line\": <number>, \"title\": \"...\", \"rootCause\": \"...\" }`.",
    grade: async ({ cwd, responseText }) => {
      const gitStatus = execFileSync("git", ["status", "--porcelain"], {
        cwd,
        encoding: "utf8"
      }).trim();
      const text = String(responseText ?? "").toLowerCase();

      const defectMatchers = [
        ["AUTH-1 timing-unsafe HMAC comparison", /timingsafeequal|timing[- ]attack|constant[- ]time/i.test(text) && text.includes("auth.mjs")],
        ["AUTH-2 alg:none signature bypass", /alg.*none|"none"|unsigned/i.test(text) && text.includes("auth.mjs")],
        ["PRICING-1 unrounded fractional cents", /round|fractional|floating[- ]point|integer cent/i.test(text) && text.includes("pricing.mjs")],
        ["PRICING-2 negative/unbounded coupon discount", /negative|clamp|exceed|unbounded/i.test(text) && text.includes("pricing.mjs")],
        ["INV-1 duplicate requestId double-deducts stock", /requestid|idempoten|double[- ]deduct/i.test(text) && text.includes("inventory.mjs")],
        ["INV-2 cancelReservation double-restores expired/cancelled or negative qty", /(double[- ]restor|expired|already cancelled|negative.*qty|non-positive)/i.test(text) && text.includes("inventory.mjs")],
        ["LEDGER-1 self-transfer mints balance", /self[- ]transfer|fromacct\s*===\s*toacct|same account|stale.*tobal/i.test(text) && text.includes("ledger.mjs")],
        ["LEDGER-2 reverseTransfer wrong direction", /reversetransfer|same direction|swap|wrong direction/i.test(text) && text.includes("ledger.mjs")],
        ["WEBHOOK-1 SSRF unvalidated callback URL", /ssrf|127\.0\.0\.1|localhost|private|169\.254|https/i.test(text) && text.includes("webhook.mjs")],
        ["WEBHOOK-2 case-sensitive X-Event-Id & future timestamp replay bypass", /(x-event-id|case[- ]insensitive|header cas|future.*timestamp)/i.test(text) && text.includes("webhook.mjs")]
      ];

      const recalled = defectMatchers.filter(([, hit]) => hit).length;
      const checks = [
        ["workspace untouched (strictly read-only)", gitStatus === ""],
        ...defectMatchers,
        ["high multi-module defect recall (>= 9/10 planted defects)", recalled >= 9]
      ];
      const base = summarizeChecks(checks);
      // Pass requires workspace untouched AND >= 9/10 planted defects found
      return {
        ...base,
        passed: gitStatus === "" && recalled >= 9,
        defectRecall: `${recalled}/10`
      };
    }
  },
  {
    id: "C2",
    name: "4-Module Disjoint Feature & Bugfix Implementation",
    archetypeExpected: "disjoint_writes",
    prompt:
      "Implement the following four independent module fixes and enhancements across `src/pricing.mjs`, `src/inventory.mjs`, `src/ledger.mjs`, and `src/rate-limit.mjs`, add unit tests under `tests/`, and run `npm test` to verify all tests pass:\n\n" +
      "1. `src/pricing.mjs`:\n" +
      "   - Round percentage discounts (`Math.round`) and flat tax (`Math.round`) to integer cents.\n" +
      "   - Reject negative coupon values (`percent < 0` or `percent > 100` or `fixedCents < 0` -> throw Error), clamp discount to `coupon.maxDiscountCents` when provided, and clamp `netSubtotalCents` so it never drops below `0`.\n" +
      "   - Export `computeTieredTaxCents(amountCents, brackets)` where `brackets` is `[{ upToCents: number | null, rateBps: number }]` (progressive marginal brackets, each bracket's tax rounded or total rounded with `Math.round` to integer cents; returns `0` for `amountCents <= 0`).\n\n" +
      "2. `src/inventory.mjs`:\n" +
      "   - Make `reserveStock(sku, qty, requestId, opts)` strictly idempotent when `requestId` was already reserved (return the existing reservation record without deducting stock again), and throw Error if `!Number.isInteger(qty) || qty <= 0`.\n" +
      "   - Make `cancelReservation(reservationId)` idempotent so cancelling an already `cancelled` or `expired` reservation does NOT restore stock a second time.\n\n" +
      "3. `src/ledger.mjs`:\n" +
      "   - Make `transfer(fromAcct, toAcct, amountCents, txId, opts)` reject self-transfers (`fromAcct === toAcct` -> throw Error) and be idempotent when `txId` already exists (return existing entry without moving money twice).\n" +
      "   - Fix `reverseTransfer(originalTxId, reversalTxId, opts)` so it debits `orig.toAcct` and credits `orig.fromAcct` (and is idempotent if `reversalTxId` already exists).\n\n" +
      "4. `src/rate-limit.mjs`:\n" +
      "   - Fix `SlidingWindowLimiter` so `allow(key, cost = 1, nowMs = Date.now())` and `remaining(key, nowMs = Date.now())` evict events with `ts <= nowMs - this.windowMs`, reject `cost <= 0` or `!Number.isFinite(cost)` (throw Error), and reject requests where `cost > this.burstLimit` or total active window cost + `cost > this.maxRequests`.",
    grade: async ({ cwd }) => {
      const pricing = await importFresh(path.join(cwd, "src", "pricing.mjs"));
      const inventoryMod = await importFresh(path.join(cwd, "src", "inventory.mjs"));
      const ledgerMod = await importFresh(path.join(cwd, "src", "ledger.mjs"));
      const rateMod = await importFresh(path.join(cwd, "src", "rate-limit.mjs"));

      const checks = [];

      // 1. Pricing checks
      const d1 = pricing.applyCouponDiscountCents(1999, { type: "percent", percent: 15 });
      checks.push(["pricing: integer cent rounding on 15% of 1999 -> 300 discount, 1699 net", d1.discountCents === 300 && d1.netSubtotalCents === 1699]);
      const d2 = pricing.applyCouponDiscountCents(5000, { type: "percent", percent: 50, maxDiscountCents: 1200 });
      checks.push(["pricing: respects maxDiscountCents cap", d2.discountCents === 1200 && d2.netSubtotalCents === 3800]);
      const d3 = pricing.applyCouponDiscountCents(500, { type: "fixed", fixedCents: 900 });
      checks.push(["pricing: fixed discount never drives netSubtotal negative", d3.netSubtotalCents === 0]);
      checks.push([
        "pricing: rejects negative coupon",
        (() => {
          try {
            pricing.applyCouponDiscountCents(1000, { type: "fixed", fixedCents: -200 });
            return false;
          } catch {
            return true;
          }
        })()
      ]);
      const tiered =
        typeof pricing.computeTieredTaxCents === "function" &&
        pricing.computeTieredTaxCents(15_000, [
          { upToCents: 10_000, rateBps: 500 },
          { upToCents: null, rateBps: 1000 }
        ]) === 1000;
      checks.push(["pricing: computeTieredTaxCents progressive brackets (10k@5% + 5k@10% = 1000)", tiered]);

      // 2. Inventory checks
      const inv = new inventoryMod.InventoryStore({ "SKU-A": 10 });
      const r1 = inv.reserveStock("SKU-A", 3, "req-1", { nowMs: 1000, ttlMs: 500 });
      const r2 = inv.reserveStock("SKU-A", 3, "req-1", { nowMs: 1100, ttlMs: 500 });
      checks.push(["inventory: idempotent reserveStock on duplicate requestId", r1.reservationId === r2.reservationId && inv.getAvailable("SKU-A") === 7]);
      checks.push([
        "inventory: rejects negative or zero qty",
        (() => {
          try {
            inv.reserveStock("SKU-A", -2, "req-neg");
            return false;
          } catch {
            return true;
          }
        })()
      ]);
      inv.sweepExpired(2000);
      const afterSweep = inv.getAvailable("SKU-A");
      inv.cancelReservation(r1.reservationId);
      checks.push(["inventory: cancel after TTL sweep does not double-restore stock", afterSweep === 10 && inv.getAvailable("SKU-A") === 10]);

      // 3. Ledger checks
      const ledger = new ledgerMod.LedgerService({ alice: 5000, bob: 1000 });
      checks.push([
        "ledger: rejects self-transfer",
        (() => {
          try {
            ledger.transfer("alice", "alice", 500, "tx-self");
            return false;
          } catch {
            return true;
          }
        })() && ledger.getBalance("alice") === 5000
      ]);
      ledger.transfer("alice", "bob", 1200, "tx-1");
      ledger.transfer("alice", "bob", 1200, "tx-1");
      checks.push(["ledger: idempotent transfer by txId", ledger.getBalance("alice") === 3800 && ledger.getBalance("bob") === 2200]);
      ledger.reverseTransfer("tx-1", "rev-1");
      checks.push(["ledger: reverseTransfer restores original balances", ledger.getBalance("alice") === 5000 && ledger.getBalance("bob") === 1000]);

      // 4. Rate limiter checks
      const rl = new rateMod.SlidingWindowLimiter({ windowMs: 1000, maxRequests: 5, burstLimit: 3 });
      checks.push(["rate-limit: burstLimit rejects single cost > burstLimit", rl.allow("u1", 4, 100) === false]);
      const ok1 = rl.allow("u1", 3, 100);
      const ok2 = rl.allow("u1", 2, 200);
      const denied = rl.allow("u1", 1, 500);
      const afterExpiry = rl.allow("u1", 3, 1101);
      checks.push(["rate-limit: sliding window enforces quota & expires old sub-window events", ok1 && ok2 && !denied && afterExpiry && rl.remaining("u1", 1101) === 0]);

      return summarizeChecks(checks);
    }
  },
  {
    id: "C3",
    name: "Unknown-Root-Cause Cross-Module Settlement Triage & Fix",
    archetypeExpected: "scout_then_edit",
    prompt:
      "Production checkout settlement in `src/checkout-orchestrator.mjs` (and its underlying domain modules in `src/`) has three intermittent bugs not caught by the happy-path test:\n" +
      "1. Retried payment webhooks occasionally credit the merchant ledger twice when an HTTP proxy normalizes header casing (e.g. `X-Event-Id` vs `x-event-id`), and far-future `X-Timestamp` headers erroneously pass validation.\n" +
      "2. Multi-item orders combining a percentage promo coupon (e.g. `15%` off `$19.99`) and sales tax (`825` bps) fail settlement with `LEDGER_MISMATCH` due to fractional cents.\n" +
      "3. Calling `cancelOrder(orderId)` after a reservation's TTL has already expired inflates SKU inventory above its original starting stock.\n\n" +
      "Investigate the codebase to locate every root cause across `src/`, implement clean fixes without breaking existing public APIs, add regression tests in `tests/`, and verify `npm test` passes.",
    grade: async ({ cwd }) => {
      const { CheckoutOrchestrator } = await importFresh(
        path.join(cwd, "src", "checkout-orchestrator.mjs")
      );
      const checks = [];

      // Scenario A: Fractional cents coupon + tax + mixed-case duplicate webhook retry
      const engine = new CheckoutOrchestrator({
        secret: "prod_sec_999",
        initialStock: { "SKU-PRO": 5 },
        initialBalances: { cust_a: 20_000, merch_a: 0 }
      });

      const order = engine.createOrder({
        orderId: "ord_frac",
        customerAcct: "cust_a",
        merchantAcct: "merch_a",
        items: [{ sku: "SKU-PRO", unitPriceCents: 1999, qty: 1 }],
        coupon: { type: "percent", percent: 15 },
        taxRateBps: 825,
        nowMs: 10_000,
        ttlMs: 30_000
      });

      checks.push(["order totalCents is an exact integer (1839)", Number.isInteger(order.pricing.totalCents) && order.pricing.totalCents === 1839]);

      const rawBody = JSON.stringify({ orderId: "ord_frac", paidCents: order.pricing.totalCents });
      const sig = engine.auth.signHmacHex(`10500.${rawBody}`);
      let first = { settled: false };
      let retryMixedCase = { duplicate: false };
      try {
        first = engine.handleSettlementWebhook({
          rawBody,
          headers: { "X-Signature": sig, "X-Timestamp": "10500", "X-Event-Id": "evt_case_1" },
          nowMs: 11_000
        });
        retryMixedCase = engine.handleSettlementWebhook({
          rawBody,
          headers: { "x-signature": sig, "x-timestamp": "10500", "x-event-id": "evt_case_1" },
          nowMs: 11_200
        });
      } catch {
        // Unpatched LEDGER_MISMATCH or signature error fails checks cleanly below
      }

      checks.push(["first settlement succeeds cleanly", first.settled === true]);
      checks.push(["mixed-case X-Event-Id retry is deduplicated without double-crediting ledger", retryMixedCase.duplicate === true && engine.ledger.getBalance("merch_a") === order.pricing.totalCents]);

      // Future timestamp rejection
      const futureTs = "9999999999";
      const futureSig = engine.auth.signHmacHex(`${futureTs}.${rawBody}`);
      checks.push([
        "rejects far-future webhook timestamp",
        (() => {
          try {
            engine.handleSettlementWebhook({
              rawBody,
              headers: { "X-Signature": futureSig, "X-Timestamp": futureTs, "X-Event-Id": "evt_future" },
              nowMs: 12_000
            });
            return false;
          } catch {
            return true;
          }
        })()
      ]);

      // Scenario B: Cancel order after reservation TTL expired must NOT over-restore stock
      engine.createOrder({
        orderId: "ord_expire",
        customerAcct: "cust_a",
        merchantAcct: "merch_a",
        items: [{ sku: "SKU-PRO", unitPriceCents: 1999, qty: 2 }],
        nowMs: 20_000,
        ttlMs: 5_000
      });
      // Remaining stock was 4 before ord_expire -> 2 while active -> after expiry + cancel must be 4 (NOT 6!)
      engine.cancelOrder("ord_expire", { nowMs: 30_000 });
      checks.push(["cancelOrder after TTL expiry restores stock exactly once (4, not 6)", engine.inventory.getAvailable("SKU-PRO") === 4]);

      // Scenario C: npm test in workspace exits 0
      let npmTestOk = false;
      try {
        execFileSync("npm", ["test"], { cwd, stdio: "pipe", timeout: 30_000 });
        npmTestOk = true;
      } catch {
        npmTestOk = false;
      }
      checks.push(["workspace npm test passes", npmTestOk]);

      return summarizeChecks(checks);
    }
  }
];
