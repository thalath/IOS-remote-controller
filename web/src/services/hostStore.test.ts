import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACTIVE_HOST_STORAGE_KEY,
  DEFAULT_USER_PREFS,
  HOSTS_STORAGE_KEY,
  MAX_SENSITIVITY,
  MIN_SENSITIVITY,
  PREFS_STORAGE_KEY,
  type SavedHost,
  getActiveHost,
  getSavedHosts,
  getUserPrefs,
  removeHost,
  saveUserPrefs,
  setActiveHost,
  upsertHost,
} from "./hostStore";
import {
  DEFAULT_HOST_PORT,
  buildHostBaseUrl,
  buildHostCandidateBaseUrls,
  claimPairing,
  fetchHostHealth,
  fetchHostInfo,
  normalizeHostAddress,
  savedHostFromPairResponse,
} from "./pairingApi";
import {
  PROTOCOL_VERSION,
  createAuthMsg,
  createPingMsg,
  isHealthResponse,
  isHostInfoResponse,
  isPairClaimResponse,
  parseHostMsg,
} from "../protocol/types";

const SAMPLE_HOST_A: SavedHost = {
  id: "host-a",
  name: "Living Room PC",
  mdnsHost: "living-room-pc.local",
  lastIp: "192.168.1.42",
  port: 8765,
  token: "token-a",
  lastConnectedAt: 1_700_000_000_000,
};

const SAMPLE_HOST_B: SavedHost = {
  id: "host-b",
  name: "Desk PC",
  mdnsHost: "desk-pc.local",
  lastIp: "192.168.1.99",
  port: 8765,
  token: "token-b",
  lastConnectedAt: 1_700_000_100_000,
};

describe("hostStore preferences", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("bootstraps and persists default user preferences when storage is empty", () => {
    expect(window.localStorage.getItem(PREFS_STORAGE_KEY)).toBeNull();

    const prefs = getUserPrefs();
    expect(prefs).toEqual(DEFAULT_USER_PREFS);

    const persisted = window.localStorage.getItem(PREFS_STORAGE_KEY);
    expect(persisted).not.toBeNull();
    expect(JSON.parse(persisted ?? "{}")).toEqual(DEFAULT_USER_PREFS);
  });

  it("persists preference updates including activeTab across save/load round-trips", () => {
    const saved = saveUserPrefs({
      sensitivity: 2.2,
      accelEnabled: false,
      naturalScroll: false,
      activeTab: "media",
    });

    expect(saved).toEqual({
      sensitivity: 2.2,
      accelEnabled: false,
      naturalScroll: false,
      activeTab: "media",
    });
    expect(getUserPrefs()).toEqual(saved);

    const switched = saveUserPrefs({ activeTab: "nav" });
    expect(switched.activeTab).toBe("nav");
    expect(getUserPrefs().activeTab).toBe("nav");
  });

  it("preserves backward compatibility with legacy urc_prefs_v1 lacking activeTab and rejects invalid tabs", () => {
    window.localStorage.setItem(
      PREFS_STORAGE_KEY,
      JSON.stringify({
        sensitivity: 1.8,
        accelEnabled: false,
        naturalScroll: true,
      }),
    );

    expect(getUserPrefs()).toEqual({
      sensitivity: 1.8,
      accelEnabled: false,
      naturalScroll: true,
      activeTab: "trackpad",
    });

    window.localStorage.setItem(
      PREFS_STORAGE_KEY,
      JSON.stringify({
        sensitivity: 1.5,
        accelEnabled: true,
        naturalScroll: true,
        activeTab: "invalid-tab",
      }),
    );
    expect(getUserPrefs().activeTab).toBe("trackpad");
  });

  it("clamps sensitivity bounds and recovers from corrupted JSON", () => {
    const high = saveUserPrefs({ sensitivity: 99 });
    expect(high.sensitivity).toBe(MAX_SENSITIVITY);

    const low = saveUserPrefs({ sensitivity: -5 });
    expect(low.sensitivity).toBe(MIN_SENSITIVITY);

    window.localStorage.setItem(PREFS_STORAGE_KEY, "{not-valid-json");
    expect(getUserPrefs()).toEqual(DEFAULT_USER_PREFS);
  });
});

