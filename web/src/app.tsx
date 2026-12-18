import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type {
  KeyName,
  MediaCmd,
  ModKey,
  MouseButton,
  MouseButtonAction,
  PowerCmd,
  WindowCmd,
} from "./protocol/types";
import { MediaScreen } from "./screens/MediaScreen";
import {
  PairScreen,
  hasPairQueryParam,
} from "./screens/PairScreen";
import { PowerNavScreen } from "./screens/PowerNavScreen";
import { TrackpadScreen } from "./screens/TrackpadScreen";
import { HostSwitcherSheet } from "./screens/components/HostSwitcherSheet";
import { SettingsSheet } from "./screens/components/SettingsSheet";
import { TopBar } from "./screens/components/TopBar";
import {
  getActiveHost,
  getSavedHosts,
  getUserPrefs,
  removeHost,
  saveUserPrefs,
  setActiveHost as persistActiveHost,
  upsertHost,
  type ActiveTab,
  type SavedHost,
  type UserPrefs,
} from "./services/hostStore";
import {
  buildHostCandidateBaseUrls,
  fetchHostInfo,
} from "./services/pairingApi";
import {
  WsClient,
  buildWsUrl,
  buildWsUrls,
  type WsClientSnapshot,
} from "./services/wsClient";

export interface AppProps {
  wsClient?: WsClient;
  fetchImpl?: typeof fetch;
}

const BOTTOM_TABS: ReadonlyArray<{
  id: ActiveTab;
  label: string;
}> = [
  { id: "trackpad", label: "Trackpad" },
  { id: "media", label: "Media" },
  { id: "nav", label: "Nav & Power" },
];

