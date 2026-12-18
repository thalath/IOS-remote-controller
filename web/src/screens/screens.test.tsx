import { render, type ComponentChildren } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../app";
import {
  DEFAULT_USER_PREFS,
  getActiveHost,
  getUserPrefs,
  saveUserPrefs,
  upsertHost,
  type SavedHost,
} from "../services/hostStore";
import { INPUT_SENTINEL } from "../services/keyboardController";
import {
  WS_CLOSE_REVOKED,
  WS_CLOSE_UNAUTHORIZED,
  WsClient,
  type WebSocketLike,
} from "../services/wsClient";
import { PairScreen } from "./PairScreen";
import { TrackpadScreen } from "./TrackpadScreen";
import { SettingsSheet } from "./components/SettingsSheet";

class FakeSocket implements WebSocketLike {
  readonly url: string;
  readyState = 0;
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;

  constructor(url = "") {
    this.url = url;
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code = 1000, reason = ""): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }

  simulateOpen(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  simulateMessage(payload: object): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  simulateClose(code: number, reason = ""): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

const SAMPLE_PAIR_RESPONSE = {
  device_id: "dev-1",
  device_token: "secret-device-token-123",
  host: {
    host_id: "host-1",
    host_name: "Living Room PC",
    mdns: "living-room-pc.local",
    ip: "192.168.1.50",
    port: 8765,
  },
};

const SAMPLE_HOST: SavedHost = {
  id: "host-1",
  name: "Living Room PC",
  mdnsHost: "living-room-pc.local",
  lastIp: "192.168.1.50",
  port: 8765,
  token: "secret-device-token-123",
  lastConnectedAt: 1700000000000,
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

function dispatchTouchEvent(
  target: EventTarget,
  type: "touchstart" | "touchmove" | "touchend" | "touchcancel",
  touches: Array<{ identifier: number; clientX: number; clientY: number }>,
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "changedTouches", {
    value: touches,
    configurable: true,
  });
  target.dispatchEvent(event);
  return event;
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

describe("PairScreen", () => {
  it("auto-claims ?pair=<code> from URL, strips it via history.replaceState, and persists host", async () => {
    window.history.replaceState(null, "", "/?pair=qr-code-xyz&keep=1");
    const onPaired = vi.fn();
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify(SAMPLE_PAIR_RESPONSE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    mount(<PairScreen onPaired={onPaired} fetchImpl={fetchMock as typeof fetch} />);
    await flushUi();

    expect(window.location.search).toBe("?keep=1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onPaired).toHaveBeenCalledTimes(1);
    expect(getActiveHost()?.id).toBe("host-1");
    expect(getActiveHost()?.token).toBe("secret-device-token-123");
  });

  it("submits manual 6-digit PIN and device name and displays live 429 lockout countdown", async () => {
    vi.useFakeTimers();
    const onPaired = vi.fn();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ detail: "Too many failed pairing attempts", retry_after: 3 }),
          {
            status: 429,
            headers: {
              "Content-Type": "application/json",
              "Retry-After": "3",
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(SAMPLE_PAIR_RESPONSE), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const container = mount(
      <PairScreen onPaired={onPaired} fetchImpl={fetchMock as typeof fetch} />,
    );

    const pinInput = container.querySelector<HTMLInputElement>('input[name="pin"]');
    const nameInput = container.querySelector<HTMLInputElement>('input[name="deviceName"]');
    const form = container.querySelector<HTMLFormElement>("form");
    const submitBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]');

    expect(pinInput).not.toBeNull();
    expect(nameInput).not.toBeNull();
    expect(form).not.toBeNull();
    expect(submitBtn).not.toBeNull();

    // Enter PIN + Device Name
    pinInput!.value = "123456";
    pinInput!.dispatchEvent(new Event("input", { bubbles: true }));
    nameInput!.value = "Khala iPhone";
    nameInput!.dispatchEvent(new Event("input", { bubbles: true }));
    await flushUi();

    form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flushUi();

    expect(submitBtn!.disabled).toBe(true);
    expect(container.textContent).toContain("3s");

    // Tick down 2 seconds -> 1s left
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(container.textContent).toContain("1s");
    expect(submitBtn!.disabled).toBe(true);

    // Tick remaining 1 second -> unlocked
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(submitBtn!.disabled).toBe(false);

    // Retry succeeds
    form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flushUi();

    expect(onPaired).toHaveBeenCalledTimes(1);
    const secondCallInit = fetchMock.mock.calls[1]?.[1] as RequestInit;
    expect(JSON.parse(String(secondCallInit.body))).toEqual({
      credential: "123456",
      mode: "pin",
      device_name: "Khala iPhone",
    });
  });
});

describe("TrackpadScreen", () => {
  it("prevents default on touch events and routes gestures + tactile L/R click bar to WsClient", () => {
    vi.useFakeTimers();
    const queueMove = vi.fn();
    const sendButton = vi.fn();
    const sendScroll = vi.fn();

    const container = mount(
      <TrackpadScreen
        connected={true}
        naturalScroll={true}
        onMove={queueMove}
        onButton={sendButton}
        onScroll={sendScroll}
      />,
    );

    const surface = container.querySelector<HTMLElement>('[data-testid="trackpad-surface"]');
    expect(surface).not.toBeNull();

    // 1-finger tap -> left click + preventDefault verified
    const startEvt = dispatchTouchEvent(surface!, "touchstart", [
      { identifier: 1, clientX: 100, clientY: 100 },
    ]);
    vi.advanceTimersByTime(60);
    const endEvt = dispatchTouchEvent(surface!, "touchend", [
      { identifier: 1, clientX: 101, clientY: 100 },
    ]);

    expect(startEvt.defaultPrevented).toBe(true);
    expect(endEvt.defaultPrevented).toBe(true);
    expect(sendButton).toHaveBeenCalledWith("left", "click");

    // Tactile bottom Right click bar -> pointerdown / pointerup
    const rightBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="right-click-btn"]',
    );
    expect(rightBtn).not.toBeNull();

    rightBtn!.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
    rightBtn!.dispatchEvent(new Event("pointerup", { bubbles: true, cancelable: true }));
    expect(sendButton).toHaveBeenCalledWith("right", "down");
    expect(sendButton).toHaveBeenCalledWith("right", "up");
  });
});

describe("SettingsSheet", () => {
  it("renders median RTT badge, updates sensitivity/toggles, and invokes Unpair", async () => {
    const onChangePrefs = vi.fn();
    const onClose = vi.fn();
    const onUnpair = vi.fn();

    const container = mount(
      <SettingsSheet
        open={true}
        hostName="Living Room PC"
        connectionState="connected"
        rttMs={14.5}
        prefs={{ ...DEFAULT_USER_PREFS }}
        onChangePrefs={onChangePrefs}
        onClose={onClose}
        onUnpair={onUnpair}
      />,
    );

    expect(container.textContent).toContain("14.5 ms");

    const slider = container.querySelector<HTMLInputElement>(
      'input[data-testid="sensitivity-slider"]',
    );
    expect(slider).not.toBeNull();
    slider!.value = "2.2";
    slider!.dispatchEvent(new Event("input", { bubbles: true }));
    expect(onChangePrefs).toHaveBeenCalledWith({ sensitivity: 2.2 });

    const naturalToggle = container.querySelector<HTMLInputElement>(
      'input[data-testid="natural-scroll-toggle"]',
    );
    expect(naturalToggle).not.toBeNull();
    naturalToggle!.checked = false;
    naturalToggle!.dispatchEvent(new Event("change", { bubbles: true }));
    expect(onChangePrefs).toHaveBeenCalledWith({ naturalScroll: false });

    const unpairBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="unpair-btn"]',
    );
    expect(unpairBtn).not.toBeNull();
    unpairBtn!.click();
    expect(onUnpair).toHaveBeenCalledTimes(1);
  });
});