describe("hostStore saved hosts", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("persists, updates, switches, and removes saved hosts cleanly", () => {
    expect(getSavedHosts()).toEqual([]);
    expect(getActiveHost()).toBeNull();

    upsertHost(SAMPLE_HOST_A);
    expect(getSavedHosts()).toEqual([SAMPLE_HOST_A]);
    expect(getActiveHost()).toEqual(SAMPLE_HOST_A);

    upsertHost(SAMPLE_HOST_B);
    expect(getSavedHosts()).toHaveLength(2);
    expect(getActiveHost()?.id).toBe("host-b");

    // Updating an existing host replaces it in place without duplicates
    const renamedA: SavedHost = { ...SAMPLE_HOST_A, name: "HTPC" };
    upsertHost(renamedA);
    expect(getSavedHosts()).toHaveLength(2);
    expect(getActiveHost()?.name).toBe("HTPC");

    setActiveHost("host-b");
    expect(getActiveHost()?.id).toBe("host-b");

    // Removing the active host falls back to the remaining host
    removeHost("host-b");
    expect(getSavedHosts()).toEqual([renamedA]);
    expect(getActiveHost()?.id).toBe("host-a");

    // Removing the last host clears active host storage
    removeHost("host-a");
    expect(getSavedHosts()).toEqual([]);
    expect(getActiveHost()).toBeNull();
    expect(window.localStorage.getItem(ACTIVE_HOST_STORAGE_KEY)).toBeNull();
  });

  it("recovers cleanly from corrupted urc_hosts_v1 JSON", () => {
    window.localStorage.setItem(HOSTS_STORAGE_KEY, "{broken-json");
    expect(getSavedHosts()).toEqual([]);
    expect(getActiveHost()).toBeNull();
  });
});

