import { describe, expect, it, vi } from "vitest";
import type { MouseButton, MouseButtonAction } from "../protocol/types";
import {
  DEFAULT_DOUBLE_TAP_WINDOW_MS,
  DEFAULT_SCROLL_SCALE,
  DEFAULT_TAP_MAX_DURATION_MS,
  DEFAULT_TAP_MAX_TRAVEL_PX,
  TrackpadFsm,
  type TrackpadFsmConfig,
} from "./trackpadFsm";

interface RecordedEvents {
  moves: Array<[number, number]>;
  buttons: Array<[MouseButton, MouseButtonAction]>;
  scrolls: Array<[number, number]>;
}

function createHarness(config: Partial<TrackpadFsmConfig> = {}) {
  const events: RecordedEvents = {
    moves: [],
    buttons: [],
    scrolls: [],
  };

  const onMove = vi.fn((dx: number, dy: number) => {
    events.moves.push([dx, dy]);
  });
  const onButton = vi.fn((btn: MouseButton, act: MouseButtonAction) => {
    events.buttons.push([btn, act]);
  });
  const onScroll = vi.fn((dx: number, dy: number) => {
    events.scrolls.push([dx, dy]);
  });

  const fsm = new TrackpadFsm(
    { onMove, onButton, onScroll },
    config,
  );

  return { fsm, events, onMove, onButton, onScroll };
}

describe("TrackpadFsm — 1-finger tap & move", () => {
  it("exports expected default threshold constants", () => {
    expect(DEFAULT_TAP_MAX_TRAVEL_PX).toBe(10);
    expect(DEFAULT_TAP_MAX_DURATION_MS).toBe(220);
    expect(DEFAULT_DOUBLE_TAP_WINDOW_MS).toBe(250);
    expect(DEFAULT_SCROLL_SCALE).toBe(3);
  });

  it("emits left click on clean 1-finger tap under travel and duration thresholds", () => {
    const { fsm, events } = createHarness();

    expect(fsm.getState()).toBe("idle");
    fsm.onTouchStart([{ id: 1, x: 100, y: 100 }], 1000);
    expect(fsm.getState()).toBe("touch1_down");

    // Micro wobble under 10px should not emit cursor movement
    fsm.onTouchMove([{ id: 1, x: 106, y: 107 }], 1080); // ~9.22px
    expect(fsm.getState()).toBe("touch1_down");
    expect(events.moves).toEqual([]);

    fsm.onTouchEnd([{ id: 1, x: 106, y: 107 }], 1219); // 219ms < 220ms
    expect(fsm.getState()).toBe("idle");
    expect(events.buttons).toEqual([["left", "click"]]);
    expect(events.moves).toEqual([]);
  });

  it("does not emit left click when 1-finger hold reaches exact 220ms boundary", () => {
    const { fsm, events } = createHarness();

    fsm.onTouchStart([{ id: 1, x: 50, y: 50 }], 1000);
    fsm.onTouchEnd([{ id: 1, x: 50, y: 50 }], 1220); // exactly 220ms (not < 220)

    expect(fsm.getState()).toBe("idle");
    expect(events.buttons).toEqual([]);
    expect(events.moves).toEqual([]);
  });

  it("transitions to moving at exact 10px travel boundary and emits relative deltas", () => {
    const { fsm, events } = createHarness();

    fsm.onTouchStart([{ id: 1, x: 100, y: 200 }], 1000);
    fsm.onTouchMove([{ id: 1, x: 104, y: 200 }], 1016); // 4px -> still touch1_down
    expect(fsm.getState()).toBe("touch1_down");
    expect(events.moves).toEqual([]);

    // Reaches 10px cumulative travel -> flushes total initial displacement (10, 0)
    fsm.onTouchMove([{ id: 1, x: 110, y: 200 }], 1032);
    expect(fsm.getState()).toBe("moving");
    expect(events.moves).toEqual([[10, 0]]);

    // Subsequent moves emit incremental (dx, dy)
    fsm.onTouchMove([{ id: 1, x: 115, y: 192 }], 1048);
    expect(events.moves).toEqual([
      [10, 0],
      [5, -8],
    ]);

    fsm.onTouchEnd([{ id: 1, x: 115, y: 192 }], 1064);
    expect(fsm.getState()).toBe("idle");
    expect(events.buttons).toEqual([]);
  });

  it("allows slow micro-nudge movement once duration reaches 220ms", () => {
    const { fsm, events } = createHarness();

    fsm.onTouchStart([{ id: 1, x: 100, y: 100 }], 1000);
    fsm.onTouchMove([{ id: 1, x: 103, y: 101 }], 1220); // >= 220ms, only ~3.16px

    expect(fsm.getState()).toBe("moving");
    expect(events.moves).toEqual([[3, 1]]);

    fsm.onTouchEnd([{ id: 1, x: 103, y: 101 }], 1250);
    expect(fsm.getState()).toBe("idle");
    expect(events.buttons).toEqual([]);
  });
});

