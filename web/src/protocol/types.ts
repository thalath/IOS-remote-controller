export const PROTOCOL_VERSION = 1 as const;

export type HostPlatform = "windows" | "macos" | "linux";
export type HostCapability = "input" | "audio" | "power";
export type MouseButton = "left" | "right" | "middle";
export type MouseButtonAction = "click" | "down" | "up";
export type PairingMode = "pin" | "qr";
export type ModKey = "ctrl" | "alt" | "shift" | "win";
export type MediaCmd =
  | "play_pause"
  | "next"
  | "prev"
  | "seek_fwd"
  | "seek_back";
export type WindowCmd =
  | "alt_tab_start"
  | "alt_tab_next"
  | "alt_tab_commit"
  | "show_desktop"
  | "close_window"
  | "fullscreen";
export type PowerCmd = "lock" | "sleep" | "shutdown";

export type KeyName =
  | "backspace"
  | "tab"
  | "enter"
  | "escape"
  | "space"
  | "page_up"
  | "page_down"
  | "end"
  | "home"
  | "left"
  | "up"
  | "right"
  | "down"
  | "insert"
  | "delete"
  | "f1"
  | "f2"
  | "f3"
  | "f4"
  | "f5"
  | "f6"
  | "f7"
  | "f8"
  | "f9"
  | "f10"
  | "f11"
  | "f12"
  | "0"
  | "1"
  | "2"
  | "3"
  | "4"
  | "5"
  | "6"
  | "7"
  | "8"
  | "9"
  | "a"
  | "b"
  | "c"
  | "d"
  | "e"
  | "f"
  | "g"
  | "h"
  | "i"
  | "j"
  | "k"
  | "l"
  | "m"
  | "n"
  | "o"
  | "p"
  | "q"
  | "r"
  | "s"
  | "t"
  | "u"
  | "v"
  | "w"
  | "x"
  | "y"
  | "z";

export interface HealthResponse {
  ok: boolean;
  host_id: string;
  host_name: string;
  version: number;
}

export interface HostInfoResponse {
  host_id: string;
  host_name: string;
  os: HostPlatform;
  mdns: string;
  port: number;
  capabilities: HostCapability[];
}

export interface PairClaimRequest {
  credential: string;
  mode: PairingMode;
  device_name: string;
}

export interface PairHostInfo {
  host_id: string;
  host_name: string;
  mdns: string;
  ip: string;
  port: number;
}

export interface PairClaimResponse {
  device_id: string;
  device_token: string;
  host: PairHostInfo;
}

export interface AuthMsg {
  t: "auth";
  token: string;
  v: typeof PROTOCOL_VERSION;
}

export interface AuthOkMsg {
  t: "auth_ok";
  host_name: string;
  os: HostPlatform;
}

export interface MouseMoveMsg {
  t: "m_move";
  dx: number;
  dy: number;
}

export interface MouseBtnMsg {
  t: "m_btn";
  btn: MouseButton;
  act: MouseButtonAction;
}

export interface MouseScrollMsg {
  t: "m_scroll";
  dx: number;
  dy: number;
}

export interface KeyTextMsg {
  t: "k_text";
  text: string;
}

export interface KeyPressMsg {
  t: "k_key";
  key: KeyName;
  mods?: ModKey[];
}

export interface MediaMsg {
  t: "media";
  cmd: MediaCmd;
}

export interface VolumeSetMsg {
  t: "vol_set";
  level?: number;
  mute?: boolean;
}

export interface StateMsg {
  t: "state";
  host: string;
  vol: number;
  mute: boolean;
}

export interface WindowMsg {
  t: "window";
  cmd: WindowCmd;
}

export interface PowerMsg {
  t: "power";
  cmd: PowerCmd;
}

export interface PowerAckMsg {
  t: "power_ack";
  cmd: PowerCmd;
}

export interface PingMsg {
  t: "ping";
  ts: number;
}

export interface PongMsg {
  t: "pong";
  ts: number;
}

export interface ErrorMsg {
  t: "error";
  code: string;
  msg: string;
}

