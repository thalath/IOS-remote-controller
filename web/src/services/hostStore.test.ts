import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_USER_PREFS,
  MAX_SENSITIVITY,
  MIN_SENSITIVITY,
  PREFS_STORAGE_KEY,
  getUserPrefs,
  saveUserPrefs,
} from "./hostStore";
import {
  PROTOCOL_VERSION,
  createPingMsg,
  isHealthResponse,
  parseHostMsg,
} from "../protocol/types";

describe("hostStore", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("bootstraps and persists default user preferences when storage is empty", () => {
    expect(window.localStorage.getItem(PREFS_STORAGE_KEY)).toBeNull();

    const prefs = getUserPrefs();
    expect(prefs).toEqual(DEFAULT_USER_PREFS);

    const persisted = window.localStorage.getItem(PREFS_STORAGE_KEY);
    expect(persisted).not.toBeNull();
    expect(JSON.parse(persisted ?? "{}")).toEqual(DEFAULT_USER_PREFS);
  });

  it("persists preference updates across save/load round-trips", () => {
    const saved = saveUserPrefs({
      sensitivity: 2.2,
      accelEnabled: false,
      naturalScroll: false,
    });

    expect(saved).toEqual({
      sensitivity: 2.2,
      accelEnabled: false,
      naturalScroll: false,
    });
    expect(getUserPrefs()).toEqual(saved);
  });

  it("clamps sensitivity bounds and recovers from corrupted JSON", () => {
    const high = saveUserPrefs({ sensitivity: 99 });
    expect(high.sensitivity).toBe(MAX_SENSITIVITY);

    const low = saveUserPrefs({ sensitivity: -5 });
    expect(low.sensitivity).toBe(MIN_SENSITIVITY);

    window.localStorage.setItem(PREFS_STORAGE_KEY, "{not-valid-json");
    expect(getUserPrefs()).toEqual(DEFAULT_USER_PREFS);
  });
});

describe("protocol types", () => {
  it("creates integer ping messages and parses valid host messages", () => {
    const ping = createPingMsg(1734500000123.7);
    expect(ping).toEqual({ t: "ping", ts: 1734500000124 });

    expect(parseHostMsg(JSON.stringify({ t: "pong", ts: 1734500000124 }))).toEqual({
      t: "pong",
      ts: 1734500000124,
    });

    expect(
      parseHostMsg(
        JSON.stringify({ t: "error", code: "invalid_message", msg: "Expected ping" }),
      ),
    ).toEqual({
      t: "error",
      code: "invalid_message",
      msg: "Expected ping",
    });

    expect(parseHostMsg("not-json")).toBeNull();
    expect(parseHostMsg(JSON.stringify({ t: "pong", ts: "bad" }))).toBeNull();
    expect(parseHostMsg(JSON.stringify({ t: "unknown" }))).toBeNull();
  });

  it("validates HealthResponse payloads", () => {
    expect(
      isHealthResponse({
        ok: true,
        host_id: "9d8a2b1c-0000-4000-8000-000000000001",
        host_name: "DeskPC",
        version: PROTOCOL_VERSION,
      }),
    ).toBe(true);

    expect(isHealthResponse({ ok: true, host_id: "abc" })).toBe(false);
    expect(isHealthResponse(null)).toBe(false);
  });
});
