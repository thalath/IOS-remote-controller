/// <reference types="vite/client" />
import { describe, expect, it, vi } from "vitest";
import indexHtml from "../index.html?raw";
import manifestRaw from "../public/manifest.json?raw";
import swSource from "../public/sw.js?raw";

interface FakeCache {
  entries: Map<string, Response>;
  addAll: ReturnType<typeof vi.fn>;
  match: ReturnType<typeof vi.fn>;
  put: ReturnType<typeof vi.fn>;
}

function createSwHarness() {
  const cachesMap = new Map<string, FakeCache>();
  const listeners = new Map<string, Array<(event: unknown) => void>>();

  const getOrCreateCache = (name: string): FakeCache => {
    let cache = cachesMap.get(name);
    if (!cache) {
      const entries = new Map<string, Response>();
      cache = {
        entries,
        addAll: vi.fn(async (urls: string[]) => {
          for (const url of urls) {
            entries.set(url, new Response(`cached:${url}`, { status: 200 }));
          }
        }),
        match: vi.fn(async (req: Request | string) => {
          const key = typeof req === "string" ? req : new URL(req.url).pathname;
          return entries.get(key) ?? entries.get(typeof req === "string" ? req : req.url);
        }),
        put: vi.fn(async (req: Request | string, res: Response) => {
          const key = typeof req === "string" ? req : new URL(req.url).pathname;
          entries.set(key, res);
        }),
      };
      cachesMap.set(name, cache);
    }
    return cache;
  };

  const fakeCaches = {
    open: vi.fn(async (name: string) => getOrCreateCache(name)),
    keys: vi.fn(async () => [...cachesMap.keys()]),
    delete: vi.fn(async (name: string) => cachesMap.delete(name)),
    match: vi.fn(async (req: Request | string) => {
      const key = typeof req === "string" ? req : new URL(req.url).pathname;
      for (const cache of cachesMap.values()) {
        const hit = cache.entries.get(key);
        if (hit) {
          return hit;
        }
      }
      return undefined;
    }),
  };

  const fakeFetch = vi.fn(async (req: Request | string) => {
    const url = typeof req === "string" ? req : req.url;
    const response = new Response(`network:${url}`, { status: 200 });
    Object.defineProperty(response, "type", { value: "basic" });
    return response;
  });

  const fakeSelf = {
    location: new URL("http://living-room-pc.local:8765/sw.js"),
    skipWaiting: vi.fn(() => Promise.resolve()),
    clients: {
      claim: vi.fn(() => Promise.resolve()),
    },
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(handler);
      listeners.set(type, list);
    },
  };

  const runner = new Function("self", "caches", "fetch", swSource) as (
    selfObj: typeof fakeSelf,
    cachesObj: typeof fakeCaches,
    fetchFn: typeof fakeFetch,
  ) => void;
  runner(fakeSelf, fakeCaches, fakeFetch);

  const dispatchExtendable = async (type: "install" | "activate") => {
    const pending: Promise<unknown>[] = [];
    for (const handler of listeners.get(type) ?? []) {
      handler({
        waitUntil: (p: Promise<unknown>) => {
          pending.push(p);
        },
      });
    }
    await Promise.all(pending);
  };

  const dispatchFetch = (request: {
    url: string;
    method?: string;
    mode?: string;
    headers?: Record<string, string>;
  }): { handled: boolean; responsePromise: Promise<Response> | null } => {
    const headers = new Headers(request.headers ?? {});
    const reqObj = {
      url: request.url,
      method: request.method ?? "GET",
      mode: request.mode ?? "cors",
      headers,
    };
    let responsePromise: Promise<Response> | null = null;
    for (const handler of listeners.get("fetch") ?? []) {
      handler({
        request: reqObj,
        respondWith: (p: Promise<Response>) => {
          responsePromise = p;
        },
      });
    }
    return { handled: responsePromise !== null, responsePromise };
  };

  return {
    cachesMap,
    fakeCaches,
    fakeFetch,
    fakeSelf,
    dispatchExtendable,
    dispatchFetch,
  };
}

