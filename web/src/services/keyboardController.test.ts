import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  INPUT_SENTINEL,
  KeyboardController,
} from "./keyboardController";
import { KeyboardOverlay } from "../screens/components/KeyboardOverlay";
import { TrackpadScreen } from "../screens/TrackpadScreen";

let mountContainer: HTMLDivElement | null = null;

afterEach(() => {
  if (mountContainer) {
    act(() => {
      render(null, mountContainer!);
    });
    mountContainer.remove();
    mountContainer = null;
  }
});

describe("KeyboardController", () => {
  it("streams plain ASCII and Unicode/emoji text via sentinel diffing", () => {
    const onText = vi.fn();
    const onKey = vi.fn();
    const controller = new KeyboardController({ onText, onKey });

    const r1 = controller.handleInput(`${INPUT_SENTINEL}h`);
    expect(r1.resetValue).toBe(INPUT_SENTINEL);
    expect(onText).toHaveBeenNthCalledWith(1, "h");

    const r2 = controller.handleInput(`${INPUT_SENTINEL}ello 🌍`);
    expect(r2.resetValue).toBe(INPUT_SENTINEL);
    expect(onText).toHaveBeenNthCalledWith(2, "ello 🌍");
    expect(controller.getPreview()).toBe("hello 🌍");
    expect(onKey).not.toHaveBeenCalled();

    // Unchanged sentinel emits nothing
    controller.handleInput(INPUT_SENTINEL);
    expect(onText).toHaveBeenCalledTimes(2);
  });

  it("detects iOS soft-keyboard Backspace when sentinel is deleted and trims emoji safely", () => {
    const onText = vi.fn();
    const onKey = vi.fn();
    const controller = new KeyboardController({ onText, onKey });

    controller.handleInput(`${INPUT_SENTINEL}hi😀`);
    expect(controller.getPreview()).toBe("hi😀");

    // Deleting sentinel emits backspace and removes whole emoji grapheme/codepoint
    const res = controller.handleInput("");
    expect(res.resetValue).toBe(INPUT_SENTINEL);
    expect(onKey).toHaveBeenCalledWith("backspace");
    expect(controller.getPreview()).toBe("hi");

    // Works even when preview is already empty
    controller.handleInput("");
    controller.handleInput("");
    controller.handleInput("");
    expect(controller.getPreview()).toBe("");
    expect(onKey).toHaveBeenCalledTimes(4);
  });

  it("handles keydown for Enter, Escape, Tab, and Backspace with active sticky modifiers", () => {
    const onText = vi.fn();
    const onKey = vi.fn();
    const controller = new KeyboardController({ onText, onKey });

    controller.handleInput(`${INPUT_SENTINEL}search`);
    expect(controller.handleKeyDown("Enter")).toBe(true);
    expect(onKey).toHaveBeenNthCalledWith(1, "enter");
    expect(controller.getPreview()).toBe("");

    controller.toggleModifier("alt");
    expect(controller.handleKeyDown("Tab")).toBe(true);
    expect(onKey).toHaveBeenNthCalledWith(2, "tab", ["alt"]);
    expect(controller.getActiveModifiers()).toEqual([]);

    expect(controller.handleKeyDown("Escape")).toBe(true);
    expect(onKey).toHaveBeenNthCalledWith(3, "escape");

    expect(controller.handleKeyDown("Backspace")).toBe(true);
    expect(onKey).toHaveBeenNthCalledWith(4, "backspace");

    // Regular character keydowns return false so input/sentinel handles them
    expect(controller.handleKeyDown("a")).toBe(false);
    expect(controller.handleKeyDown("Unidentified")).toBe(false);
  });

  it("toggles sticky modifiers in canonical order, emits chorded single chars, and auto-clears", () => {
    const onText = vi.fn();
    const onKey = vi.fn();
    const controller = new KeyboardController({ onText, onKey });

    expect(controller.toggleModifier("shift")).toEqual(["shift"]);
    expect(controller.toggleModifier("ctrl")).toEqual(["ctrl", "shift"]);

    // Toggling off works
    expect(controller.toggleModifier("shift")).toEqual(["ctrl"]);

    // Typing a chordable single letter with Ctrl emits k_key("f", ["ctrl"]) and auto-clears
    controller.handleInput(`${INPUT_SENTINEL}F`);
    expect(onKey).toHaveBeenCalledWith("f", ["ctrl"]);
    expect(onText).not.toHaveBeenCalled();
    expect(controller.getActiveModifiers()).toEqual([]);

    // Next character without sticky mods goes through k_text
    controller.handleInput(`${INPUT_SENTINEL}x`);
    expect(onText).toHaveBeenCalledWith("x");

    // Multi-modifier chord with special key auto-clears
    controller.toggleModifier("ctrl");
    controller.toggleModifier("shift");
    controller.sendSpecialKey("tab");
    expect(onKey).toHaveBeenLastCalledWith("tab", ["ctrl", "shift"]);
    expect(controller.getActiveModifiers()).toEqual([]);

    // Non-chordable Unicode character with sticky mod falls back to k_text and clears mod
    controller.toggleModifier("shift");
    controller.handleInput(`${INPUT_SENTINEL}é`);
    expect(onText).toHaveBeenLastCalledWith("é");
    expect(controller.getActiveModifiers()).toEqual([]);
  });

  it("emits one-tap quick shortcuts Copy, Paste, and Close Tab and clears sticky modifiers", () => {
    const onText = vi.fn();
    const onKey = vi.fn();
    const controller = new KeyboardController({ onText, onKey });

    controller.toggleModifier("alt");
    controller.triggerShortcut("copy");
    expect(onKey).toHaveBeenNthCalledWith(1, "c", ["ctrl"]);
    expect(controller.getActiveModifiers()).toEqual([]);

    controller.triggerShortcut("paste");
    expect(onKey).toHaveBeenNthCalledWith(2, "v", ["ctrl"]);

    controller.triggerShortcut("close_tab");
    expect(onKey).toHaveBeenNthCalledWith(3, "w", ["ctrl"]);
  });
});

