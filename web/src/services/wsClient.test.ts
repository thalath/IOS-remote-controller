import { describe, expect, it, vi } from "vitest";
import {
  ACCEL_MAX_MULT,
  ACCEL_MIN_MULT,
  DEFAULT_CONNECT_TIMEOUT_MS,
  PointerCoalescer,
  WS_CLOSE_REVOKED,
  WS_CLOSE_UNAUTHORIZED,
  WsClient,
  type WebSocketLike,
  buildWsUrls,
  computeMedian,
  computeVelocityMultiplier,
} from "./wsClient";

class FakeSocket implements WebSocketLike {
  readonly url: string;
  readyState = 0; // CONNECTING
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
    this.readyState = 1; // OPEN
    this.onopen?.();
  }

  simulateMessage(payload: object): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  simulateError(): void {
    this.onerror?.();
  }

  simulateClose(code: number, reason = ""): void {
    this.readyState = 3; // CLOSED
    this.onclose?.({ code, reason });
  }
}

function createManualRaf() {
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();

  return {
    requestFrame: (cb: FrameRequestCallback): number => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    },
    cancelFrame: (id: number): void => {
      callbacks.delete(id);
    },
    flushFrame: (): void => {
      const entries = [...callbacks.entries()];
      callbacks.clear();
      for (const [, cb] of entries) {
        cb(0);
      }
    },
    pendingCount: (): number => callbacks.size,
  };
}

describe("velocity multiplier & rolling median", () => {
  it("computes velocity acceleration bounded to [1.0, 2.5]", () => {
    expect(computeVelocityMultiplier(50, 50, false)).toBe(1);
    expect(computeVelocityMultiplier(0, 0, true)).toBe(ACCEL_MIN_MULT);

    const medium = computeVelocityMultiplier(10, 0, true, 0.04);
    expect(medium).toBeCloseTo(1.4, 5);

    const fast = computeVelocityMultiplier(200, 0, true, 0.04);
    expect(fast).toBe(ACCEL_MAX_MULT);
  });

  it("computes exact median for empty, odd, and even arrays", () => {
    expect(computeMedian([])).toBeNull();
    expect(computeMedian([18, 4, 12])).toBe(12);
    expect(computeMedian([20, 10, 30, 14])).toBe(17);
  });
});

describe("PointerCoalescer", () => {
  it("coalesces multiple raw deltas into one frame per animation tick", () => {
    const raf = createManualRaf();
    const emitted: Array<[number, number]> = [];
    const coalescer = new PointerCoalescer({
      sensitivity: 1.0,
      accelEnabled: false,
      onFlush: (dx, dy) => emitted.push([dx, dy]),
      requestFrame: raf.requestFrame,
      cancelFrame: raf.cancelFrame,
    });

    coalescer.enqueue(3, -2);
    coalescer.enqueue(4, -1);
    coalescer.enqueue(5, 3);

    expect(raf.pendingCount()).toBe(1);
    expect(emitted).toEqual([]);

    raf.flushFrame();
    expect(emitted).toEqual([[12, 0]]);
    expect(raf.pendingCount()).toBe(0);
  });

  it("preserves sub-pixel fractional remainders across frames without drift", () => {
    const raf = createManualRaf();
    const emitted: Array<[number, number]> = [];
    const coalescer = new PointerCoalescer({
      sensitivity: 0.4,
      accelEnabled: false,
      onFlush: (dx, dy) => emitted.push([dx, dy]),
      requestFrame: raf.requestFrame,
      cancelFrame: raf.cancelFrame,
    });

    // 1 * 0.4 = 0.4 -> emit nothing, remainder 0.4
    coalescer.enqueue(1, 0);
    raf.flushFrame();
    expect(emitted).toEqual([]);

    // +0.4 = 0.8 -> emit nothing, remainder 0.8
    coalescer.enqueue(1, 0);
    raf.flushFrame();
    expect(emitted).toEqual([]);

    // +0.4 = 1.2 -> emit 1, remainder 0.2
    coalescer.enqueue(1, 0);
    raf.flushFrame();
    expect(emitted).toEqual([[1, 0]]);

    // +0.4 + 0.4 = 1.0 -> emit 1, remainder 0.0
    coalescer.enqueue(2, 0);
    raf.flushFrame();
    expect(emitted).toEqual([
      [1, 0],
      [1, 0],
    ]);
  });
});

