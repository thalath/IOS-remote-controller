import { render, type ComponentChildren } from "preact";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PowerAckState } from "../services/wsClient";
import { ConfirmModal } from "./components/ConfirmModal";
import {
  DPAD_REPEAT_DELAY_MS,
  DPAD_REPEAT_INTERVAL_MS,
  POWER_ACK_BANNER_MS,
  PowerNavScreen,
  type PowerNavScreenProps,
} from "./PowerNavScreen";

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

function dispatchPointer(
  target: EventTarget,
  type: "pointerdown" | "pointerup" | "pointercancel",
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function createBaseProps(
  overrides: Partial<PowerNavScreenProps> = {},
): PowerNavScreenProps {
  return {
    connected: true,
    hostDisplayName: "Living Room PC",
    lastPowerAck: null,
    onKey: vi.fn(),
    onWindow: vi.fn(),
    onPower: vi.fn(),
    ...overrides,
  };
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

describe("ConfirmModal", () => {
  it("renders accessible dialog with Cancel focused by default and handles Cancel/Escape/Confirm", () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();

    const container = mount(
      <ConfirmModal
        open={true}
        title="Shut down Living Room PC?"
        description="This will power off the PC."
        confirmLabel="Confirm Shutdown"
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    );

    const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.getAttribute("aria-modal")).toBe("true");
    expect(dialog!.textContent).toContain("Shut down Living Room PC?");
    expect(dialog!.textContent).toContain("This will power off the PC.");

    const cancelBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="confirm-modal-cancel"]',
    );
    const confirmBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="confirm-modal-confirm"]',
    );
    expect(cancelBtn).not.toBeNull();
    expect(confirmBtn).not.toBeNull();
    expect(document.activeElement).toBe(cancelBtn);

    // Pressing Escape dismisses without confirming
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();

    // Clicking Cancel dismisses without confirming
    act(() => {
      cancelBtn!.click();
    });
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onConfirm).not.toHaveBeenCalled();

    // Clicking explicit Confirm triggers onConfirm
    act(() => {
      confirmBtn!.click();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("renders nothing when closed", () => {
    const container = mount(
      <ConfirmModal
        open={false}
        title="Shut down Living Room PC?"
        confirmLabel="Confirm Shutdown"
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });
});

describe("PowerNavScreen — Couch D-Pad", () => {
  it("emits single taps for all directional keys, OK (enter), and Back (escape)", () => {
    const onKey = vi.fn();
    const props = createBaseProps({ onKey });
    const container = mount(<PowerNavScreen {...props} />);

    const directions: Array<[string, string]> = [
      ["dpad-up", "up"],
      ["dpad-down", "down"],
      ["dpad-left", "left"],
      ["dpad-right", "right"],
    ];

    for (const [testId, expectedKey] of directions) {
      const btn = container.querySelector<HTMLButtonElement>(
        `button[data-testid="${testId}"]`,
      );
      expect(btn).not.toBeNull();
      dispatchPointer(btn!, "pointerdown");
      dispatchPointer(btn!, "pointerup");
      expect(onKey).toHaveBeenLastCalledWith(expectedKey);
    }

    const okBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="dpad-ok"]',
    );
    const backBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="dpad-back"]',
    );
    expect(okBtn).not.toBeNull();
    expect(backBtn).not.toBeNull();

    act(() => {
      okBtn!.click();
      backBtn!.click();
    });

    expect(onKey.mock.calls).toEqual([
      ["up"],
      ["down"],
      ["left"],
      ["right"],
      ["enter"],
      ["escape"],
    ]);
  });

  it("repeats directional arrow while held after initial delay and stops cleanly on release or pointercancel", () => {
    vi.useFakeTimers();
    const onKey = vi.fn();
    const container = mount(<PowerNavScreen {...createBaseProps({ onKey })} />);

    const downBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="dpad-down"]',
    )!;

    // Press emits immediately
    dispatchPointer(downBtn, "pointerdown");
    expect(onKey).toHaveBeenCalledTimes(1);
    expect(onKey).toHaveBeenLastCalledWith("down");

    // Just before initial delay -> no repeat yet
    act(() => {
      vi.advanceTimersByTime(DPAD_REPEAT_DELAY_MS - 10);
    });
    expect(onKey).toHaveBeenCalledTimes(1);

    // Crossing initial delay fires first repeat
    act(() => {
      vi.advanceTimersByTime(10);
    });
    expect(onKey).toHaveBeenCalledTimes(2);

    // Holding for 3 more intervals fires 3 more repeats
    act(() => {
      vi.advanceTimersByTime(DPAD_REPEAT_INTERVAL_MS * 3);
    });
    expect(onKey).toHaveBeenCalledTimes(5);

    // Releasing stops all further repeats
    dispatchPointer(downBtn, "pointerup");
    act(() => {
      vi.advanceTimersByTime(DPAD_REPEAT_INTERVAL_MS * 10);
    });
    expect(onKey).toHaveBeenCalledTimes(5);

    // Pointer cancel also stops repeat cleanly
    const rightBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="dpad-right"]',
    )!;
    dispatchPointer(rightBtn, "pointerdown");
    expect(onKey).toHaveBeenCalledTimes(6);
    act(() => {
      vi.advanceTimersByTime(DPAD_REPEAT_DELAY_MS + DPAD_REPEAT_INTERVAL_MS);
    });
    expect(onKey).toHaveBeenCalledTimes(8);

    dispatchPointer(rightBtn, "pointercancel");
    act(() => {
      vi.advanceTimersByTime(DPAD_REPEAT_INTERVAL_MS * 10);
    });
    expect(onKey).toHaveBeenCalledTimes(8);
  });

  it("stops D-Pad hold-repeat cleanly on disconnect and unmount", () => {
    vi.useFakeTimers();
    const onKey = vi.fn();
    const baseProps = createBaseProps({ onKey });
    const container = mount(<PowerNavScreen {...baseProps} />);

    const upBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="dpad-up"]',
    )!;

    // Hold Up, then disconnect mid-hold
    dispatchPointer(upBtn, "pointerdown");
    expect(onKey).toHaveBeenCalledTimes(1);

    rerender(<PowerNavScreen {...baseProps} connected={false} />);
    act(() => {
      vi.advanceTimersByTime(DPAD_REPEAT_DELAY_MS + DPAD_REPEAT_INTERVAL_MS * 5);
    });
    expect(onKey).toHaveBeenCalledTimes(1);

    // Reconnect, hold Left, then unmount mid-hold
    rerender(<PowerNavScreen {...baseProps} connected={true} />);
    const leftBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="dpad-left"]',
    )!;
    dispatchPointer(leftBtn, "pointerdown");
    expect(onKey).toHaveBeenCalledTimes(2);

    act(() => {
      render(null, container);
    });
    act(() => {
      vi.advanceTimersByTime(DPAD_REPEAT_DELAY_MS + DPAD_REPEAT_INTERVAL_MS * 5);
    });
    expect(onKey).toHaveBeenCalledTimes(2);
  });
});

