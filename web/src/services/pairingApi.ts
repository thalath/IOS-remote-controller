import {
  type HealthResponse,
  type HostInfoResponse,
  type PairClaimRequest,
  type PairClaimResponse,
  isHealthResponse,
  isHostInfoResponse,
  isPairClaimResponse,
} from "../protocol/types";
import { type SavedHost } from "./hostStore";

export const DEFAULT_HOST_PORT = 8765;
export const DEFAULT_HEALTH_TIMEOUT_MS = 1500;

export type PairClaimOutcome =
  | { ok: true; data: PairClaimResponse }
  | { ok: false; reason: "invalid_or_expired"; detail: string }
  | { ok: false; reason: "rate_limited"; retryAfterSec: number; detail: string }
  | { ok: false; reason: "network_error"; detail: string };

export interface ClaimPairingOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export type HostHealthTarget =
  | Pick<SavedHost, "mdnsHost" | "lastIp" | "port">
  | string;

export type HostHealthOutcome =
  | { ok: true; baseUrl: string; data: HealthResponse }
  | { ok: false; reason: "timeout" | "unreachable" | "invalid_response" };

export interface HostHealthOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export type HostInfoOutcome =
  | { ok: true; data: HostInfoResponse }
  | {
      ok: false;
      reason: "unauthorized" | "revoked" | "network_error";
      detail: string;
    };

export interface HostInfoOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

function resolveDefaultHttpProtocol(): "http:" | "https:" {
  if (typeof window !== "undefined" && window.location?.protocol === "https:") {
    return "https:";
  }
  return "http:";
}

function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function buildHostBaseUrl(
  host: string,
  port: number = DEFAULT_HOST_PORT,
  protocol?: "http:" | "https:",
): string {
  const trimmed = host.trim().replace(/\/+$/, "");
  let resolvedProtocol: "http:" | "https:" = protocol ?? resolveDefaultHttpProtocol();
  let bareHost = trimmed;

  const schemeMatch = /^(https?:)\/\//i.exec(bareHost);
  if (schemeMatch) {
    if (!protocol) {
      resolvedProtocol = schemeMatch[1].toLowerCase() === "https:" ? "https:" : "http:";
    }
    bareHost = bareHost.slice(schemeMatch[0].length);
  }

  const slashIdx = bareHost.indexOf("/");
  if (slashIdx >= 0) {
    bareHost = bareHost.slice(0, slashIdx);
  }

  const unbracketed =
    bareHost.startsWith("[") && bareHost.endsWith("]")
      ? bareHost.slice(1, -1)
      : bareHost;
  const formattedHost = unbracketed.includes(":")
    ? `[${unbracketed}]`
    : unbracketed;
  const resolvedPort = isValidPort(port) ? port : DEFAULT_HOST_PORT;
  return `${resolvedProtocol}//${formattedHost}:${resolvedPort}`;
}