describe("protocol types", () => {
  it("creates integer ping and auth messages and parses valid host messages", () => {
    const ping = createPingMsg(1734500000123.7);
    expect(ping).toEqual({ t: "ping", ts: 1734500000124 });

    expect(createAuthMsg("tok_secret")).toEqual({
      t: "auth",
      token: "tok_secret",
      v: PROTOCOL_VERSION,
    });

    expect(
      parseHostMsg(JSON.stringify({ t: "auth_ok", host_name: "DeskPC", os: "windows" })),
    ).toEqual({
      t: "auth_ok",
      host_name: "DeskPC",
      os: "windows",
    });

    expect(parseHostMsg(JSON.stringify({ t: "pong", ts: 1734500000124 }))).toEqual({
      t: "pong",
      ts: 1734500000124,
    });

    expect(
      parseHostMsg(
        JSON.stringify({ t: "state", host: "LivingRoomPC", vol: 65, mute: false }),
      ),
    ).toEqual({
      t: "state",
      host: "LivingRoomPC",
      vol: 65,
      mute: false,
    });

    expect(
      parseHostMsg(
        JSON.stringify({ t: "error", code: "invalid_message", msg: "Expected ping" }),
      ),
    ).toEqual({
      t: "error",
      code: "invalid_message",
      msg: "Expected ping",
    });

    expect(parseHostMsg(JSON.stringify({ t: "power_ack", cmd: "lock" }))).toEqual({
      t: "power_ack",
      cmd: "lock",
    });
    expect(parseHostMsg(JSON.stringify({ t: "power_ack", cmd: "sleep" }))).toEqual({
      t: "power_ack",
      cmd: "sleep",
    });
    expect(parseHostMsg(JSON.stringify({ t: "power_ack", cmd: "shutdown" }))).toEqual({
      t: "power_ack",
      cmd: "shutdown",
    });

    expect(parseHostMsg("not-json")).toBeNull();
    expect(parseHostMsg(JSON.stringify({ t: "auth_ok", host_name: "DeskPC", os: "dos" }))).toBeNull();
    expect(parseHostMsg(JSON.stringify({ t: "pong", ts: "bad" }))).toBeNull();
    expect(
      parseHostMsg(JSON.stringify({ t: "state", host: "PC", vol: 120, mute: false })),
    ).toBeNull();
    expect(
      parseHostMsg(JSON.stringify({ t: "state", host: "PC", vol: -1, mute: false })),
    ).toBeNull();
    expect(
      parseHostMsg(JSON.stringify({ t: "state", host: "PC", vol: 50, mute: "no" })),
    ).toBeNull();
    expect(parseHostMsg(JSON.stringify({ t: "power_ack", cmd: "reboot" }))).toBeNull();
    expect(parseHostMsg(JSON.stringify({ t: "power_ack", cmd: 123 }))).toBeNull();
    expect(parseHostMsg(JSON.stringify({ t: "power_ack" }))).toBeNull();
    expect(parseHostMsg(JSON.stringify({ t: "unknown" }))).toBeNull();
  });

  it("validates HealthResponse and PairClaimResponse payloads", () => {
    expect(
      isHealthResponse({
        ok: true,
        host_id: "9d8a2b1c-0000-4000-8000-000000000001",
        host_name: "DeskPC",
        version: PROTOCOL_VERSION,
      }),
    ).toBe(true);
    expect(isHealthResponse({ ok: true, host_id: "abc" })).toBe(false);
    expect(isHealthResponse(null)).toBe(false);

    expect(
      isPairClaimResponse({
        device_id: "dev-1",
        device_token: "tok-1",
        host: {
          host_id: "host-1",
          host_name: "DeskPC",
          mdns: "deskpc.local",
          ip: "192.168.1.42",
          port: 8765,
        },
      }),
    ).toBe(true);
    expect(isPairClaimResponse({ device_id: "dev-1" })).toBe(false);
  });

  it("validates HostInfoResponse payloads strictly", () => {
    expect(
      isHostInfoResponse({
        host_id: "host-1",
        host_name: "DeskPC",
        os: "windows",
        mdns: "deskpc.local",
        port: 8765,
        capabilities: ["input", "audio", "power"],
      }),
    ).toBe(true);

    expect(
      isHostInfoResponse({
        host_id: "host-2",
        host_name: "LinuxBox",
        os: "linux",
        mdns: "",
        port: 8765,
        capabilities: [],
      }),
    ).toBe(true);

    expect(isHostInfoResponse(null)).toBe(false);
    expect(
      isHostInfoResponse({
        host_id: "",
        host_name: "DeskPC",
        os: "windows",
        mdns: "deskpc.local",
        port: 8765,
        capabilities: ["input"],
      }),
    ).toBe(false);
    expect(
      isHostInfoResponse({
        host_id: "host-1",
        host_name: "DeskPC",
        os: "dos",
        mdns: "deskpc.local",
        port: 8765,
        capabilities: ["input"],
      }),
    ).toBe(false);
    expect(
      isHostInfoResponse({
        host_id: "host-1",
        host_name: "DeskPC",
        os: "windows",
        mdns: "deskpc.local",
        port: 70000,
        capabilities: ["input"],
      }),
    ).toBe(false);
    expect(
      isHostInfoResponse({
        host_id: "host-1",
        host_name: "DeskPC",
        os: "windows",
        mdns: "deskpc.local",
        port: 8765,
        capabilities: ["input", "shell"],
      }),
    ).toBe(false);
  });
});

