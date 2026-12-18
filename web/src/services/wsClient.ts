import {
  type HostPlatform,
  type KeyName,
  type KeyPressMsg,
  type MediaCmd,
  type ModKey,
  type MouseButton,
  type MouseButtonAction,
  type PowerCmd,
  type VolumeSetMsg,
  type WindowCmd,
  createAuthMsg,
  createPingMsg,
  parseHostMsg,
} from "../protocol/types";
import { DEFAULT_USER_PREFS, type SavedHost, type UserPrefs } from "./hostStore";

export const WS_CLOSE_UNAUTHORIZED = 4001;
export const WS_CLOSE_REVOKED = 4003;

export const ACCEL_MIN_MULT = 1.0;
export const ACCEL_MAX_MULT = 2.5;
export const DEFAULT_ACCEL_K = 0.04;
export const DEFAULT_CONNECT_TIMEOUT_MS = 1500;

const PING_INTERVAL_MS = 5000;
const MAX_RTT_SAMPLES = 10;
const BASE_RECONNECT_MS = 500;
const MAX_RECONNECT_MS = 8000;
const WS_OPEN_READY_STATE = 1;

export type WsConnectionState =
  | "disconnected"
  | "connecting"
  | "reconnecting"
  | "connected"
  | "unauthorized"
  | "revoked";

export interface AudioState {
  vol: number;
  mute: boolean;
}

export interface PowerAckState {
  cmd: PowerCmd;
  ts: number;
}

export interface WsClientSnapshot {
  state: WsConnectionState;
  hostName: string | null;
  os: HostPlatform | null;
  activeUrl: string | null;
  audio: AudioState | null;
  lastPowerAck: PowerAckState | null;
  rttMs: number | null;
  lastError: string | null;
}

export interface WebSocketLike {
  readonly readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface PointerCoalescerOptions {
  sensitivity?: number;
  accelEnabled?: boolean;
  accelK?: number;
  onFlush: (dx: number, dy: number) => void;
  requestFrame?: (cb: FrameRequestCallback) => number;
  cancelFrame?: (id: number) => void;
}

export interface WsClientDeps {
  createSocket?: (url: string) => WebSocketLike;
  requestFrame?: (cb: FrameRequestCallback) => number;
  cancelFrame?: (id: number) => void;
  now?: () => number;
  dateNow?: () => number;
}

export interface WsClientOptions {
  sensitivity?: number;
  accelEnabled?: boolean;
  autoReconnect?: boolean;
  connectTimeoutMs?: number;
  deps?: WsClientDeps;
}

function resolveWsProtocol(): "ws:" | "wss:" {
  if (typeof window !== "undefined" && window.location?.protocol === "https:") {
    return "wss:";
  }
  return "ws:";
}

function formatHostForUrl(host: string): string {
  const cleaned = host.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  const unbracketed =
    cleaned.startsWith("[") && cleaned.endsWith("]")
      ? cleaned.slice(1, -1)
      : cleaned;
  return unbracketed.includes(":") ? `[${unbracketed}]` : unbracketed;
}

export function buildWsUrl(hostOverride?: { host: string; port: number }): string {
  const protocol = resolveWsProtocol();
  if (hostOverride) {
    return `${protocol}//${formatHostForUrl(hostOverride.host)}:${hostOverride.port}/ws/v1`;
  }
  return `${protocol}//${window.location.host}/ws/v1`;
}

export function buildWsUrls(
  host: Pick<SavedHost, "mdnsHost" | "lastIp" | "port">,
): string[] {
  const urls: string[] = [];
  for (const raw of [host.mdnsHost, host.lastIp]) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const wsUrl = buildWsUrl({ host: trimmed, port: host.port });
    if (!urls.includes(wsUrl)) {
      urls.push(wsUrl);
    }
  }
  return urls;
}

export function computeVelocityMultiplier(
  dx: number,
  dy: number,
  accelEnabled: boolean,
  k: number = DEFAULT_ACCEL_K,
): number {
  if (!accelEnabled) {
    return 1;
  }
  const speed = Math.hypot(dx, dy);
  return Math.min(ACCEL_MAX_MULT, Math.max(ACCEL_MIN_MULT, 1 + speed * k));
}

