import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { KeyName, ModKey } from "../../protocol/types";
import {
  INPUT_SENTINEL,
  KeyboardController,
  STICKY_MOD_ORDER,
  type QuickShortcut,
} from "../../services/keyboardController";

export interface KeyboardOverlayProps {
  open: boolean;
  connected: boolean;
  onText: (text: string) => void;
  onKey: (key: KeyName, mods?: ModKey[]) => void;
  onClose: () => void;
}

const MOD_LABELS: Readonly<Record<ModKey, string>> = {
  ctrl: "Ctrl",
  alt: "Alt",
  win: "Win",
  shift: "Shift",
};

const QUICK_SHORTCUT_BUTTONS: ReadonlyArray<{
  id: QuickShortcut;
  label: string;
}> = [
  { id: "copy", label: "Copy" },
  { id: "paste", label: "Paste" },
  { id: "close_tab", label: "Close Tab" },
];

function resetSentinelInput(input: HTMLInputElement | null): void {
  if (!input) {
    return;
  }
  input.value = INPUT_SENTINEL;
  try {
    input.setSelectionRange(INPUT_SENTINEL.length, INPUT_SENTINEL.length);
  } catch {
    // Ignore selection errors on unsupported environments.
  }
}

export function KeyboardOverlay({
  open,
  connected,
  onText,
  onKey,
  onClose,
}: KeyboardOverlayProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const composingRef = useRef(false);
  const callbacksRef = useRef({ onText, onKey });
  callbacksRef.current = { onText, onKey };

  const controllerRef = useRef<KeyboardController | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = new KeyboardController({
      onText: (text) => callbacksRef.current.onText(text),
      onKey: (key, mods) => callbacksRef.current.onKey(key, mods),
    });
  }

  const [activeMods, setActiveMods] = useState<ModKey[]>([]);
  const [preview, setPreview] = useState("");

  const syncUiFromController = useCallback(() => {
    const controller = controllerRef.current;
    if (!controller) {
      return;
    }
    setActiveMods(controller.getActiveModifiers());
    setPreview(controller.getPreview());
  }, []);

  const focusInput = useCallback(() => {
    const input = inputRef.current;
    if (!input) {
      return;
    }
    resetSentinelInput(input);
    input.focus();
  }, []);

  useEffect(() => {
    if (!open) {
      controllerRef.current?.reset();
      composingRef.current = false;
      setActiveMods([]);
      setPreview("");
      return;
    }
    focusInput();
  }, [focusInput, open]);

  const keepKeyboardFocus = useCallback((event: Event) => {
    event.preventDefault();
  }, []);

  const handleInput = useCallback(
    (event: Event) => {
      if (composingRef.current) {
        return;
      }
      const input = event.currentTarget as HTMLInputElement;
      const controller = controllerRef.current;
      if (!controller) {
        return;
      }
      if (!connected) {
        resetSentinelInput(input);
        return;
      }
      const { resetValue } = controller.handleInput(input.value);
      input.value = resetValue;
      try {
        input.setSelectionRange(resetValue.length, resetValue.length);
      } catch {
        // Ignore selection errors on unsupported environments.
      }
      syncUiFromController();
    },
    [connected, syncUiFromController],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (composingRef.current || !connected) {
        return;
      }
      const controller = controllerRef.current;
      if (!controller) {
        return;
      }
      if (controller.handleKeyDown(event.key)) {
        event.preventDefault();
        resetSentinelInput(inputRef.current);
        syncUiFromController();
      }
    },
    [connected, syncUiFromController],
  );

  const handleCompositionStart = useCallback(() => {
    composingRef.current = true;
  }, []);

  const handleCompositionEnd = useCallback(
    (event: Event) => {
      composingRef.current = false;
      handleInput(event);
    },
    [handleInput],
  );

  const handleToggleMod = useCallback(
    (mod: ModKey) => {
      const controller = controllerRef.current;
      if (!controller) {
        return;
      }
      setActiveMods(controller.toggleModifier(mod));
      inputRef.current?.focus();
    },
    [],
  );

  const handleSpecialKey = useCallback(
    (key: KeyName) => {
      if (!connected) {
        return;
      }
      controllerRef.current?.sendSpecialKey(key);
      syncUiFromController();
      inputRef.current?.focus();
    },
    [connected, syncUiFromController],
  );

  const handleShortcut = useCallback(
    (shortcut: QuickShortcut) => {
      if (!connected) {
        return;
      }
      controllerRef.current?.triggerShortcut(shortcut);
      syncUiFromController();
      inputRef.current?.focus();
    },
    [connected, syncUiFromController],
  );

  const handleClearPreview = useCallback(() => {
    controllerRef.current?.clearPreview();
    setPreview("");
    focusInput();
  }, [focusInput]);

  if (!open) {
    return null;
  }

  return (
    <section
      class="keyboard-overlay"
      data-testid="keyboard-overlay"
      aria-label="Live keyboard input"
    >
      <div class="keyboard-overlay__head">
        <div
          class="keyboard-preview"
          data-testid="keyboard-preview"
          onClick={focusInput}
        >
          {preview ? (
            <span class="keyboard-preview__text">{preview}</span>
          ) : (
            <span class="keyboard-preview__placeholder">
              {connected
                ? "Type to stream to PC..."
                : "Waiting for host connection..."}
            </span>
          )}
        </div>

        <div class="keyboard-overlay__actions">
          {preview && (
            <button
              type="button"
              class="kb-head-btn"
              data-testid="keyboard-clear-btn"
              onMouseDown={keepKeyboardFocus}
              onPointerDown={keepKeyboardFocus}
              onClick={handleClearPreview}
            >
              Clear
            </button>
          )}
          <button
            type="button"
            class="kb-head-btn kb-head-btn--primary"
            data-testid="keyboard-close-btn"
            aria-label="Hide keyboard"
            onClick={onClose}
          >
            Done
          </button>
        </div>
      </div>

      <input
        ref={inputRef}
        type="text"
        class="keyboard-capture-input"
        data-testid="keyboard-input"
        aria-label="Keyboard text input"
        defaultValue={INPUT_SENTINEL}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellcheck={false}
        enterKeyHint="send"
        onInput={handleInput}
        onKeyDown={handleKeyDown}
        onCompositionStart={handleCompositionStart}
        onCompositionEnd={handleCompositionEnd}
      />

      <div
        class="keyboard-toolbar"
        role="toolbar"
        aria-label="Keyboard accessory bar"
      >
        <div class="keyboard-toolbar__row">
          <button
            type="button"
            class="kb-key-btn"
            data-testid="key-btn-escape"
            disabled={!connected}
            onMouseDown={keepKeyboardFocus}
            onPointerDown={keepKeyboardFocus}
            onClick={() => handleSpecialKey("escape")}
          >
            Esc
          </button>
          <button
            type="button"
            class="kb-key-btn"
            data-testid="key-btn-tab"
            disabled={!connected}
            onMouseDown={keepKeyboardFocus}
            onPointerDown={keepKeyboardFocus}
            onClick={() => handleSpecialKey("tab")}
          >
            Tab
          </button>

          {STICKY_MOD_ORDER.map((mod) => {
            const active = activeMods.includes(mod);
            return (
              <button
                key={mod}
                type="button"
                class={`kb-key-btn kb-key-btn--mod${active ? " kb-key-btn--active" : ""}`}
                data-testid={`mod-btn-${mod}`}
                aria-pressed={active ? "true" : "false"}
                disabled={!connected}
                onMouseDown={keepKeyboardFocus}
                onPointerDown={keepKeyboardFocus}
                onClick={() => handleToggleMod(mod)}
              >
                {MOD_LABELS[mod]}
              </button>
            );
          })}
        </div>

        <div class="keyboard-toolbar__row">
          {QUICK_SHORTCUT_BUTTONS.map((item) => (
            <button
              key={item.id}
              type="button"
              class="kb-key-btn kb-key-btn--shortcut"
              data-testid={`shortcut-btn-${item.id}`}
              disabled={!connected}
              onMouseDown={keepKeyboardFocus}
              onPointerDown={keepKeyboardFocus}
              onClick={() => handleShortcut(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
