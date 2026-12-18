import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { KeyName, ModKey, PowerCmd, WindowCmd } from "../protocol/types";
import type { PowerAckState } from "../services/wsClient";
import { ConfirmModal } from "./components/ConfirmModal";

export const DPAD_REPEAT_DELAY_MS = 350;
export const DPAD_REPEAT_INTERVAL_MS = 100;
export const POWER_ACK_BANNER_MS = 4000;

type DpadDirection = "up" | "down" | "left" | "right";
type GuardedPowerCmd = "sleep" | "shutdown";

export interface PowerNavScreenProps {
  connected: boolean;
  hostDisplayName: string;
  lastPowerAck: PowerAckState | null;
  onKey: (key: KeyName, mods?: ModKey[]) => void;
  onWindow: (cmd: WindowCmd) => void;
  onPower: (cmd: PowerCmd) => void;
  repeatDelayMs?: number;
  repeatIntervalMs?: number;
  powerAckBannerMs?: number;
}

function formatPowerAckMessage(cmd: PowerCmd, hostDisplayName: string): string {
  switch (cmd) {
    case "lock":
      return `Lock command sent to ${hostDisplayName}.`;
    case "sleep":
      return `Sleep command sent to ${hostDisplayName}.`;
    case "shutdown":
      return `Shutdown command sent to ${hostDisplayName}.`;
  }
}

