import { render, type ComponentChildren } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getSavedHosts,
  upsertHost,
  type SavedHost,
} from "../services/hostStore";
import { PairScreen } from "./PairScreen";
import { HostSwitcherSheet } from "./components/HostSwitcherSheet";
import { TopBar } from "./components/TopBar";

const HOST_LIVING_ROOM: SavedHost = {
  id: "host-living",
  name: "Living Room PC",
  mdnsHost: "living-room-pc.local",
  lastIp: "192.168.1.42",
  port: 8765,
  token: "token-living",
  lastConnectedAt: 1_700_000_000_000,
};

const HOST_DESK: SavedHost = {
  id: "host-desk",
  name: "Desk PC",
  mdnsHost: "desk-pc.local",
  lastIp: "192.168.1.99",
  port: 8765,
  token: "token-desk",
  lastConnectedAt: 1_700_000_100_000,
};

let mountContainer: HTMLDivElement | null = null;

function mount(vnode: ComponentChildren): HTMLDivElement {
  mountContainer = document.createElement("div");
  document.body.appendChild(mountContainer);
  act(() => {
    render(vnode, mountContainer!);
  });
  return mountContainer;
}

async function flushUi(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 12; i += 1) {
      await Promise.resolve();
    }
  });
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  if (mountContainer) {
    act(() => {
      render(null, mountContainer!);
    });
    mountContainer.remove();
    mountContainer = null;
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("TopBar", () => {
  it("renders active PC selector, live status pill states, and settings trigger", () => {
    const onOpenHostSwitcher = vi.fn();
    const onOpenSettings = vi.fn();

    const container = mount(
      <TopBar
        hostName="Living Room PC"
        connectionState="connected"
        onOpenHostSwitcher={onOpenHostSwitcher}
        onOpenSettings={onOpenSettings}
      />,
    );

    const switcherBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="host-switcher-btn"]',
    )!;
    const statusPill = container.querySelector<HTMLElement>(
      '[data-testid="status-pill"]',
    )!;
    const settingsBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="settings-btn"]',
    )!;

    expect(switcherBtn.textContent).toContain("Living Room PC");
    expect(switcherBtn.textContent).toContain("▾");
    expect(statusPill.textContent).toContain("Connected");
    expect(statusPill.className).toContain("status-pill--connected");

    act(() => {
      switcherBtn.click();
      settingsBtn.click();
    });
    expect(onOpenHostSwitcher).toHaveBeenCalledTimes(1);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    // Reconnecting state
    act(() => {
      render(
        <TopBar
          hostName="Living Room PC"
          connectionState="reconnecting"
          onOpenHostSwitcher={onOpenHostSwitcher}
          onOpenSettings={onOpenSettings}
        />,
        container,
      );
    });
    expect(statusPill.textContent).toContain("Reconnecting");
    expect(statusPill.className).toContain("status-pill--reconnecting");

    // Disconnected -> Offline
    act(() => {
      render(
        <TopBar
          hostName="Living Room PC"
          connectionState="disconnected"
          onOpenHostSwitcher={onOpenHostSwitcher}
          onOpenSettings={onOpenSettings}
        />,
        container,
      );
    });
    expect(statusPill.textContent).toContain("Offline");
    expect(statusPill.className).toContain("status-pill--offline");
  });
});

