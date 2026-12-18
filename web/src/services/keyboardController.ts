import type { KeyName, ModKey } from "../protocol/types";

export const INPUT_SENTINEL = "\u200B";
export const MAX_PREVIEW_CHARS = 48;

export const STICKY_MOD_ORDER: readonly ModKey[] = [
  "ctrl",
  "alt",
  "win",
  "shift",
];

export type QuickShortcut = "copy" | "paste" | "close_tab";

export interface KeyboardCallbacks {
  onText: (text: string) => void;
  onKey: (key: KeyName, mods?: ModKey[]) => void;
}

export interface InputDiffResult {
  resetValue: string;
}

const KEYDOWN_MAP: Readonly<Record<string, KeyName>> = {
  Enter: "enter",
  Escape: "escape",
  Tab: "tab",
  Backspace: "backspace",
  Delete: "delete",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Home: "home",
  End: "end",
  PageUp: "page_up",
  PageDown: "page_down",
};

const QUICK_SHORTCUTS: Readonly<
  Record<QuickShortcut, { key: KeyName; mods: ModKey[] }>
> = {
  copy: { key: "c", mods: ["ctrl"] },
  paste: { key: "v", mods: ["ctrl"] },
  close_tab: { key: "w", mods: ["ctrl"] },
};

function mapSingleCharToKeyName(char: string): KeyName | null {
  if (char === " ") {
    return "space";
  }
  if (char === "\n" || char === "\r") {
    return "enter";
  }
  if (char === "\t") {
    return "tab";
  }
  const lower = char.toLowerCase();
  if (lower.length === 1) {
    const code = lower.charCodeAt(0);
    const isDigit = code >= 48 && code <= 57;
    const isLetter = code >= 97 && code <= 122;
    if (isDigit || isLetter) {
      return lower as KeyName;
    }
  }
  return null;
}

function appendPreview(current: string, text: string): string {
  const cleaned = text.replace(/\r\n/g, " ").replace(/[\r\n]/g, " ");
  const chars = Array.from(current + cleaned);
  if (chars.length <= MAX_PREVIEW_CHARS) {
    return chars.join("");
  }
  return chars.slice(chars.length - MAX_PREVIEW_CHARS).join("");
}

function trimLastPreviewChar(current: string): string {
  if (!current) {
    return "";
  }
  const chars = Array.from(current);
  chars.pop();
  return chars.join("");
}

/**
 * Pure, DOM-free controller for sticky modifiers, one-tap shortcuts, and
 * sentinel-based iOS soft-keyboard input diffing.
 */
export class KeyboardController {
  private readonly callbacks: KeyboardCallbacks;
  private readonly activeMods = new Set<ModKey>();
  private preview = "";

  constructor(callbacks: KeyboardCallbacks) {
    this.callbacks = callbacks;
  }

  getActiveModifiers(): ModKey[] {
    return STICKY_MOD_ORDER.filter((mod) => this.activeMods.has(mod));
  }

  toggleModifier(mod: ModKey): ModKey[] {
    if (this.activeMods.has(mod)) {
      this.activeMods.delete(mod);
    } else {
      this.activeMods.add(mod);
    }
    return this.getActiveModifiers();
  }

  clearModifiers(): void {
    this.activeMods.clear();
  }

  getPreview(): string {
    return this.preview;
  }

  clearPreview(): void {
    this.preview = "";
  }

  reset(): void {
    this.activeMods.clear();
    this.preview = "";
  }

  private emitKeyWithStickyMods(key: KeyName): void {
    const mods = this.getActiveModifiers();
    this.activeMods.clear();
    if (mods.length > 0) {
      this.callbacks.onKey(key, mods);
    } else {
      this.callbacks.onKey(key);
    }
  }

  sendSpecialKey(key: KeyName): void {
    if (key === "enter") {
      this.preview = "";
    } else if (key === "backspace") {
      this.preview = trimLastPreviewChar(this.preview);
    }
    this.emitKeyWithStickyMods(key);
  }

  triggerShortcut(shortcut: QuickShortcut): void {
    this.activeMods.clear();
    const spec = QUICK_SHORTCUTS[shortcut];
    this.callbacks.onKey(spec.key, [...spec.mods]);
  }

  /**
   * Handle non-printable keyboard events directly (returns true if consumed so
   * the caller can preventDefault and avoid duplicate input events).
   */
  handleKeyDown(key: string): boolean {
    const mapped = KEYDOWN_MAP[key];
    if (!mapped) {
      return false;
    }
    this.sendSpecialKey(mapped);
    return true;
  }

  /**
   * Diff the sentinel-backed input field value to detect Backspace on an
   * empty-looking iOS field as well as typed/pasted ASCII or Unicode text.
   */
  handleInput(nextValue: string): InputDiffResult {
    if (nextValue === "") {
      this.preview = trimLastPreviewChar(this.preview);
      this.emitKeyWithStickyMods("backspace");
      return { resetValue: INPUT_SENTINEL };
    }

    if (nextValue === INPUT_SENTINEL) {
      return { resetValue: INPUT_SENTINEL };
    }

    const inserted = nextValue.split(INPUT_SENTINEL).join("");
    if (inserted.length === 0) {
      return { resetValue: INPUT_SENTINEL };
    }

    if (this.activeMods.size > 0) {
      const chars = Array.from(inserted);
      if (chars.length === 1) {
        const chordKey = mapSingleCharToKeyName(chars[0]);
        if (chordKey !== null) {
          this.emitKeyWithStickyMods(chordKey);
          return { resetValue: INPUT_SENTINEL };
        }
      }
      this.activeMods.clear();
    }

    this.preview = appendPreview(this.preview, inserted);
    this.callbacks.onText(inserted);
    return { resetValue: INPUT_SENTINEL };
  }
}
