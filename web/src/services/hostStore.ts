export const HOSTS_STORAGE_KEY = "urc_hosts_v1";
export const ACTIVE_HOST_STORAGE_KEY = "urc_active_host_id";
export const PREFS_STORAGE_KEY = "urc_prefs_v1";

export const MIN_SENSITIVITY = 0.5;
export const MAX_SENSITIVITY = 3.0;

export interface SavedHost {
  id: string;
  name: string;
  mdnsHost: string;
  lastIp: string;
  port: number;
  token: string;
  lastConnectedAt: number;
}

export type ActiveTab = "trackpad" | "media" | "nav";

export interface UserPrefs {
  sensitivity: number;
  accelEnabled: boolean;
  naturalScroll: boolean;
  activeTab: ActiveTab;
}

export const DEFAULT_USER_PREFS: Readonly<UserPrefs> = {
  sensitivity: 1.4,
  accelEnabled: true,
  naturalScroll: true,
  activeTab: "trackpad",
};

function isActiveTab(value: unknown): value is ActiveTab {
  return value === "trackpad" || value === "media" || value === "nav";
}

function clampSensitivity(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_USER_PREFS.sensitivity;
  }
  return Math.min(MAX_SENSITIVITY, Math.max(MIN_SENSITIVITY, value));
}

function normalizeUserPrefs(raw: unknown): UserPrefs {
  if (typeof raw !== "object" || raw === null) {
    return { ...DEFAULT_USER_PREFS };
  }
  const candidate = raw as Partial<Record<keyof UserPrefs, unknown>>;
  return {
    sensitivity: clampSensitivity(candidate.sensitivity),
    accelEnabled:
      typeof candidate.accelEnabled === "boolean"
        ? candidate.accelEnabled
        : DEFAULT_USER_PREFS.accelEnabled,
    naturalScroll:
      typeof candidate.naturalScroll === "boolean"
        ? candidate.naturalScroll
        : DEFAULT_USER_PREFS.naturalScroll,
    activeTab: isActiveTab(candidate.activeTab)
      ? candidate.activeTab
      : DEFAULT_USER_PREFS.activeTab,
  };
}

function normalizeSavedHost(raw: unknown): SavedHost | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const candidate = raw as Partial<Record<keyof SavedHost, unknown>>;
  if (
    typeof candidate.id !== "string" ||
    candidate.id.length === 0 ||
    typeof candidate.name !== "string" ||
    candidate.name.length === 0 ||
    typeof candidate.mdnsHost !== "string" ||
    typeof candidate.lastIp !== "string" ||
    typeof candidate.port !== "number" ||
    !Number.isInteger(candidate.port) ||
    candidate.port < 1 ||
    candidate.port > 65535 ||
    typeof candidate.token !== "string" ||
    candidate.token.length === 0 ||
    typeof candidate.lastConnectedAt !== "number" ||
    !Number.isFinite(candidate.lastConnectedAt)
  ) {
    return null;
  }

  return {
    id: candidate.id,
    name: candidate.name,
    mdnsHost: candidate.mdnsHost,
    lastIp: candidate.lastIp,
    port: candidate.port,
    token: candidate.token,
    lastConnectedAt: candidate.lastConnectedAt,
  };
}

function resolveStorage(storage?: Storage): Storage {
  if (storage) {
    return storage;
  }
  return window.localStorage;
}

/**
 * Load user preferences from localStorage, bootstrapping defaults on first run
 * or when stored data is missing/corrupted.
 */
export function getUserPrefs(storage?: Storage): UserPrefs {
  const store = resolveStorage(storage);
  const raw = store.getItem(PREFS_STORAGE_KEY);
  if (!raw) {
    const defaults = { ...DEFAULT_USER_PREFS };
    store.setItem(PREFS_STORAGE_KEY, JSON.stringify(defaults));
    return defaults;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    return normalizeUserPrefs(parsed);
  } catch {
    const defaults = { ...DEFAULT_USER_PREFS };
    store.setItem(PREFS_STORAGE_KEY, JSON.stringify(defaults));
    return defaults;
  }
}

/**
 * Merge partial preference updates with current preferences and persist them.
 */
export function saveUserPrefs(
  patch: Partial<UserPrefs>,
  storage?: Storage,
): UserPrefs {
  const store = resolveStorage(storage);
  const current = getUserPrefs(store);
  const next = normalizeUserPrefs({ ...current, ...patch });
  store.setItem(PREFS_STORAGE_KEY, JSON.stringify(next));
  return next;
}

/**
 * Read all saved paired PC profiles from localStorage.
 */
export function getSavedHosts(storage?: Storage): SavedHost[] {
  const store = resolveStorage(storage);
  const raw = store.getItem(HOSTS_STORAGE_KEY);
  if (!raw) {
    return [];
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const hosts: SavedHost[] = [];
    for (const item of parsed) {
      const normalized = normalizeSavedHost(item);
      if (normalized !== null) {
        hosts.push(normalized);
      }
    }
    return hosts;
  } catch {
    return [];
  }
}

export function getActiveHostId(storage?: Storage): string | null {
  const store = resolveStorage(storage);
  const id = store.getItem(ACTIVE_HOST_STORAGE_KEY);
  return id && id.length > 0 ? id : null;
}

export function setActiveHost(hostId: string | null, storage?: Storage): void {
  const store = resolveStorage(storage);
  if (hostId === null || hostId.length === 0) {
    store.removeItem(ACTIVE_HOST_STORAGE_KEY);
    return;
  }
  store.setItem(ACTIVE_HOST_STORAGE_KEY, hostId);
}

/**
 * Resolve the currently active SavedHost, falling back to the first saved host
 * when the stored active ID is absent or stale.
 */
export function getActiveHost(storage?: Storage): SavedHost | null {
  const hosts = getSavedHosts(storage);
  if (hosts.length === 0) {
    return null;
  }
  const activeId = getActiveHostId(storage);
  if (activeId !== null) {
    const match = hosts.find((host) => host.id === activeId);
    if (match) {
      return match;
    }
  }
  return hosts[0];
}

/**
 * Insert or update a paired host profile and mark it as the active host.
 */
export function upsertHost(host: SavedHost, storage?: Storage): SavedHost[] {
  const store = resolveStorage(storage);
  const hosts = getSavedHosts(store);
  const idx = hosts.findIndex((existing) => existing.id === host.id);
  const next =
    idx >= 0
      ? hosts.map((existing, i) => (i === idx ? { ...host } : existing))
      : [...hosts, { ...host }];

  store.setItem(HOSTS_STORAGE_KEY, JSON.stringify(next));
  setActiveHost(host.id, store);
  return next;
}

/**
 * Remove a saved host profile and update the active host pointer if needed.
 */
export function removeHost(hostId: string, storage?: Storage): SavedHost[] {
  const store = resolveStorage(storage);
  const hosts = getSavedHosts(store);
  const next = hosts.filter((host) => host.id !== hostId);
  store.setItem(HOSTS_STORAGE_KEY, JSON.stringify(next));

  const currentActiveId = getActiveHostId(store);
  if (currentActiveId === hostId || !next.some((host) => host.id === currentActiveId)) {
    setActiveHost(next.length > 0 ? next[0].id : null, store);
  }
  return next;
}