describe("WsClient", () => {
  it("authenticates on open, computes rolling median RTT, and sends mouse events", () => {
    vi.useFakeTimers();
    const raf = createManualRaf();
    let perfTime = 100;
    let epochTime = 1_734_500_000_000;
    const sockets: FakeSocket[] = [];

    const client = new WsClient({
      sensitivity: 1.0,
      accelEnabled: false,
      deps: {
        createSocket: () => {
          const s = new FakeSocket();
          sockets.push(s);
          return s;
        },
        requestFrame: raf.requestFrame,
        cancelFrame: raf.cancelFrame,
        now: () => perfTime,
        dateNow: () => epochTime,
      },
    });

    client.connect("ws://192.168.1.42:8765/ws/v1", "secret-token");
    expect(client.getSnapshot().state).toBe("connecting");

    const socket = sockets[0];
    socket.simulateOpen();
    expect(JSON.parse(socket.sent[0])).toEqual({
      t: "auth",
      token: "secret-token",
      v: 1,
    });

    // Control commands before auth_ok must be dropped
    client.sendScroll(0, -120);
    expect(socket.sent).toHaveLength(1);

    socket.simulateMessage({ t: "auth_ok", host_name: "DeskPC", os: "windows" });
    expect(client.getSnapshot()).toMatchObject({
      state: "connected",
      hostName: "DeskPC",
      os: "windows",
    });

    // Initial ping was sent on auth_ok
    const firstPing = JSON.parse(socket.sent[1]) as { t: string; ts: number };
    expect(firstPing.t).toBe("ping");
    perfTime += 12;
    socket.simulateMessage({ t: "pong", ts: firstPing.ts });
    expect(client.getSnapshot().rttMs).toBe(12);

    // Second ping via 5-second interval -> median of [12, 20] = 16
    epochTime += 5000;
    vi.advanceTimersByTime(5000);
    const secondPing = JSON.parse(socket.sent[2]) as { t: string; ts: number };
    expect(secondPing.t).toBe("ping");
    perfTime += 20;
    socket.simulateMessage({ t: "pong", ts: secondPing.ts });
    expect(client.getSnapshot().rttMs).toBe(16);

    // Queue move + click -> click flushes pending move first so cursor arrives before click
    socket.sent.length = 0;
    client.queueMove(6, -3);
    client.sendButton("left", "click");
    client.sendScroll(4, -60);

    expect(socket.sent.map((frame) => JSON.parse(frame))).toEqual([
      { t: "m_move", dx: 6, dy: -3 },
      { t: "m_btn", btn: "left", act: "click" },
      { t: "m_scroll", dx: 4, dy: -60 },
    ]);

    client.disconnect();
    vi.useRealTimers();
  });

  it("stops reconnecting on 4001 unauthorized and 4003 revoked, but retries on transient drop", () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const client = new WsClient({
      deps: {
        createSocket: () => {
          const s = new FakeSocket();
          sockets.push(s);
          return s;
        },
      },
    });

    client.connect("ws://192.168.1.42:8765/ws/v1", "tok-1");
    sockets[0].simulateClose(WS_CLOSE_UNAUTHORIZED, "unauthorized");
    expect(client.getSnapshot().state).toBe("unauthorized");
    vi.advanceTimersByTime(10_000);
    expect(sockets).toHaveLength(1);

    client.connect("ws://192.168.1.42:8765/ws/v1", "tok-2");
    sockets[1].simulateClose(WS_CLOSE_REVOKED, "revoked");
    expect(client.getSnapshot().state).toBe("revoked");
    vi.advanceTimersByTime(10_000);
    expect(sockets).toHaveLength(2);

    // Transient network drop (1006) shows "reconnecting" during exponential backoff
    client.connect("ws://192.168.1.42:8765/ws/v1", "tok-3");
    sockets[2].simulateClose(1006, "abnormal");
    expect(client.getSnapshot().state).toBe("reconnecting");

    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(4);
    expect(client.getSnapshot().state).toBe("reconnecting");
    client.disconnect();
    expect(client.getSnapshot().state).toBe("disconnected");
    vi.useRealTimers();
  });

  it("updates snapshot audio on state frames and serializes M2 keyboard/media/volume commands", () => {
    const sockets: FakeSocket[] = [];
    const client = new WsClient({
      autoReconnect: false,
      deps: {
        createSocket: () => {
          const s = new FakeSocket();
          sockets.push(s);
          return s;
        },
      },
    });

    const snapshots: Array<{ vol: number; mute: boolean } | null> = [];
    client.subscribe((snap) => {
      snapshots.push(snap.audio);
    });

    expect(client.getSnapshot().audio).toBeNull();

    // Commands before connected must be dropped
    client.sendText("ignored");
    client.sendKey("enter");
    client.sendMedia("play_pause");
    client.sendVolume({ level: 50 });

    client.connect("ws://192.168.1.42:8765/ws/v1", "tok-m2");
    const socket = sockets[0];
    socket.simulateOpen();
    socket.simulateMessage({ t: "auth_ok", host_name: "DeskPC", os: "windows" });
    socket.simulateMessage({ t: "state", host: "DeskPC", vol: 64, mute: false });

    expect(client.getSnapshot().audio).toEqual({ vol: 64, mute: false });
    expect(snapshots[snapshots.length - 1]).toEqual({ vol: 64, mute: false });

    // Mutating returned snapshot audio must not mutate internal client state
    const snapCopy = client.getSnapshot();
    if (snapCopy.audio) {
      snapCopy.audio.vol = 0;
    }
    expect(client.getSnapshot().audio).toEqual({ vol: 64, mute: false });

    socket.sent.length = 0;
    client.sendText("");
    client.sendText("hello 🌍");
    client.sendKey("enter");
    client.sendKey("c", ["ctrl", "shift", "ctrl"]);
    client.sendMedia("play_pause");
    client.sendMedia("seek_fwd");
    client.sendVolume({});
    client.sendVolume({ level: 135.4 });
    client.sendVolume({ level: -12 });
    client.sendVolume({ mute: true });
    client.sendVolume({ level: 42.6, mute: false });

    expect(socket.sent.map((frame) => JSON.parse(frame))).toEqual([
      { t: "k_text", text: "hello 🌍" },
      { t: "k_key", key: "enter" },
      { t: "k_key", key: "c", mods: ["ctrl", "shift"] },
      { t: "media", cmd: "play_pause" },
      { t: "media", cmd: "seek_fwd" },
      { t: "vol_set", level: 100 },
      { t: "vol_set", level: 0 },
      { t: "vol_set", mute: true },
      { t: "vol_set", level: 43, mute: false },
    ]);

    // Disconnect clears stale audio state
    client.disconnect();
    expect(client.getSnapshot().audio).toBeNull();
  });

  it("serializes M3 window and power commands and tracks power_ack in snapshot", () => {
    let epochTime = 1_734_500_000_000;
    const sockets: FakeSocket[] = [];
    const client = new WsClient({
      autoReconnect: false,
      deps: {
        createSocket: () => {
          const s = new FakeSocket();
          sockets.push(s);
          return s;
        },
        dateNow: () => epochTime,
      },
    });

    const ackHistory: Array<{ cmd: string; ts: number } | null> = [];
    client.subscribe((snap) => {
      ackHistory.push(snap.lastPowerAck);
    });

    expect(client.getSnapshot().lastPowerAck).toBeNull();

    // Commands before connected must be dropped
    client.sendWindow("alt_tab_start");
    client.sendPower("lock");

    client.connect("ws://192.168.1.42:8765/ws/v1", "tok-m3");
    const socket = sockets[0];
    socket.simulateOpen();
    socket.simulateMessage({ t: "auth_ok", host_name: "DeskPC", os: "windows" });

    socket.sent.length = 0;
    client.sendWindow("alt_tab_start");
    client.sendWindow("alt_tab_next");
    client.sendWindow("alt_tab_commit");
    client.sendWindow("show_desktop");
    client.sendWindow("close_window");
    client.sendWindow("fullscreen");
    client.sendPower("lock");
    client.sendPower("sleep");
    client.sendPower("shutdown");

    expect(socket.sent.map((frame) => JSON.parse(frame))).toEqual([
      { t: "window", cmd: "alt_tab_start" },
      { t: "window", cmd: "alt_tab_next" },
      { t: "window", cmd: "alt_tab_commit" },
      { t: "window", cmd: "show_desktop" },
      { t: "window", cmd: "close_window" },
      { t: "window", cmd: "fullscreen" },
      { t: "power", cmd: "lock" },
      { t: "power", cmd: "sleep" },
      { t: "power", cmd: "shutdown" },
    ]);

    epochTime = 1_734_500_001_500;
    socket.simulateMessage({ t: "power_ack", cmd: "sleep" });
    expect(client.getSnapshot().lastPowerAck).toEqual({
      cmd: "sleep",
      ts: 1_734_500_001_500,
    });
    expect(ackHistory[ackHistory.length - 1]).toEqual({
      cmd: "sleep",
      ts: 1_734_500_001_500,
    });

    // Mutating returned snapshot lastPowerAck must not mutate internal state
    const snapCopy = client.getSnapshot();
    if (snapCopy.lastPowerAck) {
      snapCopy.lastPowerAck.ts = 0;
    }
    expect(client.getSnapshot().lastPowerAck).toEqual({
      cmd: "sleep",
      ts: 1_734_500_001_500,
    });

    // Re-connect clears stale lastPowerAck
    client.connect("ws://192.168.1.42:8765/ws/v1", "tok-m3-next");
    expect(client.getSnapshot().lastPowerAck).toBeNull();

    const secondSocket = sockets[1];
    secondSocket.simulateOpen();
    secondSocket.simulateMessage({ t: "auth_ok", host_name: "DeskPC", os: "windows" });
    epochTime = 1_734_500_002_000;
    secondSocket.simulateMessage({ t: "power_ack", cmd: "shutdown" });
    expect(client.getSnapshot().lastPowerAck).toEqual({
      cmd: "shutdown",
      ts: 1_734_500_002_000,
    });

    // Disconnect clears lastPowerAck
    client.disconnect();
    expect(client.getSnapshot().lastPowerAck).toBeNull();
  });

  it("halts all ping and auto-reconnect timers cleanly on live 4003 revoked close", () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const client = new WsClient({
      autoReconnect: true,
      deps: {
        createSocket: () => {
          const s = new FakeSocket();
          sockets.push(s);
          return s;
        },
      },
    });

    client.connect("ws://192.168.1.42:8765/ws/v1", "tok-live-revoke");
    const first = sockets[0];
    first.simulateOpen();
    first.simulateMessage({ t: "auth_ok", host_name: "DeskPC", os: "windows" });

    // Simulate a transient drop -> reconnect succeeds
    first.simulateClose(1006, "network_drop");
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(2);

    const second = sockets[1];
    second.simulateOpen();
    second.simulateMessage({ t: "auth_ok", host_name: "DeskPC", os: "windows" });
    expect(client.getSnapshot().state).toBe("connected");
    second.sent.length = 0;

    // Host revokes the device live with close code 4003
    second.simulateClose(WS_CLOSE_REVOKED, "revoked");
    expect(client.getSnapshot().state).toBe("revoked");
    expect(client.getSnapshot().lastError).toContain("revoked");

    // Advancing timers well beyond backoff and ping intervals must not open new sockets or send pings
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(2);
    expect(second.sent).toEqual([]);
    expect(client.getSnapshot().state).toBe("revoked");

    vi.useRealTimers();
  });

  it("builds deduplicated candidate WS URLs prioritizing mdnsHost before lastIp", () => {
    expect(
      buildWsUrls({
        mdnsHost: "living-room-pc.local",
        lastIp: "192.168.1.42",
        port: 8765,
      }),
    ).toEqual([
      "ws://living-room-pc.local:8765/ws/v1",
      "ws://192.168.1.42:8765/ws/v1",
    ]);

    expect(
      buildWsUrls({
        mdnsHost: "",
        lastIp: "192.168.1.42",
        port: 8765,
      }),
    ).toEqual(["ws://192.168.1.42:8765/ws/v1"]);

    expect(
      buildWsUrls({
        mdnsHost: "192.168.1.42",
        lastIp: "192.168.1.42",
        port: 8765,
      }),
    ).toEqual(["ws://192.168.1.42:8765/ws/v1"]);
  });

  it("falls back from .local to lastIp after 1.5s connect timeout and connects cleanly", () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const client = new WsClient({
      deps: {
        createSocket: (url) => {
          const s = new FakeSocket(url);
          sockets.push(s);
          return s;
        },
      },
    });

    client.connectCandidates(
      ["ws://living-room-pc.local:8765/ws/v1", "ws://192.168.1.42:8765/ws/v1"],
      "tok-fallback",
    );
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe("ws://living-room-pc.local:8765/ws/v1");
    expect(client.getSnapshot().state).toBe("connecting");

    // Still waiting just before 1500ms timeout
    vi.advanceTimersByTime(DEFAULT_CONNECT_TIMEOUT_MS - 1);
    expect(sockets).toHaveLength(1);

    // At 1500ms, stale .local socket is closed and lastIp candidate is opened immediately
    vi.advanceTimersByTime(1);
    expect(sockets[0].closed).toBe(true);
    expect(sockets).toHaveLength(2);
    expect(sockets[1].url).toBe("ws://192.168.1.42:8765/ws/v1");
    expect(client.getSnapshot().state).toBe("connecting");

    sockets[1].simulateOpen();
    sockets[1].simulateMessage({ t: "auth_ok", host_name: "Living Room PC", os: "windows" });
    expect(client.getSnapshot()).toMatchObject({
      state: "connected",
      hostName: "Living Room PC",
      activeUrl: "ws://192.168.1.42:8765/ws/v1",
    });

    client.disconnect();
    vi.useRealTimers();
  });

  it("falls back immediately from .local to lastIp on socket error without waiting for backoff, and stops on 4001/4003", () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const client = new WsClient({
      deps: {
        createSocket: (url) => {
          const s = new FakeSocket(url);
          sockets.push(s);
          return s;
        },
      },
    });

    client.connectCandidates(
      ["ws://desk-pc.local:8765/ws/v1", "ws://192.168.1.99:8765/ws/v1"],
      "tok-err-fallback",
    );
    expect(sockets[0].url).toBe("ws://desk-pc.local:8765/ws/v1");

    // Socket error triggers immediate fallback to lastIp; subsequent onclose on stale socket is ignored
    sockets[0].simulateError();
    sockets[0].simulateClose(1006, "dns_failed");
    expect(sockets).toHaveLength(2);
    expect(sockets[1].url).toBe("ws://192.168.1.99:8765/ws/v1");

    // If lastIp also fails transiently, enter "reconnecting" backoff
    sockets[1].simulateClose(1006, "unreachable");
    expect(client.getSnapshot().state).toBe("reconnecting");

    // After 500ms backoff, retry round starts from .local again
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(3);
    expect(sockets[2].url).toBe("ws://desk-pc.local:8765/ws/v1");

    // 4003 revoked on primary must halt immediately without falling back to lastIp
    sockets[2].simulateClose(WS_CLOSE_REVOKED, "revoked");
    expect(client.getSnapshot().state).toBe("revoked");
    vi.advanceTimersByTime(10_000);
    expect(sockets).toHaveLength(3);

    vi.useRealTimers();
  });

  it("cancels long backoff and reconnects immediately when reconnectNow() is called on screen wake", () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const client = new WsClient({
      deps: {
        createSocket: (url) => {
          const s = new FakeSocket(url);
          sockets.push(s);
          return s;
        },
      },
    });

    client.connectCandidates(
      ["ws://living-room-pc.local:8765/ws/v1", "ws://192.168.1.42:8765/ws/v1"],
      "tok-wake",
    );
    // Exhaust several rounds so exponential backoff climbs (500 -> 1000 -> 2000ms)
    sockets[0].simulateClose(1006, "drop");
    sockets[1].simulateClose(1006, "drop"); // schedules 500ms
    vi.advanceTimersByTime(500);
    sockets[2].simulateClose(1006, "drop");
    sockets[3].simulateClose(1006, "drop"); // schedules 1000ms
    vi.advanceTimersByTime(1000);
    sockets[4].simulateClose(1006, "drop");
    sockets[5].simulateClose(1006, "drop"); // schedules 2000ms

    expect(sockets).toHaveLength(6);
    expect(client.getSnapshot().state).toBe("reconnecting");

    // Screen wakes up 100ms into the 2000ms backoff -> reconnectNow() opens immediately!
    vi.advanceTimersByTime(100);
    client.reconnectNow();
    expect(sockets).toHaveLength(7);
    expect(sockets[6].url).toBe("ws://living-room-pc.local:8765/ws/v1");

    // And backoff was reset to 500ms if that attempt also drops
    sockets[6].simulateClose(1006, "drop");
    sockets[7].simulateClose(1006, "drop");
    vi.advanceTimersByTime(499);
    expect(sockets).toHaveLength(8);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(9);

    // Once connected, reconnectNow() must NOT tear down the healthy socket
    sockets[8].simulateOpen();
    sockets[8].simulateMessage({ t: "auth_ok", host_name: "Living Room PC", os: "windows" });
    expect(client.getSnapshot().state).toBe("connected");
    client.reconnectNow();
    expect(sockets).toHaveLength(9);

    // After disconnect() or unauthorized/revoked, reconnectNow() is a no-op
    client.disconnect();
    client.reconnectNow();
    expect(sockets).toHaveLength(9);

    client.connect("ws://192.168.1.42:8765/ws/v1", "tok-unauth");
    sockets[9].simulateClose(WS_CLOSE_UNAUTHORIZED, "unauthorized");
    client.reconnectNow();
    expect(sockets).toHaveLength(10);

    vi.useRealTimers();
  });

  it("stays disconnected instead of reconnecting when autoReconnect is false", () => {
    const sockets: FakeSocket[] = [];
    const client = new WsClient({
      autoReconnect: false,
      deps: {
        createSocket: (url) => {
          const s = new FakeSocket(url);
          sockets.push(s);
          return s;
        },
      },
    });

    client.connect("ws://192.168.1.42:8765/ws/v1", "tok-no-retry");
    sockets[0].simulateClose(1006, "drop");
    expect(client.getSnapshot().state).toBe("disconnected");
  });
});
