# Implementation Plan: Universal PC Remote Controller

- **Source Docs:** [PRD.md](./PRD.md) | [DESIGN.md](./DESIGN.md)
- **Stack:** Python 3.11+ FastAPI (`uvicorn`, `sqlite3`, `zeroconf`, `pystray`/`tkinter`, Win32 `ctypes`/`pycaw`) + Vite / Preact / TypeScript PWA
- **Delivery Style:** Vertical slices — **every milestone delivers UI + API + DB + Tests**, front-loading the highest technical risks (iOS Safari `<30 ms` trackpad latency, Win32 input injection, and Windows COM audio threading).

---

## Risk Order Rationale

| Priority | Risk Area | Why It Comes Early | Addressed In |
| :---: | :--- | :--- | :---: |
| **1** | iOS Safari touch hijacking + `<30 ms` LAN trackpad -> Win32 `SendInput` + token auth | If touch scrolling bounces, pointer deltas lag, or Safari blocks LAN WebSockets, the core product fails | **M1** |
| **2** | Windows Core Audio (`pycaw`) COM apartment threading + iOS soft keyboard focus | COM calls crash across threads if isolated wrong; iOS Safari keyboard focus/backspace handling is notoriously quirky | **M2** |
| **3** | `pystray` + `tkinter` UI thread vs. `uvicorn` asyncio loop + sticky `Alt+Tab` cleanup | Mixing GUI loops and asyncio can deadlock on Windows; stuck modifier keys break the user's PC | **M3** |
| **4** | Cross-origin Multi-PC PWA switching + `.local` fallback + offline Service Worker | Requires CORS + cached shell behavior on physical iPhone Home Screen PWA | **M4** |

---

## M0 — Walking Skeleton (Runs, Tested, CI, Local LAN Deployed)

**Goal:** Prove the entire Python + Vite/Preact + SQLite + CI + LAN deployment loop end-to-end before adding domain complexity.

- **UI (`web/`):**
  - Scaffold Vite + Preact + TypeScript app (`web/src/app.tsx`) locked to `100dvh` with `viewport-fit=cover`.
  - Render a single status screen displaying the Host Name from `/api/v1/health`, WebSocket connection state, and a **Ping** button showing live RTT in milliseconds.
- **API (`host/`):**
  - Scaffold FastAPI app (`host/universal_remote/server.py`) serving built static files from `host/universal_remote/static/`.
  - Implement `GET /api/v1/health` (returning `ok`, `host_id`, `host_name`, `version`) and minimal `WS /ws/v1` echoing `ping` -> `pong` with timestamps.
  - Add private-LAN-only middleware rejecting non-RFC1918/loopback clients.
- **DB & Persistence:**
  - Host: Auto-create `%APPDATA%/UniversalRemote/config.json` (generating persistent `host_id` & default `host_name`) and initialize SQLite `devices.db` with the `paired_devices` table schema on startup (`storage.py`).
  - Client: Initialize `localStorage` bootstrap module (`hostStore.ts`) reading/writing `urc_prefs_v1` defaults.
- **Tests, CI & Deployment:**
  - Host test (`pytest`): verifies SQLite schema creation + `GET /api/v1/health` returns `200` + WS `ping`/`pong`.
  - Client test (`Vitest`): verifies `hostStore` default preference initialization.
  - CI (`.github/workflows/ci.yml`): runs Python `pytest` and Node `npm ci && npm run build && npm test` on push/PR.
  - Local LAN Deploy: single build-and-run script (`scripts/run-lan.ps1`) builds `web` into `host/universal_remote/static/` and launches `uvicorn` on `0.0.0.0:8765`, reachable from iPhone Safari on home Wi-Fi.

**Demo:** Run `scripts/run-lan.ps1` on Windows, open `http://<pc-lan-ip>:8765` on iPhone Safari, see the PC's persisted `host_name` from `config.json`, tap **Ping**, and watch `<30 ms` WebSocket RTT update live while GitHub Actions CI passes green.

