import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

export interface HttpTextRequest {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
  /**
   * When false (default for public feeds), rejects private/loopback/link-local
   * host targets and blocks any redirect to non-public hosts.
   */
  allowPrivateTargets?: boolean;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
}

export interface HttpTextResponse {
  status: number;
  ok: boolean;
  text: string;
}

const DEFAULT_MAX_BYTES = 12 * 1024 * 1024; // 12 MiB ceiling
const MAX_REDIRECTS = 3;

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return lower === "localhost" || lower === "127.0.0.1" || lower === "::1" || lower === "0.0.0.0";
}

function isPrivateOrRestrictedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    isLoopbackHost(lower) ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }

  const ipVer = net.isIP(lower);
  if (ipVer === 4) {
    const parts = lower.split(".").map((p) => Number.parseInt(p, 10));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return true;
    const [a, b] = parts as [number, number, number, number];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }

  if (ipVer === 6) {
    if (lower === "::" || lower === "::1") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // ULA fc00::/7
    if (lower.startsWith("fe8") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) {
      return true; // link-local fe80::/10
    }
    if (lower.startsWith("::ffff:")) {
      return isPrivateOrRestrictedHost(lower.slice("::ffff:".length));
    }
  }

  return false;
}

function assertAllowedTargetUrl(url: URL, allowPrivateTargets: boolean): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Unsupported URL protocol '${url.protocol}'. Only http: and https: are allowed.`);
  }
  if (!allowPrivateTargets && isPrivateOrRestrictedHost(url.hostname)) {
    throw new Error(`Refusing request to private or loopback host '${url.hostname}'.`);
  }
}

function matchesNoProxy(hostname: string, noProxyRaw?: string): boolean {
  if (isLoopbackHost(hostname)) return true;
  if (!noProxyRaw) return false;
  const host = hostname.toLowerCase();
  for (const token of noProxyRaw.split(",")) {
    const rule = token.trim().toLowerCase();
    if (!rule) continue;
    if (rule === "*") return true;
    const ruleHost = rule.replace(/:\d+$/, "");
    if (ruleHost.startsWith(".")) {
      if (host === ruleHost.slice(1) || host.endsWith(ruleHost)) return true;
    } else if (host === ruleHost || host.endsWith(`.${ruleHost}`)) {
      return true;
    }
  }
  return false;
}

function resolveProxyUrl(target: URL, env: NodeJS.ProcessEnv): URL | undefined {
  const noProxy = env.NO_PROXY ?? env.no_proxy;
  if (matchesNoProxy(target.hostname, noProxy)) {
    return undefined;
  }
  const raw =
    target.protocol === "https:"
      ? (env.HTTPS_PROXY ?? env.https_proxy ?? env.HTTP_PROXY ?? env.http_proxy)
      : (env.HTTP_PROXY ?? env.http_proxy);
  if (!raw?.trim()) return undefined;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed;
    }
  } catch {
    // Ignore malformed proxy env vars.
  }
  return undefined;
}

function buildProxyAuthHeader(proxyUrl: URL): string | undefined {
  if (!proxyUrl.username && !proxyUrl.password) return undefined;
  const creds = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`;
  return `Basic ${Buffer.from(creds, "utf8").toString("base64")}`;
}

async function readFetchResponseBounded(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error(`Response exceeded ${maxBytes} bytes limit.`);
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`Response exceeded ${maxBytes} bytes limit.`);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