export type ClientMsg =
  | AuthMsg
  | MouseMoveMsg
  | MouseBtnMsg
  | MouseScrollMsg
  | KeyTextMsg
  | KeyPressMsg
  | MediaMsg
  | VolumeSetMsg
  | WindowMsg
  | PowerMsg
  | PingMsg;

export type HostMsg = AuthOkMsg | StateMsg | PowerAckMsg | PongMsg | ErrorMsg;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isHostPlatform(value: unknown): value is HostPlatform {
  return value === "windows" || value === "macos" || value === "linux";
}

function isHostCapability(value: unknown): value is HostCapability {
  return value === "input" || value === "audio" || value === "power";
}

function isPowerCmd(value: unknown): value is PowerCmd {
  return value === "lock" || value === "sleep" || value === "shutdown";
}

export function createAuthMsg(token: string): AuthMsg {
  return {
    t: "auth",
    token,
    v: PROTOCOL_VERSION,
  };
}

export function createPingMsg(ts: number = Date.now()): PingMsg {
  return {
    t: "ping",
    ts: Math.round(ts),
  };
}

export function isHealthResponse(value: unknown): value is HealthResponse {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.ok === "boolean" &&
    typeof value.host_id === "string" &&
    typeof value.host_name === "string" &&
    typeof value.version === "number" &&
    Number.isFinite(value.version)
  );
}

export function isHostInfoResponse(value: unknown): value is HostInfoResponse {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.host_id === "string" &&
    value.host_id.length > 0 &&
    typeof value.host_name === "string" &&
    value.host_name.length > 0 &&
    isHostPlatform(value.os) &&
    typeof value.mdns === "string" &&
    typeof value.port === "number" &&
    Number.isInteger(value.port) &&
    value.port >= 1 &&
    value.port <= 65535 &&
    Array.isArray(value.capabilities) &&
    value.capabilities.every(isHostCapability)
  );
}

export function isPairHostInfo(value: unknown): value is PairHostInfo {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.host_id === "string" &&
    typeof value.host_name === "string" &&
    typeof value.mdns === "string" &&
    typeof value.ip === "string" &&
    typeof value.port === "number" &&
    Number.isInteger(value.port) &&
    value.port >= 1 &&
    value.port <= 65535
  );
}

export function isPairClaimResponse(value: unknown): value is PairClaimResponse {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.device_id === "string" &&
    value.device_id.length > 0 &&
    typeof value.device_token === "string" &&
    value.device_token.length > 0 &&
    isPairHostInfo(value.host)
  );
}

export function parseHostMsg(raw: string): HostMsg | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isRecord(parsed) || typeof parsed.t !== "string") {
    return null;
  }

  if (parsed.t === "auth_ok") {
    if (typeof parsed.host_name === "string" && isHostPlatform(parsed.os)) {
      return { t: "auth_ok", host_name: parsed.host_name, os: parsed.os };
    }
    return null;
  }

  if (parsed.t === "pong") {
    if (typeof parsed.ts === "number" && Number.isFinite(parsed.ts)) {
      return { t: "pong", ts: parsed.ts };
    }
    return null;
  }

  if (parsed.t === "state") {
    if (
      typeof parsed.host === "string" &&
      typeof parsed.vol === "number" &&
      Number.isFinite(parsed.vol) &&
      parsed.vol >= 0 &&
      parsed.vol <= 100 &&
      typeof parsed.mute === "boolean"
    ) {
      return {
        t: "state",
        host: parsed.host,
        vol: Math.round(parsed.vol),
        mute: parsed.mute,
      };
    }
    return null;
  }

  if (parsed.t === "power_ack") {
    if (isPowerCmd(parsed.cmd)) {
      return { t: "power_ack", cmd: parsed.cmd };
    }
    return null;
  }

  if (parsed.t === "error") {
    if (typeof parsed.code === "string" && typeof parsed.msg === "string") {
      return { t: "error", code: parsed.code, msg: parsed.msg };
    }
    return null;
  }

  return null;
}