---

## M1 — Riskiest Flow: Authenticated Pairing + `<30 ms` Multi-Touch Trackpad (`F1.2`, `F2.1–F2.3`, `NFR-1`, `NFR-2`)

**Goal:** De-risk the core product feel immediately—pair an iPhone securely, authenticate over WebSockets, and drive the Windows mouse cursor smoothly at 60Hz from Safari without browser scroll bounce.

- **UI (`web/`):**
  - Build `PairScreen.tsx`: supports auto-claiming `?pair=<code>` query params (stripping the param from history) and manual 6-digit PIN entry with lockout countdown on `429`.
  - Build `TrackpadScreen.tsx` + pure `trackpadFsm.ts`: full-bleed touch canvas (`touch-action: none`, `overscroll-behavior: none`, `passive: false`) handling 1-finger move, 1-finger tap left-click, 2-finger tap right-click, 2-finger smooth vertical/horizontal scroll, double-tap-and-hold drag, and tactile bottom L/R click bar.
  - Build `wsClient.ts` 60Hz `requestAnimationFrame` delta coalescer with configurable sensitivity & velocity acceleration.
  - Build `SettingsSheet.tsx`: sensitivity slider, acceleration toggle, natural scroll toggle, and live rolling median RTT ms badge.
- **API (`host/`):**
  - Implement `POST /api/v1/pair/claim` with single-use 2-minute TTL PIN/QR codes (printed to terminal/local endpoint in M1; moved to tray popup in M3) and per-IP rate limiting (5 failed attempts/min -> `429`).
  - Enforce `WS /ws/v1` `auth` handshake (3s timeout; close `4001` on bad/missing token) and route `m_move`, `m_btn`, `m_scroll` to `InputDriver`.
  - Implement `drivers/base.py` (`InputDriver` ABC) and `drivers/windows.py` direct Win32 `ctypes` `SendInput` mouse move, click, and wheel/hwheel injection (zero artificial sleep) plus disconnect drag-release cleanup.
- **DB & Persistence:**
  - Host (`devices.db`): Persist newly paired devices with `SHA-256(device_token)` in `paired_devices`, validate token hashes on WS `auth`, and update `last_seen_at`.
  - Client (`localStorage`): Persist paired host credentials in `urc_hosts_v1` + `urc_active_host_id`, and user trackpad settings in `urc_prefs_v1`.
- **Tests:**
  - `pytest`: PIN/QR claim happy path, expiry, single-use replay rejection, `429` rate limit, unauthenticated WS `4001` rejection, and mocked `InputDriver` assertions for move/click/scroll.
  - `Vitest`: full `trackpadFsm.ts` state transitions (1-finger tap, 2-finger tap, drag, 2-finger scroll) and 60Hz coalescer math.

**Demo:** Enter the host's 6-digit PIN on iPhone Safari, watch it auto-save the token and land on the Trackpad, then move the Windows cursor across the desktop, right-click with 2 fingers, drag a window, and smoothly scroll a webpage—all with zero Safari page bounce and `<30 ms` median RTT in Settings.

---

## M2 — Live Keyboard, Media Playback & Bidirectional Windows Audio (`F2.4–F2.5`, `F3.1–F3.3`)

**Goal:** Deliver the second riskiest integration—COM-safe bidirectional Windows volume sync (`pycaw`) and ergonomic iOS soft keyboard typing + media transport controls.

- **UI (`web/`):**
  - Add bottom tab bar shell (`Trackpad` | `Media` | `Nav & Power` stub) in `app.tsx`.
  - Add **Keyboard Overlay & Accessory Bar** on `TrackpadScreen.tsx`: summons iOS soft keyboard reliably, streams live text + Backspace/Enter, and provides sticky modifier toggles (`Ctrl`, `Alt`, `Win`, `Shift`) plus quick keys (`Esc`, `Tab`, `Copy`, `Paste`, `Close Tab`).
  - Build `MediaScreen.tsx`: one-handed Play/Pause, Next, Previous, Seek -10s / +10s cluster, Mute toggle, and large thumb Volume Slider (0–100%) that reflects external PC volume changes live without fighting the user's thumb while dragging.