describe("TrackpadFsm — double-tap-and-hold (drag-and-drop)", () => {
  it("enters dragging when 2nd touch lands within 250ms of 1-finger tap and releases on lift", () => {
    const { fsm, events } = createHarness();

    // First tap
    fsm.onTouchStart([{ id: 1, x: 100, y: 100 }], 1000);
    fsm.onTouchEnd([{ id: 1, x: 100, y: 100 }], 1080);
    expect(events.buttons).toEqual([["left", "click"]]);

    // Second touch at exact 250ms boundary -> left down
    fsm.onTouchStart([{ id: 2, x: 102, y: 101 }], 1330);
    expect(fsm.getState()).toBe("dragging");
    expect(events.buttons).toEqual([
      ["left", "click"],
      ["left", "down"],
    ]);

    // Drag moves immediately emit relative deltas
    fsm.onTouchMove([{ id: 2, x: 106, y: 104 }], 1346);
    fsm.onTouchMove([{ id: 2, x: 120, y: 114 }], 1362);
    expect(events.moves).toEqual([
      [4, 3],
      [14, 10],
    ]);

    // Lift releases left button
    fsm.onTouchEnd([{ id: 2, x: 120, y: 114 }], 1400);
    expect(fsm.getState()).toBe("idle");
    expect(events.buttons).toEqual([
      ["left", "click"],
      ["left", "down"],
      ["left", "up"],
    ]);

    // Subsequent touch within 250ms of drag release should NOT re-enter dragging
    fsm.onTouchStart([{ id: 3, x: 120, y: 114 }], 1500);
    expect(fsm.getState()).toBe("touch1_down");
    expect(events.buttons).toHaveLength(3);
  });

  it("does not enter dragging when 2nd touch lands after 250ms window", () => {
    const { fsm, events } = createHarness();

    fsm.onTouchStart([{ id: 1, x: 100, y: 100 }], 1000);
    fsm.onTouchEnd([{ id: 1, x: 100, y: 100 }], 1080);

    // 251ms after tap end -> regular touch1_down
    fsm.onTouchStart([{ id: 2, x: 100, y: 100 }], 1331);
    expect(fsm.getState()).toBe("touch1_down");
    expect(events.buttons).toEqual([["left", "click"]]);
  });

  it("produces click + down + up on quick double-tap without movement", () => {
    const { fsm, events } = createHarness();

    fsm.onTouchStart([{ id: 1, x: 100, y: 100 }], 1000);
    fsm.onTouchEnd([{ id: 1, x: 100, y: 100 }], 1060);
    fsm.onTouchStart([{ id: 2, x: 100, y: 100 }], 1150);
    fsm.onTouchEnd([{ id: 2, x: 100, y: 100 }], 1210);

    expect(fsm.getState()).toBe("idle");
    expect(events.buttons).toEqual([
      ["left", "click"],
      ["left", "down"],
      ["left", "up"],
    ]);
  });

  it("keeps primary finger dragging if an incidental 2nd finger touches and lifts", () => {
    const { fsm, events } = createHarness();

    fsm.onTouchStart([{ id: 1, x: 100, y: 100 }], 1000);
    fsm.onTouchEnd([{ id: 1, x: 100, y: 100 }], 1050);
    fsm.onTouchStart([{ id: 2, x: 100, y: 100 }], 1150);
    expect(fsm.getState()).toBe("dragging");

    // Incidental 2nd finger touches and moves
    fsm.onTouchStart([{ id: 3, x: 200, y: 200 }], 1180);
    fsm.onTouchMove([{ id: 3, x: 250, y: 250 }], 1200);
    expect(fsm.getState()).toBe("dragging");
    expect(events.moves).toEqual([]);

    // Primary finger moves
    fsm.onTouchMove([{ id: 2, x: 112, y: 108 }], 1216);
    expect(events.moves).toEqual([[12, 8]]);

    // Incidental finger lifts; still dragging until primary lifts
    fsm.onTouchEnd([{ id: 3, x: 250, y: 250 }], 1230);
    expect(fsm.getState()).toBe("dragging");
    expect(events.buttons).toEqual([
      ["left", "click"],
      ["left", "down"],
    ]);

    // Primary finger lifts -> left up
    fsm.onTouchEnd([{ id: 2, x: 112, y: 108 }], 1260);
    expect(fsm.getState()).toBe("idle");
    expect(events.buttons).toEqual([
      ["left", "click"],
      ["left", "down"],
      ["left", "up"],
    ]);
  });
});