describe("pairingApi", () => {
  it("handles 200 success and maps response into SavedHost", async () => {
    const payload = {
      device_id: "dev-1",
      device_token: "tok-secret-value",
      host: {
        host_id: "host-1",
        host_name: "Living Room PC",
        mdns: "living-room-pc.local",
        ip: "192.168.1.42",
        port: 8765,
      },
    };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const outcome = await claimPairing(
      { credential: "123456", mode: "pin", device_name: "iPhone" },
      { fetchImpl: fetchMock },
    );

    expect(outcome).toEqual({ ok: true, data: payload });
    if (outcome.ok) {
      expect(savedHostFromPairResponse(outcome.data, 1_700_000_000_000)).toEqual({
        id: "host-1",
        name: "Living Room PC",
        mdnsHost: "living-room-pc.local",
        lastIp: "192.168.1.42",
        port: 8765,
        token: "tok-secret-value",
        lastConnectedAt: 1_700_000_000_000,
      });
    }
  });

  it("handles 401 invalid/expired, 429 rate-limited with Retry-After, and network failures", async () => {
    const fetch401 = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ detail: "Pairing code expired" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const expired = await claimPairing(
      { credential: "123456", mode: "pin", device_name: "iPhone" },
      { fetchImpl: fetch401 },
    );
    expect(expired).toEqual({
      ok: false,
      reason: "invalid_or_expired",
      detail: "Pairing code expired",
    });

    const fetch429 = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ detail: "Too many attempts", retry_after: 42 }), {
        status: 429,
        headers: { "Content-Type": "application/json", "Retry-After": "42" },
      }),
    );
    const limited = await claimPairing(
      { credential: "123456", mode: "pin", device_name: "iPhone" },
      { fetchImpl: fetch429 },
    );
    expect(limited).toEqual({
      ok: false,
      reason: "rate_limited",
      retryAfterSec: 42,
      detail: "Too many attempts",
    });

    const fetchFail = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("Failed to fetch"));
    const netErr = await claimPairing(
      { credential: "123456", mode: "pin", device_name: "iPhone" },
      { fetchImpl: fetchFail },
    );
    expect(netErr.ok).toBe(false);
    if (!netErr.ok) {
      expect(netErr.reason).toBe("network_error");
    }
  });

  it("normalizes cross-host baseUrl when claiming pairing against another LAN PC", async () => {
    const payload = {
      device_id: "dev-2",
      device_token: "tok-host-b",
      host: {
        host_id: "host-b",
        host_name: "Desk PC",
        mdns: "desk-pc.local",
        ip: "192.168.1.99",
        port: 8765,
      },
    };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const outcome = await claimPairing(
      { credential: "654321", mode: "pin", device_name: "iPhone" },
      { baseUrl: "desk-pc.local", fetchImpl: fetchMock },
    );

    expect(outcome).toEqual({ ok: true, data: payload });
    expect(fetchMock).toHaveBeenCalledWith(
      `http://desk-pc.local:${DEFAULT_HOST_PORT}/api/v1/pair/claim`,
      expect.objectContaining({ method: "POST" }),
    );

    const invalid = await claimPairing(
      { credential: "654321", mode: "pin", device_name: "iPhone" },
      { baseUrl: "javascript:alert(1)", fetchImpl: fetchMock },
    );
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.reason).toBe("network_error");
    }
  });
});

