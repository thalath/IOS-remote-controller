import { useCallback, useEffect } from "preact/hooks";
import {
  MAX_SENSITIVITY,
  MIN_SENSITIVITY,
  type UserPrefs,
} from "../../services/hostStore";
import type { WsConnectionState } from "../../services/wsClient";

export interface SettingsSheetProps {
  open: boolean;
  hostName: string;
  connectionState: WsConnectionState;
  rttMs: number | null;
  prefs: UserPrefs;
  onChangePrefs: (patch: Partial<UserPrefs>) => void;
  onClose: () => void;
  onUnpair: () => void;
}

function formatConnectionLabel(state: WsConnectionState): string {
  switch (state) {
    case "connected":
      return "Connected";
    case "connecting":
      return "Connecting";
    case "unauthorized":
      return "Unauthorized";
    case "revoked":
      return "Revoked";
    default:
      return "Disconnected";
  }
}

export function SettingsSheet({
  open,
  hostName,
  connectionState,
  rttMs,
  prefs,
  onChangePrefs,
  onClose,
  onUnpair,
}: SettingsSheetProps) {
  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose, open]);

  const handleSensitivityInput = useCallback(
    (event: Event) => {
      const target = event.currentTarget as HTMLInputElement;
      const value = Number.parseFloat(target.value);
      if (Number.isFinite(value)) {
        onChangePrefs({ sensitivity: Math.round(value * 10) / 10 });
      }
    },
    [onChangePrefs],
  );

  const handleAccelChange = useCallback(
    (event: Event) => {
      const target = event.currentTarget as HTMLInputElement;
      onChangePrefs({ accelEnabled: target.checked });
    },
    [onChangePrefs],
  );

  const handleNaturalScrollChange = useCallback(
    (event: Event) => {
      const target = event.currentTarget as HTMLInputElement;
      onChangePrefs({ naturalScroll: target.checked });
    },
    [onChangePrefs],
  );

  if (!open) {
    return null;
  }

  const rttClass =
    rttMs === null
      ? "rtt-badge"
      : rttMs < 30
        ? "rtt-badge rtt-badge--good"
        : "rtt-badge rtt-badge--warn";

  return (
    <div
      class="sheet-backdrop"
      data-testid="settings-sheet"
      role="presentation"
      onClick={onClose}
    >
      <section
        class="settings-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Trackpad settings"
        onClick={(event) => event.stopPropagation()}
      >
        <div class="sheet-header">
          <h2 class="sheet-title">Settings</h2>
          <button
            type="button"
            class="icon-btn"
            aria-label="Close settings"
            onClick={onClose}
          >
            Done
          </button>
        </div>

        <div class="sheet-stats">
          <div class="stat-item">
            <span class="stat-label">{hostName}</span>
            <span class="stat-sub">{formatConnectionLabel(connectionState)}</span>
          </div>
          <div class={rttClass} data-testid="settings-rtt-badge">
            <span class="rtt-badge__label">Median RTT</span>
            <span class="rtt-badge__value">
              {rttMs === null ? "-- ms" : `${rttMs.toFixed(1)} ms`}
            </span>
          </div>
        </div>

        <div class="settings-list">
          <div class="setting-row setting-row--stacked">
            <div class="setting-row__head">
              <label class="setting-label" for="sensitivity-slider">
                Cursor Sensitivity
              </label>
              <span class="setting-value">{prefs.sensitivity.toFixed(1)}x</span>
            </div>
            <input
              id="sensitivity-slider"
              data-testid="sensitivity-slider"
              class="range-input"
              type="range"
              min={MIN_SENSITIVITY}
              max={MAX_SENSITIVITY}
              step={0.1}
              value={prefs.sensitivity}
              onInput={handleSensitivityInput}
            />
          </div>

          <label class="setting-row">
            <span class="setting-copy">
              <span class="setting-label">Velocity Acceleration</span>
              <span class="setting-desc">Boost pointer speed on fast swipes</span>
            </span>
            <input
              type="checkbox"
              class="toggle-input"
              data-testid="accel-toggle"
              checked={prefs.accelEnabled}
              onChange={handleAccelChange}
            />
          </label>

          <label class="setting-row">
            <span class="setting-copy">
              <span class="setting-label">Natural Scroll</span>
              <span class="setting-desc">Content moves with your fingers (iOS style)</span>
            </span>
            <input
              type="checkbox"
              class="toggle-input"
              data-testid="natural-scroll-toggle"
              checked={prefs.naturalScroll}
              onChange={handleNaturalScrollChange}
            />
          </label>
        </div>

        <div class="sheet-footer">
          <button
            type="button"
            class="btn btn-danger"
            data-testid="unpair-btn"
            onClick={onUnpair}
          >
            Unpair Device
          </button>
        </div>
      </section>
    </div>
  );
}