describe("KeyboardOverlay & TrackpadScreen keyboard trigger", () => {
  it("renders focused sentinel input, live preview, sticky modifiers, and quick shortcuts", () => {
    const onText = vi.fn();
    const onKey = vi.fn();
    const onClose = vi.fn();

    mountContainer = document.createElement("div");
    document.body.appendChild(mountContainer);
    act(() => {
      render(
        h(KeyboardOverlay, {
          open: true,
          connected: true,
          onText,
          onKey,
          onClose,
        }),
        mountContainer!,
      );
    });

    const input = mountContainer.querySelector<HTMLInputElement>(
      '[data-testid="keyboard-input"]',
    );
    expect(input).not.toBeNull();
    expect(input!.value).toBe(INPUT_SENTINEL);
    expect(document.activeElement).toBe(input);

    // Type text through the sentinel input
    act(() => {
      input!.value = `${INPUT_SENTINEL}hello`;
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onText).toHaveBeenCalledWith("hello");
    expect(input!.value).toBe(INPUT_SENTINEL);
    expect(
      mountContainer.querySelector('[data-testid="keyboard-preview"]')?.textContent,
    ).toContain("hello");

    // Toggle Ctrl sticky modifier and send Tab -> emits k_key("tab", ["ctrl"]) and resets aria-pressed
    const ctrlBtn = mountContainer.querySelector<HTMLButtonElement>(
      '[data-testid="mod-btn-ctrl"]',
    );
    const tabBtn = mountContainer.querySelector<HTMLButtonElement>(
      '[data-testid="key-btn-tab"]',
    );
    expect(ctrlBtn).not.toBeNull();
    expect(tabBtn).not.toBeNull();

    act(() => {
      ctrlBtn!.click();
    });
    expect(ctrlBtn!.getAttribute("aria-pressed")).toBe("true");

    act(() => {
      tabBtn!.click();
    });
    expect(onKey).toHaveBeenCalledWith("tab", ["ctrl"]);
    expect(ctrlBtn!.getAttribute("aria-pressed")).toBe("false");

    // One-tap Copy button
    const copyBtn = mountContainer.querySelector<HTMLButtonElement>(
      '[data-testid="shortcut-btn-copy"]',
    );
    expect(copyBtn).not.toBeNull();
    act(() => {
      copyBtn!.click();
    });
    expect(onKey).toHaveBeenCalledWith("c", ["ctrl"]);
  });

  it("toggles KeyboardOverlay from TrackpadScreen floating button without triggering trackpad events", () => {
    const onMove = vi.fn();
    const onButton = vi.fn();
    const onScroll = vi.fn();
    const onText = vi.fn();
    const onKey = vi.fn();

    mountContainer = document.createElement("div");
    document.body.appendChild(mountContainer);
    act(() => {
      render(
        h(TrackpadScreen, {
          connected: true,
          naturalScroll: true,
          onMove,
          onButton,
          onScroll,
          onText,
          onKey,
        }),
        mountContainer!,
      );
    });

    const surface = mountContainer.querySelector('[data-testid="trackpad-surface"]');
    const toggleBtn = mountContainer.querySelector<HTMLButtonElement>(
      '[data-testid="keyboard-toggle-btn"]',
    );
    expect(surface).not.toBeNull();
    expect(toggleBtn).not.toBeNull();
    // Floating button must NOT be inside the touch-hijacked trackpad surface
    expect(surface!.contains(toggleBtn!)).toBe(false);
    expect(mountContainer.querySelector('[data-testid="keyboard-overlay"]')).toBeNull();

    act(() => {
      toggleBtn!.click();
    });
    expect(mountContainer.querySelector('[data-testid="keyboard-overlay"]')).not.toBeNull();
    expect(onMove).not.toHaveBeenCalled();
    expect(onButton).not.toHaveBeenCalled();

    const closeBtn = mountContainer.querySelector<HTMLButtonElement>(
      '[data-testid="keyboard-close-btn"]',
    );
    expect(closeBtn).not.toBeNull();
    act(() => {
      closeBtn!.click();
    });
    expect(mountContainer.querySelector('[data-testid="keyboard-overlay"]')).toBeNull();
  });
});
