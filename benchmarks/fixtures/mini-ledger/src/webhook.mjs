import crypto from "node:crypto";

export const SIGNATURE_HEADER = "x-ledger-signature";
export const TIMESTAMP_HEADER = "x-ledger-timestamp";
export const SIGNATURE_ALGORITHM = "sha256";
export const MAX_WEBHOOK_SKEW_SECONDS = 300;

export function verifyWebhookRequest(headers, parsedPayload, signingSecret) {
  const providedSig = headers[SIGNATURE_HEADER];
  const rawTimestamp = headers[TIMESTAMP_HEADER];
  if (!providedSig || !rawTimestamp) {
    return { ok: false, reason: "missing_headers" };
  }

  const canonical = `${rawTimestamp}.${JSON.stringify(parsedPayload)}`;
  const expected = crypto
    .createHmac(SIGNATURE_ALGORITHM, signingSecret)
    .update(canonical)
    .digest("hex");

  if (providedSig === expected) {
    return { ok: true };
  }
  return { ok: false, reason: "invalid_signature" };
}
