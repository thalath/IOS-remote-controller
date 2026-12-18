import { render, type ComponentChildren } from "preact";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AudioState } from "../services/wsClient";
import {
  MediaScreen,
  VOLUME_SETTLE_MS,
  VOLUME_THROTTLE_MS,
  type MediaScreenProps,
} from "./MediaScreen";

let mountContainer: HTMLDivElement | null = null;

function mount(vnode: ComponentChildren): HTMLDivElement {
  mountContainer = document.createElement("div");
  document.body.appendChild(mountContainer);
  act(() => {
    render(vnode, mountContainer!);
  });
  return mountContainer;
}

function rerender(vnode: ComponentChildren): void {
  if (!mountContainer) {
    throw new Error("Container not mounted");
  }
  act(() => {
    render(vnode, mountContainer!);
  });
}

function setSliderValue(slider: HTMLInputElement, value: number): void {
  act(() => {
    slider.value = String(value);
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function dispatchSliderEvent(
  slider: HTMLInputElement,
  eventName:
    | "pointerdown"
    | "pointerup"
    | "pointercancel"
    | "touchstart"
    | "touchend"
    | "touchcancel"
    | "mousedown"
    | "mouseup",
): void {
  act(() => {
    slider.dispatchEvent(new Event(eventName, { bubbles: true, cancelable: true }));
  });
}

afterEach(() => {
  if (mountContainer) {
    act(() => {
      render(null, mountContainer!);
    });
    mountContainer.remove();
    mountContainer = null;
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("MediaScreen", () => {
  it("dispatches all media transport commands and disables controls when disconnected", () => {
    const onMedia = vi.fn();
    const onVolume = vi.fn();

    const container = mount(
      <MediaScreen
        connected={true}
        audio={{ vol: 50, mute: false }}
        onMedia={onMedia}
        onVolume={onVolume}
      />,
    );

    const buttonCommands: Array<[string, string]> = [
      ["media-btn-play-pause", "play_pause"],
      ["media-btn-prev", "prev"],
      ["media-btn-next", "next"],
      ["media-btn-seek-back", "seek_back"],
      ["media-btn-seek-fwd", "seek_fwd"],
    ];

    for (const [testId, expectedCmd] of buttonCommands) {
      const btn = container.querySelector<HTMLButtonElement>(
        `button[data-testid="${testId}"]`,
      );
      expect(btn).not.toBeNull();
      expect(btn!.disabled).toBe(false);
      act(() => {
        btn!.click();
      });
      expect(onMedia).toHaveBeenLastCalledWith(expectedCmd);
    }

    expect(onMedia).toHaveBeenCalledTimes(5);

    // Rerender disconnected -> all buttons and volume slider disabled
    rerender(
      <MediaScreen
        connected={false}
        audio={{ vol: 50, mute: false }}
        onMedia={onMedia}
        onVolume={onVolume}
      />,
    );

    for (const [testId] of buttonCommands) {
      const btn = container.querySelector<HTMLButtonElement>(
        `button[data-testid="${testId}"]`,
      );
      expect(btn!.disabled).toBe(true);
    }
    const muteBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="media-mute-btn"]',
    );
    const slider = container.querySelector<HTMLInputElement>(
      'input[data-testid="volume-slider"]',
    );
    expect(muteBtn!.disabled).toBe(true);
    expect(slider!.disabled).toBe(true);
  });

  it("toggles mute state via onVolume and reflects remote mute state", () => {
    const onMedia = vi.fn();
    const onVolume = vi.fn();

    const container = mount(
      <MediaScreen
        connected={true}
        audio={{ vol: 40, mute: false }}
        onMedia={onMedia}
        onVolume={onVolume}
      />,
    );

    const muteBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="media-mute-btn"]',
    );
    expect(muteBtn).not.toBeNull();
    expect(muteBtn!.getAttribute("aria-pressed")).toBe("false");

    act(() => {
      muteBtn!.click();
    });
    expect(onVolume).toHaveBeenCalledWith({ mute: true });

    // Host broadcasts updated mute=true state
    rerender(
      <MediaScreen
        connected={true}
        audio={{ vol: 40, mute: true }}
        onMedia={onMedia}
        onVolume={onVolume}
      />,
    );
    expect(muteBtn!.getAttribute("aria-pressed")).toBe("true");

    act(() => {
      muteBtn!.click();
    });
    expect(onVolume).toHaveBeenLastCalledWith({ mute: false });
  });

  it("shows fallback when audio state is null and syncs remote volume live while idle", () => {
    const onMedia = vi.fn();
    const onVolume = vi.fn();

    const container = mount(
      <MediaScreen
        connected={true}
        audio={null}
        onMedia={onMedia}
        onVolume={onVolume}
      />,
    );

    const readout = container.querySelector<HTMLElement>(
      '[data-testid="volume-readout"]',
    );
    const slider = container.querySelector<HTMLInputElement>(
      'input[data-testid="volume-slider"]',
    );
    expect(readout).not.toBeNull();
    expect(slider).not.toBeNull();
    expect(readout!.textContent).toBe("--%");

    // Initial host state arrives
    rerender(
      <MediaScreen
        connected={true}
        audio={{ vol: 65, mute: false }}
        onMedia={onMedia}
        onVolume={onVolume}
      />,
    );
    expect(readout!.textContent).toBe("65%");
    expect(slider!.value).toBe("65");

    // External PC volume key press updates state
    rerender(
      <MediaScreen
        connected={true}
        audio={{ vol: 72, mute: false }}
        onMedia={onMedia}
        onVolume={onVolume}
      />,
    );
    expect(readout!.textContent).toBe("72%");
    expect(slider!.value).toBe("72");
  });

  it("throttles outbound vol_set frames during continuous drag and always flushes the final value on release", () => {
    vi.useFakeTimers();
    const onMedia = vi.fn();
    const onVolume = vi.fn();

    const container = mount(
      <MediaScreen
        connected={true}
        audio={{ vol: 20, mute: false }}
        onMedia={onMedia}
        onVolume={onVolume}
      />,
    );

    const slider = container.querySelector<HTMLInputElement>(
      'input[data-testid="volume-slider"]',
    )!;
    const readout = container.querySelector<HTMLElement>(
      '[data-testid="volume-readout"]',
    )!;

    // Begin drag at t=0
    dispatchSliderEvent(slider, "pointerdown");

    // Leading update at t=0 emits immediately
    setSliderValue(slider, 30);
    expect(readout.textContent).toBe("30%");
    expect(onVolume).toHaveBeenCalledTimes(1);
    expect(onVolume).toHaveBeenLastCalledWith({ level: 30 });

    // Rapid updates within the 50ms throttle window are coalesced
    act(() => {
      vi.advanceTimersByTime(15);
    });
    setSliderValue(slider, 40);
    act(() => {
      vi.advanceTimersByTime(15);
    });
    setSliderValue(slider, 55);
    expect(readout.textContent).toBe("55%");
    expect(onVolume).toHaveBeenCalledTimes(1);

    // Once the 50ms throttle window elapses, latest value (55) flushes
    act(() => {
      vi.advanceTimersByTime(VOLUME_THROTTLE_MS - 30);
    });
    expect(onVolume).toHaveBeenCalledTimes(2);
    expect(onVolume).toHaveBeenLastCalledWith({ level: 55 });

    // Another move 10ms later is throttled, then pointer releases 10ms later -> immediate final flush!
    act(() => {
      vi.advanceTimersByTime(10);
    });
    setSliderValue(slider, 78);
    expect(onVolume).toHaveBeenCalledTimes(2);

    act(() => {
      vi.advanceTimersByTime(10);
    });
    dispatchSliderEvent(slider, "pointerup");
    expect(onVolume).toHaveBeenCalledTimes(3);
    expect(onVolume).toHaveBeenLastCalledWith({ level: 78 });
    expect(readout.textContent).toBe("78%");

    // Advancing past throttle window does not emit duplicate frames
    act(() => {
      vi.advanceTimersByTime(VOLUME_THROTTLE_MS * 2);
    });
    expect(onVolume).toHaveBeenCalledTimes(3);
  });

  it("suppresses stale remote state updates mid-drag and during the post-release settle window, then resumes syncing", () => {
    vi.useFakeTimers();
    const onMedia = vi.fn();
    const onVolume = vi.fn();

    const renderWithAudio = (audio: AudioState): MediaScreenProps => ({
      connected: true,
      audio,
      onMedia,
      onVolume,
    });

    const container = mount(
      <MediaScreen {...renderWithAudio({ vol: 30, mute: false })} />,
    );
    const slider = container.querySelector<HTMLInputElement>(
      'input[data-testid="volume-slider"]',
    )!;
    const readout = container.querySelector<HTMLElement>(
      '[data-testid="volume-readout"]',
    )!;

    // Start dragging to 80
    dispatchSliderEvent(slider, "touchstart");
    setSliderValue(slider, 80);
    expect(slider.value).toBe("80");
    expect(readout.textContent).toBe("80%");

    // Stale remote state (vol=32) arrives mid-drag -> MUST NOT overwrite thumb
    rerender(<MediaScreen {...renderWithAudio({ vol: 32, mute: false })} />);
    expect(slider.value).toBe("80");
    expect(readout.textContent).toBe("80%");

    // Release thumb -> enters ~300ms settle window
    dispatchSliderEvent(slider, "touchend");
    expect(slider.value).toBe("80");

    // Stale remote state (vol=45) arrives 150ms after release -> STILL suppressed
    act(() => {
      vi.advanceTimersByTime(Math.floor(VOLUME_SETTLE_MS / 2));
    });
    rerender(<MediaScreen {...renderWithAudio({ vol: 45, mute: false })} />);
    expect(slider.value).toBe("80");
    expect(readout.textContent).toBe("80%");

    // Once the 300ms settle window finishes, slider reconciles to latest remote state (45)
    act(() => {
      vi.advanceTimersByTime(VOLUME_SETTLE_MS);
    });
    expect(slider.value).toBe("45");
    expect(readout.textContent).toBe("45%");

    // Subsequent idle remote updates apply immediately
    rerender(<MediaScreen {...renderWithAudio({ vol: 60, mute: false })} />);
    expect(slider.value).toBe("60");
    expect(readout.textContent).toBe("60%");
  });

  it("cancels pending throttled updates cleanly if disconnected mid-drag", () => {
    vi.useFakeTimers();
    const onMedia = vi.fn();
    const onVolume = vi.fn();

    const container = mount(
      <MediaScreen
        connected={true}
        audio={{ vol: 40, mute: false }}
        onMedia={onMedia}
        onVolume={onVolume}
      />,
    );
    const slider = container.querySelector<HTMLInputElement>(
      'input[data-testid="volume-slider"]',
    )!;

    dispatchSliderEvent(slider, "pointerdown");
    setSliderValue(slider, 50);
    expect(onVolume).toHaveBeenCalledTimes(1);

    // Queue a throttled update, then disconnect before throttle fires
    act(() => {
      vi.advanceTimersByTime(10);
    });
    setSliderValue(slider, 75);
    expect(onVolume).toHaveBeenCalledTimes(1);

    rerender(
      <MediaScreen
        connected={false}
        audio={{ vol: 40, mute: false }}
        onMedia={onMedia}
        onVolume={onVolume}
      />,
    );

    act(() => {
      vi.advanceTimersByTime(VOLUME_THROTTLE_MS * 2 + VOLUME_SETTLE_MS);
    });
    expect(onVolume).toHaveBeenCalledTimes(1);
  });

  it("supports keyboard/direct slider input without pointer drag and suppresses immediate stale overwrite", () => {
    vi.useFakeTimers();
    const onMedia = vi.fn();
    const onVolume = vi.fn();

    const container = mount(
      <MediaScreen
        connected={true}
        audio={{ vol: 50, mute: false }}
        onMedia={onMedia}
        onVolume={onVolume}
      />,
    );
    const slider = container.querySelector<HTMLInputElement>(
      'input[data-testid="volume-slider"]',
    )!;

    // Direct input (e.g. keyboard arrow key)
    setSliderValue(slider, 55);
    expect(onVolume).toHaveBeenCalledWith({ level: 55 });
    expect(slider.value).toBe("55");

    // Stale remote state immediately after does not snap slider back during settle window
    rerender(
      <MediaScreen
        connected={true}
        audio={{ vol: 50, mute: false }}
        onMedia={onMedia}
        onVolume={onVolume}
      />,
    );
    expect(slider.value).toBe("55");

    // After settle window expires, reconciles with remote state
    act(() => {
      vi.advanceTimersByTime(VOLUME_SETTLE_MS);
    });
    expect(slider.value).toBe("50");
  });
});