- **API (`host/`):**
  - Extend `WS /ws/v1` with `k_text`, `k_key`, `media`, `vol_set`, and host-pushed `state` (`{vol, mute}`) broadcasts.
  - Extend Windows `InputDriver` with Win32 `KEYEVENTF_UNICODE` typing, virtual-key modifier chords, and `VK_MEDIA_*` keys.
  - Implement `AudioDriver` ABC and Windows `pycaw` driver running on a dedicated COM-initialized worker thread, polling/observing system volume changes every 500ms and broadcasting `state` deltas to all authenticated sockets.
- **DB & Persistence:**
  - Host (`devices.db` & `config.json`): Record active session `last_seen_at` timestamps on client heartbeat; persist optional host media seek-step preference in `config.json`.
  - Client (`localStorage`): Persist last active tab and keyboard/media UI preferences in `urc_prefs_v1`.
- **Tests:**
  - `pytest`: verify `k_text`, `k_key` with modifiers, `media`, and `vol_set` routing; verify host broadcasts `state` to connected WS clients on connect and on simulated audio state change.
  - `Vitest`: verify sticky-modifier combo emission and slider drag-vs-remote-sync conflict suppression.

**Demo:** From iPhone Safari, open a browser search bar on Windows, type a query with the iPhone keyboard and press `Enter`, switch to the **Media** tab to pause/skip a YouTube video, drag the phone volume slider to adjust PC audio, then press the PC's physical volume keys and watch the iPhone slider move in real time.

---

## M3 — System Tray, QR Pairing, Device Revocation, Zeroconf & Couch Power/Nav (`F1.1–F1.3`, `F1.5`, `F4.1–F4.3`)

**Goal:** Turn the host from a terminal script into a real Windows desktop tray utility with scannable QR pairing, live device revocation, `.local` discovery, and safe couch navigation/power controls.

- **UI (`host/` + `web/`):**
  - Host Desktop UI (`tray.py`): `pystray` tray icon on the main UI thread (while `uvicorn` runs in a daemon thread) with live connected-device count tooltip, **Pair New Device** `tkinter` popup (scannable QR code + 6-digit rotating PIN + countdown + LAN/mDNS URL), **Paired Devices** management dialog with one-click **Revoke**, and **Quit**.
  - PWA (`PowerNavScreen.tsx` + `ConfirmModal.tsx`): Large thumb **Couch D-Pad** (`Up`, `Down`, `Left`, `Right`, `OK`, `Back` with press-and-hold repeat), Window shortcuts (`Alt+Tab` switcher controls, `Show Desktop`, `Fullscreen`, `Close Window`), and Power actions (`Lock`, `Sleep`, `Shutdown`) with mandatory confirmation modal for `Sleep` and `Shutdown`.
  - PWA revoked-device handling: cleanly stops auto-reconnect on WS close code `4003` and prompts the user to re-pair.
- **API (`host/`):**
  - Add `discovery.py` using `zeroconf` to register `<host_name>.local` on startup and unregister cleanly on exit.
  - Extend `WS /ws/v1` with `window` (`alt_tab_start`/`next`/`commit`, `show_desktop`, `close_window`, `fullscreen`) and `power` (`lock`, `sleep`, `shutdown`) -> `power_ack`.
  - Add `PowerDriver` ABC + Windows implementation (`LockWorkStation`, `SetSuspendState`, `shutdown /s /t 0`) and `Alt+Tab` auto-release safety timer + disconnect `release_held_keys()`.
  - Wire tray device revocation to immediately terminate matching active WebSocket connections with close code `4003`.