export function normalizeHostAddress(
  input: string,
  defaultPort: number = DEFAULT_HOST_PORT,
): string | null {
  const trimmed = input.trim();
  if (trimmed.length === 0 || /\s/.test(trimmed)) {
    return null;
  }

  let candidate: string;
  let hadExplicitScheme = false;

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    if (!/^https?:\/\//i.test(trimmed)) {
      return null;
    }
    hadExplicitScheme = true;
    candidate = trimmed;
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d+(?:\/|$))/.test(trimmed)) {
    return null;
  } else {
    candidate = `${resolveDefaultHttpProtocol()}//${trimmed}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return null;
  }
  if (parsed.hostname.length === 0) {
    return null;
  }

  if (parsed.port !== "") {
    const numericPort = Number(parsed.port);
    if (!isValidPort(numericPort)) {
      return null;
    }
  } else if (!hadExplicitScheme && isValidPort(defaultPort)) {
    parsed.port = String(defaultPort);
  }

  return parsed.origin;
}

export function buildHostCandidateBaseUrls(
  host: Pick<SavedHost, "mdnsHost" | "lastIp" | "port">,
): string[] {
  const urls: string[] = [];
  const rawHosts = [host.mdnsHost, host.lastIp];

  for (const raw of rawHosts) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const baseUrl = buildHostBaseUrl(trimmed, host.port);
    if (!urls.includes(baseUrl)) {
      urls.push(baseUrl);
    }
  }
  return urls;
}

function readDetail(body: unknown, fallback: string): string {
  if (typeof body === "object" && body !== null && "detail" in body) {
    const detail = (body as { detail: unknown }).detail;
    if (typeof detail === "string" && detail.trim().length > 0) {
      return detail;
    }
  }
  return fallback;
}

function readRetryAfter(response: Response, body: unknown): number {
  const headerVal = response.headers.get("Retry-After");
  if (headerVal !== null) {
    const parsed = Number.parseInt(headerVal, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }

  if (typeof body === "object" && body !== null && "retry_after" in body) {
    const bodyVal = (body as { retry_after: unknown }).retry_after;
    if (typeof bodyVal === "number" && Number.isFinite(bodyVal) && bodyVal > 0) {
      return Math.ceil(bodyVal);
    }
  }

  return 60;
}

async function safeParseJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

type TimedFetchResult =
  | { ok: true; response: Response }
  | { ok: false; timedOut: boolean; aborted: boolean };

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchFn: typeof fetch,
  externalSignal?: AbortSignal,
): Promise<TimedFetchResult> {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort();
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      return { ok: false, timedOut: false, aborted: true };
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const effectiveTimeout = Math.max(1, Math.round(timeoutMs));
  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, effectiveTimeout);

  try {
    const response = await fetchFn(url, {
      ...init,
      signal: controller.signal,
    });
    return { ok: true, response };
  } catch {
    return {
      ok: false,
      timedOut,
      aborted: Boolean(externalSignal?.aborted),
    };
  } finally {
    globalThis.clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

export async function fetchHostHealth(
  host: HostHealthTarget,
  timeoutMs: number = DEFAULT_HEALTH_TIMEOUT_MS,
  options: HostHealthOptions = {},
): Promise<HostHealthOutcome> {
  const fetchFn = options.fetchImpl ?? fetch;
  let candidates: string[];

  if (typeof host === "string") {
    const normalized = normalizeHostAddress(host);
    candidates = normalized ? [normalized] : [];
  } else {
    candidates = buildHostCandidateBaseUrls(host);
  }

  if (candidates.length === 0) {
    return { ok: false, reason: "unreachable" };
  }

  let lastReason: "timeout" | "unreachable" | "invalid_response" = "unreachable";

  for (const baseUrl of candidates) {
    if (options.signal?.aborted) {
      return { ok: false, reason: "unreachable" };
    }

    const result = await fetchWithTimeout(
      `${baseUrl}/api/v1/health`,
      { method: "GET" },
      timeoutMs,
      fetchFn,
      options.signal,
    );

    if (!result.ok) {
      if (result.aborted) {
        return { ok: false, reason: "unreachable" };
      }
      lastReason = result.timedOut ? "timeout" : "unreachable";
      continue;
    }

    if (result.response.status !== 200) {
      lastReason = "unreachable";
      continue;
    }

    const body = await safeParseJson(result.response);
    if (isHealthResponse(body) && body.ok) {
      return { ok: true, baseUrl, data: body };
    }

    lastReason = "invalid_response";
  }

  return { ok: false, reason: lastReason };
}

export async function fetchHostInfo(
  baseUrl: string,
  token: string,
  options: HostInfoOptions = {},
): Promise<HostInfoOutcome> {
  const trimmedBase = baseUrl.trim();
  let normalizedBase = "";
  if (trimmedBase.length > 0) {
    const parsed = normalizeHostAddress(trimmedBase);
    if (parsed === null) {
      return {
        ok: false,
        reason: "network_error",
        detail: "Invalid host address",
      };
    }
    normalizedBase = parsed;
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
  const result = await fetchWithTimeout(
    `${normalizedBase}/api/v1/info`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
    },
    timeoutMs,
    fetchFn,
    options.signal,
  );

  if (!result.ok) {
    return {
      ok: false,
      reason: "network_error",
      detail: result.timedOut
        ? "Host info request timed out"
        : "Unable to reach host PC",
    };
  }

  const { response } = result;
  const body = await safeParseJson(response);

  if (response.status === 200) {
    if (!isHostInfoResponse(body)) {
      return {
        ok: false,
        reason: "network_error",
        detail: "Unexpected host info response",
      };
    }
    return { ok: true, data: body };
  }

  if (response.status === 401) {
    return {
      ok: false,
      reason: "unauthorized",
      detail: readDetail(body, "Invalid device token"),
    };
  }

  if (response.status === 403) {
    return {
      ok: false,
      reason: "revoked",
      detail: readDetail(body, "Device token revoked"),
    };
  }

  return {
    ok: false,
    reason: "network_error",
    detail: readDetail(body, `Host info request failed (HTTP ${response.status})`),
  };
}

export async function claimPairing(
  request: PairClaimRequest,
  options: ClaimPairingOptions = {},
): Promise<PairClaimOutcome> {
  const rawBase = (options.baseUrl ?? "").trim();
  let base = "";
  if (rawBase.length > 0) {
    const normalized = normalizeHostAddress(rawBase);
    if (normalized === null) {
      return {
        ok: false,
        reason: "network_error",
        detail: "Invalid host address. Use hostname:port or IP:port.",
      };
    }
    base = normalized;
  }

  const endpoint = `${base}/api/v1/pair/claim`;
  const fetchFn = options.fetchImpl ?? fetch;

  let response: Response;
  try {
    response = await fetchFn(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
      signal: options.signal,
    });
  } catch {
    return {
      ok: false,
      reason: "network_error",
      detail: "Unable to reach host PC. Check Wi-Fi and host address.",
    };
  }

  const body = await safeParseJson(response);

  if (response.status === 200) {
    if (!isPairClaimResponse(body)) {
      return {
        ok: false,
        reason: "network_error",
        detail: "Unexpected pairing response from host",
      };
    }
    return { ok: true, data: body };
  }

  if (response.status === 401) {
    return {
      ok: false,
      reason: "invalid_or_expired",
      detail: readDetail(body, "Invalid or expired pairing code"),
    };
  }

  if (response.status === 429) {
    return {
      ok: false,
      reason: "rate_limited",
      retryAfterSec: readRetryAfter(response, body),
      detail: readDetail(body, "Too many failed pairing attempts"),
    };
  }

  return {
    ok: false,
    reason: "network_error",
    detail: readDetail(body, `Pairing failed (HTTP ${response.status})`),
  };
}

export function savedHostFromPairResponse(
  response: PairClaimResponse,
  now: number = Date.now(),
): SavedHost {
  return {
    id: response.host.host_id,
    name: response.host.host_name,
    mdnsHost: response.host.mdns,
    lastIp: response.host.ip,
    port: response.host.port,
    token: response.device_token,
    lastConnectedAt: now,
  };
}
