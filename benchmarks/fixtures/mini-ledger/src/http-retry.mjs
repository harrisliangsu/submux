// Upstream HTTP retry policy with capped exponential backoff.

export const RETRYABLE_STATUS_CODES = [408, 425, 429, 500, 502, 503, 504];
export const NON_RETRYABLE_STATUS_CODES = [400, 401, 403, 404, 409, 422];
export const BASE_BACKOFF_MS = 250;
export const MAX_BACKOFF_MS = 16_000;

export function shouldRetryStatus(statusCode) {
  if (NON_RETRYABLE_STATUS_CODES.includes(statusCode)) {
    return false;
  }
  return RETRYABLE_STATUS_CODES.includes(statusCode);
}

/**
 * Computes retry delay: min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2^attempt) * (0.75 + jitter * 0.5)
 */
export function computeBackoffMs(attempt, jitterRatio = 0.5) {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const raw = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** safeAttempt);
  const clampedJitter = Math.max(0, Math.min(1, jitterRatio));
  return Math.round(raw * (0.75 + clampedJitter * 0.5));
}