describe("PowerNavScreen — Window Shortcuts", () => {
  it("runs Alt+Tab switcher lifecycle (start -> Next -> Done) and dispatches window shortcuts", () => {
    const onWindow = vi.fn();
    const container = mount(<PowerNavScreen {...createBaseProps({ onWindow })} />);

    // Alt+Tab bar is hidden until activated
    expect(container.querySelector('[data-testid="alt-tab-bar"]')).toBeNull();

    const altTabBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="win-btn-alt-tab"]',
    )!;
    act(() => {
      altTabBtn.click();
    });
    expect(onWindow).toHaveBeenLastCalledWith("alt_tab_start");
    expect(container.querySelector('[data-testid="alt-tab-bar"]')).not.toBeNull();

    const nextBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="win-btn-alt-tab-next"]',
    )!;
    const doneBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="win-btn-alt-tab-commit"]',
    )!;

    act(() => {
      nextBtn.click();
      nextBtn.click();
    });
    expect(onWindow).toHaveBeenNthCalledWith(2, "alt_tab_next");
    expect(onWindow).toHaveBeenNthCalledWith(3, "alt_tab_next");

    act(() => {
      doneBtn.click();
    });
    expect(onWindow).toHaveBeenNthCalledWith(4, "alt_tab_commit");
    expect(container.querySelector('[data-testid="alt-tab-bar"]')).toBeNull();

    // Remaining window shortcuts
    const shortcuts: Array<[string, string]> = [
      ["win-btn-show-desktop", "show_desktop"],
      ["win-btn-fullscreen", "fullscreen"],
      ["win-btn-close-window", "close_window"],
    ];
    for (const [testId, expectedCmd] of shortcuts) {
      const btn = container.querySelector<HTMLButtonElement>(
        `button[data-testid="${testId}"]`,
      )!;
      act(() => {
        btn.click();
      });
      expect(onWindow).toHaveBeenLastCalledWith(expectedCmd);
    }
  });

  it("resets Alt+Tab bar on disconnect and commits alt_tab_commit if unmounted while active", () => {
    const onWindow = vi.fn();
    const baseProps = createBaseProps({ onWindow });
    const container = mount(<PowerNavScreen {...baseProps} />);

    const altTabBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="win-btn-alt-tab"]',
    )!;
    act(() => {
      altTabBtn.click();
    });
    expect(container.querySelector('[data-testid="alt-tab-bar"]')).not.toBeNull();

    // Disconnect hides bar cleanly without sending commit over dead socket
    rerender(<PowerNavScreen {...baseProps} connected={false} />);
    expect(container.querySelector('[data-testid="alt-tab-bar"]')).toBeNull();
    expect(onWindow).toHaveBeenCalledTimes(1);

    // Reconnect, start Alt+Tab, then unmount while still connected -> commits Alt+Tab safely
    rerender(<PowerNavScreen {...baseProps} connected={true} />);
    act(() => {
      altTabBtn.click();
    });
    expect(onWindow).toHaveBeenCalledTimes(2);
    expect(onWindow).toHaveBeenLastCalledWith("alt_tab_start");

    act(() => {
      render(null, container);
    });
    expect(onWindow).toHaveBeenCalledTimes(3);
    expect(onWindow).toHaveBeenLastCalledWith("alt_tab_commit");
  });
});