describe("TrackpadFsm — 2-finger tap (right click)", () => {
  it("emits right click on simultaneous 2-finger tap", () => {
    const { fsm, events } = createHarness();

    fsm.onTouchStart(
      [
        { id: 1, x: 100, y: 100 },
        { id: 2, x: 160, y: 100 },
      ],
      1000,
    );
    expect(fsm.getState()).toBe("two_finger_down");

    fsm.onTouchEnd(
      [
        { id: 1, x: 102, y: 101 },
        { id: 2, x: 161, y: 99 },
      ],
      1120,
    );

    expect(fsm.getState()).toBe("idle");
    expect(events.buttons).toEqual([["right", "click"]]);
    expect(events.moves).toEqual([]);
    expect(events.scrolls).toEqual([]);
  });

  it("emits right click on staggered 2-finger landing and staggered lift", () => {
    const { fsm, events } = createHarness();

    // Finger 1 lands 25ms before finger 2
    fsm.onTouchStart([{ id: 1, x: 100, y: 100 }], 1000);
    fsm.onTouchStart([{ id: 2, x: 160, y: 100 }], 1025);
    expect(fsm.getState()).toBe("two_finger_down");

    // Finger 1 lifts 20ms before finger 2
    fsm.onTouchEnd([{ id: 1, x: 101, y: 101 }], 1110);
    expect(fsm.getState()).toBe("two_finger_down");
    expect(events.buttons).toEqual([]);

    fsm.onTouchEnd([{ id: 2, x: 161, y: 100 }], 1130);
    expect(fsm.getState()).toBe("idle");
    expect(events.buttons).toEqual([["right", "click"]]);
    expect(events.moves).toEqual([]);
  });

  it("does not arm double-tap dragging after a 2-finger tap", () => {
    const { fsm, events } = createHarness();

    fsm.onTouchStart(
      [
        { id: 1, x: 100, y: 100 },
        { id: 2, x: 160, y: 100 },
      ],
      1000,
    );
    fsm.onTouchEnd(
      [
        { id: 1, x: 100, y: 100 },
        { id: 2, x: 160, y: 100 },
      ],
      1090,
    );
    expect(events.buttons).toEqual([["right", "click"]]);

    fsm.onTouchStart([{ id: 3, x: 100, y: 100 }], 1150);
    expect(fsm.getState()).toBe("touch1_down");
    expect(events.buttons).toEqual([["right", "click"]]);
  });

  it("does not emit right click when 2-finger duration reaches 220ms", () => {
    const { fsm, events } = createHarness();

    fsm.onTouchStart(
      [
        { id: 1, x: 100, y: 100 },
        { id: 2, x: 160, y: 100 },
      ],
      1000,
    );
    fsm.onTouchEnd(
      [
        { id: 1, x: 100, y: 100 },
        { id: 2, x: 160, y: 100 },
      ],
      1220,
    );

    expect(fsm.getState()).toBe("idle");
    expect(events.buttons).toEqual([]);
  });
});

