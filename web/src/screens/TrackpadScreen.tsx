import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { TrackpadFsm, type TouchPoint } from "../gestures/trackpadFsm";
import type {
  KeyName,
  ModKey,
  MouseButton,
  MouseButtonAction,
} from "../protocol/types";
import { KeyboardOverlay } from "./components/KeyboardOverlay";

export interface TrackpadScreenProps {
  connected: boolean;
  naturalScroll: boolean;
  onMove: (dx: number, dy: number) => void;
  onButton: (btn: MouseButton, act: MouseButtonAction) => void;
  onScroll: (dx: number, dy: number) => void;
  onText?: (text: string) => void;
  onKey?: (key: KeyName, mods?: ModKey[]) => void;
  keyboardOpen?: boolean;
  onKeyboardOpenChange?: (open: boolean) => void;
}

interface TouchListLike {
  readonly length: number;
  [index: number]: {
    readonly identifier: number;
    readonly clientX: number;
    readonly clientY: number;
  };
}

function extractTouchPoints(event: Event): TouchPoint[] {
  const changed = (event as Event & { changedTouches?: TouchListLike })
    .changedTouches;
  if (!changed || typeof changed.length !== "number") {
    return [];
  }
  const points: TouchPoint[] = [];
  for (let i = 0; i < changed.length; i += 1) {
    const touch = changed[i];
    if (touch) {
      points.push({
        id: touch.identifier,
        x: touch.clientX,
        y: touch.clientY,
      });
    }
  }
  return points;
}