function requestViaHttpProxyOnce(
  target: URL,
  proxyUrl: URL,
  opts: {
    method: "GET" | "POST";
    headers: Record<string, string>;
    body?: string;
    timeoutMs: number;
    maxBytes: number;
  }
): Promise<{ status: number; location?: string; text: string }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const activeDestroyables: Array<() => void> = [];

    const cleanupActive = (): void => {
      for (const fn of activeDestroyables) {
        try {
          fn();
        } catch {
          // Ignore teardown errors.
        }
      }
      activeDestroyables.length = 0;
    };

    const finishErr = (err: Error): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        cleanupActive();
        reject(err);
      }
    };
    const finishOk = (val: { status: number; location?: string; text: string }): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(val);
      }
    };

    const timer = setTimeout(() => {
      finishErr(new Error(`Request timed out after ${opts.timeoutMs}ms`));
    }, opts.timeoutMs);

    const proxyIsHttps = proxyUrl.protocol === "https:";
    const proxyPort = proxyUrl.port
      ? Number.parseInt(proxyUrl.port, 10)
      : proxyIsHttps
        ? 443
        : 80;
    const proxyAuth = buildProxyAuthHeader(proxyUrl);
    const outerRequest = proxyIsHttps ? https.request : http.request;

    const readResponse = (res: http.IncomingMessage): void => {
      if (settled) {
        res.destroy();
        return;
      }
      activeDestroyables.push(() => res.destroy());
      const chunks: Buffer[] = [];
      let total = 0;
      res.on("data", (chunk: Buffer) => {
        if (settled) return;
        total += chunk.length;
        if (total > opts.maxBytes) {
          finishErr(new Error(`Response exceeded ${opts.maxBytes} bytes limit.`));
          return;
        }
        chunks.push(chunk);
      });
      res.once("error", (err) => finishErr(err));
      res.once("end", () => {
        const location = typeof res.headers.location === "string" ? res.headers.location : undefined;
        finishOk({
          status: res.statusCode ?? 0,
          ...(location ? { location } : {}),
          text: Buffer.concat(chunks).toString("utf8")
        });
      });
    };

    const reqHeaders: Record<string, string> = {
      ...opts.headers,
      Host: target.host,
      "Accept-Encoding": "identity",
      Connection: "close"
    };
    if (opts.body !== undefined) {
      reqHeaders["Content-Length"] = String(Buffer.byteLength(opts.body, "utf8"));
    }

    if (target.protocol === "http:") {
      if (proxyAuth) {
        reqHeaders["Proxy-Authorization"] = proxyAuth;
      }
      const req = outerRequest(
        {
          host: proxyUrl.hostname,
          port: proxyPort,
          ...(proxyIsHttps ? { servername: proxyUrl.hostname } : {}),
          method: opts.method,
          path: target.toString(),
          headers: reqHeaders
        },
        readResponse
      );
      activeDestroyables.push(() => req.destroy());
      req.once("error", (err) => finishErr(err));
      if (opts.body !== undefined) req.write(opts.body);
      req.end();
      return;
    }

    // HTTPS target: establish HTTP CONNECT tunnel using proxy's own protocol (TLS if proxy is https://).
    const targetPort = target.port ? Number.parseInt(target.port, 10) : 443;
    const connectHeaders: Record<string, string> = {
      Host: `${target.hostname}:${targetPort}`
    };
    if (proxyAuth) {
      connectHeaders["Proxy-Authorization"] = proxyAuth;
    }

    const connectReq = outerRequest({
      host: proxyUrl.hostname,
      port: proxyPort,
      ...(proxyIsHttps ? { servername: proxyUrl.hostname } : {}),
      method: "CONNECT",
      path: `${target.hostname}:${targetPort}`,
      headers: connectHeaders
    });
    activeDestroyables.push(() => connectReq.destroy());

    connectReq.once("error", (err) => finishErr(err));
    connectReq.once("connect", (connectRes, socket) => {
      if (settled) {
        socket.destroy();
        return;
      }
      activeDestroyables.push(() => socket.destroy());

      if (connectRes.statusCode !== 200) {
        finishErr(new Error(`Proxy CONNECT failed with HTTP ${connectRes.statusCode ?? 0}`));
        return;
      }

      const tlsSocket = tls.connect({
        socket,
        servername: target.hostname
      });
      activeDestroyables.push(() => tlsSocket.destroy());
      tlsSocket.once("error", (err) => finishErr(err));

      const httpsReq = https.request(
        {
          hostname: target.hostname,
          port: targetPort,
          path: `${target.pathname}${target.search}`,
          method: opts.method,
          headers: reqHeaders,
          createConnection: () => tlsSocket
        },
        readResponse
      );
      activeDestroyables.push(() => httpsReq.destroy());
      httpsReq.once("error", (err) => finishErr(err));
      if (opts.body !== undefined) httpsReq.write(opts.body);
      httpsReq.end();
    });
    connectReq.end();
  });
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/**
 * Proxy-aware HTTP/HTTPS fetch helper (zero dependencies).
 *
 * Security invariants:
 * - Honors `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`, establishing TLS before
 *   sending `Proxy-Authorization` when the proxy itself uses `https://`.
 * - Enforces manual hop-by-hop redirects (`redirect: "manual"`), rejecting
 *   non-HTTP(S) protocols and blocking redirects to private/loopback hosts when
 *   `allowPrivateTargets` is false.
 * - Never follows redirects on `POST` requests (prevents cross-origin prompt/token leak).
 * - Applies a single request-wide deadline and streaming `maxBytes` ceiling.
 */
