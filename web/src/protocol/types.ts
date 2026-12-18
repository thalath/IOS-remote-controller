export const PROTOCOL_VERSION = 1 as const;

export interface HealthResponse {
  ok: boolean;
  host_id: string;
  host_name: string;
  version: number;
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

export type ClientMsg = PingMsg;
export type HostMsg = PongMsg | ErrorMsg;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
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

  if (parsed.t === "pong") {
    if (typeof parsed.ts === "number" && Number.isFinite(parsed.ts)) {
      return { t: "pong", ts: parsed.ts };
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