export function TrackpadScreen({
  connected,
  naturalScroll,
  onMove,
  onButton,
  onScroll,
  onText,
  onKey,
  keyboardOpen: controlledKeyboardOpen,
  onKeyboardOpenChange,
}: TrackpadScreenProps) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const leftBtnRef = useRef<HTMLButtonElement | null>(null);
  const rightBtnRef = useRef<HTMLButtonElement | null>(null);
  const fsmRef = useRef<TrackpadFsm | null>(null);
  const heldButtonsRef = useRef<Set<MouseButton>>(new Set());

  const callbacksRef = useRef({ onMove, onButton, onScroll });
  callbacksRef.current = { onMove, onButton, onScroll };

  const [isDragging, setIsDragging] = useState(false);
  const [pressedButton, setPressedButton] = useState<MouseButton | null>(null);
  const [internalKeyboardOpen, setInternalKeyboardOpen] = useState(false);

  const isKeyboardOpen =
    controlledKeyboardOpen !== undefined
      ? controlledKeyboardOpen
      : internalKeyboardOpen;

  const setKeyboardOpen = useCallback(
    (next: boolean) => {
      if (controlledKeyboardOpen === undefined) {
        setInternalKeyboardOpen(next);
      }
      onKeyboardOpenChange?.(next);
    },
    [controlledKeyboardOpen, onKeyboardOpenChange],
  );

  const handleToggleKeyboard = useCallback(() => {
    setKeyboardOpen(!isKeyboardOpen);
  }, [isKeyboardOpen, setKeyboardOpen]);

  const handleCloseKeyboard = useCallback(() => {
    setKeyboardOpen(false);
  }, [setKeyboardOpen]);

  const handleKeyboardText = useCallback(
    (text: string) => {
      onText?.(text);
    },
    [onText],
  );

  const handleKeyboardKey = useCallback(
    (key: KeyName, mods?: ModKey[]) => {
      onKey?.(key, mods);
    },
    [onKey],
  );

  if (fsmRef.current === null) {
    fsmRef.current = new TrackpadFsm(
      {
        onMove: (dx, dy) => callbacksRef.current.onMove(dx, dy),
        onButton: (btn, act) => callbacksRef.current.onButton(btn, act),
        onScroll: (dx, dy) => callbacksRef.current.onScroll(dx, dy),
      },
      { naturalScroll },
    );
  }

  useEffect(() => {
    fsmRef.current?.updateConfig({ naturalScroll });
  }, [naturalScroll]);

  const releaseAllTactileButtons = useCallback(() => {
    if (heldButtonsRef.current.size === 0) {
      return;
    }
    for (const btn of heldButtonsRef.current) {
      callbacksRef.current.onButton(btn, "up");
    }
    heldButtonsRef.current.clear();
    setPressedButton(null);
  }, []);

  useEffect(() => {
    if (!connected) {
      fsmRef.current?.onTouchCancel();
      setIsDragging(false);
      releaseAllTactileButtons();
    }
  }, [connected, releaseAllTactileButtons]);

  useEffect(() => {
    const surface = surfaceRef.current;
    const fsm = fsmRef.current;
    if (!surface || !fsm) {
      return;
    }

    const syncDragBadge = () => {
      setIsDragging(fsm.getState() === "dragging");
    };

    const handleTouchStart = (event: Event) => {
      event.preventDefault();
      fsm.onTouchStart(extractTouchPoints(event), performance.now());
      syncDragBadge();
    };

    const handleTouchMove = (event: Event) => {
      event.preventDefault();
      fsm.onTouchMove(extractTouchPoints(event), performance.now());
      syncDragBadge();
    };

    const handleTouchEnd = (event: Event) => {
      event.preventDefault();
      fsm.onTouchEnd(extractTouchPoints(event), performance.now());
      syncDragBadge();
    };

    const handleTouchCancel = (event: Event) => {
      event.preventDefault();
      fsm.onTouchCancel();
      syncDragBadge();
    };

    const listenerOptions: AddEventListenerOptions = { passive: false };
    surface.addEventListener("touchstart", handleTouchStart, listenerOptions);
    surface.addEventListener("touchmove", handleTouchMove, listenerOptions);
    surface.addEventListener("touchend", handleTouchEnd, listenerOptions);
    surface.addEventListener("touchcancel", handleTouchCancel, listenerOptions);

    return () => {
      surface.removeEventListener("touchstart", handleTouchStart);
      surface.removeEventListener("touchmove", handleTouchMove);
      surface.removeEventListener("touchend", handleTouchEnd);
      surface.removeEventListener("touchcancel", handleTouchCancel);
      fsm.onTouchCancel();
      releaseAllTactileButtons();
    };
  }, [releaseAllTactileButtons]);

  const handleButtonDown = useCallback((btn: MouseButton, event: Event) => {
    event.preventDefault();
    if (heldButtonsRef.current.has(btn)) {
      return;
    }
    heldButtonsRef.current.add(btn);
    setPressedButton(btn);
    callbacksRef.current.onButton(btn, "down");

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
  }, []);

  const handleButtonUp = useCallback((btn: MouseButton, event: Event) => {
    event.preventDefault();
    if (!heldButtonsRef.current.has(btn)) {
      return;
    }
    heldButtonsRef.current.delete(btn);
    setPressedButton((current) => (current === btn ? null : current));
    callbacksRef.current.onButton(btn, "up");
  }, []);

  const handleButtonKeyClick = useCallback((btn: MouseButton, event: MouseEvent) => {
    // Only handle keyboard-triggered clicks (pointer clicks already sent down/up).
    if (event.detail === 0) {
      callbacksRef.current.onButton(btn, "click");
    }
  }, []);

  useEffect(() => {
    const entries: Array<[HTMLButtonElement | null, MouseButton]> = [
      [leftBtnRef.current, "left"],
      [rightBtnRef.current, "right"],
    ];

    const cleanups: Array<() => void> = [];
    for (const [el, btn] of entries) {
      if (!el) {
        continue;
      }
      const onDown = (event: Event) => {
        if (el.disabled) {
          return;
        }
        handleButtonDown(btn, event);
      };
      const onUp = (event: Event) => {
        handleButtonUp(btn, event);
      };
      el.addEventListener("pointerdown", onDown, { passive: false });
      el.addEventListener("pointerup", onUp, { passive: false });
      el.addEventListener("pointercancel", onUp, { passive: false });
      cleanups.push(() => {
        el.removeEventListener("pointerdown", onDown);
        el.removeEventListener("pointerup", onUp);
        el.removeEventListener("pointercancel", onUp);
      });
    }

    return () => {
      for (const cleanup of cleanups) {
        cleanup();
      }
    };
  }, [handleButtonDown, handleButtonUp]);

  const preventContextMenu = useCallback((event: Event) => {
    event.preventDefault();
  }, []);

  return (
    <main class="trackpad-layout">
      <div class="trackpad-stage">
        <div
          ref={surfaceRef}
          class={`trackpad-surface${isDragging ? " trackpad-surface--dragging" : ""}`}
          data-testid="trackpad-surface"
          role="application"
          aria-label="Multi-touch trackpad surface"
          onContextMenu={preventContextMenu}
        >
          <div class="trackpad-hint" aria-hidden="true">
            {!connected
              ? "Reconnecting to host..."
              : isDragging
                ? "Dragging"
                : "1-finger tap · 2-finger right-click & scroll"}
          </div>
        </div>

        <button
          type="button"
          class={`keyboard-fab${isKeyboardOpen ? " keyboard-fab--active" : ""}`}
          data-testid="keyboard-toggle-btn"
          aria-label={isKeyboardOpen ? "Hide keyboard" : "Show keyboard"}
          aria-pressed={isKeyboardOpen ? "true" : "false"}
          onClick={handleToggleKeyboard}
        >
          Keyboard
        </button>
      </div>

      <KeyboardOverlay
        open={isKeyboardOpen}
        connected={connected}
        onText={handleKeyboardText}
        onKey={handleKeyboardKey}
        onClose={handleCloseKeyboard}
      />

      <div class="click-bar" role="group" aria-label="Mouse click buttons">
        <button
          ref={leftBtnRef}
          type="button"
          class={`click-btn${pressedButton === "left" ? " click-btn--active" : ""}`}
          data-testid="left-click-btn"
          disabled={!connected}
          onClick={(event) => handleButtonKeyClick("left", event)}
          onContextMenu={preventContextMenu}
        >
          Left
        </button>

        <button
          ref={rightBtnRef}
          type="button"
          class={`click-btn${pressedButton === "right" ? " click-btn--active" : ""}`}
          data-testid="right-click-btn"
          disabled={!connected}
          onClick={(event) => handleButtonKeyClick("right", event)}
          onContextMenu={preventContextMenu}
        >
          Right
        </button>
      </div>
    </main>
  );
}