describe("TrackpadFsm — 2-finger scroll (natural vs. standard)", () => {
  it("emits Win32-aligned natural scroll deltas for vertical and horizontal drags", () => {
    const { fsm, events } = createHarness({
      naturalScroll: true,
      scrollScale: 3,
    });

    fsm.onTouchStart(
      [
        { id: 1, x: 100, y: 200 },
        { id: 2, x: 160, y: 200 },
      ],
      1000,
    );

    // Drag both fingers DOWN by +20px -> natural scroll pulls content down (+WHEEL)
    fsm.onTouchMove(
      [
        { id: 1, x: 100, y: 220 },
        { id: 2, x: 160, y: 220 },
      ],
      1016,
    );
    expect(fsm.getState()).toBe("scrolling");
    expect(events.scrolls).toEqual([[0, 60]]);

    // Drag both fingers UP by -15px -> natural scroll pushes content up (-WHEEL)
    fsm.onTouchMove(
      [
        { id: 1, x: 100, y: 205 },
        { id: 2, x: 160, y: 205 },
      ],
      1032,
    );
    expect(events.scrolls).toEqual([
      [0, 60],
      [0, -45],
    ]);

    // Drag both fingers RIGHT by +10px -> natural scroll pulls content right (-HWHEEL)
    fsm.onTouchMove(
      [
        { id: 1, x: 110, y: 205 },
        { id: 2, x: 170, y: 205 },
      ],
      1048,
    );
    expect(events.scrolls).toEqual([
      [0, 60],
      [0, -45],
      [-30, 0],
    ]);

    // Drag both fingers LEFT by -12px -> natural scroll pushes content left (+HWHEEL)
    fsm.onTouchMove(
      [
        { id: 1, x: 98, y: 205 },
        { id: 2, x: 158, y: 205 },
      ],
      1064,
    );
    expect(events.scrolls).toEqual([
      [0, 60],
      [0, -45],
      [-30, 0],
      [36, 0],
    ]);

    // Lifting after scroll never emits a right click
    fsm.onTouchEnd(
      [
        { id: 1, x: 98, y: 205 },
        { id: 2, x: 158, y: 205 },
      ],
      1080,
    );
    expect(fsm.getState()).toBe("idle");
    expect(events.buttons).toEqual([]);
  });

  it("inverts vertical and horizontal directions when naturalScroll is false", () => {
    const { fsm, events } = createHarness({
      naturalScroll: false,
      scrollScale: 3,
    });

    fsm.onTouchStart(
      [
        { id: 1, x: 100, y: 200 },
        { id: 2, x: 160, y: 200 },
      ],
      1000,
    );

    // Drag DOWN (+20px) & RIGHT (+10px) -> standard scroll: viewport down (-WHEEL), viewport right (+HWHEEL)
    fsm.onTouchMove(
      [
        { id: 1, x: 110, y: 220 },
        { id: 2, x: 170, y: 220 },
      ],
      1016,
    );
    expect(fsm.getState()).toBe("scrolling");
    expect(events.scrolls).toEqual([[30, -60]]);

    // Live config update flips naturalScroll immediately
    fsm.updateConfig({ naturalScroll: true });
    fsm.onTouchMove(
      [
        { id: 1, x: 120, y: 230 },
        { id: 2, x: 180, y: 230 },
      ],
      1032,
    );
    expect(events.scrolls).toEqual([
      [30, -60],
      [-30, 30],
    ]);
  });

  it("transitions directly from moving to scrolling when a 2nd finger lands and ignores staggered lift jitter", () => {
    const { fsm, events } = createHarness({
      naturalScroll: true,
      scrollScale: 2,
    });

    // Start 1-finger move
    fsm.onTouchStart([{ id: 1, x: 100, y: 100 }], 1000);
    fsm.onTouchMove([{ id: 1, x: 120, y: 100 }], 1016);
    expect(fsm.getState()).toBe("moving");
    expect(events.moves).toEqual([[20, 0]]);

    // Drop 2nd finger -> enters scrolling directly (not right-click eligible)
    fsm.onTouchStart([{ id: 2, x: 180, y: 100 }], 1032);
    expect(fsm.getState()).toBe("scrolling");

    // Scroll down by 10px
    fsm.onTouchMove(
      [
        { id: 1, x: 120, y: 110 },
        { id: 2, x: 180, y: 110 },
      ],
      1048,
    );
    expect(events.scrolls).toEqual([[0, 20]]);

    // Lift finger 1 first, wiggle finger 2 slightly before lifting -> no stray cursor move or click
    fsm.onTouchEnd([{ id: 1, x: 120, y: 110 }], 1064);
    expect(fsm.getState()).toBe("scrolling");

    fsm.onTouchMove([{ id: 2, x: 185, y: 114 }], 1080);
    expect(events.moves).toEqual([[20, 0]]); // unchanged!
    expect(events.scrolls).toEqual([[0, 20]]); // unchanged!

    fsm.onTouchEnd([{ id: 2, x: 185, y: 114 }], 1096);
    expect(fsm.getState()).toBe("idle");
    expect(events.buttons).toEqual([]);
  });
});