describe("PowerNavScreen — Guarded Power Actions & Ack Status", () => {
  it("sends Lock immediately and blocks Sleep/Shutdown behind ConfirmModal until explicitly confirmed", () => {
    const onPower = vi.fn();
    const container = mount(
      <PowerNavScreen
        {...createBaseProps({ onPower, hostDisplayName: "Living Room PC" })}
      />,
    );

    const lockBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="power-btn-lock"]',
    )!;
    const sleepBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="power-btn-sleep"]',
    )!;
    const shutdownBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="power-btn-shutdown"]',
    )!;

    // Lock fires immediately with no modal
    act(() => {
      lockBtn.click();
    });
    expect(onPower).toHaveBeenCalledTimes(1);
    expect(onPower).toHaveBeenLastCalledWith("lock");
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    // Sleep opens ConfirmModal and does NOT fire power yet
    act(() => {
      sleepBtn.click();
    });
    expect(onPower).toHaveBeenCalledTimes(1);

    const sleepDialog = container.querySelector<HTMLElement>('[role="dialog"]');
    expect(sleepDialog).not.toBeNull();
    expect(sleepDialog!.textContent).toContain("Put Living Room PC to sleep?");
    const sleepCancel = container.querySelector<HTMLButtonElement>(
      'button[data-testid="confirm-modal-cancel"]',
    )!;
    expect(document.activeElement).toBe(sleepCancel);

    // Cancelling Sleep closes modal and never fires power
    act(() => {
      sleepCancel.click();
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(onPower).toHaveBeenCalledTimes(1);

    // Re-opening Sleep and clicking Confirm fires power("sleep")
    act(() => {
      sleepBtn.click();
    });
    const sleepConfirm = container.querySelector<HTMLButtonElement>(
      'button[data-testid="confirm-modal-confirm"]',
    )!;
    act(() => {
      sleepConfirm.click();
    });
    expect(onPower).toHaveBeenCalledTimes(2);
    expect(onPower).toHaveBeenLastCalledWith("sleep");
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    // Shutdown opens ConfirmModal with expected prompt and blocks until confirmed
    act(() => {
      shutdownBtn.click();
    });
    expect(onPower).toHaveBeenCalledTimes(2);

    const shutdownDialog = container.querySelector<HTMLElement>('[role="dialog"]');
    expect(shutdownDialog).not.toBeNull();
    expect(shutdownDialog!.textContent).toContain("Shut down Living Room PC?");
    const shutdownCancel = container.querySelector<HTMLButtonElement>(
      'button[data-testid="confirm-modal-cancel"]',
    )!;
    expect(document.activeElement).toBe(shutdownCancel);

    const shutdownConfirm = container.querySelector<HTMLButtonElement>(
      'button[data-testid="confirm-modal-confirm"]',
    )!;
    act(() => {
      shutdownConfirm.click();
    });
    expect(onPower).toHaveBeenCalledTimes(3);
    expect(onPower).toHaveBeenLastCalledWith("shutdown");
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("displays brief confirmation status on power_ack and auto-clears after timeout", () => {
    vi.useFakeTimers();
    const baseProps = createBaseProps({ hostDisplayName: "Living Room PC" });
    const container = mount(<PowerNavScreen {...baseProps} />);

    expect(container.querySelector('[data-testid="power-ack-status"]')).toBeNull();

    const ack: PowerAckState = { cmd: "sleep", ts: 1_734_500_000_123 };
    rerender(<PowerNavScreen {...baseProps} lastPowerAck={ack} />);

    const banner = container.querySelector<HTMLElement>(
      '[data-testid="power-ack-status"]',
    );
    expect(banner).not.toBeNull();
    expect(banner!.textContent).toContain("Sleep");
    expect(banner!.textContent).toContain("Living Room PC");

    act(() => {
      vi.advanceTimersByTime(POWER_ACK_BANNER_MS);
    });
    expect(container.querySelector('[data-testid="power-ack-status"]')).toBeNull();
  });

  it("disables all controls and closes open confirm modal when disconnected", () => {
    const baseProps = createBaseProps();
    const container = mount(<PowerNavScreen {...baseProps} />);

    // Open shutdown modal while connected
    const shutdownBtn = container.querySelector<HTMLButtonElement>(
      'button[data-testid="power-btn-shutdown"]',
    )!;
    act(() => {
      shutdownBtn.click();
    });
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();

    // Disconnect -> modal closes and all control buttons become disabled
    rerender(<PowerNavScreen {...baseProps} connected={false} />);
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    const controlTestIds = [
      "win-btn-alt-tab",
      "win-btn-show-desktop",
      "win-btn-fullscreen",
      "win-btn-close-window",
      "power-btn-lock",
      "power-btn-sleep",
      "power-btn-shutdown",
      "dpad-up",
      "dpad-down",
      "dpad-left",
      "dpad-right",
      "dpad-ok",
      "dpad-back",
    ];
    for (const testId of controlTestIds) {
      const btn = container.querySelector<HTMLButtonElement>(
        `button[data-testid="${testId}"]`,
      );
      expect(btn).not.toBeNull();
      expect(btn!.disabled).toBe(true);
    }
  });
});