export async function fetchTextWithProxy(req: HttpTextRequest): Promise<HttpTextResponse> {
  const method = req.method ?? "GET";
  const timeoutMs = req.timeoutMs ?? 15_000;
  const maxBytes = req.maxBytes ?? DEFAULT_MAX_BYTES;
  const allowPrivateTargets = req.allowPrivateTargets ?? false;
  const env = req.env ?? process.env;
  const deadline = Date.now() + timeoutMs;

  let currentUrl = new URL(req.url);
  assertAllowedTargetUrl(currentUrl, allowPrivateTargets);

  const currentHeaders: Record<string, string> = { ...(req.headers ?? {}) };

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new Error(`Request timed out after ${timeoutMs}ms`);
    }

    const proxyUrl = req.fetchFn ? undefined : resolveProxyUrl(currentUrl, env);
    let status: number;
    let location: string | undefined;
    let text: string;

    if (!proxyUrl) {
      const fetchImpl = req.fetchFn ?? fetch;
      const res = await fetchImpl(currentUrl.toString(), {
        method,
        headers: currentHeaders,
        redirect: "manual",
        ...(req.body !== undefined ? { body: req.body } : {}),
        signal: AbortSignal.timeout(remainingMs)
      });
      status = res.status;
      location = res.headers.get("location") ?? undefined;
      if (isRedirectStatus(status) && location) {
        // Drain/cancel redirect body immediately before following.
        await res.body?.cancel().catch(() => {});
        text = "";
      } else {
        text = await readFetchResponseBounded(res, maxBytes);
      }
    } else {
      const res = await requestViaHttpProxyOnce(currentUrl, proxyUrl, {
        method,
        headers: currentHeaders,
        ...(req.body !== undefined ? { body: req.body } : {}),
        timeoutMs: remainingMs,
        maxBytes
      });
      status = res.status;
      location = res.location;
      text = res.text;
    }

    if (isRedirectStatus(status) && location) {
      // Never auto-follow redirects on POST (prevents forwarding prompts or Bearer tokens).
      if (method !== "GET") {
        throw new Error(`Refusing HTTP ${status} redirect on ${method} request.`);
      }
      if (hop >= MAX_REDIRECTS) {
        throw new Error(`Too many redirects while fetching ${req.url}`);
      }
      const nextUrl = new URL(location, currentUrl);
      assertAllowedTargetUrl(nextUrl, allowPrivateTargets);
      if (nextUrl.origin !== currentUrl.origin) {
        delete currentHeaders.Authorization;
        delete currentHeaders.authorization;
      }
      currentUrl = nextUrl;
      continue;
    }

    return {
      status,
      ok: status >= 200 && status < 300,
      text
    };
  }

  throw new Error(`Too many redirects while fetching ${req.url}`);
}
