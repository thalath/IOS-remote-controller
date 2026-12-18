import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import {
  type HealthResponse,
  createPingMsg,
  isHealthResponse,
  parseHostMsg,
} from "./protocol/types";
import { getUserPrefs } from "./services/hostStore";

type ConnectionStatus = "connecting" | "connected" | "disconnected";

function buildWebSocketUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/ws/v1`;
}

function formatStatusLabel(status: ConnectionStatus): string {
  if (status === "connected") {
    return "Connected";
  }
  if (status === "connecting") {
    return "Connecting";
  }
  return "Disconnected";
}

export function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [wsStatus, setWsStatus] = useState<ConnectionStatus>("connecting");
  const [wsError, setWsError] = useState<string | null>(null);
  const [rttMs, setRttMs] = useState<number | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const pendingPingsRef = useRef<Map<number, number>>(new Map());
  const lastPingTsRef = useRef<number>(0);

  const loadHealth = useCallback(async (signal?: AbortSignal) => {
    try {
      setHealthError(null);
      const response = await fetch("/api/v1/health", { signal });
      if (!response.ok) {
        setHealthError(`Host health check failed (HTTP ${response.status})`);
        return;
      }
      const data: unknown = await response.json();
      if (!isHealthResponse(data)) {
        setHealthError("Unexpected health payload from host");
        return;
      }
      setHealth(data);
    } catch (error: unknown) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      setHealthError("Unable to reach host /api/v1/health");
    }
  }, []);

  const connectSocket = useCallback(() => {
    const existing = wsRef.current;
    if (existing) {
      wsRef.current = null;
      existing.close();
    }

    pendingPingsRef.current.clear();
    setWsError(null);
    setWsStatus("connecting");

    const socket = new WebSocket(buildWebSocketUrl());
    wsRef.current = socket;

    socket.onopen = () => {
      if (wsRef.current !== socket) {
        return;
      }
      setWsStatus("connected");
    };

    socket.onmessage = (event: MessageEvent) => {
      if (wsRef.current !== socket) {
        return;
      }
      if (typeof event.data !== "string") {
        return;
      }
      const msg = parseHostMsg(event.data);
      if (!msg) {
        return;
      }
      if (msg.t === "pong") {
        const startedAt = pendingPingsRef.current.get(msg.ts);
        if (startedAt !== undefined) {
          pendingPingsRef.current.delete(msg.ts);
          const measured = Math.max(0, performance.now() - startedAt);
          setRttMs(Math.round(measured * 10) / 10);
        }
        return;
      }
      setWsError(msg.msg);
    };

    socket.onerror = () => {
      if (wsRef.current !== socket) {
        return;
      }
      setWsError("WebSocket connection error");
    };

    socket.onclose = () => {
      if (wsRef.current !== socket) {
        return;
      }
      wsRef.current = null;
      pendingPingsRef.current.clear();
      setWsStatus("disconnected");
    };
  }, []);

  useEffect(() => {
    getUserPrefs();

    const controller = new AbortController();
    void loadHealth(controller.signal);
    connectSocket();

    return () => {
      controller.abort();
      const active = wsRef.current;
      wsRef.current = null;
      pendingPingsRef.current.clear();
      if (active) {
        active.close();
      }
    };
  }, [connectSocket, loadHealth]);

  const handlePing = useCallback(() => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }

    const now = Date.now();
    const ts = now <= lastPingTsRef.current ? lastPingTsRef.current + 1 : now;
    lastPingTsRef.current = ts;

    pendingPingsRef.current.set(ts, performance.now());
    setWsError(null);
    socket.send(JSON.stringify(createPingMsg(ts)));
  }, []);

  const handleReconnect = useCallback(() => {
    void loadHealth();
    connectSocket();
  }, [connectSocket, loadHealth]);

  const errorMessage = healthError ?? wsError;

  return (
    <div class="app-shell">
      <header class="top-bar">
        <h1 class="host-title">{health?.host_name ?? "Universal PC Remote"}</h1>
        <span
          class={`status-pill status-pill--${wsStatus}`}
          role="status"
          aria-live="polite"
        >
          <span class="status-dot" aria-hidden="true" />
          {formatStatusLabel(wsStatus)}
        </span>
      </header>

      <main class="main-content">
        <section class="status-card" aria-label="Host connection status">
          <div class="latency-block">
            <div class="latency-label">WebSocket RTT</div>
            <div class="latency-value" data-testid="rtt-value">
              {rttMs === null ? "-- ms" : `${rttMs.toFixed(1)} ms`}
            </div>
          </div>

          <dl class="meta-list">
            <dt>Host</dt>
            <dd>{health?.host_name ?? "Loading..."}</dd>
            <dt>Host ID</dt>
            <dd>{health?.host_id ?? "—"}</dd>
            <dt>Protocol</dt>
            <dd>{health ? `v${health.version}` : "—"}</dd>
          </dl>

          {errorMessage && (
            <div class="error-banner" role="alert">
              {errorMessage}
            </div>
          )}
        </section>

        <div class="actions">
          <button
            type="button"
            class="btn btn-primary"
            onClick={handlePing}
            disabled={wsStatus !== "connected"}
          >
            Ping
          </button>

          {wsStatus === "disconnected" && (
            <button
              type="button"
              class="btn btn-secondary"
              onClick={handleReconnect}
            >
              Reconnect
            </button>
          )}
        </div>
      </main>
    </div>
  );
}