export function PowerNavScreen({
  connected,
  hostDisplayName,
  lastPowerAck,
  onKey,
  onWindow,
  onPower,
  repeatDelayMs = DPAD_REPEAT_DELAY_MS,
  repeatIntervalMs = DPAD_REPEAT_INTERVAL_MS,
  powerAckBannerMs = POWER_ACK_BANNER_MS,
}: PowerNavScreenProps) {
  const [altTabActive, setAltTabActive] = useState(false);
  const [pendingPower, setPendingPower] = useState<GuardedPowerCmd | null>(null);
  const [activeDpadDir, setActiveDpadDir] = useState<DpadDirection | null>(null);
  const [visibleAck, setVisibleAck] = useState<PowerAckState | null>(null);

  const upBtnRef = useRef<HTMLButtonElement | null>(null);
  const downBtnRef = useRef<HTMLButtonElement | null>(null);
  const leftBtnRef = useRef<HTMLButtonElement | null>(null);
  const rightBtnRef = useRef<HTMLButtonElement | null>(null);

  const connectedRef = useRef(connected);
  connectedRef.current = connected;

  const altTabActiveRef = useRef(altTabActive);
  altTabActiveRef.current = altTabActive;

  const callbacksRef = useRef({ onKey, onWindow, onPower });
  callbacksRef.current = { onKey, onWindow, onPower };

  const activeDpadDirRef = useRef<DpadDirection | null>(null);
  const repeatDelayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const repeatIntervalTimerRef = useRef<ReturnType<typeof setInterval> | null>(
    null,
  );
  const ackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopDpadRepeat = useCallback(() => {
    if (repeatDelayTimerRef.current !== null) {
      globalThis.clearTimeout(repeatDelayTimerRef.current);
      repeatDelayTimerRef.current = null;
    }
    if (repeatIntervalTimerRef.current !== null) {
      globalThis.clearInterval(repeatIntervalTimerRef.current);
      repeatIntervalTimerRef.current = null;
    }
    if (activeDpadDirRef.current !== null) {
      activeDpadDirRef.current = null;
      setActiveDpadDir(null);
    }
  }, []);

  const startDpadRepeat = useCallback(
    (dir: DpadDirection, event: Event) => {
      event.preventDefault();
      if (!connectedRef.current) {
        return;
      }

      stopDpadRepeat();
      activeDpadDirRef.current = dir;
      setActiveDpadDir(dir);
      callbacksRef.current.onKey(dir);

      const target = event.currentTarget as HTMLElement | null;
      const pointerId = (event as Event & { pointerId?: number }).pointerId;
      if (
        target &&
        typeof pointerId === "number" &&
        typeof target.setPointerCapture === "function"
      ) {
        try {
          target.setPointerCapture(pointerId);
        } catch {
          // Ignore synthetic or unsupported pointer capture calls.
        }
      }

      repeatDelayTimerRef.current = globalThis.setTimeout(() => {
        repeatDelayTimerRef.current = null;
        if (!connectedRef.current || activeDpadDirRef.current !== dir) {
          stopDpadRepeat();
          return;
        }
        callbacksRef.current.onKey(dir);
        repeatIntervalTimerRef.current = globalThis.setInterval(() => {
          if (!connectedRef.current || activeDpadDirRef.current !== dir) {
            stopDpadRepeat();
            return;
          }
          callbacksRef.current.onKey(dir);
        }, repeatIntervalMs);
      }, repeatDelayMs);
    },
    [repeatDelayMs, repeatIntervalMs, stopDpadRepeat],
  );

  // Attach native pointer listeners on D-Pad arrows for reliable iOS Safari & jsdom press-and-hold.
  useEffect(() => {
    const entries: Array<[HTMLButtonElement | null, DpadDirection]> = [
      [upBtnRef.current, "up"],
      [downBtnRef.current, "down"],
      [leftBtnRef.current, "left"],
      [rightBtnRef.current, "right"],
    ];

    const cleanups: Array<() => void> = [];
    for (const [el, dir] of entries) {
      if (!el) {
        continue;
      }
      const onDown = (event: Event) => {
        if (el.disabled) {
          return;
        }
        startDpadRepeat(dir, event);
      };
      const onRelease = (event: Event) => {
        event.preventDefault();
        stopDpadRepeat();
      };
      el.addEventListener("pointerdown", onDown, { passive: false });
      el.addEventListener("pointerup", onRelease, { passive: false });
      el.addEventListener("pointercancel", onRelease, { passive: false });
      cleanups.push(() => {
        el.removeEventListener("pointerdown", onDown);
        el.removeEventListener("pointerup", onRelease);
        el.removeEventListener("pointercancel", onRelease);
      });
    }

    const handleGlobalRelease = () => {
      stopDpadRepeat();
    };
    window.addEventListener("pointerup", handleGlobalRelease);
    window.addEventListener("pointercancel", handleGlobalRelease);
    window.addEventListener("blur", handleGlobalRelease);

    return () => {
      for (const cleanup of cleanups) {
        cleanup();
      }
      window.removeEventListener("pointerup", handleGlobalRelease);
      window.removeEventListener("pointercancel", handleGlobalRelease);
      window.removeEventListener("blur", handleGlobalRelease);
    };
  }, [startDpadRepeat, stopDpadRepeat]);

  // Cancel active repeat, Alt+Tab UI state, and open power modal on disconnect.
  useEffect(() => {
    if (!connected) {
      stopDpadRepeat();
      setAltTabActive(false);
      setPendingPower(null);
    }
  }, [connected, stopDpadRepeat]);

  // Display brief confirmation status whenever a new power_ack arrives.
  useEffect(() => {
    if (ackTimerRef.current !== null) {
      globalThis.clearTimeout(ackTimerRef.current);
      ackTimerRef.current = null;
    }

    if (!lastPowerAck) {
      setVisibleAck(null);
      return;
    }

    setVisibleAck(lastPowerAck);
    ackTimerRef.current = globalThis.setTimeout(() => {
      ackTimerRef.current = null;
      setVisibleAck(null);
    }, powerAckBannerMs);

    return () => {
      if (ackTimerRef.current !== null) {
        globalThis.clearTimeout(ackTimerRef.current);
        ackTimerRef.current = null;
      }
    };
  }, [lastPowerAck, powerAckBannerMs]);

  // Always clean up timers and release Alt+Tab safely if unmounted mid-session.
  useEffect(() => {
    return () => {
      stopDpadRepeat();
      if (ackTimerRef.current !== null) {
        globalThis.clearTimeout(ackTimerRef.current);
        ackTimerRef.current = null;
      }
      if (altTabActiveRef.current && connectedRef.current) {
        callbacksRef.current.onWindow("alt_tab_commit");
      }
    };
  }, [stopDpadRepeat]);

  const handleDirectionalKeyClick = useCallback(
    (dir: DpadDirection, event: MouseEvent) => {
      // Only handle keyboard / programmatic clicks (pointer taps already fired on pointerdown).
      if (event.detail === 0 && connectedRef.current) {
        callbacksRef.current.onKey(dir);
      }
    },
    [],
  );

  const handleSingleKey = useCallback((key: KeyName) => {
    if (!connectedRef.current) {
      return;
    }
    callbacksRef.current.onKey(key);
  }, []);

  const handleAltTabTrigger = useCallback(() => {
    if (!connectedRef.current) {
      return;
    }
    if (altTabActiveRef.current) {
      callbacksRef.current.onWindow("alt_tab_next");
      return;
    }
    setAltTabActive(true);
    callbacksRef.current.onWindow("alt_tab_start");
  }, []);

  const handleAltTabNext = useCallback(() => {
    if (!connectedRef.current) {
      return;
    }
    callbacksRef.current.onWindow("alt_tab_next");
  }, []);

  const handleAltTabCommit = useCallback(() => {
    if (!connectedRef.current) {
      return;
    }
    setAltTabActive(false);
    callbacksRef.current.onWindow("alt_tab_commit");
  }, []);

  const handleWindowShortcut = useCallback(
    (cmd: Exclude<WindowCmd, "alt_tab_start" | "alt_tab_next" | "alt_tab_commit">) => {
      if (!connectedRef.current) {
        return;
      }
      callbacksRef.current.onWindow(cmd);
    },
    [],
  );

  const handleLock = useCallback(() => {
    if (!connectedRef.current) {
      return;
    }
    callbacksRef.current.onPower("lock");
  }, []);

  const handleRequestGuardedPower = useCallback((cmd: GuardedPowerCmd) => {
    if (!connectedRef.current) {
      return;
    }
    setPendingPower(cmd);
  }, []);

  const handleCancelPower = useCallback(() => {
    setPendingPower(null);
  }, []);

  const handleConfirmPower = useCallback(() => {
    if (!pendingPower || !connectedRef.current) {
      setPendingPower(null);
      return;
    }
    const confirmedCmd = pendingPower;
    setPendingPower(null);
    callbacksRef.current.onPower(confirmedCmd);
  }, [pendingPower]);

  const preventContextMenu = useCallback((event: Event) => {
    event.preventDefault();
  }, []);

  const modalTitle =
    pendingPower === "shutdown"
      ? `Shut down ${hostDisplayName}?`
      : pendingPower === "sleep"
        ? `Put ${hostDisplayName} to sleep?`
        : "";
  const modalDescription =
    pendingPower === "shutdown"
      ? "This will power off the PC and end your remote session."
      : pendingPower === "sleep"
        ? "This will put the PC to sleep and disconnect the remote."
        : undefined;
  const modalConfirmLabel =
    pendingPower === "shutdown" ? "Confirm Shutdown" : "Confirm Sleep";

  return (
    <main class="power-nav-layout" data-testid="power-nav-screen">
      {visibleAck && (
        <div
          class="power-ack-banner"
          data-testid="power-ack-status"
          role="status"
          aria-live="polite"
        >
          {formatPowerAckMessage(visibleAck.cmd, hostDisplayName)}
        </div>
      )}

      <div class="power-nav-controls">
        <section class="nav-card" aria-label="Window shortcuts">
          <div class="nav-card__head">
            <h2 class="nav-card__title">Windows</h2>
          </div>

          <div class="shortcut-grid">
            <button
              type="button"
              class={`shortcut-btn${altTabActive ? " shortcut-btn--active" : ""}`}
              data-testid="win-btn-alt-tab"
              aria-pressed={altTabActive ? "true" : "false"}
              disabled={!connected}
              onClick={handleAltTabTrigger}
            >
              Alt+Tab
            </button>

            <button
              type="button"
              class="shortcut-btn"
              data-testid="win-btn-show-desktop"
              disabled={!connected}
              onClick={() => handleWindowShortcut("show_desktop")}
            >
              Show Desktop
            </button>

            <button
              type="button"
              class="shortcut-btn"
              data-testid="win-btn-fullscreen"
              disabled={!connected}
              onClick={() => handleWindowShortcut("fullscreen")}
            >
              Fullscreen
            </button>

            <button
              type="button"
              class="shortcut-btn shortcut-btn--warn"
              data-testid="win-btn-close-window"
              disabled={!connected}
              onClick={() => handleWindowShortcut("close_window")}
            >
              Close Window
            </button>
          </div>

          {altTabActive && (
            <div
              class="alt-tab-bar"
              data-testid="alt-tab-bar"
              role="group"
              aria-label="Alt+Tab switcher controls"
            >
              <span class="alt-tab-bar__label">Switching apps</span>
              <div class="alt-tab-bar__actions">
                <button
                  type="button"
                  class="btn btn-secondary alt-tab-btn"
                  data-testid="win-btn-alt-tab-next"
                  disabled={!connected}
                  onClick={handleAltTabNext}
                >
                  Next
                </button>
                <button
                  type="button"
                  class="btn btn-primary alt-tab-btn"
                  data-testid="win-btn-alt-tab-commit"
                  disabled={!connected}
                  onClick={handleAltTabCommit}
                >
                  Done
                </button>
              </div>
            </div>
          )}
        </section>

        <section class="nav-card" aria-label="Power actions">
          <div class="nav-card__head">
            <h2 class="nav-card__title">Power</h2>
          </div>

          <div class="power-grid">
            <button
              type="button"
              class="power-btn"
              data-testid="power-btn-lock"
              disabled={!connected}
              onClick={handleLock}
            >
              Lock
            </button>

            <button
              type="button"
              class="power-btn power-btn--warn"
              data-testid="power-btn-sleep"
              disabled={!connected}
              onClick={() => handleRequestGuardedPower("sleep")}
            >
              Sleep
            </button>

            <button
              type="button"
              class="power-btn power-btn--danger"
              data-testid="power-btn-shutdown"
              disabled={!connected}
              onClick={() => handleRequestGuardedPower("shutdown")}
            >
              Shutdown
            </button>
          </div>
        </section>
      </div>

      <section class="dpad-section" aria-label="Couch D-Pad">
        <div class="dpad-cross" role="group" aria-label="Directional navigation">
          <button
            ref={upBtnRef}
            type="button"
            class={`dpad-btn dpad-btn--up${activeDpadDir === "up" ? " dpad-btn--active" : ""}`}
            data-testid="dpad-up"
            aria-label="Up"
            disabled={!connected}
            onClick={(event) => handleDirectionalKeyClick("up", event)}
            onContextMenu={preventContextMenu}
          >
            ▲
          </button>

          <button
            ref={leftBtnRef}
            type="button"
            class={`dpad-btn dpad-btn--left${activeDpadDir === "left" ? " dpad-btn--active" : ""}`}
            data-testid="dpad-left"
            aria-label="Left"
            disabled={!connected}
            onClick={(event) => handleDirectionalKeyClick("left", event)}
            onContextMenu={preventContextMenu}
          >
            ◀
          </button>

          <button
            type="button"
            class="dpad-btn dpad-btn--ok"
            data-testid="dpad-ok"
            aria-label="OK"
            disabled={!connected}
            onClick={() => handleSingleKey("enter")}
          >
            OK
          </button>

          <button
            ref={rightBtnRef}
            type="button"
            class={`dpad-btn dpad-btn--right${activeDpadDir === "right" ? " dpad-btn--active" : ""}`}
            data-testid="dpad-right"
            aria-label="Right"
            disabled={!connected}
            onClick={(event) => handleDirectionalKeyClick("right", event)}
            onContextMenu={preventContextMenu}
          >
            ▶
          </button>

          <button
            ref={downBtnRef}
            type="button"
            class={`dpad-btn dpad-btn--down${activeDpadDir === "down" ? " dpad-btn--active" : ""}`}
            data-testid="dpad-down"
            aria-label="Down"
            disabled={!connected}
            onClick={(event) => handleDirectionalKeyClick("down", event)}
            onContextMenu={preventContextMenu}
          >
            ▼
          </button>
        </div>

        <button
          type="button"
          class="dpad-back-btn"
          data-testid="dpad-back"
          aria-label="Back"
          disabled={!connected}
          onClick={() => handleSingleKey("escape")}
        >
          Back
        </button>
      </section>

      <ConfirmModal
        open={pendingPower !== null}
        title={modalTitle}
        description={modalDescription}
        confirmLabel={modalConfirmLabel}
        tone={pendingPower === "sleep" ? "warn" : "danger"}
        onCancel={handleCancelPower}
        onConfirm={handleConfirmPower}
      />
    </main>
  );
}