export function computeMedian(samples: readonly number[]): number | null {
  if (samples.length === 0) {
    return null;
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

export class PointerCoalescer {
  private sensitivity: number;
  private accelEnabled: boolean;
  private readonly accelK: number;
  private readonly onFlush: (dx: number, dy: number) => void;
  private readonly requestFrame: (cb: FrameRequestCallback) => number;
  private readonly cancelFrame: (id: number) => void;

  private pendingDx = 0;
  private pendingDy = 0;
  private remX = 0;
  private remY = 0;
  private rafId: number | null = null;

  constructor(options: PointerCoalescerOptions) {
    this.sensitivity = options.sensitivity ?? DEFAULT_USER_PREFS.sensitivity;
    this.accelEnabled = options.accelEnabled ?? DEFAULT_USER_PREFS.accelEnabled;
    this.accelK = options.accelK ?? DEFAULT_ACCEL_K;
    this.onFlush = options.onFlush;
    this.requestFrame =
      options.requestFrame ?? ((cb) => window.requestAnimationFrame(cb));
    this.cancelFrame =
      options.cancelFrame ?? ((id) => window.cancelAnimationFrame(id));
  }

  updateConfig(prefs: Pick<UserPrefs, "sensitivity" | "accelEnabled">): void {
    this.sensitivity = prefs.sensitivity;
    this.accelEnabled = prefs.accelEnabled;
  }

  enqueue(dx: number, dy: number): void {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
      return;
    }
    this.pendingDx += dx;
    this.pendingDy += dy;

    if (this.rafId === null) {
      this.rafId = this.requestFrame(() => {
        this.rafId = null;
        this.flushPending();
      });
    }
  }

  flushNow(): void {
    if (this.rafId !== null) {
      this.cancelFrame(this.rafId);
      this.rafId = null;
    }
    this.flushPending();
  }

  reset(): void {
    if (this.rafId !== null) {
      this.cancelFrame(this.rafId);
      this.rafId = null;
    }
    this.pendingDx = 0;
    this.pendingDy = 0;
    this.remX = 0;
    this.remY = 0;
  }

  private flushPending(): void {
    const rawDx = this.pendingDx;
    const rawDy = this.pendingDy;
    this.pendingDx = 0;
    this.pendingDy = 0;

    if (rawDx === 0 && rawDy === 0) {
      return;
    }

    const mult = computeVelocityMultiplier(
      rawDx,
      rawDy,
      this.accelEnabled,
      this.accelK,
    );
    const scale = this.sensitivity * mult;

    const totalX = rawDx * scale + this.remX;
    const totalY = rawDy * scale + this.remY;
    const intDx = Math.trunc(totalX);
    const intDy = Math.trunc(totalY);

    this.remX = totalX - intDx;
    this.remY = totalY - intDy;

    if (intDx !== 0 || intDy !== 0) {
      this.onFlush(intDx, intDy);
    }
  }
}

export class WsClient {
  private readonly createSocket: (url: string) => WebSocketLike;
  private readonly now: () => number;
  private readonly dateNow: () => number;
  private readonly autoReconnect: boolean;
  private readonly connectTimeoutMs: number;
  private readonly coalescer: PointerCoalescer;

  private socket: WebSocketLike | null = null;
  private candidateUrls: string[] = [];
  private candidateIndex = 0;
  private authToken: string | null = null;
  private intentionalClose = false;
  private isReconnectCycle = false;
  private reconnectAttempt = 0;

  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingPings = new Map<number, number>();
  private lastPingTs = 0;
  private rttSamples: number[] = [];

  private listeners = new Set<(snapshot: WsClientSnapshot) => void>();
  private snapshot: WsClientSnapshot = {
    state: "disconnected",
    hostName: null,
    os: null,
    activeUrl: null,
    audio: null,
    lastPowerAck: null,
    rttMs: null,
    lastError: null,
  };

  constructor(options: WsClientOptions = {}) {
    const deps = options.deps ?? {};
    this.createSocket =
      deps.createSocket ??
      ((url: string) => new WebSocket(url) as unknown as WebSocketLike);
    this.now = deps.now ?? (() => performance.now());
    this.dateNow = deps.dateNow ?? (() => Date.now());
    this.autoReconnect = options.autoReconnect ?? true;
    this.connectTimeoutMs =
      options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;

    this.coalescer = new PointerCoalescer({
      sensitivity: options.sensitivity,
      accelEnabled: options.accelEnabled,
      requestFrame: deps.requestFrame,
      cancelFrame: deps.cancelFrame,
      onFlush: (dx, dy) => {
        this.sendRawJson({ t: "m_move", dx, dy });
      },
    });
  }

  getSnapshot(): WsClientSnapshot {
    return {
      ...this.snapshot,
      audio: this.snapshot.audio ? { ...this.snapshot.audio } : null,
      lastPowerAck: this.snapshot.lastPowerAck
        ? { ...this.snapshot.lastPowerAck }
        : null,
    };
  }

  subscribe(listener: (snapshot: WsClientSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  updatePrefs(prefs: Pick<UserPrefs, "sensitivity" | "accelEnabled">): void {
    this.coalescer.updateConfig(prefs);
  }

  connect(url: string, token: string): void {
    this.connectCandidates([url], token);
  }

  connectCandidates(urls: readonly string[], token: string): void {
    const deduped: string[] = [];
    for (const rawUrl of urls) {
      const trimmed = rawUrl.trim();
      if (trimmed.length > 0 && !deduped.includes(trimmed)) {
        deduped.push(trimmed);
      }
    }

    if (deduped.length === 0) {
      this.disconnect();
      return;
    }

    this.clearTimers();
    this.closeActiveSocket();
    this.coalescer.reset();

    this.candidateUrls = deduped;
    this.candidateIndex = 0;
    this.authToken = token;
    this.intentionalClose = false;
    this.isReconnectCycle = false;
    this.reconnectAttempt = 0;
    this.pendingPings.clear();
    this.rttSamples = [];
    this.snapshot = {
      ...this.snapshot,
      activeUrl: null,
      audio: null,
      lastPowerAck: null,
    };

    this.openSocket();
  }

  reconnectNow(): void {
    if (
      this.intentionalClose ||
      this.candidateUrls.length === 0 ||
      !this.authToken
    ) {
      return;
    }
    if (
      this.snapshot.state === "connected" ||
      this.snapshot.state === "unauthorized" ||
      this.snapshot.state === "revoked"
    ) {
      return;
    }

    this.clearTimers();
    this.closeActiveSocket();
    this.coalescer.reset();
    this.pendingPings.clear();

    this.reconnectAttempt = 0;
    this.candidateIndex = 0;
    this.isReconnectCycle = true;

    this.openSocket();
  }

  disconnect(): void {
    this.intentionalClose = true;
    this.isReconnectCycle = false;
    this.clearTimers();
    this.coalescer.reset();
    this.pendingPings.clear();
    this.closeActiveSocket();
    this.setSnapshot({
      state: "disconnected",
      activeUrl: null,
      audio: null,
      lastPowerAck: null,
      lastError: null,
    });
  }

  queueMove(dx: number, dy: number): void {
    if (this.snapshot.state !== "connected") {
      return;
    }
    this.coalescer.enqueue(dx, dy);
  }

  sendButton(btn: MouseButton, act: MouseButtonAction): void {
    if (this.snapshot.state !== "connected") {
      return;
    }
    this.coalescer.flushNow();
    this.sendRawJson({ t: "m_btn", btn, act });
  }

  sendScroll(dx: number, dy: number): void {
    if (this.snapshot.state !== "connected") {
      return;
    }
    const rx = Math.round(dx);
    const ry = Math.round(dy);
    if (rx === 0 && ry === 0) {
      return;
    }
    this.sendRawJson({ t: "m_scroll", dx: rx, dy: ry });
  }

  sendText(text: string): void {
    if (this.snapshot.state !== "connected" || text.length === 0) {
      return;
    }
    this.sendRawJson({ t: "k_text", text });
  }

  sendKey(key: KeyName, mods?: readonly ModKey[]): void {
    if (this.snapshot.state !== "connected") {
      return;
    }
    const dedupedMods: ModKey[] = [];
    if (mods) {
      for (const mod of mods) {
        if (!dedupedMods.includes(mod)) {
          dedupedMods.push(mod);
        }
      }
    }
    const payload: KeyPressMsg =
      dedupedMods.length > 0 ? { t: "k_key", key, mods: dedupedMods } : { t: "k_key", key };
    this.sendRawJson(payload);
  }

  sendMedia(cmd: MediaCmd): void {
    if (this.snapshot.state !== "connected") {
      return;
    }
    this.sendRawJson({ t: "media", cmd });
  }

  sendVolume(update: { level?: number; mute?: boolean }): void {
    if (this.snapshot.state !== "connected") {
      return;
    }
    const payload: VolumeSetMsg = { t: "vol_set" };
    let hasField = false;

    if (typeof update.level === "number" && Number.isFinite(update.level)) {
      payload.level = Math.max(0, Math.min(100, Math.round(update.level)));
      hasField = true;
    }
    if (typeof update.mute === "boolean") {
      payload.mute = update.mute;
      hasField = true;
    }

    if (!hasField) {
      return;
    }
    this.sendRawJson(payload);
  }

  sendWindow(cmd: WindowCmd): void {
    if (this.snapshot.state !== "connected") {
      return;
    }
    this.sendRawJson({ t: "window", cmd });
  }

  sendPower(cmd: PowerCmd): void {
    if (this.snapshot.state !== "connected") {
      return;
    }
    this.sendRawJson({ t: "power", cmd });
  }

  sendPing(): void {
    if (this.snapshot.state !== "connected") {
      return;
    }
    const nowEpoch = this.dateNow();
    const ts = nowEpoch <= this.lastPingTs ? this.lastPingTs + 1 : nowEpoch;
    this.lastPingTs = ts;

    if (this.pendingPings.size > 16) {
      const oldestKey = this.pendingPings.keys().next().value;
      if (oldestKey !== undefined) {
        this.pendingPings.delete(oldestKey);
      }
    }
    this.pendingPings.set(ts, this.now());
    this.sendRawJson(createPingMsg(ts));
  }

  private openSocket(): void {
    const targetUrl = this.candidateUrls[this.candidateIndex];
    if (!targetUrl || !this.authToken) {
      return;
    }

    this.clearConnectTimer();
    const token = this.authToken;
    const pendingState: WsConnectionState = this.isReconnectCycle
      ? "reconnecting"
      : "connecting";
    this.setSnapshot({ state: pendingState, activeUrl: null, lastError: null });

    const socket = this.createSocket(targetUrl);
    this.socket = socket;
    let authenticated = false;

    if (this.hasNextCandidate()) {
      this.connectTimer = globalThis.setTimeout(() => {
        this.connectTimer = null;
        if (this.socket === socket && !authenticated) {
          this.fallbackToNextCandidate(socket);
        }
      }, this.connectTimeoutMs);
    }

    socket.onopen = () => {
      if (this.socket !== socket) {
        return;
      }
      socket.send(JSON.stringify(createAuthMsg(token)));
    };

    socket.onmessage = (event) => {
      if (this.socket !== socket || typeof event.data !== "string") {
        return;
      }
      const msg = parseHostMsg(event.data);
      if (!msg) {
        return;
      }

      if (msg.t === "auth_ok") {
        authenticated = true;
        this.clearConnectTimer();
        this.reconnectAttempt = 0;
        this.isReconnectCycle = false;
        this.setSnapshot({
          state: "connected",
          hostName: msg.host_name,
          os: msg.os,
          activeUrl: targetUrl,
          lastError: null,
        });
        this.startPingLoop();
        return;
      }

      if (msg.t === "state") {
        this.setSnapshot({
          hostName: msg.host || this.snapshot.hostName,
          audio: { vol: msg.vol, mute: msg.mute },
        });
        return;
      }

      if (msg.t === "power_ack") {
        this.setSnapshot({
          lastPowerAck: { cmd: msg.cmd, ts: this.dateNow() },
        });
        return;
      }

      if (msg.t === "pong") {
        const startedAt = this.pendingPings.get(msg.ts);
        if (startedAt !== undefined) {
          this.pendingPings.delete(msg.ts);
          const sample = Math.max(0, this.now() - startedAt);
          this.rttSamples.push(sample);
          if (this.rttSamples.length > MAX_RTT_SAMPLES) {
            this.rttSamples.shift();
          }
          const median = computeMedian(this.rttSamples);
          this.setSnapshot({
            rttMs: median === null ? null : Math.round(median * 10) / 10,
          });
        }
        return;
      }

      if (msg.t === "error") {
        this.setSnapshot({ lastError: msg.msg });
      }
    };

    socket.onerror = () => {
      if (this.socket !== socket) {
        return;
      }
      if (!authenticated && this.hasNextCandidate()) {
        this.fallbackToNextCandidate(socket);
        return;
      }
      this.setSnapshot({ lastError: "WebSocket connection error" });
    };

    socket.onclose = (event) => {
      if (this.socket !== socket) {
        return;
      }
      this.socket = null;
      this.clearConnectTimer();
      this.stopPingLoop();
      this.coalescer.reset();
      this.pendingPings.clear();

      if (this.intentionalClose) {
        this.setSnapshot({ state: "disconnected", activeUrl: null });
        return;
      }

      if (event.code === WS_CLOSE_UNAUTHORIZED) {
        this.clearTimers();
        this.reconnectAttempt = 0;
        this.isReconnectCycle = false;
        this.setSnapshot({
          state: "unauthorized",
          activeUrl: null,
          lastError: "Device authorization failed. Please re-pair.",
        });
        return;
      }

      if (event.code === WS_CLOSE_REVOKED) {
        this.clearTimers();
        this.reconnectAttempt = 0;
        this.isReconnectCycle = false;
        this.setSnapshot({
          state: "revoked",
          activeUrl: null,
          lastError: "This device was revoked on the host PC.",
        });
        return;
      }

      if (!authenticated && this.hasNextCandidate()) {
        this.candidateIndex += 1;
        this.openSocket();
        return;
      }

      this.candidateIndex = 0;
      if (this.autoReconnect) {
        this.isReconnectCycle = true;
        this.setSnapshot({ state: "reconnecting", activeUrl: null });
        this.scheduleReconnect();
        return;
      }

      this.setSnapshot({ state: "disconnected", activeUrl: null });
    };
  }

  private hasNextCandidate(): boolean {
    return this.candidateIndex + 1 < this.candidateUrls.length;
  }

  private fallbackToNextCandidate(staleSocket: WebSocketLike): void {
    this.clearConnectTimer();
    if (this.socket === staleSocket) {
      this.socket = null;
    }
    staleSocket.close(1000, "candidate_fallback");
    this.candidateIndex += 1;
    this.openSocket();
  }

  private sendRawJson(payload: object): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== WS_OPEN_READY_STATE) {
      return;
    }
    socket.send(JSON.stringify(payload));
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this.sendPing();
    this.pingTimer = globalThis.setInterval(() => {
      this.sendPing();
    }, PING_INTERVAL_MS);
  }

  private stopPingLoop(): void {
    if (this.pingTimer !== null) {
      globalThis.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (!this.autoReconnect || this.intentionalClose) {
      return;
    }
    if (this.reconnectTimer !== null) {
      return;
    }

    const delay = Math.min(
      MAX_RECONNECT_MS,
      BASE_RECONNECT_MS * 2 ** this.reconnectAttempt,
    );
    this.reconnectAttempt += 1;
    this.reconnectTimer = globalThis.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.intentionalClose) {
        this.openSocket();
      }
    }, delay);
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      globalThis.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private clearTimers(): void {
    this.stopPingLoop();
    this.clearConnectTimer();
    if (this.reconnectTimer !== null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private closeActiveSocket(): void {
    const active = this.socket;
    if (active) {
      this.socket = null;
      active.close(1000, "client_disconnect");
    }
  }

  private setSnapshot(patch: Partial<WsClientSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    const next = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(next);
    }
  }
}
