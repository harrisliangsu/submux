import crypto from "node:crypto";
import { SubmuxError, type BackendProbeResult } from "./types.js";

// Avoid persisting executable paths or provider lists in run history.
export function backendInstance(probe?: BackendProbeResult): string | undefined {
  if (!probe?.binaryPath && !probe?.configuredProviders?.length) return undefined;
  return crypto.createHash("sha256")
    .update(JSON.stringify([probe.binaryPath, [...(probe.configuredProviders ?? [])].sort()]))
    .digest("hex");
}

/** Use the exact probe that will supply the executable and native session. */
export function checkBackendInstance(expected: string | undefined, probe: BackendProbeResult): void {
  if (expected && backendInstance(probe) !== expected) {
    throw new SubmuxError("BACKEND_UNAVAILABLE", "Backend installation or provider configuration changed before launch.", 503);
  }
}
