import type { WsConnectionState } from "../../services/wsClient";

export type StatusPillModifier =
  | "connected"
  | "connecting"
  | "reconnecting"
  | "offline";

export interface TopBarProps {
  hostName: string;
  connectionState: WsConnectionState;
  onOpenHostSwitcher: () => void;
  onOpenSettings: () => void;
  hostSwitcherOpen?: boolean;
}

export function formatStatusPill(state: WsConnectionState): {
  label: string;
  modifier: StatusPillModifier;
} {
  if (state === "connected") {
    return { label: "Connected", modifier: "connected" };
  }
  if (state === "reconnecting") {
    return { label: "Reconnecting", modifier: "reconnecting" };
  }
  if (state === "connecting") {
    return { label: "Connecting", modifier: "connecting" };
  }
  return { label: "Offline", modifier: "offline" };
}

export function TopBar({
  hostName,
  connectionState,
  onOpenHostSwitcher,
  onOpenSettings,
  hostSwitcherOpen = false,
}: TopBarProps) {
  const pill = formatStatusPill(connectionState);

  return (
    <header class="top-bar" data-testid="top-bar">
      <button
        type="button"
        class="host-selector-btn"
        data-testid="host-switcher-btn"
        aria-haspopup="dialog"
        aria-expanded={hostSwitcherOpen ? "true" : "false"}
        aria-label={`Switch active PC, current: ${hostName}`}
        onClick={onOpenHostSwitcher}
      >
        <span class="host-title">{hostName}</span>
        <span class="host-selector-caret" aria-hidden="true">
          ▾
        </span>
      </button>

      <div class="top-bar__controls">
        <span
          class={`status-pill status-pill--${pill.modifier}`}
          data-testid="status-pill"
          role="status"
          aria-live="polite"
        >
          <span class="status-dot" aria-hidden="true" />
          {pill.label}
        </span>
        <button
          type="button"
          class="icon-btn"
          data-testid="settings-btn"
          aria-label="Open settings"
          onClick={onOpenSettings}
        >
          Settings
        </button>
      </div>
    </header>
  );
}