describe("HostSwitcherSheet", () => {
  it("probes all saved hosts in parallel, renders checking/online/offline dots, and aborts on close", async () => {
    const livingDeferred = createDeferred<Response>();
    const deskMdnsDeferred = createDeferred<Response>();
    const calledUrls: string[] = [];

    const fetchMock = vi.fn<typeof fetch>((input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes("living-room-pc.local")) {
        return livingDeferred.promise;
      }
      if (url.includes("desk-pc.local")) {
        return deskMdnsDeferred.promise;
      }
      // Desk PC lastIp fallback is also unreachable
      return Promise.reject(new TypeError("Host unreachable"));
    });

    const onSelectHost = vi.fn();
    const onRemoveHost = vi.fn();
    const onAddHost = vi.fn();
    const onClose = vi.fn();

    const container = mount(
      <HostSwitcherSheet
        open={true}
        hosts={[HOST_LIVING_ROOM, HOST_DESK]}
        activeHostId={HOST_LIVING_ROOM.id}
        onSelectHost={onSelectHost}
        onRemoveHost={onRemoveHost}
        onAddHost={onAddHost}
        onClose={onClose}
        fetchImpl={fetchMock}
      />,
    );
    await flushUi();

    // Both hosts must be probed in parallel BEFORE either resolves
    expect(calledUrls).toEqual([
      "http://living-room-pc.local:8765/api/v1/health",
      "http://desk-pc.local:8765/api/v1/health",
    ]);

    const livingDot = container.querySelector<HTMLElement>(
      `[data-testid="host-health-${HOST_LIVING_ROOM.id}"]`,
    )!;
    const deskDot = container.querySelector<HTMLElement>(
      `[data-testid="host-health-${HOST_DESK.id}"]`,
    )!;
    expect(livingDot.dataset.status).toBe("checking");
    expect(deskDot.dataset.status).toBe("checking");

    // Living Room PC responds online; Desk PC fails both .local and lastIp -> offline
    livingDeferred.resolve(
      new Response(
        JSON.stringify({
          ok: true,
          host_id: HOST_LIVING_ROOM.id,
          host_name: HOST_LIVING_ROOM.name,
          version: 1,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    deskMdnsDeferred.reject(new TypeError("mDNS lookup failed"));
    await flushUi();

    expect(livingDot.dataset.status).toBe("online");
    expect(deskDot.dataset.status).toBe("offline");

    // Re-open with a hanging probe and verify closing aborts the in-flight AbortSignal
    const pendingSignalRef: { signal?: AbortSignal } = {};
    const hangingFetch = vi.fn<typeof fetch>((_input, init) => {
      pendingSignalRef.signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    });

    act(() => {
      render(
        <HostSwitcherSheet
          open={true}
          hosts={[HOST_LIVING_ROOM]}
          activeHostId={HOST_LIVING_ROOM.id}
          onSelectHost={onSelectHost}
          onRemoveHost={onRemoveHost}
          onAddHost={onAddHost}
          onClose={onClose}
          fetchImpl={hangingFetch}
        />,
        container,
      );
    });
    await flushUi();
    expect(pendingSignalRef.signal?.aborted).toBe(false);

    act(() => {
      render(
        <HostSwitcherSheet
          open={false}
          hosts={[HOST_LIVING_ROOM]}
          activeHostId={HOST_LIVING_ROOM.id}
          onSelectHost={onSelectHost}
          onRemoveHost={onRemoveHost}
          onAddHost={onAddHost}
          onClose={onClose}
          fetchImpl={hangingFetch}
        />,
        container,
      );
    });
    expect(pendingSignalRef.signal?.aborted).toBe(true);
    expect(container.querySelector('[data-testid="host-switcher-sheet"]')).toBeNull();
  });

  it("supports one-tap host switching, host removal, + Add PC, and Escape dismissal", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          host_id: HOST_LIVING_ROOM.id,
          host_name: HOST_LIVING_ROOM.name,
          version: 1,
        }),
        { status: 200 },
      ),
    );

    const onSelectHost = vi.fn();
    const onRemoveHost = vi.fn();
    const onAddHost = vi.fn();
    const onClose = vi.fn();

    const container = mount(
      <HostSwitcherSheet
        open={true}
        hosts={[HOST_LIVING_ROOM, HOST_DESK]}
        activeHostId={HOST_LIVING_ROOM.id}
        onSelectHost={onSelectHost}
        onRemoveHost={onRemoveHost}
        onAddHost={onAddHost}
        onClose={onClose}
        fetchImpl={fetchMock}
      />,
    );
    await flushUi();

    const selectDeskBtn = container.querySelector<HTMLButtonElement>(
      `button[data-testid="host-select-${HOST_DESK.id}"]`,
    )!;
    const removeDeskBtn = container.querySelector<HTMLButtonElement>(
      `button[data-testid="host-remove-${HOST_DESK.id}"]`,
    )!;
    const addPcBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="add-pc-btn"]',
    )!;

    act(() => {
      selectDeskBtn.click();
    });
    expect(onSelectHost).toHaveBeenCalledTimes(1);
    expect(onSelectHost).toHaveBeenCalledWith(HOST_DESK);

    // Clicking Remove must only fire onRemoveHost (not onSelectHost)
    act(() => {
      removeDeskBtn.click();
    });
    expect(onRemoveHost).toHaveBeenCalledTimes(1);
    expect(onRemoveHost).toHaveBeenCalledWith(HOST_DESK.id);
    expect(onSelectHost).toHaveBeenCalledTimes(1);

    act(() => {
      addPcBtn.click();
    });
    expect(onAddHost).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("PairScreen cross-host manual pairing", () => {
  it("submits pairing to a custom Host Address and preserves existing saved profiles", async () => {
    upsertHost(HOST_LIVING_ROOM);

    const deskClaimPayload = {
      device_id: "dev-desk",
      device_token: "token-desk-new",
      host: {
        host_id: HOST_DESK.id,
        host_name: HOST_DESK.name,
        mdns: HOST_DESK.mdnsHost,
        ip: HOST_DESK.lastIp,
        port: HOST_DESK.port,
      },
    };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(deskClaimPayload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const onPaired = vi.fn();
    const onCancel = vi.fn();

    const container = mount(
      <PairScreen
        onPaired={onPaired}
        onCancel={onCancel}
        fetchImpl={fetchMock}
      />,
    );

    const hostInput = container.querySelector<HTMLInputElement>(
      'input[data-testid="host-address-input"]',
    )!;
    const pinInput = container.querySelector<HTMLInputElement>('input[name="pin"]')!;
    const form = container.querySelector<HTMLFormElement>("form")!;
    const cancelBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="pair-cancel-btn"]',
    )!;

    expect(hostInput).not.toBeNull();
    expect(cancelBtn).not.toBeNull();

    // Invalid host address is caught before making a network request
    act(() => {
      hostInput.value = "ftp://bad-host";
      hostInput.dispatchEvent(new Event("input", { bubbles: true }));
      pinInput.value = "654321";
      pinInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flushUi();

    act(() => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flushUi();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Invalid host address",
    );

    // Valid remote LAN host address succeeds and preserves existing Living Room PC
    act(() => {
      hostInput.value = "desk-pc.local:8765";
      hostInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flushUi();

    act(() => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flushUi();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://desk-pc.local:8765/api/v1/pair/claim",
      expect.objectContaining({ method: "POST" }),
    );
    expect(onPaired).toHaveBeenCalledTimes(1);
    expect(getSavedHosts().map((h) => h.id)).toEqual([
      HOST_LIVING_ROOM.id,
      HOST_DESK.id,
    ]);
  });

  it("invokes onCancel when launched from + Add PC without losing saved profiles", () => {
    upsertHost(HOST_LIVING_ROOM);
    const onPaired = vi.fn();
    const onCancel = vi.fn();

    const container = mount(
      <PairScreen onPaired={onPaired} onCancel={onCancel} />,
    );

    const cancelBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="pair-cancel-btn"]',
    )!;
    act(() => {
      cancelBtn.click();
    });

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(getSavedHosts()).toEqual([HOST_LIVING_ROOM]);
  });
});