describe("Multi-PC URL normalization & probes", () => {
  it("builds host base URLs and normalizes user-entered LAN addresses", () => {
    expect(buildHostBaseUrl("living-room-pc.local", 8765, "http:")).toBe(
      "http://living-room-pc.local:8765",
    );
    expect(buildHostBaseUrl("192.168.1.42/", 9000, "https:")).toBe(
      "https://192.168.1.42:9000",
    );
    expect(buildHostBaseUrl("::1", 8765, "http:")).toBe("http://[::1]:8765");

    expect(normalizeHostAddress("my-pc.local:8765")).toBe("http://my-pc.local:8765");
    expect(normalizeHostAddress("my-pc.local")).toBe("http://my-pc.local:8765");
    expect(normalizeHostAddress("192.168.1.42")).toBe("http://192.168.1.42:8765");
    expect(normalizeHostAddress("192.168.1.42:9001")).toBe("http://192.168.1.42:9001");
    expect(normalizeHostAddress("http://192.168.1.42:8765/pair?x=1")).toBe(
      "http://192.168.1.42:8765",
    );
    expect(normalizeHostAddress("https://deskpc.local:8443/")).toBe(
      "https://deskpc.local:8443",
    );

    expect(normalizeHostAddress("")).toBeNull();
    expect(normalizeHostAddress("   ")).toBeNull();
    expect(normalizeHostAddress("ftp://192.168.1.42:8765")).toBeNull();
    expect(normalizeHostAddress("javascript:alert(1)")).toBeNull();
    expect(normalizeHostAddress("user:pass@192.168.1.42:8765")).toBeNull();
    expect(normalizeHostAddress("192.168.1.42:99999")).toBeNull();

    expect(buildHostCandidateBaseUrls(SAMPLE_HOST_A)).toEqual([
      "http://living-room-pc.local:8765",
      "http://192.168.1.42:8765",
    ]);
    expect(
      buildHostCandidateBaseUrls({
        mdnsHost: "192.168.1.42",
        lastIp: "192.168.1.42",
        port: 8765,
      }),
    ).toEqual(["http://192.168.1.42:8765"]);
  });

  it("probes mdnsHost first and falls back to lastIp when mdnsHost times out via AbortController", async () => {
    vi.useFakeTimers();
    const healthPayload = {
      ok: true,
      host_id: "host-a",
      host_name: "Living Room PC",
      version: PROTOCOL_VERSION,
    };

    const calledUrls: string[] = [];
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes("living-room-pc.local")) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted.", "AbortError"));
          });
        });
      }
      return Promise.resolve(
        new Response(JSON.stringify(healthPayload), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    });

    const probePromise = fetchHostHealth(SAMPLE_HOST_A, 1500, { fetchImpl: fetchMock });

    // Before 1500ms timeout, only .local has been tried
    await vi.advanceTimersByTimeAsync(1499);
    expect(calledUrls).toEqual(["http://living-room-pc.local:8765/api/v1/health"]);

    // At 1500ms, AbortController aborts .local and falls back to lastIp
    await vi.advanceTimersByTimeAsync(1);
    const result = await probePromise;

    expect(calledUrls).toEqual([
      "http://living-room-pc.local:8765/api/v1/health",
      "http://192.168.1.42:8765/api/v1/health",
    ]);
    expect(result).toEqual({
      ok: true,
      baseUrl: "http://192.168.1.42:8765",
      data: healthPayload,
    });
    vi.useRealTimers();
  });

  it("returns timeout or unreachable when all health candidates fail", async () => {
    vi.useFakeTimers();
    const fetchTimeout = vi.fn<typeof fetch>((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    });

    const timeoutPromise = fetchHostHealth(SAMPLE_HOST_A, 1500, { fetchImpl: fetchTimeout });
    await vi.advanceTimersByTimeAsync(3000);
    expect(await timeoutPromise).toEqual({ ok: false, reason: "timeout" });

    const fetchDown = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("Network error"));
    expect(await fetchHostHealth(SAMPLE_HOST_A, 1500, { fetchImpl: fetchDown })).toEqual({
      ok: false,
      reason: "unreachable",
    });

    vi.useRealTimers();
  });

  it("fetches /api/v1/info with Bearer token and maps 200, 401, 403 revoked, and network errors", async () => {
    const infoPayload = {
      host_id: "host-a",
      host_name: "Living Room PC",
      os: "windows" as const,
      mdns: "living-room-pc.local",
      port: 8765,
      capabilities: ["input", "audio", "power"] as const,
    };

    const fetch200 = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(infoPayload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const okRes = await fetchHostInfo("http://192.168.1.42:8765", "tok-secret", {
      fetchImpl: fetch200,
    });
    expect(okRes).toEqual({ ok: true, data: infoPayload });
    expect(fetch200).toHaveBeenCalledWith(
      "http://192.168.1.42:8765/api/v1/info",
      expect.objectContaining({
        method: "GET",
        headers: { Authorization: "Bearer tok-secret" },
      }),
    );

    const fetch401 = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ detail: "Invalid device token" }), { status: 401 }),
    );
    expect(
      await fetchHostInfo("http://192.168.1.42:8765", "bad-tok", { fetchImpl: fetch401 }),
    ).toEqual({
      ok: false,
      reason: "unauthorized",
      detail: "Invalid device token",
    });

    const fetch403 = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ detail: "Device token revoked" }), { status: 403 }),
    );
    expect(
      await fetchHostInfo("http://192.168.1.42:8765", "revoked-tok", { fetchImpl: fetch403 }),
    ).toEqual({
      ok: false,
      reason: "revoked",
      detail: "Device token revoked",
    });

    const fetchInvalid = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ host_id: "host-a" }), { status: 200 }),
    );
    const badRes = await fetchHostInfo("http://192.168.1.42:8765", "tok-secret", {
      fetchImpl: fetchInvalid,
    });
    expect(badRes.ok).toBe(false);
    if (!badRes.ok) {
      expect(badRes.reason).toBe("network_error");
    }
  });
});