describe("TrackpadFsm — touch cancel, reset & defensive handling", () => {
  it("releases held left button on touchCancel while dragging and never duplicates release", () => {
    const { fsm, events } = createHarness();

    fsm.onTouchStart([{ id: 1, x: 100, y: 100 }], 1000);
    fsm.onTouchEnd([{ id: 1, x: 100, y: 100 }], 1050);
    fsm.onTouchStart([{ id: 2, x: 100, y: 100 }], 1150);
    expect(fsm.getState()).toBe("dragging");

    fsm.onTouchCancel();
    expect(fsm.getState()).toBe("idle");
    expect(events.buttons).toEqual([
      ["left", "click"],
      ["left", "down"],
      ["left", "up"],
    ]);

    // Second cancel in idle is a no-op
    fsm.onTouchCancel();
    expect(events.buttons).toHaveLength(3);
  });

  it("cancels pending 1-finger and 2-finger taps without emitting clicks", () => {
    const { fsm, events } = createHarness();

    fsm.onTouchStart([{ id: 1, x: 100, y: 100 }], 1000);
    fsm.onTouchCancel();
    expect(fsm.getState()).toBe("idle");
    expect(events.buttons).toEqual([]);

    fsm.onTouchStart(
      [
        { id: 2, x: 100, y: 100 },
        { id: 3, x: 150, y: 100 },
      ],
      1200,
    );
    fsm.onTouchCancel();
    expect(fsm.getState()).toBe("idle");
    expect(events.buttons).toEqual([]);
  });

  it("ignores non-finite coordinates without corrupting active touches", () => {
    const { fsm, events } = createHarness();

    fsm.onTouchStart([{ id: 1, x: Number.NaN, y: 100 }], 1000);
    expect(fsm.getState()).toBe("idle");

    fsm.onTouchStart([{ id: 2, x: 100, y: 100 }], 1010);
    fsm.onTouchMove([{ id: 2, x: Number.POSITIVE_INFINITY, y: 100 }], 1020);
    fsm.onTouchEnd([{ id: 2, x: 100, y: 100 }], 1050);

    expect(fsm.getState()).toBe("idle");
    expect(events.buttons).toEqual([["left", "click"]]);
    expect(events.moves).toEqual([]);
  });
});
