import type { MouseButton, MouseButtonAction } from "../protocol/types";
import { DEFAULT_USER_PREFS } from "../services/hostStore";

export const DEFAULT_TAP_MAX_TRAVEL_PX = 10;
export const DEFAULT_TAP_MAX_DURATION_MS = 220;
export const DEFAULT_DOUBLE_TAP_WINDOW_MS = 250;
export const DEFAULT_SCROLL_SCALE = 3;

export type TrackpadState =
  | "idle"
  | "touch1_down"
  | "moving"
  | "dragging"
  | "two_finger_down"
  | "scrolling";

export interface TouchPoint {
  readonly id: number;
  readonly x: number;
  readonly y: number;
}

export interface TrackpadCallbacks {
  onMove: (dx: number, dy: number) => void;
  onButton: (btn: MouseButton, act: MouseButtonAction) => void;
  onScroll: (dx: number, dy: number) => void;
}

export interface TrackpadFsmConfig {
  tapMaxTravelPx: number;
  tapMaxDurationMs: number;
  doubleTapWindowMs: number;
  naturalScroll: boolean;
  scrollScale: number;
}

interface TrackedTouch {
  id: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  travel: number;
}

interface Point2D {
  x: number;
  y: number;
}

function isFinitePoint(point: TouchPoint): boolean {
  return (
    Number.isFinite(point.id) &&
    Number.isFinite(point.x) &&
    Number.isFinite(point.y)
  );
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Pure, DOM-free multi-touch trackpad gesture state machine.
 *
 * Recognizes:
 * - 1-finger tap (<10px travel, <220ms) -> left click
 * - 1-finger drag (>=10px travel or >=220ms nudge) -> relative move deltas
 * - Double-tap-and-hold (2nd touch <=250ms after 1-finger tap) -> left down, move, left up
 * - 2-finger tap (<10px travel, <220ms, including staggered start/lift) -> right click
 * - 2-finger drag -> vertical & horizontal scroll deltas aligned to Win32 WHEEL/HWHEEL
 *
 * Scroll sign convention (screen +x right, +y down -> Win32 +WHEEL up, +HWHEEL right):
 * - naturalScroll = true:  scrollDy = +rawDy * scrollScale, scrollDx = -rawDx * scrollScale
 * - naturalScroll = false: scrollDy = -rawDy * scrollScale, scrollDx = +rawDx * scrollScale
 */
export class TrackpadFsm {
  private readonly callbacks: TrackpadCallbacks;
  private config: TrackpadFsmConfig;

  private state: TrackpadState = "idle";
  private readonly touches = new Map<number, TrackedTouch>();
  private primaryTouchId: number | null = null;
  private gestureStartTimeMs = 0;

  private twoFingerStartCentroid: Point2D | null = null;
  private lastCentroid: Point2D | null = null;
  private twoFingerMaxTravel = 0;
  private twoFingerTapCancelled = false;

  private lastSingleTapAtMs: number | null = null;

  constructor(
    callbacks: TrackpadCallbacks,
    config: Partial<TrackpadFsmConfig> = {},
  ) {
    this.callbacks = callbacks;
    this.config = {
      tapMaxTravelPx: config.tapMaxTravelPx ?? DEFAULT_TAP_MAX_TRAVEL_PX,
      tapMaxDurationMs: config.tapMaxDurationMs ?? DEFAULT_TAP_MAX_DURATION_MS,
      doubleTapWindowMs:
        config.doubleTapWindowMs ?? DEFAULT_DOUBLE_TAP_WINDOW_MS,
      naturalScroll: config.naturalScroll ?? DEFAULT_USER_PREFS.naturalScroll,
      scrollScale: config.scrollScale ?? DEFAULT_SCROLL_SCALE,
    };
  }

  getState(): TrackpadState {
    return this.state;
  }

  updateConfig(patch: Partial<TrackpadFsmConfig>): void {
    this.config = {
      ...this.config,
      ...patch,
    };
  }

  onTouchStart(changedTouches: readonly TouchPoint[], nowMs: number): void {
    const valid = changedTouches.filter(isFinitePoint);
    if (valid.length === 0) {
      return;
    }

    for (const point of valid) {
      this.touches.set(point.id, {
        id: point.id,
        startX: point.x,
        startY: point.y,
        x: point.x,
        y: point.y,
        travel: 0,
      });
    }

    switch (this.state) {
      case "idle": {
        if (this.touches.size === 1) {
          const touch = valid[0];
          const isDoubleTap =
            this.lastSingleTapAtMs !== null &&
            nowMs >= this.lastSingleTapAtMs &&
            nowMs - this.lastSingleTapAtMs <= this.config.doubleTapWindowMs;

          this.lastSingleTapAtMs = null;
          this.primaryTouchId = touch.id;
          this.gestureStartTimeMs = nowMs;

          if (isDoubleTap) {
            this.state = "dragging";
            this.callbacks.onButton("left", "down");
          } else {
            this.state = "touch1_down";
          }
        } else {
          this.lastSingleTapAtMs = null;
          this.enterTwoFingerDown(nowMs);
        }
        return;
      }

      case "touch1_down": {
        if (this.touches.size >= 2) {
          this.lastSingleTapAtMs = null;
          this.enterTwoFingerDown(this.gestureStartTimeMs);
        }
        return;
      }

      case "moving": {
        if (this.touches.size >= 2) {
          this.state = "scrolling";
          this.lastCentroid = this.computeCentroid();
        }
        return;
      }

      case "dragging": {
        // Keep tracking only primaryTouchId until it lifts or cancels.
        return;
      }

      case "two_finger_down": {
        this.lastCentroid = this.computeCentroid();
        return;
      }

      case "scrolling": {
        if (this.touches.size >= 2) {
          this.lastCentroid = this.computeCentroid();
        }
        return;
      }
    }
  }

  onTouchMove(changedTouches: readonly TouchPoint[], nowMs: number): void {
    if (this.state === "idle") {
      return;
    }

    const deltas = new Map<number, Point2D>();
    for (const point of changedTouches) {
      if (!isFinitePoint(point)) {
        continue;
      }
      const tracked = this.touches.get(point.id);
      if (!tracked) {
        continue;
      }
      const dx = point.x - tracked.x;
      const dy = point.y - tracked.y;
      tracked.x = point.x;
      tracked.y = point.y;
      tracked.travel += Math.hypot(dx, dy);
      deltas.set(point.id, { x: dx, y: dy });
    }

    if (deltas.size === 0) {
      return;
    }

    switch (this.state) {
      case "touch1_down": {
        if (this.primaryTouchId === null) {
          return;
        }
        const primary = this.touches.get(this.primaryTouchId);
        if (!primary || !deltas.has(this.primaryTouchId)) {
          return;
        }

        const exceededTravel = primary.travel >= this.config.tapMaxTravelPx;
        const exceededDuration =
          nowMs - this.gestureStartTimeMs >= this.config.tapMaxDurationMs;

        if (exceededTravel || exceededDuration) {
          this.state = "moving";
          const totalDx = normalizeZero(primary.x - primary.startX);
          const totalDy = normalizeZero(primary.y - primary.startY);
          if (totalDx !== 0 || totalDy !== 0) {
            this.callbacks.onMove(totalDx, totalDy);
          }
        }
        return;
      }

      case "moving":
      case "dragging": {
        if (this.primaryTouchId === null) {
          return;
        }
        const delta = deltas.get(this.primaryTouchId);
        if (!delta) {
          return;
        }
        const dx = normalizeZero(delta.x);
        const dy = normalizeZero(delta.y);
        if (dx !== 0 || dy !== 0) {
          this.callbacks.onMove(dx, dy);
        }
        return;
      }

      case "two_finger_down": {
        for (const touch of this.touches.values()) {
          if (touch.travel > this.twoFingerMaxTravel) {
            this.twoFingerMaxTravel = touch.travel;
          }
        }

        if (this.touches.size < 2) {
          if (this.twoFingerMaxTravel >= this.config.tapMaxTravelPx) {
            this.twoFingerTapCancelled = true;
          }
          return;
        }

        const centroid = this.computeCentroid();
        if (!centroid) {
          return;
        }

        const start = this.twoFingerStartCentroid ?? centroid;
        const centroidDx = centroid.x - start.x;
        const centroidDy = centroid.y - start.y;
        const centroidDist = Math.hypot(centroidDx, centroidDy);

        if (
          this.twoFingerMaxTravel >= this.config.tapMaxTravelPx ||
          centroidDist >= this.config.tapMaxTravelPx
        ) {
          this.state = "scrolling";
          this.lastCentroid = centroid;
          this.emitScroll(centroidDx, centroidDy);
        } else {
          this.lastCentroid = centroid;
        }
        return;
      }

      case "scrolling": {
        if (this.touches.size < 2) {
          return;
        }
        const centroid = this.computeCentroid();
        if (!centroid) {
          return;
        }
        if (this.lastCentroid) {
          const rawDx = centroid.x - this.lastCentroid.x;
          const rawDy = centroid.y - this.lastCentroid.y;
          this.lastCentroid = centroid;
          this.emitScroll(rawDx, rawDy);
        } else {
          this.lastCentroid = centroid;
        }
        return;
      }
    }
  }

  onTouchEnd(changedTouches: readonly TouchPoint[], nowMs: number): void {
    if (changedTouches.length === 0) {
      return;
    }

    const endedTouches: TrackedTouch[] = [];
    for (const point of changedTouches) {
      const tracked = this.touches.get(point.id);
      if (!tracked) {
        continue;
      }
      if (isFinitePoint(point)) {
        const dx = point.x - tracked.x;
        const dy = point.y - tracked.y;
        tracked.x = point.x;
        tracked.y = point.y;
        tracked.travel += Math.hypot(dx, dy);
      }
      endedTouches.push(tracked);
      this.touches.delete(point.id);
    }

    if (endedTouches.length === 0) {
      return;
    }

    switch (this.state) {
      case "idle":
        return;

      case "touch1_down": {
        if (this.touches.size === 0) {
          const primary = endedTouches.find(
            (touch) => touch.id === this.primaryTouchId,
          );
          const duration = nowMs - this.gestureStartTimeMs;
          const isTap =
            primary !== undefined &&
            primary.travel < this.config.tapMaxTravelPx &&
            duration < this.config.tapMaxDurationMs;

          this.clearActiveGesture();
          if (isTap) {
            this.lastSingleTapAtMs = nowMs;
            this.callbacks.onButton("left", "click");
          } else {
            this.lastSingleTapAtMs = null;
          }
        }
        return;
      }

      case "moving": {
        if (this.touches.size === 0) {
          this.clearActiveGesture();
        } else if (
          this.primaryTouchId !== null &&
          !this.touches.has(this.primaryTouchId)
        ) {
          const nextPrimary = this.touches.keys().next().value;
          this.primaryTouchId = nextPrimary ?? null;
        }
        return;
      }

      case "dragging": {
        const primaryEnded =
          this.primaryTouchId !== null && !this.touches.has(this.primaryTouchId);
        if (primaryEnded) {
          this.lastSingleTapAtMs = null;
          this.callbacks.onButton("left", "up");
          if (this.touches.size === 0) {
            this.clearActiveGesture();
          } else {
            // Suppress remaining incidental touch until all fingers lift.
            this.primaryTouchId = null;
            this.lastCentroid = null;
            this.state = "scrolling";
          }
        }
        return;
      }

      case "two_finger_down": {
        for (const ended of endedTouches) {
          if (ended.travel > this.twoFingerMaxTravel) {
            this.twoFingerMaxTravel = ended.travel;
          }
        }

        if (this.touches.size === 0) {
          const duration = nowMs - this.gestureStartTimeMs;
          const isTwoFingerTap =
            !this.twoFingerTapCancelled &&
            this.twoFingerMaxTravel < this.config.tapMaxTravelPx &&
            duration < this.config.tapMaxDurationMs;

          this.clearActiveGesture();
          this.lastSingleTapAtMs = null;
          if (isTwoFingerTap) {
            this.callbacks.onButton("right", "click");
          }
        } else if (this.touches.size < 2) {
          this.lastCentroid = null;
        }
        return;
      }

      case "scrolling": {
        if (this.touches.size === 0) {
          this.clearActiveGesture();
        } else if (this.touches.size < 2) {
          this.lastCentroid = null;
        } else {
          this.lastCentroid = this.computeCentroid();
        }
        return;
      }
    }
  }

  onTouchCancel(): void {
    const wasDragging = this.state === "dragging";
    this.clearActiveGesture();
    this.lastSingleTapAtMs = null;
    if (wasDragging) {
      this.callbacks.onButton("left", "up");
    }
  }

  reset(): void {
    this.onTouchCancel();
  }

  private enterTwoFingerDown(startTimeMs: number): void {
    this.state = "two_finger_down";
    this.gestureStartTimeMs = startTimeMs;
    this.twoFingerTapCancelled = false;

    let maxTravel = 0;
    for (const touch of this.touches.values()) {
      if (touch.travel > maxTravel) {
        maxTravel = touch.travel;
      }
    }
    this.twoFingerMaxTravel = maxTravel;

    const centroid = this.computeCentroid();
    this.twoFingerStartCentroid = centroid;
    this.lastCentroid = centroid;
  }

  private computeCentroid(): Point2D | null {
    if (this.touches.size < 2) {
      return null;
    }
    const iterator = this.touches.values();
    const first = iterator.next().value;
    const second = iterator.next().value;
    if (!first || !second) {
      return null;
    }
    return {
      x: (first.x + second.x) / 2,
      y: (first.y + second.y) / 2,
    };
  }

  private emitScroll(rawDx: number, rawDy: number): void {
    const scale = this.config.scrollScale;
    const scrollDx = normalizeZero(
      (this.config.naturalScroll ? -rawDx : rawDx) * scale,
    );
    const scrollDy = normalizeZero(
      (this.config.naturalScroll ? rawDy : -rawDy) * scale,
    );
    if (scrollDx !== 0 || scrollDy !== 0) {
      this.callbacks.onScroll(scrollDx, scrollDy);
    }
  }

  private clearActiveGesture(): void {
    this.touches.clear();
    this.primaryTouchId = null;
    this.twoFingerStartCentroid = null;
    this.lastCentroid = null;
    this.twoFingerMaxTravel = 0;
    this.twoFingerTapCancelled = false;
    this.state = "idle";
  }
}
