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

export interface UserPrefs {
  sensitivity: number;
  accelEnabled: boolean;
  naturalScroll: boolean;
}

export const DEFAULT_USER_PREFS: Readonly<UserPrefs> = {
  sensitivity: 1.4,
  accelEnabled: true,
  naturalScroll: true,
};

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