- **DB & Persistence:**
  - Host (`devices.db` & `config.json`): Implement `list_active_devices()` and `revoke_device(id)` setting `revoked_at` in SQLite; persist editable `host_name` and `port` in `config.json`.
  - Client (`localStorage`): Mark or remove revoked host token from `urc_hosts_v1` upon `4003` close so stale credentials are never retried blindly.
- **Tests:**
  - `pytest`: verify `revoked_at` prevents reconnect (`4003`) and drops an already-connected socket live; verify `power` and `window` routing + `release_held_keys()` invoked on unexpected WS disconnect.
  - `Vitest`: verify `ConfirmModal` blocks `sleep`/`shutdown` until explicitly confirmed, and `4003` halts reconnect loop.

**Demo:** Launch the tray app on Windows, click **Pair New Device**, scan the QR code with the iPhone Camera to auto-pair via `http://<pc>.local:8765`, navigate Netflix/YouTube with the Couch D-Pad and `Alt+Tab` switcher, click **Revoke** in the tray's Paired Devices window to watch the iPhone disconnect instantly, then re-pair and test **Lock** + the **Shutdown** confirmation guardrail.

---

## M4 — Multi-PC Switching, Installable Offline PWA & Cross-Platform Driver Abstraction (`F1.4`, `F5.1–F5.3`)

**Goal:** Complete the "Universal" v1 experience—seamless switching between multiple saved PCs, Home Screen PWA offline launch + fast auto-reconnect, and clean experimental macOS/Linux host stubs.

- **UI (`web/`):**
  - Build `TopBar.tsx` + `HostSwitcherSheet.tsx`: shows active PC name, live status pill (*Connected* / *Reconnecting* / *Offline*), list of saved PCs with live online/offline health dots, one-tap host switching, **+ Add PC**, and **Remove PC**.
  - Add PWA `manifest.json`, iOS touch icons, and Service Worker (`sw.js`) caching the app shell so launching from the iPhone Home Screen opens immediately even when the original host PC is asleep.
- **API (`host/` + `web/`):**
  - Enable explicit LAN CORS headers on `GET /api/v1/health` and `GET /api/v1/info` so a PWA served from PC #1 can probe and switch cleanly to PC #2.
  - Implement client `.local` -> `lastIp` fallback connection strategy and exponential backoff auto-reconnect (`wsClient.ts`), targeting `<3s` recovery after iPhone screen wake (`visibilitychange` hook).
  - Add experimental `drivers/macos.py` and `drivers/linux.py` stubs + `drivers/factory.py` OS selector with lazy imports so the host boots and passes tests on any platform.
- **DB & Persistence:**
  - Client (`localStorage`): Full Multi-PC CRUD in `urc_hosts_v1` (`add`, `switch`, `refreshInfo`, `remove`) synced with `urc_active_host_id`; Service Worker Cache Storage for versioned PWA shell assets.
  - Host (`devices.db` & `config.json`): Refresh `host_name` / `mdns` / `lastIp` metadata via `GET /api/v1/info` on connect; verify SQLite migrations stay backward-compatible across restarts.
- **Tests:**
  - `pytest`: verify cross-origin CORS headers, `GET /api/v1/info` Bearer auth, and `drivers/factory.py` portability with mocked macOS/Linux/Windows platforms.
  - `Vitest`: verify Multi-PC switching state, parallel `/health` probe timeouts, and `visibilitychange` instant reconnect logic.
  - Final Physical iPhone QA checklist (Home Screen PWA install, sleep/wake `<3s` reconnect, `<30 ms` RTT, `<2%` idle host CPU / `<80 MB` RAM).

**Demo:** Install the controller to the iPhone Home Screen, pair two host instances (e.g., main Windows PC + a second port/PC profile), lock the iPhone for 30 seconds and unlock to watch it auto-reconnect in `<3s`, open the TopBar PC Switcher to see live green/gray health dots, and switch active control between PCs in two taps.