describe("App routing & auth lifecycle", () => {
  it("renders PairScreen when unpaired", () => {
    const container = mount(<App />);
    expect(container.querySelector('[data-testid="pair-screen"]')).not.toBeNull();
  });

  it("renders TrackpadScreen when paired, persists Settings changes, and routes to PairScreen on 4001/4003", async () => {
    upsertHost(SAMPLE_HOST);

    const sockets: FakeSocket[] = [];
    const client = new WsClient({
      autoReconnect: false,
      deps: {
        createSocket: () => {
          const sock = new FakeSocket();
          sockets.push(sock);
          return sock;
        },
        now: () => 100,
        dateNow: () => 1000,
      },
    });

    const container = mount(<App wsClient={client} />);
    await flushUi();

    expect(container.querySelector('[data-testid="trackpad-surface"]')).not.toBeNull();
    expect(sockets).toHaveLength(1);

    sockets[0].simulateOpen();
    sockets[0].simulateMessage({
      t: "auth_ok",
      host_name: "Living Room PC",
      os: "windows",
    });
    await flushUi();

    expect(container.textContent).toContain("Connected");

    // Open Settings and toggle natural scroll -> persisted to localStorage
    const settingsBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="settings-btn"]',
    );
    expect(settingsBtn).not.toBeNull();
    settingsBtn!.click();
    await flushUi();

    const naturalToggle = container.querySelector<HTMLInputElement>(
      'input[data-testid="natural-scroll-toggle"]',
    );
    expect(naturalToggle).not.toBeNull();
    naturalToggle!.checked = false;
    naturalToggle!.dispatchEvent(new Event("change", { bubbles: true }));
    await flushUi();

    expect(getUserPrefs().naturalScroll).toBe(false);

    // Revoked close (4003) removes host and routes back to PairScreen with notice
    sockets[0].simulateClose(WS_CLOSE_REVOKED, "revoked");
    await flushUi();

    expect(getActiveHost()).toBeNull();
    expect(container.querySelector('[data-testid="pair-screen"]')).not.toBeNull();
    expect(container.textContent).toContain("revoked");

    // Re-save host and verify 4001 unauthorized also routes back to PairScreen
    upsertHost(SAMPLE_HOST);
    const client2 = new WsClient({
      autoReconnect: false,
      deps: {
        createSocket: () => {
          const sock = new FakeSocket();
          sockets.push(sock);
          return sock;
        },
      },
    });
    act(() => {
      render(<App wsClient={client2} />, container);
    });
    await flushUi();

    sockets[1].simulateOpen();
    sockets[1].simulateClose(WS_CLOSE_UNAUTHORIZED, "unauthorized");
    await flushUi();

    expect(getActiveHost()).toBeNull();
    expect(container.querySelector('[data-testid="pair-screen"]')).not.toBeNull();
  });

  it("switches tabs via Bottom Tab Bar, persists activeTab across reloads, and renders Nav & Power screen", async () => {
    upsertHost(SAMPLE_HOST);

    const createClient = () => {
      const sockets: FakeSocket[] = [];
      const client = new WsClient({
        autoReconnect: false,
        deps: {
          createSocket: () => {
            const sock = new FakeSocket();
            sockets.push(sock);
            return sock;
          },
          now: () => 100,
          dateNow: () => 1000,
        },
      });
      return { client, sockets };
    };

    const first = createClient();
    const container = mount(<App wsClient={first.client} />);
    await flushUi();

    expect(container.querySelector('[data-testid="bottom-tab-bar"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="trackpad-surface"]')).not.toBeNull();

    // Switch to Media tab -> persists activeTab: "media"
    const mediaTab = container.querySelector<HTMLButtonElement>(
      'button[data-testid="tab-media"]',
    );
    expect(mediaTab).not.toBeNull();
    act(() => {
      mediaTab!.click();
    });
    await flushUi();

    expect(container.querySelector('[data-testid="media-screen"]')).not.toBeNull();
    expect(mediaTab!.getAttribute("aria-selected")).toBe("true");
    expect(getUserPrefs().activeTab).toBe("media");

    // Switch to Nav & Power -> persists activeTab: "nav"
    const navTab = container.querySelector<HTMLButtonElement>(
      'button[data-testid="tab-nav"]',
    );
    expect(navTab).not.toBeNull();
    act(() => {
      navTab!.click();
    });
    await flushUi();

    expect(container.querySelector('[data-testid="power-nav-screen"]')).not.toBeNull();
    expect(navTab!.getAttribute("aria-selected")).toBe("true");
    expect(getUserPrefs().activeTab).toBe("nav");

    // Persist Media tab, unmount, and remount to simulate reload
    saveUserPrefs({ activeTab: "media" });
    act(() => {
      render(null, container);
    });

    const second = createClient();
    act(() => {
      render(<App wsClient={second.client} />, container);
    });
    await flushUi();

    expect(container.querySelector('[data-testid="media-screen"]')).not.toBeNull();
    const restoredMediaTab = container.querySelector<HTMLButtonElement>(
      'button[data-testid="tab-media"]',
    );
    expect(restoredMediaTab!.getAttribute("aria-selected")).toBe("true");
  });

  it("wires KeyboardOverlay to WsClient and auto-closes it when switching tabs", async () => {
    upsertHost(SAMPLE_HOST);

    const sockets: FakeSocket[] = [];
    const client = new WsClient({
      autoReconnect: false,
      deps: {
        createSocket: () => {
          const sock = new FakeSocket();
          sockets.push(sock);
          return sock;
        },
        now: () => 100,
        dateNow: () => 1000,
      },
    });

    const container = mount(<App wsClient={client} />);
    await flushUi();

    sockets[0].simulateOpen();
    sockets[0].simulateMessage({
      t: "auth_ok",
      host_name: "Living Room PC",
      os: "windows",
    });
    await flushUi();

    // Open keyboard overlay via floating toggle button
    const kbToggle = container.querySelector<HTMLButtonElement>(
      'button[data-testid="keyboard-toggle-btn"]',
    );
    expect(kbToggle).not.toBeNull();
    act(() => {
      kbToggle!.click();
    });
    await flushUi();

    expect(container.querySelector('[data-testid="keyboard-overlay"]')).not.toBeNull();

    // Type text and trigger a sticky modifier chord (Ctrl + c)
    const kbInput = container.querySelector<HTMLInputElement>(
      'input[data-testid="keyboard-input"]',
    );
    expect(kbInput).not.toBeNull();
    act(() => {
      kbInput!.value = `${INPUT_SENTINEL}hi`;
      kbInput!.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const ctrlBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="mod-btn-ctrl"]',
    );
    expect(ctrlBtn).not.toBeNull();
    act(() => {
      ctrlBtn!.click();
    });
    act(() => {
      kbInput!.value = `${INPUT_SENTINEL}c`;
      kbInput!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flushUi();

    const sentMsgs = sockets[0].sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
    expect(sentMsgs).toContainEqual({ t: "k_text", text: "hi" });
    expect(sentMsgs).toContainEqual({ t: "k_key", key: "c", mods: ["ctrl"] });

    // Switching to Media tab automatically closes KeyboardOverlay
    const mediaTab = container.querySelector<HTMLButtonElement>(
      'button[data-testid="tab-media"]',
    )!;
    act(() => {
      mediaTab.click();
    });
    await flushUi();

    expect(container.querySelector('[data-testid="media-screen"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="keyboard-overlay"]')).toBeNull();

    // Returning to Trackpad confirms overlay stayed closed
    const trackpadTab = container.querySelector<HTMLButtonElement>(
      'button[data-testid="tab-trackpad"]',
    )!;
    act(() => {
      trackpadTab.click();
    });
    await flushUi();

    expect(container.querySelector('[data-testid="trackpad-surface"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="keyboard-overlay"]')).toBeNull();
  });

  it("synchronizes live audio state and routes Media tab commands over WebSocket", async () => {
    upsertHost(SAMPLE_HOST);

    const sockets: FakeSocket[] = [];
    const client = new WsClient({
      autoReconnect: false,
      deps: {
        createSocket: () => {
          const sock = new FakeSocket();
          sockets.push(sock);
          return sock;
        },
        now: () => 100,
        dateNow: () => 1000,
      },
    });

    const container = mount(<App wsClient={client} />);
    await flushUi();

    sockets[0].simulateOpen();
    sockets[0].simulateMessage({
      t: "auth_ok",
      host_name: "Living Room PC",
      os: "windows",
    });
    sockets[0].simulateMessage({
      t: "state",
      host: "Living Room PC",
      vol: 42,
      mute: false,
    });
    await flushUi();

    // Switch to Media tab -> sees initial synced volume 42%
    const mediaTab = container.querySelector<HTMLButtonElement>(
      'button[data-testid="tab-media"]',
    )!;
    act(() => {
      mediaTab.click();
    });
    await flushUi();

    const readout = container.querySelector<HTMLElement>('[data-testid="volume-readout"]');
    const slider = container.querySelector<HTMLInputElement>(
      'input[data-testid="volume-slider"]',
    );
    expect(readout?.textContent).toBe("42%");
    expect(slider?.value).toBe("42");

    // External host volume change broadcasts state -> updates slider live
    sockets[0].simulateMessage({
      t: "state",
      host: "Living Room PC",
      vol: 77,
      mute: false,
    });
    await flushUi();

    expect(readout?.textContent).toBe("77%");
    expect(slider?.value).toBe("77");

    // Media transport + mute + slider input send WS frames
    const playPauseBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="media-btn-play-pause"]',
    )!;
    const muteBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="media-mute-btn"]',
    )!;

    act(() => {
      playPauseBtn.click();
      muteBtn.click();
      slider!.value = "63";
      slider!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flushUi();

    const sentMsgs = sockets[0].sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
    expect(sentMsgs).toContainEqual({ t: "media", cmd: "play_pause" });
    expect(sentMsgs).toContainEqual({ t: "vol_set", mute: true });
    expect(sentMsgs).toContainEqual({ t: "vol_set", level: 63 });
  });

  it("routes Nav & Power D-Pad, Alt+Tab, and confirmed power frames over WebSocket and handles 4003 revocation", async () => {
    upsertHost(SAMPLE_HOST);

    const sockets: FakeSocket[] = [];
    const client = new WsClient({
      autoReconnect: false,
      deps: {
        createSocket: () => {
          const sock = new FakeSocket();
          sockets.push(sock);
          return sock;
        },
        now: () => 100,
        dateNow: () => 1_734_500_000_000,
      },
    });

    const container = mount(<App wsClient={client} />);
    await flushUi();

    sockets[0].simulateOpen();
    sockets[0].simulateMessage({
      t: "auth_ok",
      host_name: "Living Room PC",
      os: "windows",
    });
    await flushUi();

    // Switch to Nav & Power tab
    const navTab = container.querySelector<HTMLButtonElement>(
      'button[data-testid="tab-nav"]',
    )!;
    act(() => {
      navTab.click();
    });
    await flushUi();

    expect(container.querySelector('[data-testid="power-nav-screen"]')).not.toBeNull();
    sockets[0].sent.length = 0;

    // Couch D-Pad directional + OK + Back
    const dpadUp = container.querySelector<HTMLButtonElement>(
      'button[data-testid="dpad-up"]',
    )!;
    const dpadOk = container.querySelector<HTMLButtonElement>(
      'button[data-testid="dpad-ok"]',
    )!;
    const dpadBack = container.querySelector<HTMLButtonElement>(
      'button[data-testid="dpad-back"]',
    )!;

    act(() => {
      dpadUp.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
      dpadUp.dispatchEvent(new Event("pointerup", { bubbles: true, cancelable: true }));
      dpadOk.click();
      dpadBack.click();
    });

    // Alt+Tab switcher lifecycle
    const altTabBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="win-btn-alt-tab"]',
    )!;
    act(() => {
      altTabBtn.click();
    });
    await flushUi();

    const altTabNext = container.querySelector<HTMLButtonElement>(
      'button[data-testid="win-btn-alt-tab-next"]',
    )!;
    const altTabDone = container.querySelector<HTMLButtonElement>(
      'button[data-testid="win-btn-alt-tab-commit"]',
    )!;
    act(() => {
      altTabNext.click();
      altTabDone.click();
    });
    await flushUi();

    // Guarded Sleep -> blocked until confirmed in ConfirmModal
    const sleepBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="power-btn-sleep"]',
    )!;
    act(() => {
      sleepBtn.click();
    });
    await flushUi();

    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(
      sockets[0].sent.map((raw) => JSON.parse(raw) as Record<string, unknown>),
    ).not.toContainEqual({ t: "power", cmd: "sleep" });

    const confirmSleepBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="confirm-modal-confirm"]',
    )!;
    act(() => {
      confirmSleepBtn.click();
    });
    await flushUi();

    // Host sends power_ack -> confirmation banner appears
    sockets[0].simulateMessage({ t: "power_ack", cmd: "sleep" });
    await flushUi();
    expect(container.querySelector('[data-testid="power-ack-status"]')?.textContent).toContain(
      "Sleep",
    );

    // Guarded Shutdown -> blocked until confirmed in ConfirmModal
    const shutdownBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="power-btn-shutdown"]',
    )!;
    act(() => {
      shutdownBtn.click();
    });
    await flushUi();

    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
      "Shut down Living Room PC?",
    );
    const confirmShutdownBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="confirm-modal-confirm"]',
    )!;
    act(() => {
      confirmShutdownBtn.click();
    });
    await flushUi();

    const sentMsgs = sockets[0].sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
    expect(sentMsgs).toEqual([
      { t: "k_key", key: "up" },
      { t: "k_key", key: "enter" },
      { t: "k_key", key: "escape" },
      { t: "window", cmd: "alt_tab_start" },
      { t: "window", cmd: "alt_tab_next" },
      { t: "window", cmd: "alt_tab_commit" },
      { t: "power", cmd: "sleep" },
      { t: "power", cmd: "shutdown" },
    ]);

    // Live 4003 revoked close removes saved host and returns to PairScreen
    sockets[0].simulateClose(WS_CLOSE_REVOKED, "revoked");
    await flushUi();

    expect(getActiveHost()).toBeNull();
    expect(container.querySelector('[data-testid="pair-screen"]')).not.toBeNull();
    expect(container.textContent).toContain("revoked");
  });

  it("switches between saved PCs in two taps, refreshes /api/v1/info on connect, and supports + Add PC cancel", async () => {
    const hostA: SavedHost = {
      id: "host-a",
      name: "Living Room PC",
      mdnsHost: "living-room-pc.local",
      lastIp: "192.168.1.42",
      port: 8765,
      token: "token-host-a",
      lastConnectedAt: 1_700_000_000_000,
    };
    const hostB: SavedHost = {
      id: "host-b",
      name: "Desk PC",
      mdnsHost: "desk-pc.local",
      lastIp: "192.168.1.99",
      port: 8765,
      token: "token-host-b",
      lastConnectedAt: 1_700_000_100_000,
    };

    upsertHost(hostB);
    upsertHost(hostA); // hostA is active

    const sockets: FakeSocket[] = [];
    const client = new WsClient({
      autoReconnect: false,
      deps: {
        createSocket: (url) => {
          const sock = new FakeSocket(url);
          sockets.push(sock);
          return sock;
        },
        now: () => 100,
        dateNow: () => 1_734_500_000_000,
      },
    });

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url === "http://living-room-pc.local:8765/api/v1/info") {
        expect(init?.headers).toEqual({ Authorization: "Bearer token-host-a" });
        return new Response(
          JSON.stringify({
            host_id: "host-a",
            host_name: "Living Room HTPC",
            os: "windows",
            mdns: "living-room-pc.local",
            port: 8765,
            capabilities: ["input", "audio", "power"],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "http://desk-pc.local:8765/api/v1/info") {
        expect(init?.headers).toEqual({ Authorization: "Bearer token-host-b" });
        return new Response(
          JSON.stringify({
            host_id: "host-b",
            host_name: "Desk PC",
            os: "windows",
            mdns: "desk-pc.local",
            port: 8765,
            capabilities: ["input", "audio", "power"],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/v1/health")) {
        const isA = url.includes("living-room-pc.local");
        return new Response(
          JSON.stringify({
            ok: true,
            host_id: isA ? "host-a" : "host-b",
            host_name: isA ? "Living Room HTPC" : "Desk PC",
            version: 1,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(null, { status: 404 });
    });

    const container = mount(<App wsClient={client} fetchImpl={fetchMock} />);
    await flushUi();

    // Connects to hostA (.local candidate first) with hostA's token
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe("ws://living-room-pc.local:8765/ws/v1");
    act(() => {
      sockets[0].simulateOpen();
    });
    expect(JSON.parse(sockets[0].sent[0])).toEqual({
      t: "auth",
      token: "token-host-a",
      v: 1,
    });
    act(() => {
      sockets[0].simulateMessage({
        t: "auth_ok",
        host_name: "Living Room PC",
        os: "windows",
      });
    });
    await flushUi();

    // /api/v1/info refreshed hostA's name without tearing down the active socket
    expect(sockets).toHaveLength(1);
    expect(getActiveHost()?.name).toBe("Living Room HTPC");

    // Tap 1: Open HostSwitcherSheet via TopBar
    const switcherBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="host-switcher-btn"]',
    )!;
    expect(switcherBtn).not.toBeNull();
    act(() => {
      switcherBtn.click();
    });
    await flushUi();

    expect(container.querySelector('[data-testid="host-switcher-sheet"]')).not.toBeNull();
    expect(
      container.querySelector<HTMLElement>('[data-testid="host-health-host-b"]')?.dataset.status,
    ).toBe("online");

    // Tap 2: Select Desk PC -> closes old WS and connects to Desk PC with token-host-b
    const selectDeskBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="host-select-host-b"]',
    )!;
    act(() => {
      selectDeskBtn.click();
    });
    await flushUi();

    expect(container.querySelector('[data-testid="host-switcher-sheet"]')).toBeNull();
    expect(sockets[0].closed).toBe(true);
    expect(sockets).toHaveLength(2);
    expect(sockets[1].url).toBe("ws://desk-pc.local:8765/ws/v1");

    sockets[1].simulateOpen();
    expect(JSON.parse(sockets[1].sent[0])).toEqual({
      t: "auth",
      token: "token-host-b",
      v: 1,
    });
    sockets[1].simulateMessage({
      t: "auth_ok",
      host_name: "Desk PC",
      os: "windows",
    });
    await flushUi();

    expect(getActiveHost()?.id).toBe("host-b");
    expect(switcherBtn.textContent).toContain("Desk PC");

    // + Add PC opens PairScreen with Cancel and preserves saved hosts on cancel
    act(() => {
      switcherBtn.click();
    });
    await flushUi();
    const addPcBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="add-pc-btn"]',
    )!;
    act(() => {
      addPcBtn.click();
    });
    await flushUi();

    expect(container.querySelector('[data-testid="pair-screen"]')).not.toBeNull();
    const cancelBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="pair-cancel-btn"]',
    )!;
    act(() => {
      cancelBtn.click();
    });
    await flushUi();

    expect(container.querySelector('[data-testid="trackpad-surface"]')).not.toBeNull();
    expect(getActiveHost()?.id).toBe("host-b");
  });

  it("triggers instant reconnectNow() on visibilitychange and online events during backoff", async () => {
    vi.useFakeTimers();
    upsertHost(SAMPLE_HOST);

    const sockets: FakeSocket[] = [];
    const client = new WsClient({
      autoReconnect: true,
      deps: {
        createSocket: (url) => {
          const sock = new FakeSocket(url);
          sockets.push(sock);
          return sock;
        },
        now: () => 100,
        dateNow: () => 1_734_500_000_000,
      },
    });
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          host_id: SAMPLE_HOST.id,
          host_name: SAMPLE_HOST.name,
          os: "windows",
          mdns: SAMPLE_HOST.mdnsHost,
          port: SAMPLE_HOST.port,
          capabilities: ["input", "audio", "power"],
        }),
        { status: 200 },
      ),
    );

    const container = mount(<App wsClient={client} fetchImpl={fetchMock} />);
    await flushUi();

    // Exhaust primary (.local) + fallback (lastIp) twice so backoff is at 1000ms
    sockets[0].simulateClose(1006, "drop");
    sockets[1].simulateClose(1006, "drop");
    vi.advanceTimersByTime(500);
    sockets[2].simulateClose(1006, "drop");
    sockets[3].simulateClose(1006, "drop");
    await flushUi();

    expect(sockets).toHaveLength(4);
    expect(container.querySelector('[data-testid="status-pill"]')?.textContent).toContain(
      "Reconnecting",
    );

    // Phone wakes up (visibilitychange -> visible) -> reconnects immediately without waiting 1000ms
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await flushUi();
    expect(sockets).toHaveLength(5);

    // Drop again and verify window "online" event also triggers instant reconnectNow()
    sockets[4].simulateClose(1006, "drop");
    sockets[5].simulateClose(1006, "drop");
    await flushUi();
    expect(sockets).toHaveLength(6);

    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await flushUi();
    expect(sockets).toHaveLength(7);

    sockets[6].simulateOpen();
    sockets[6].simulateMessage({
      t: "auth_ok",
      host_name: "Living Room PC",
      os: "windows",
    });
    await flushUi();
    expect(container.querySelector('[data-testid="status-pill"]')?.textContent).toContain(
      "Connected",
    );
  });
});