function wsUrlToHttpBaseUrl(wsUrl: string | null): string | null {
  if (!wsUrl) {
    return null;
  }
  try {
    const parsed = new URL(wsUrl);
    const protocol = parsed.protocol === "wss:" ? "https:" : "http:";
    return `${protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

export function App({ wsClient: externalClient, fetchImpl }: AppProps = {}) {
  const [prefs, setPrefs] = useState<UserPrefs>(() => getUserPrefs());
  const [savedHosts, setSavedHosts] = useState<SavedHost[]>(() =>
    getSavedHosts(),
  );
  const [activeHost, setActiveHost] = useState<SavedHost | null>(() =>
    hasPairQueryParam() ? null : getActiveHost(),
  );
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [addingHost, setAddingHost] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  const ownedClientRef = useRef<WsClient | null>(null);
  if (!externalClient && ownedClientRef.current === null) {
    ownedClientRef.current = new WsClient({
      sensitivity: prefs.sensitivity,
      accelEnabled: prefs.accelEnabled,
    });
  }
  const client = externalClient ?? ownedClientRef.current!;

  const prevExternalClientRef = useRef<WsClient | undefined>(externalClient);
  const [wsSnapshot, setWsSnapshot] = useState<WsClientSnapshot>(() =>
    client.getSnapshot(),
  );

  // Keep latest activeHost available for async callbacks without re-triggering WS connect.
  const activeHostRef = useRef<SavedHost | null>(activeHost);
  activeHostRef.current = activeHost;

  // Sync if a test or parent injects a new WsClient instance.
  useEffect(() => {
    if (prevExternalClientRef.current !== externalClient) {
      prevExternalClientRef.current = externalClient;
      setSavedHosts(getSavedHosts());
      setActiveHost(hasPairQueryParam() ? null : getActiveHost());
      setAddingHost(false);
      setSwitcherOpen(false);
      setWsSnapshot(client.getSnapshot());
    }
  }, [client, externalClient]);

  // Subscribe to WsClient state transitions and clean up on unmount.
  useEffect(() => {
    setWsSnapshot(client.getSnapshot());
    const unsubscribe = client.subscribe((next) => {
      setWsSnapshot(next);
    });
    return () => {
      unsubscribe();
      client.disconnect();
    };
  }, [client]);

  // Keep pointer coalescer preferences synced with saved UserPrefs.
  useEffect(() => {
    client.updatePrefs({
      sensitivity: prefs.sensitivity,
      accelEnabled: prefs.accelEnabled,
    });
  }, [client, prefs.accelEnabled, prefs.sensitivity]);

  // Connect or disconnect WebSocket when active host connection endpoint/token changes.
  const activeHostId = activeHost?.id ?? null;
  const activeHostMdns = activeHost?.mdnsHost ?? "";
  const activeHostIp = activeHost?.lastIp ?? "";
  const activeHostPort = activeHost?.port ?? 0;
  const activeHostToken = activeHost?.token ?? "";

  useEffect(() => {
    if (!activeHostId || !activeHostToken) {
      client.disconnect();
      return;
    }

    const candidates = buildWsUrls({
      mdnsHost: activeHostMdns,
      lastIp: activeHostIp,
      port: activeHostPort,
    });
    const urls = candidates.length > 0 ? candidates : [buildWsUrl()];
    client.connectCandidates(urls, activeHostToken);

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        client.reconnectNow();
      }
    };

    const handleOnline = () => {
      client.reconnectNow();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("online", handleOnline);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("online", handleOnline);
    };
  }, [
    activeHostId,
    activeHostIp,
    activeHostMdns,
    activeHostPort,
    activeHostToken,
    client,
  ]);

  // Refresh host metadata via authenticated GET /api/v1/info whenever a connection is established.
  useEffect(() => {
    if (
      wsSnapshot.state !== "connected" ||
      !activeHostId ||
      !activeHostToken
    ) {
      return;
    }

    const currentHost = activeHostRef.current;
    if (!currentHost || currentHost.id !== activeHostId) {
      return;
    }

    const baseUrl =
      wsUrlToHttpBaseUrl(wsSnapshot.activeUrl) ??
      buildHostCandidateBaseUrls(currentHost)[0];
    if (!baseUrl) {
      return;
    }

    const controller = new AbortController();
    void fetchHostInfo(baseUrl, activeHostToken, {
      fetchImpl,
      signal: controller.signal,
    }).then((outcome) => {
      if (controller.signal.aborted || !outcome.ok) {
        return;
      }
      const latest = activeHostRef.current;
      if (!latest || latest.id !== outcome.data.host_id) {
        return;
      }
      const updatedHost: SavedHost = {
        ...latest,
        name: outcome.data.host_name,
        mdnsHost: outcome.data.mdns || latest.mdnsHost,
        port: outcome.data.port,
        lastConnectedAt: Date.now(),
      };
      const nextHosts = upsertHost(updatedHost);
      setSavedHosts(nextHosts);
      setActiveHost(updatedHost);
    });

    return () => {
      controller.abort();
    };
  }, [
    activeHostId,
    activeHostToken,
    fetchImpl,
    wsSnapshot.activeUrl,
    wsSnapshot.state,
  ]);

  // Route back to PairScreen if the host rejects (4001) or revokes (4003) our token.
  useEffect(() => {
    if (
      wsSnapshot.state !== "unauthorized" &&
      wsSnapshot.state !== "revoked"
    ) {
      return;
    }

    const current = activeHostRef.current;
    if (current) {
      const remaining = removeHost(current.id);
      setSavedHosts(remaining);
    }
    setActiveHost(null);
    setSettingsOpen(false);
    setSwitcherOpen(false);
    setAddingHost(false);
    setKeyboardOpen(false);
    setAuthNotice(
      wsSnapshot.lastError ??
        (wsSnapshot.state === "revoked"
          ? "This device was revoked on the host PC. Please pair again."
          : "Device authorization failed. Please pair again."),
    );
  }, [wsSnapshot.lastError, wsSnapshot.state]);

  const handlePaired = useCallback((host: SavedHost) => {
    setSavedHosts(getSavedHosts());
    setAuthNotice(null);
    setAddingHost(false);
    setSwitcherOpen(false);
    setActiveHost(host);
  }, []);

  const handleCancelAddHost = useCallback(() => {
    setAddingHost(false);
  }, []);

  const handleSelectHost = useCallback((host: SavedHost) => {
    persistActiveHost(host.id);
    setActiveHost(host);
    setSwitcherOpen(false);
    setKeyboardOpen(false);
    setAuthNotice(null);
  }, []);

  const handleRemoveHost = useCallback(
    (hostId: string) => {
      const remaining = removeHost(hostId);
      setSavedHosts(remaining);
      const current = activeHostRef.current;
      if (current && current.id === hostId) {
        client.disconnect();
        const nextActive = getActiveHost();
        setActiveHost(nextActive);
        if (!nextActive) {
          setSwitcherOpen(false);
          setSettingsOpen(false);
          setKeyboardOpen(false);
        }
      }
    },
    [client],
  );

  const handleStartAddHost = useCallback(() => {
    setSwitcherOpen(false);
    setSettingsOpen(false);
    setKeyboardOpen(false);
    setAddingHost(true);
  }, []);

  const handleChangePrefs = useCallback((patch: Partial<UserPrefs>) => {
    const updated = saveUserPrefs(patch);
    setPrefs(updated);
  }, []);

  const handleSelectTab = useCallback((tab: ActiveTab) => {
    setKeyboardOpen(false);
    const updated = saveUserPrefs({ activeTab: tab });
    setPrefs(updated);
  }, []);

  const handleOpenSwitcher = useCallback(() => {
    setKeyboardOpen(false);
    setSettingsOpen(false);
    setSavedHosts(getSavedHosts());
    setSwitcherOpen(true);
  }, []);

  const handleOpenSettings = useCallback(() => {
    setKeyboardOpen(false);
    setSwitcherOpen(false);
    setSettingsOpen(true);
  }, []);

  const handleUnpair = useCallback(() => {
    client.disconnect();
    const current = activeHostRef.current;
    if (current) {
      const remaining = removeHost(current.id);
      setSavedHosts(remaining);
    }
    setSettingsOpen(false);
    setSwitcherOpen(false);
    setKeyboardOpen(false);
    setActiveHost(null);
    setAuthNotice("Unpaired from host PC.");
  }, [client]);

  const handleMove = useCallback(
    (dx: number, dy: number) => {
      client.queueMove(dx, dy);
    },
    [client],
  );

  const handleButton = useCallback(
    (btn: MouseButton, act: MouseButtonAction) => {
      client.sendButton(btn, act);
    },
    [client],
  );

  const handleScroll = useCallback(
    (dx: number, dy: number) => {
      client.sendScroll(dx, dy);
    },
    [client],
  );

  const handleText = useCallback(
    (text: string) => {
      client.sendText(text);
    },
    [client],
  );

  const handleKey = useCallback(
    (key: KeyName, mods?: ModKey[]) => {
      client.sendKey(key, mods);
    },
    [client],
  );

  const handleMedia = useCallback(
    (cmd: MediaCmd) => {
      client.sendMedia(cmd);
    },
    [client],
  );

  const handleVolume = useCallback(
    (update: { level?: number; mute?: boolean }) => {
      client.sendVolume(update);
    },
    [client],
  );

  const handleWindow = useCallback(
    (cmd: WindowCmd) => {
      client.sendWindow(cmd);
    },
    [client],
  );

  const handlePower = useCallback(
    (cmd: PowerCmd) => {
      client.sendPower(cmd);
    },
    [client],
  );

  if (addingHost || !activeHost) {
    return (
      <div class="app-shell">
        <PairScreen
          onPaired={handlePaired}
          onCancel={addingHost && activeHost ? handleCancelAddHost : undefined}
          notice={addingHost ? null : authNotice}
          fetchImpl={fetchImpl}
        />
      </div>
    );
  }

  const hostDisplayName = activeHost.name || wsSnapshot.hostName || "Host PC";
  const isConnected = wsSnapshot.state === "connected";

  return (
    <div class="app-shell">
      <TopBar
        hostName={hostDisplayName}
        connectionState={wsSnapshot.state}
        hostSwitcherOpen={switcherOpen}
        onOpenHostSwitcher={handleOpenSwitcher}
        onOpenSettings={handleOpenSettings}
      />

      {prefs.activeTab === "trackpad" && (
        <TrackpadScreen
          connected={isConnected}
          naturalScroll={prefs.naturalScroll}
          onMove={handleMove}
          onButton={handleButton}
          onScroll={handleScroll}
          onText={handleText}
          onKey={handleKey}
          keyboardOpen={keyboardOpen}
          onKeyboardOpenChange={setKeyboardOpen}
        />
      )}

      {prefs.activeTab === "media" && (
        <MediaScreen
          connected={isConnected}
          audio={wsSnapshot.audio}
          onMedia={handleMedia}
          onVolume={handleVolume}
        />
      )}

      {prefs.activeTab === "nav" && (
        <PowerNavScreen
          connected={isConnected}
          hostDisplayName={hostDisplayName}
          lastPowerAck={wsSnapshot.lastPowerAck}
          onKey={handleKey}
          onWindow={handleWindow}
          onPower={handlePower}
        />
      )}

      <nav
        class="bottom-tabs"
        role="tablist"
        aria-label="Remote views"
        data-testid="bottom-tab-bar"
      >
        {BOTTOM_TABS.map((tab) => {
          const active = prefs.activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              class={`bottom-tab${active ? " bottom-tab--active" : ""}`}
              data-testid={`tab-${tab.id}`}
              aria-selected={active ? "true" : "false"}
              onClick={() => handleSelectTab(tab.id)}
            >
              <span class="bottom-tab__label">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      <HostSwitcherSheet
        open={switcherOpen}
        hosts={savedHosts}
        activeHostId={activeHost.id}
        onSelectHost={handleSelectHost}
        onRemoveHost={handleRemoveHost}
        onAddHost={handleStartAddHost}
        onClose={() => setSwitcherOpen(false)}
        fetchImpl={fetchImpl}
      />

      <SettingsSheet
        open={settingsOpen}
        hostName={hostDisplayName}
        connectionState={wsSnapshot.state}
        rttMs={wsSnapshot.rttMs}
        prefs={prefs}
        onChangePrefs={handleChangePrefs}
        onClose={() => setSettingsOpen(false)}
        onUnpair={handleUnpair}
      />
    </div>
  );
}