describe("PWA manifest and index.html tags", () => {
  it("provides a valid standalone manifest with #0f172a colors and 192/512 icons", () => {
    const manifest = JSON.parse(manifestRaw) as {
      name: string;
      short_name: string;
      display: string;
      theme_color: string;
      background_color: string;
      start_url: string;
      icons: Array<{ src: string; sizes: string; type: string }>;
    };

    expect(manifest.display).toBe("standalone");
    expect(manifest.theme_color).toBe("#0f172a");
    expect(manifest.background_color).toBe("#0f172a");
    expect(manifest.start_url).toBe("/");
    expect(manifest.icons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          src: "/icons/icon-192.png",
          sizes: "192x192",
          type: "image/png",
        }),
        expect.objectContaining({
          src: "/icons/icon-512.png",
          sizes: "512x512",
          type: "image/png",
        }),
      ]),
    );
  });

  it("wires manifest, apple-mobile-web-app tags, and apple-touch-icon in index.html", () => {
    expect(indexHtml).toContain('rel="manifest"');
    expect(indexHtml).toContain('href="/manifest.json"');
    expect(indexHtml).toContain('name="apple-mobile-web-app-capable"');
    expect(indexHtml).toContain('name="apple-mobile-web-app-status-bar-style"');
    expect(indexHtml).toContain('rel="apple-touch-icon"');
    expect(indexHtml).toContain('href="/icons/icon-192.png"');
  });
});

describe("Service Worker app-shell caching rules", () => {
  it("precaches shell on install, prunes old caches on activate, and serves shell cache-first offline", async () => {
    const harness = createSwHarness();
    // Seed an older cache version to verify activate cleans it up
    await harness.fakeCaches.open("urc-app-shell-v0");
    await harness.dispatchExtendable("install");
    await harness.dispatchExtendable("activate");

    expect(harness.fakeSelf.skipWaiting).toHaveBeenCalledTimes(1);
    expect(harness.fakeSelf.clients.claim).toHaveBeenCalledTimes(1);
    expect(harness.fakeCaches.delete).toHaveBeenCalledWith("urc-app-shell-v0");

    // Offline navigation to "/" or "/?pair=secret" serves cached /index.html without hitting network
    harness.fakeFetch.mockRejectedValue(new TypeError("Original host offline"));
    const nav = harness.dispatchFetch({
      url: "http://living-room-pc.local:8765/",
      mode: "navigate",
    });
    expect(nav.handled).toBe(true);
    const navRes = await nav.responsePromise!;
    expect(await navRes.text()).toBe("cached:/index.html");
  });

  it("bypasses /api/*, /ws/*, POST, cross-origin, and Authorization requests without caching", async () => {
    const harness = createSwHarness();
    await harness.dispatchExtendable("install");

    const apiHealth = harness.dispatchFetch({
      url: "http://living-room-pc.local:8765/api/v1/health",
    });
    expect(apiHealth.handled).toBe(false);

    const apiInfo = harness.dispatchFetch({
      url: "http://living-room-pc.local:8765/api/v1/info",
      headers: { Authorization: "Bearer secret-token" },
    });
    expect(apiInfo.handled).toBe(false);

    const wsReq = harness.dispatchFetch({
      url: "http://living-room-pc.local:8765/ws/v1",
    });
    expect(wsReq.handled).toBe(false);

    const postReq = harness.dispatchFetch({
      url: "http://living-room-pc.local:8765/api/v1/pair/claim",
      method: "POST",
    });
    expect(postReq.handled).toBe(false);

    const crossOrigin = harness.dispatchFetch({
      url: "http://desk-pc.local:8765/api/v1/health",
    });
    expect(crossOrigin.handled).toBe(false);

    const authedAsset = harness.dispatchFetch({
      url: "http://living-room-pc.local:8765/assets/app.js",
      headers: { Authorization: "Bearer secret-token" },
    });
    expect(authedAsset.handled).toBe(false);
  });

  it("caches static /assets/* bundles on first load and serves them cache-first thereafter", async () => {
    const harness = createSwHarness();
    await harness.dispatchExtendable("install");

    const first = harness.dispatchFetch({
      url: "http://living-room-pc.local:8765/assets/index-abc123.js",
    });
    expect(first.handled).toBe(true);
    expect(await (await first.responsePromise!).text()).toBe(
      "network:http://living-room-pc.local:8765/assets/index-abc123.js",
    );
    expect(harness.fakeFetch).toHaveBeenCalledTimes(1);

    // Second request (even when host is offline) comes directly from cache
    harness.fakeFetch.mockRejectedValue(new TypeError("Host offline"));
    const second = harness.dispatchFetch({
      url: "http://living-room-pc.local:8765/assets/index-abc123.js",
    });
    expect(second.handled).toBe(true);
    expect(await (await second.responsePromise!).text()).toBe(
      "network:http://living-room-pc.local:8765/assets/index-abc123.js",
    );
    expect(harness.fakeFetch).toHaveBeenCalledTimes(1);
  });
});
