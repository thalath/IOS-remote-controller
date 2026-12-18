import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { MediaCmd } from "../protocol/types";
import type { AudioState } from "../services/wsClient";

export const VOLUME_THROTTLE_MS = 50;
export const VOLUME_SETTLE_MS = 300;

export interface MediaScreenProps {
  connected: boolean;
  audio: AudioState | null;
  onMedia: (cmd: MediaCmd) => void;
  onVolume: (update: { level?: number; mute?: boolean }) => void;
  throttleMs?: number;
  settleMs?: number;
}

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function MediaScreen({
  connected,
  audio,
  onMedia,
  onVolume,
  throttleMs = VOLUME_THROTTLE_MS,
  settleMs = VOLUME_SETTLE_MS,
}: MediaScreenProps) {
  const [displayedVol, setDisplayedVol] = useState<number | null>(() =>
    audio ? clampVolume(audio.vol) : null,
  );
  const [isDragging, setIsDragging] = useState(false);

  const sliderRef = useRef<HTMLInputElement | null>(null);
  const connectedRef = useRef(connected);
  connectedRef.current = connected;

  const latestAudioRef = useRef<AudioState | null>(audio);
  latestAudioRef.current = audio;

  const callbacksRef = useRef({ onMedia, onVolume });
  callbacksRef.current = { onMedia, onVolume };

  const isDraggingRef = useRef(false);
  const dragMovedRef = useRef(false);
  const isSettlingRef = useRef(false);
  const latestLocalVolRef = useRef<number | null>(displayedVol);
  const lastSentAtRef = useRef<number | null>(null);
  const lastSentLevelRef = useRef<number | null>(null);
  const pendingLevelRef = useRef<number | null>(null);
  const throttleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearThrottleTimer = useCallback(() => {
    if (throttleTimerRef.current !== null) {
      globalThis.clearTimeout(throttleTimerRef.current);
      throttleTimerRef.current = null;
    }
  }, []);

  const clearSettleTimer = useCallback(() => {
    if (settleTimerRef.current !== null) {
      globalThis.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);

  const emitVolumeLevel = useCallback((level: number) => {
    if (!connectedRef.current) {
      return;
    }
    lastSentAtRef.current = Date.now();
    lastSentLevelRef.current = level;
    pendingLevelRef.current = null;
    callbacksRef.current.onVolume({ level });
  }, []);

  const startSettleWindow = useCallback(() => {
    clearSettleTimer();
    isSettlingRef.current = true;
    settleTimerRef.current = globalThis.setTimeout(() => {
      settleTimerRef.current = null;
      isSettlingRef.current = false;
      if (!isDraggingRef.current) {
        const remote = latestAudioRef.current;
        if (remote !== null) {
          const nextVol = clampVolume(remote.vol);
          latestLocalVolRef.current = nextVol;
          setDisplayedVol(nextVol);
        }
      }
    }, settleMs);
  }, [clearSettleTimer, settleMs]);

  const scheduleThrottledSend = useCallback(
    (level: number) => {
      const now = Date.now();
      const lastSentAt = lastSentAtRef.current;
      const elapsed = lastSentAt === null ? throttleMs : now - lastSentAt;

      if (elapsed >= throttleMs) {
        clearThrottleTimer();
        emitVolumeLevel(level);
        return;
      }

      pendingLevelRef.current = level;
      if (throttleTimerRef.current === null) {
        const remaining = Math.max(0, throttleMs - elapsed);
        throttleTimerRef.current = globalThis.setTimeout(() => {
          throttleTimerRef.current = null;
          const pending = pendingLevelRef.current;
          if (pending === null || !connectedRef.current) {
            pendingLevelRef.current = null;
            return;
          }
          if (pending !== lastSentLevelRef.current) {
            emitVolumeLevel(pending);
          } else {
            pendingLevelRef.current = null;
          }
        }, remaining);
      }
    },
    [clearThrottleTimer, emitVolumeLevel, throttleMs],
  );

  // Sync inbound host audio volume whenever idle (not dragging and not settling).
  useEffect(() => {
    if (isDraggingRef.current || isSettlingRef.current) {
      return;
    }
    const nextVol = audio ? clampVolume(audio.vol) : null;
    latestLocalVolRef.current = nextVol;
    setDisplayedVol(nextVol);
  }, [audio]);

  // Reset active drag and cancel pending timers if connection drops.
  useEffect(() => {
    if (!connected) {
      isDraggingRef.current = false;
      dragMovedRef.current = false;
      isSettlingRef.current = false;
      pendingLevelRef.current = null;
      setIsDragging(false);
      clearThrottleTimer();
      clearSettleTimer();
    }
  }, [clearSettleTimer, clearThrottleTimer, connected]);

  // Always clear timers on unmount.
  useEffect(() => {
    return () => {
      clearThrottleTimer();
      clearSettleTimer();
    };
  }, [clearSettleTimer, clearThrottleTimer]);

  const handleDragStart = useCallback(() => {
    if (!connectedRef.current || isDraggingRef.current) {
      return;
    }
    isDraggingRef.current = true;
    dragMovedRef.current = false;
    isSettlingRef.current = false;
    lastSentAtRef.current = null;
    lastSentLevelRef.current = null;
    pendingLevelRef.current = null;
    clearThrottleTimer();
    clearSettleTimer();
    setIsDragging(true);
  }, [clearSettleTimer, clearThrottleTimer]);

  const handleDragEnd = useCallback(() => {
    if (!isDraggingRef.current) {
      return;
    }
    isDraggingRef.current = false;
    setIsDragging(false);
    clearThrottleTimer();

    const moved = dragMovedRef.current;
    dragMovedRef.current = false;

    const finalLevel = pendingLevelRef.current ?? latestLocalVolRef.current;
    pendingLevelRef.current = null;

    if (moved) {
      if (
        connectedRef.current &&
        finalLevel !== null &&
        finalLevel !== lastSentLevelRef.current
      ) {
        emitVolumeLevel(finalLevel);
      }
      startSettleWindow();
    } else if (!isSettlingRef.current) {
      const remote = latestAudioRef.current;
      if (remote !== null) {
        const nextVol = clampVolume(remote.vol);
        latestLocalVolRef.current = nextVol;
        setDisplayedVol(nextVol);
      }
    }
  }, [clearThrottleTimer, emitVolumeLevel, startSettleWindow]);

  // Attach drag lifecycle listeners directly to avoid Preact/jsdom pointer event casing differences
  // and ensure release is always observed even if the finger lifts outside the slider track.
  useEffect(() => {
    const slider = sliderRef.current;
    if (!slider) {
      return;
    }

    const startEvents = ["pointerdown", "touchstart", "mousedown"] as const;
    const endEvents = [
      "pointerup",
      "pointercancel",
      "touchend",
      "touchcancel",
      "mouseup",
    ] as const;

    for (const eventName of startEvents) {
      slider.addEventListener(eventName, handleDragStart);
    }
    for (const eventName of endEvents) {
      slider.addEventListener(eventName, handleDragEnd);
      window.addEventListener(eventName, handleDragEnd);
    }

    return () => {
      for (const eventName of startEvents) {
        slider.removeEventListener(eventName, handleDragStart);
      }
      for (const eventName of endEvents) {
        slider.removeEventListener(eventName, handleDragEnd);
        window.removeEventListener(eventName, handleDragEnd);
      }
    };
  }, [handleDragEnd, handleDragStart]);

  const handleSliderInput = useCallback(
    (event: Event) => {
      if (!connectedRef.current) {
        return;
      }
      const input = event.currentTarget as HTMLInputElement;
      const level = clampVolume(Number(input.value));
      latestLocalVolRef.current = level;
      setDisplayedVol(level);

      if (isDraggingRef.current) {
        dragMovedRef.current = true;
        scheduleThrottledSend(level);
      } else {
        clearThrottleTimer();
        emitVolumeLevel(level);
        startSettleWindow();
      }
    },
    [
      clearThrottleTimer,
      emitVolumeLevel,
      scheduleThrottledSend,
      startSettleWindow,
    ],
  );

  const handleMediaClick = useCallback((cmd: MediaCmd) => {
    if (!connectedRef.current) {
      return;
    }
    callbacksRef.current.onMedia(cmd);
  }, []);

  const isMuted = audio?.mute ?? false;

  const handleMuteToggle = useCallback(() => {
    if (!connectedRef.current) {
      return;
    }
    const currentMuted = latestAudioRef.current?.mute ?? false;
    callbacksRef.current.onVolume({ mute: !currentMuted });
  }, []);

  const sliderValue = displayedVol ?? 0;
  const readoutText = displayedVol === null ? "--%" : `${displayedVol}%`;

  return (
    <main class="media-layout" data-testid="media-screen">
      <section class="media-transport" aria-label="Media playback controls">
        <div class="media-transport__primary">
          <button
            type="button"
            class="media-btn media-btn--transport"
            data-testid="media-btn-prev"
            aria-label="Previous track"
            disabled={!connected}
            onClick={() => handleMediaClick("prev")}
          >
            <span class="media-btn__icon" aria-hidden="true">
              ⏮
            </span>
            <span class="media-btn__label">Prev</span>
          </button>

          <button
            type="button"
            class="media-btn media-btn--play"
            data-testid="media-btn-play-pause"
            aria-label="Play or pause"
            disabled={!connected}
            onClick={() => handleMediaClick("play_pause")}
          >
            <span class="media-btn__icon media-btn__icon--lg" aria-hidden="true">
              ⏯
            </span>
            <span class="media-btn__label">Play / Pause</span>
          </button>

          <button
            type="button"
            class="media-btn media-btn--transport"
            data-testid="media-btn-next"
            aria-label="Next track"
            disabled={!connected}
            onClick={() => handleMediaClick("next")}
          >
            <span class="media-btn__icon" aria-hidden="true">
              ⏭
            </span>
            <span class="media-btn__label">Next</span>
          </button>
        </div>

        <div class="media-transport__seek">
          <button
            type="button"
            class="media-btn media-btn--seek"
            data-testid="media-btn-seek-back"
            aria-label="Seek backward 10 seconds"
            disabled={!connected}
            onClick={() => handleMediaClick("seek_back")}
          >
            Seek -10s
          </button>

          <button
            type="button"
            class="media-btn media-btn--seek"
            data-testid="media-btn-seek-fwd"
            aria-label="Seek forward 10 seconds"
            disabled={!connected}
            onClick={() => handleMediaClick("seek_fwd")}
          >
            Seek +10s
          </button>
        </div>
      </section>

      <section
        class={`media-volume-card${isDragging ? " media-volume-card--dragging" : ""}`}
        aria-label="Volume controls"
      >
        <div class="media-volume__head">
          <button
            type="button"
            class={`media-mute-btn${isMuted ? " media-mute-btn--muted" : ""}`}
            data-testid="media-mute-btn"
            aria-label={isMuted ? "Unmute audio" : "Mute audio"}
            aria-pressed={isMuted ? "true" : "false"}
            disabled={!connected}
            onClick={handleMuteToggle}
          >
            {isMuted ? "Muted" : "Mute"}
          </button>

          <span
            class={`media-volume__readout${isMuted ? " media-volume__readout--muted" : ""}`}
            data-testid="volume-readout"
            aria-live="off"
          >
            {readoutText}
          </span>
        </div>

        <div class="media-volume__slider-wrap">
          <input
            ref={sliderRef}
            type="range"
            class="media-volume-slider"
            data-testid="volume-slider"
            aria-label="System volume"
            min={0}
            max={100}
            step={1}
            value={sliderValue}
            disabled={!connected}
            onInput={handleSliderInput}
          />
        </div>
      </section>
    </main>
  );
}
