import { useEffect, useState } from "preact/hooks";
import type { SavedHost } from "../../services/hostStore";
import {
  DEFAULT_HEALTH_TIMEOUT_MS,
  fetchHostHealth,
} from "../../services/pairingApi";

export type HostHealthStatus = "checking" | "online" | "offline";

export interface HostSwitcherSheetProps {
  open: boolean;
  hosts: readonly SavedHost[];
  activeHostId: string | null;
  onSelectHost: (host: SavedHost) => void;
  onRemoveHost: (hostId: string) => void;
  onAddHost: () => void;
  onClose: () => void;
  fetchImpl?: typeof fetch;
  healthTimeoutMs?: number;
}

function formatHealthLabel(status: HostHealthStatus): string {
  if (status === "online") {
    return "Online";
  }
  if (status === "offline") {
    return "Offline";
  }
  return "Checking...";
}

function formatHostEndpoint(host: SavedHost): string {
  const address = host.mdnsHost.trim() || host.lastIp.trim();
  return address ? `${address}:${host.port}` : `Port ${host.port}`;
}

export function HostSwitcherSheet({
  open,
  hosts,
  activeHostId,
  onSelectHost,
  onRemoveHost,
  onAddHost,
  onClose,
  fetchImpl,
  healthTimeoutMs = DEFAULT_HEALTH_TIMEOUT_MS,
}: HostSwitcherSheetProps) {
  const [healthById, setHealthById] = useState<Record<string, HostHealthStatus>>(
    {},
  );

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

  useEffect(() => {
    if (!open) {
      return;
    }

    const controller = new AbortController();
    const initial: Record<string, HostHealthStatus> = {};
    for (const host of hosts) {
      initial[host.id] = "checking";
    }
    setHealthById(initial);

    // Probe all saved hosts in parallel with AbortController cleanup on close.
    for (const host of hosts) {
      void fetchHostHealth(host, healthTimeoutMs, {
        fetchImpl,
        signal: controller.signal,
      }).then((outcome) => {
        if (controller.signal.aborted) {
          return;
        }
        const status: HostHealthStatus = outcome.ok ? "online" : "offline";
        setHealthById((prev) => ({ ...prev, [host.id]: status }));
      });
    }

    return () => {
      controller.abort();
    };
  }, [fetchImpl, healthTimeoutMs, hosts, open]);

  if (!open) {
    return null;
  }

  return (
    <div
      class="sheet-backdrop"
      data-testid="host-switcher-sheet"
      role="presentation"
      onClick={onClose}
    >
      <section
        class="host-switcher-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Switch host PC"
        onClick={(event) => event.stopPropagation()}
      >
        <div class="sheet-header">
          <h2 class="sheet-title">Saved PCs</h2>
          <button
            type="button"
            class="icon-btn"
            aria-label="Close PC switcher"
            onClick={onClose}
          >
            Done
          </button>
        </div>

        {hosts.length === 0 ? (
          <p class="host-switcher-empty">
            No saved PCs yet. Add a PC to get started.
          </p>
        ) : (
          <ul class="host-list" role="list">
            {hosts.map((host) => {
              const isActive = host.id === activeHostId;
              const status: HostHealthStatus = healthById[host.id] ?? "checking";
              const statusLabel = formatHealthLabel(status);

              return (
                <li
                  key={host.id}
                  class={`host-row${isActive ? " host-row--active" : ""}`}
                  data-testid={`host-item-${host.id}`}
                >
                  <button
                    type="button"
                    class="host-row__select"
                    data-testid={`host-select-${host.id}`}
                    aria-current={isActive ? "true" : undefined}
                    onClick={() => onSelectHost(host)}
                  >
                    <span
                      class={`host-health-dot host-health-dot--${status}`}
                      data-testid={`host-health-${host.id}`}
                      data-status={status}
                      aria-label={statusLabel}
                    />
                    <span class="host-row__meta">
                      <span class="host-row__name">
                        {host.name}
                        {isActive && (
                          <span class="host-row__badge">Active</span>
                        )}
                      </span>
                      <span class="host-row__sub">
                        {formatHostEndpoint(host)} · {statusLabel}
                      </span>
                    </span>
                  </button>

                  <button
                    type="button"
                    class="host-row__remove"
                    data-testid={`host-remove-${host.id}`}
                    aria-label={`Remove ${host.name}`}
                    onClick={() => onRemoveHost(host.id)}
                  >
                    Remove
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        <div class="sheet-footer">
          <button
            type="button"
            class="btn btn-primary"
            data-testid="add-pc-btn"
            onClick={onAddHost}
          >
            + Add PC
          </button>
        </div>
      </section>
    </div>
  );
}
