# Technical Design Document: Universal PC Remote Controller

- **Document Status:** Draft v1.0
- **Source PRD:** [PRD.md](./PRD.md)
- **Chosen Tech Stack:** **Stack 2 — Python FastAPI + Vite / Preact / TypeScript PWA**
- **Target Scope:** Solo developer, local PC self-hosted over LAN, Windows verified in v1 (macOS/Linux via OS-abstracted experimental drivers)

---

## 1. Tech Stack Summary & Rationale

| Layer | Technology | Role & Rationale |
| :--- | :--- | :--- |
| **Host Web & WS Server** | Python 3.11+, `FastAPI`, `uvicorn[standard]`, `pydantic` | Clean async HTTP + WebSocket server, strong schema validation, serves static PWA bundle in production |
| **Host Discovery** | `zeroconf` | Advertises `<hostname>.local` on LAN so iOS Safari resolves the PC across DHCP IP changes |
| **Host Tray & Pairing UI** | `pystray`, `Pillow`, `qrcode`, stdlib `tkinter` | Lightweight system tray icon + compact native popup showing QR code, rotating 6-digit PIN, and paired devices |
| **Windows Drivers (Verified v1)** | `ctypes` (Win32 `SendInput`, `user32`, `powrprof`), `pycaw` + `comtypes` | Direct sub-millisecond cursor/key/media injection (no `pyautogui` delay) + bidirectional Windows Core Audio volume sync |
| **macOS / Linux Drivers (Experimental v1)** | Abstract Base Classes + `pynput` / OS CLI (`osascript`, `pactl`, `systemctl`) | Isolated behind `InputDriver` / `AudioDriver` / `PowerDriver` interfaces so server boots and tests cleanly on any OS |
| **Host Persistence** | Python stdlib `sqlite3` + `config.json` | Zero-dependency durable store for hashed per-device tokens (`devices.db`) and user host settings |
| **Client UI (PWA)** | `Vite`, `Preact`, `TypeScript`, CSS Modules (or vanilla CSS variables) | ~4 KB runtime with typed components for multi-tab remote screens, trackpad gesture engine, and Multi-PC state |
| **Client Persistence & Offline Shell** | `localStorage`, PWA `manifest.json`, Service Worker | Stores saved PC profiles & sensitivity settings; caches app shell for instant Home Screen launch and offline Multi-PC switching |
| **Testing** | `pytest` + `httpx` / `pytest-asyncio` (host), `Vitest` (client) | Unit/integration tests for auth, protocol, mocked OS drivers, gesture state machine, and reconnect backoff |

### Dev vs. Production Serving Flow
- **Development:** Run `uvicorn host.main:app --reload --host 0.0.0.0 --port 8765` and `npm run dev -- --host` (Vite on `:5173` proxying `/api` and `/ws` to `:8765`) for instant HMR on iPhone over LAN.
- **Production / Normal Use:** `npm run build` emits `web/dist/` (or `host/static/`), which FastAPI serves directly at `/` so only a single Python process runs on the PC.

---

## 2. Requirement-to-Screen, API & Data Traceability Matrix

Every functional requirement and key NFR from [PRD.md](./PRD.md) maps to its UI screen(s), network API(s), and stored/runtime data below.

| PRD ID | Requirement | Screen / UI Surface | API (REST / WebSocket) | Data (Client & Host) |
| :--- | :--- | :--- | :--- | :--- |
| **F1.1** | System tray host status, LAN URL, connected count, quit | **Host Tray Menu** (`pystray` icon + tooltip + menu) | Internal in-process `ConnectionManager` observer | Host runtime state: `server_status`, `lan_urls[]`, `active_ws_count` |
| **F1.2** | QR code & rotating 6-digit PIN pairing (2-min TTL) | **Host Pairing Popup** (`tkinter` QR + PIN) & **PWA Pair Screen** (`/pair` / QR deep link `?pair=<code>`) | `POST /api/v1/pair/claim` (exchanges `pin` or `qr_code` + `device_name` -> `device_token`, `host_info`) | Host memory: `PairingSession(code, pin, expires_at, failed_attempts)`; Host DB: `paired_devices`; Client `localStorage`: `urc_hosts_v1` |
| **F1.3** | mDNS / `.local` hostname advertisement | **Host Pairing Popup** (shows `http://<name>.local:8765` + IP) | Zeroconf `_http._tcp.local.` + `GET /api/v1/info` | Host `config.json`: `host_name`, `port`; Client `urc_hosts_v1[].mdnsHost`, `lastIp` |
| **F1.4** | Auto-reconnect with exponential backoff & live status | **PWA Top Header** (status pill: Connected / Reconnecting / Offline) | `WS /ws/v1` (`auth` -> `auth_ok`, periodic `ping`/`pong`) | Client runtime state: `connectionState`, `retryAttempt`, `rttMs` |
| **F1.5** | View & revoke paired devices from host | **Host Paired Devices Dialog** (tray submenu / `tkinter` list) | Internal host revocation -> closes active WS with code `4003` (`revoked`) | Host DB `paired_devices(id, name, token_hash, created_at, last_seen_at, revoked_at)` |
| **F2.1** | 1-finger trackpad movement (sensitivity + velocity accel) | **Trackpad Screen** (main touch surface) + **Settings Sheet** | `WS /ws/v1` -> `m_move` (`dx`, `dy`) coalesced per animation frame (~60Hz) | Client `localStorage`: `urc_prefs_v1.sensitivity`, `accelEnabled`; Host: `InputDriver.move_rel()` |
| **F2.2** | 1-finger tap left-click, 2-finger tap right-click, drag-and-drop, dedicated click buttons | **Trackpad Screen** (gesture canvas + L/R bottom click bar) | `WS /ws/v1` -> `m_btn` (`btn`: left/right/middle, `act`: click/down/up) | Client gesture FSM runtime state (`idle`, `moving`, `dragging`, `scrolling`); Host: `InputDriver.mouse_button()` |
| **F2.3** | 2-finger vertical & horizontal smooth scroll (natural/standard toggle) | **Trackpad Screen** (2-finger gesture) + **Settings Sheet** | `WS /ws/v1` -> `m_scroll` (`dx`, `dy`) | Client `localStorage`: `urc_prefs_v1.naturalScroll`; Host: `InputDriver.scroll()` |
| **F2.4** | Live keyboard typing via iOS soft keyboard | **Trackpad Screen -> Keyboard Overlay** (hidden/focused `<input>` + live preview strip) | `WS /ws/v1` -> `k_text` (`text`), `k_key` (`key`: backspace/enter) | Transient keystroke events (never persisted); Host: `InputDriver.type_text()` |
| **F2.5** | Accessory bar for special keys, modifiers & common combos | **Keyboard Accessory Toolbar** (`Esc`, `Tab`, `Ctrl`, `Alt`, `Win`, `Shift`, `Copy`, `Paste`, `Close Tab`) | `WS /ws/v1` -> `k_key` (`key`, `mods[]`) | Client runtime sticky-modifier toggle state (`activeMods: Set<ModKey>`); Host: `InputDriver.press_key()` |
| **F3.1** | Playback controls (Play/Pause, Next, Prev, Seek +/-) | **Media & Audio Screen** (transport button cluster) | `WS /ws/v1` -> `media` (`cmd`: `play_pause`, `next`, `prev`, `seek_fwd`, `seek_back`) | Stateless command; Host: `InputDriver.media_key()` / shortcut mapping |
| **F3.2** | System volume slider (0–100%) & Mute toggle | **Media & Audio Screen** (large thumb slider + mute button) | `WS /ws/v1` -> `vol_set` (`level`, `mute`) | Host: `AudioDriver.set_volume()` / `set_mute()`; Client runtime `audioState` |
| **F3.3** | Bidirectional live volume & mute state sync | **Media & Audio Screen** (updates automatically on external PC volume change) | `WS /ws/v1` <- `state` (`host`, `vol`, `mute`) pushed on auth & host audio change | Host `AudioDriver` observer/poller (500ms or COM callback) -> broadcasts `state` to all authed WS clients |
| **F4.1** | Power actions (Lock, Sleep, Shutdown) with confirmation guardrail | **Power & Nav Screen** -> **Confirm Action Modal** (required for Sleep/Shutdown) | `WS /ws/v1` -> `power` (`cmd`: `lock`, `sleep`, `shutdown`); Host <- `power_ack` | Host `PowerDriver.execute(cmd)`; confirmation state transient in modal |
| **F4.2** | Window shortcuts (Alt+Tab switcher, Show Desktop, Close Window, Fullscreen) | **Power & Nav Screen** (shortcut grid + Alt+Tab hold/step bar) | `WS /ws/v1` -> `k_key` / `window` (`cmd`: `alt_tab_start`, `alt_tab_next`, `alt_tab_commit`, `show_desktop`, `close_window`, `fullscreen`) | Host runtime `altTabActive` safety timeout (auto-releases `Alt` on WS disconnect so modifier never sticks!) |
| **F4.3** | Couch D-Pad (`Up`, `Down`, `Left`, `Right`, `OK/Enter`, `Back/Esc`) | **Power & Nav Screen** (circular/cross D-Pad thumb cluster) | `WS /ws/v1` -> `k_key` (`key`: `up`/`down`/`left`/`right`/`enter`/`escape`) | Stateless keystroke; supports press-and-hold repeat on client |
| **F5.1** | Persist multiple paired PC profiles | **Multi-PC Switcher Sheet** (opened from Top Header) | `GET /api/v1/info` (refreshes host name/IP on connect) | Client `localStorage`: `urc_hosts_v1[]` (`id`, `name`, `mdnsHost`, `lastIp`, `port`, `token`, `lastConnectedAt`), `urc_active_host_id` |
| **F5.2** | Quick switch between PCs & add/remove saved host | **Multi-PC Switcher Sheet** + **Add PC / Manual PIN Modal** | Closes old WS; opens new `WS /ws/v1` on target host (`POST /api/v1/pair/claim` when adding) | Updates `urc_active_host_id` & `urc_hosts_v1` in `localStorage` |
| **F5.3** | Health / online probe for saved PCs | **Multi-PC Switcher Sheet** (green/gray online dot per saved PC) | `GET http://<host>:<port>/api/v1/health` (1.5s timeout, CORS-enabled) | Client runtime map `hostHealth: Record<hostId, 'online' \| 'offline' \| 'checking'>` |
| **NFR-1** | `<30 ms` LAN input latency & diagnostics | **Settings Sheet** (live RTT ms badge) | `WS /ws/v1` `ping` / `pong` (`ts`) every 5s | Client rolling median `rttMs`; host direct Win32 `SendInput` off blocking loops |
| **NFR-2** | Security: PIN rate-limit, token auth, instant disconnect on revoke | **PWA Pair Screen** (shows lockout timer on 429) & **Host Tray** | `POST /api/v1/pair/claim` (`429 Too Many Requests`), `WS /ws/v1` closes `4001`/`4003` on bad/revoked token | Host DB stores **SHA-256 hash** of token (never plaintext); in-memory sliding-window rate limiter per client IP |

---

## 3. System & Module Architecture

### 3.1 Repository Layout

```text
IOS-remote-controller/
├── docs/
│   ├── PRD.md
│   └── DESIGN.md
├── host/                           # Python 3.11+ PC Host Agent
│   ├── pyproject.toml
│   ├── universal_remote/
│   │   ├── main.py                 # Entrypoint: coordinates tray UI thread + uvicorn server thread
│   │   ├── config.py               # Loads/saves config.json (port, host_name, host_id, tls opt-in)
│   │   ├── storage.py              # sqlite3 paired_devices repository (hashed tokens)
│   │   ├── pairing.py              # Rotating 6-digit PIN, QR token TTL, IP rate limiter
│   │   ├── discovery.py            # Zeroconf (.local) registration & LAN IP detector
│   │   ├── protocol.py             # Pydantic models for REST + WebSocket messages
│   │   ├── server.py               # FastAPI app, REST endpoints, WS /ws/v1 loop, static SPA mount
│   │   ├── tray.py                 # pystray system tray + tkinter QR/PIN & device manager windows
│   │   └── drivers/
│   │       ├── base.py             # ABCs: InputDriver, AudioDriver, PowerDriver
│   │       ├── factory.py          # OS detection & driver instantiation
│   │       ├── windows.py          # Verified v1: Win32 ctypes SendInput + pycaw + powrprof
│   │       ├── macos.py            # Experimental v1: pynput + osascript stubs
│   │       └── linux.py            # Experimental v1: pynput + pactl/systemctl stubs
│   └── tests/
│       ├── test_pairing.py
│       ├── test_ws_protocol.py
│       └── test_drivers_mock.py
└── web/                            # Vite + Preact + TypeScript PWA
    ├── package.json
    ├── vite.config.ts              # Builds to ../host/universal_remote/static/
    ├── public/
    │   ├── manifest.json           # PWA manifest (display: standalone, icons, theme)
    │   └── sw.js                   # App-shell cache-first Service Worker
    └── src/
        ├── main.tsx
        ├── app.tsx                 # Top header, active tab router, modals
        ├── protocol/types.ts       # Mirrors host/protocol.py WS & REST types
        ├── services/
        │   ├── wsClient.ts         # Auto-reconnecting WebSocket client + 60Hz pointer coalescer
        │   ├── hostStore.ts        # localStorage Multi-PC profiles & user prefs
        │   └── pairingApi.ts       # /pair/claim & /health fetch helpers
        ├── gestures/
        │   └── trackpadFsm.ts      # Pure, unit-tested multi-touch gesture state machine
        └── screens/
            ├── PairScreen.tsx      # Auto-claim QR param or manual Host + 6-digit PIN
            ├── TrackpadScreen.tsx  # Full-bleed touch canvas + click bar + keyboard drawer
            ├── MediaScreen.tsx     # Playback controls + live synced volume slider + mute
            ├── PowerNavScreen.tsx  # D-Pad + window shortcuts + confirmed power actions
            └── components/
                ├── TopBar.tsx      # Active PC selector + live connection status pill
                ├── HostSwitcherSheet.tsx
                ├── SettingsSheet.tsx
                └── ConfirmModal.tsx
```

### 3.2 Host Concurrency & Threading Model
Running a desktop tray/popup GUI (`pystray` + `tkinter`) alongside an async FastAPI server (`uvicorn`) on Windows requires clear thread ownership to avoid GUI freezes or COM errors:

1. **Main Thread (Desktop UI Thread):** Runs `pystray` and owns `tkinter` popups (on Windows, GUI message loops behave most reliably when isolated from `asyncio`). Tray menu clicks post simple commands or open the `tkinter` pairing/devices window.
2. **Server Thread (Asyncio Event Loop):** Runs `uvicorn.Server` in a dedicated background thread (`daemon=True`), handling HTTP, WebSockets, Zeroconf startup/shutdown, and audio state polling.
3. **Windows Audio COM Thread / Initialization:** `pycaw` uses Windows COM (`CoInitialize`). All `AudioDriver` calls run on a dedicated single-threaded audio worker (with `comtypes.CoInitialize()` called once on worker start) so COM apartment threading never conflicts with `uvicorn` worker threads.
4. **Input Safety Cleanup:** When any WebSocket disconnects unexpectedly, the server invokes `InputDriver.release_held_keys()` (e.g., releasing `Alt` if the user disconnected mid-`Alt+Tab` or releasing left mouse button mid-drag).

---

## 4. Screen & UX Architecture (Mobile-First iOS Safari PWA)

### Layout Shell (Single-Viewport, Zero Scroll)
- Locked to `100dvh` (`height: 100dvh; overflow: hidden;`) with `viewport-fit=cover` and CSS `env(safe-area-inset-top/bottom)` padding so it feels native on iPhone Home Screen PWAs.
- **Top Header (48px):**
  - Left: Active PC button (e.g., `Living Room PC ▾`) -> opens **Multi-PC Switcher Sheet**.
  - Right: Connection status pill (`● Connected` / `◌ Reconnecting` / `○ Offline`) + gear icon -> opens **Settings Sheet** (sensitivity, natural scroll, live RTT ms, Unpair).
- **Primary Content Area (flex: 1):** Renders one of 3 bottom-tab screens:
  1. **Trackpad** (default): Full-bleed touch surface (`touch-action: none`) + subtle L/R tactile click strip + floating keyboard button that opens the soft keyboard with a pinned modifier accessory bar (`Esc`, `Tab`, `Ctrl`, `Alt`, `Win`, `Shift`, `Copy`, `Paste`).
  2. **Media**: Centered large Play/Pause button, Previous / Next / Seek -10s / Seek +10s buttons, and a wide thumb-friendly Volume Slider with live `%` readout and Mute toggle.
  3. **Nav & Power**: Large couch **D-Pad** (Up/Down/Left/Right/OK + Back) on the lower half for one-handed thumb use; Window shortcuts (`Alt+Tab`, `Show Desktop`, `Fullscreen`, `Close App`) and Power actions (`Lock`, `Sleep`, `Shutdown`) above, with `Sleep` and `Shutdown` opening a mandatory **Confirm Modal**.
- **Bottom Tab Bar (56px + safe area):** `Trackpad` | `Media` | `Nav & Power`.

### Pair Screen (`/pair` or when 0 hosts saved)
- If opened via QR URL (`http://<host>:8765/?pair=<one_time_code>`), automatically calls `POST /api/v1/pair/claim`, saves the profile, strips `?pair=` from the URL via `history.replaceState`, and navigates straight to **Trackpad**.
- Otherwise shows a clean form: Host Address (`my-pc.local:8765` or IP), 6-digit PIN input, and optional Device Name (defaults to `"iPhone"`).

---

## 5. API & Protocol Specification

### 5.1 REST Endpoints (Host)
All `/api/v1/*` routes return JSON and set explicit CORS headers (`Access-Control-Allow-Origin: *` for LAN PWA multi-PC switching, since every privileged action is token-authenticated and never relies on cookies).

| Method & Path | Auth | Request | Response | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `GET /api/v1/health` | None | — | `200 {"ok":true,"host_id":"uuid","host_name":"DeskPC","version":1}` | Online check for Multi-PC switcher |
| `GET /api/v1/info` | Bearer token | — | `200 {"host_id":"...","host_name":"...","os":"windows","mdns":"deskpc.local","port":8765,"capabilities":["input","audio","power"]}` | Refreshes host metadata & capabilities |
| `POST /api/v1/pair/claim` | Pairing PIN or QR code | `{"credential":"123456","mode":"pin"\|"qr","device_name":"iPhone"}` | `200 {"device_id":"uuid","device_token":"<32-byte-b64url>","host":{"host_id":"...","host_name":"...","mdns":"...","ip":"...","port":8765}}` | Exchanges short-lived PIN/QR for persistent per-device token. Returns `401` if invalid/expired, `429` if rate-limited (>5 fails/min/IP). |

### 5.2 WebSocket Endpoint: `WS /ws/v1`

#### Connection & Auth Lifecycle
1. Client opens `ws://<host>:<port>/ws/v1` (tries `mdnsHost` first, falls back to `lastIp` after 1.5s).
2. Client **must** send `{"t":"auth","token":"<device_token>","v":1}` within 3 seconds.
3. Host hashes token (SHA-256), verifies against `paired_devices` where `revoked_at IS NULL`, updates `last_seen_at`, and replies:
   - Success: `{"t":"auth_ok","host_name":"DeskPC","os":"windows"}` immediately followed by `{"t":"state","vol":65,"mute":false}`.
   - Invalid/expired: closes with WebSocket code `4001` (`unauthorized`).
   - Revoked: closes with WebSocket code `4003` (`revoked`) so the client stops auto-reconnecting and prompts to re-pair.
4. Any non-`auth` frame received before `auth_ok` causes immediate close (`4001`).

#### Message Schema (Typed via Pydantic & TypeScript Discriminated Union)

```ts
// Client -> Host
export type ClientMsg =
  | { t: "auth"; token: string; v: 1 }
  | { t: "m_move"; dx: number; dy: number }
  | { t: "m_btn"; btn: "left" | "right" | "middle"; act: "click" | "down" | "up" }
  | { t: "m_scroll"; dx: number; dy: number }
  | { t: "k_text"; text: string }
  | { t: "k_key"; key: KeyName; mods?: ModKey[] }
  | { t: "media"; cmd: "play_pause" | "next" | "prev" | "seek_fwd" | "seek_back" }
  | { t: "vol_set"; level?: number; mute?: boolean }
  | { t: "window"; cmd: "alt_tab_start" | "alt_tab_next" | "alt_tab_commit" | "show_desktop" | "close_window" | "fullscreen" }
  | { t: "power"; cmd: "lock" | "sleep" | "shutdown" }
  | { t: "ping"; ts: number };

// Host -> Client
export type HostMsg =
  | { t: "auth_ok"; host_name: string; os: "windows" | "macos" | "linux" }
  | { t: "state"; vol: number; mute: boolean }
  | { t: "power_ack"; cmd: "lock" | "sleep" | "shutdown" }
  | { t: "error"; code: string; msg: string }
  | { t: "pong"; ts: number };
```

---

## 6. Data Models & Persistence

### 6.1 Host Storage (`%APPDATA%/UniversalRemote/` on Windows, `~/.config/universal-remote/` on macOS/Linux)

1. **`config.json`:**
   ```json
   {
     "host_id": "9d8a2b1c-...",
     "host_name": "Living Room PC",
     "port": 8765,
     "bind_lan_only": true,
     "tls_cert_path": null,
     "tls_key_path": null
   }
   ```

2. **`devices.db` (SQLite):**
   ```sql
   CREATE TABLE IF NOT EXISTS paired_devices (
     id           TEXT PRIMARY KEY,
     name         TEXT NOT NULL,
     token_hash   TEXT NOT NULL UNIQUE, -- SHA-256 hex digest of device_token
     created_at   INTEGER NOT NULL,     -- Unix epoch seconds
     last_seen_at INTEGER,
     revoked_at   INTEGER               -- NULL while active
   );
   ```

### 6.2 Client Storage (`localStorage`)

- **`urc_hosts_v1`** (`SavedHost[]`):
  ```ts
  export interface SavedHost {
    id: string;             // host_id from PC
    name: string;           // e.g. "Living Room PC"
    mdnsHost: string;       // e.g. "living-room-pc.local"
    lastIp: string;         // e.g. "192.168.1.42"
    port: number;           // e.g. 8765
    token: string;          // per-device secret token
    lastConnectedAt: number;
  }
  ```
- **`urc_active_host_id`**: `string | null`
- **`urc_prefs_v1`**:
  ```ts
  export interface UserPrefs {
    sensitivity: number;    // 0.5 .. 3.0 (default 1.4)
    accelEnabled: boolean;  // default true
    naturalScroll: boolean; // default true (iOS-like)
  }
  ```

---

## 7. Key Engineering Details

### 7.1 Trackpad Gesture State Machine (`trackpadFsm.ts`) & `<30 ms` Pipeline
To keep trackpad feel crisp on iOS Safari and easy to unit test in Vitest:
- **Pure FSM:** Separates DOM touch listeners from gesture recognition (`idle` -> `touch1_down` -> `moving` / `tap_candidate` / `dragging` / `two_finger_down` -> `scrolling`).
  - Tap threshold: `< 10 px` movement and `< 220 ms` duration -> emits `left click` (1 finger) or `right click` (2 fingers).
  - Drag-and-drop: second tap within `250 ms` held down -> sends `m_btn(left, down)`, subsequent move sends `m_move`, lift sends `m_btn(left, up)`.
- **60Hz Frame Coalescing:** Raw `touchmove` events accumulate `(pendingDx, pendingDy)` in memory. A `requestAnimationFrame` loop flushes one compact `m_move` WebSocket frame per display frame (~16 ms) with subtle sub-pixel remainder preservation and velocity curve (`dx * sensitivity * clamp(1 + speed * k, 1, 2.5)`).
- **Safari Lock-Down:** Trackpad element enforces `touch-action: none`, `overscroll-behavior: none`, `-webkit-user-select: none`, and calls `e.preventDefault()` on `touchstart`/`touchmove` with `{ passive: false }`.

### 7.2 OS-Abstracted Drivers (`host/universal_remote/drivers/`)
```python
class InputDriver(ABC):
    def move_rel(self, dx: int, dy: int) -> None: ...
    def mouse_button(self, btn: str, act: str) -> None: ...
    def scroll(self, dx: int, dy: int) -> None: ...
    def type_text(self, text: str) -> None: ...
    def press_key(self, key: str, mods: list[str]) -> None: ...
    def media_key(self, cmd: str) -> None: ...
    def window_action(self, cmd: str) -> None: ...
    def release_held_keys(self) -> None: ...

class AudioDriver(ABC):
    def get_state(self) -> tuple[int, bool]: ...   # (volume 0..100, muted)
    def set_volume(self, level: int) -> None: ...
    def set_mute(self, mute: bool) -> None: ...

class PowerDriver(ABC):
    def lock(self) -> None: ...
    def sleep(self) -> None: ...
    def shutdown(self) -> None: ...
```
- **Windows (`windows.py`, Verified v1):**
  - `InputDriver`: Calls `user32.SendInput` directly with `INPUT_MOUSE` (`MOUSEEVENTF_MOVE`, `MOUSEEVENTF_WHEEL`, `MOUSEEVENTF_HWHEEL`) and `INPUT_KEYBOARD` (`KEYEVENTF_UNICODE` for arbitrary text, virtual-key codes `VK_MEDIA_PLAY_PAUSE`, `VK_MEDIA_NEXT_TRACK`, `VK_MEDIA_PREV_TRACK`, etc.). Zero artificial sleep.
  - `AudioDriver`: Uses `pycaw` (`IAudioEndpointVolume`) on a dedicated COM-initialized worker thread.
  - `PowerDriver`: Lock via `user32.LockWorkStation()`, Sleep via `powrprof.SetSuspendState(0, 1, 0)`, Shutdown via `shutdown /s /t 0`.
- **macOS (`macos.py`) & Linux (`linux.py`, Experimental v1):**
  - Implement the same ABCs using `pynput` + platform CLI fallbacks (`osascript` on macOS; `pactl`/`amixer` and `systemctl` on Linux) wrapped in lazy imports so missing OS packages never break Windows execution.

### 7.3 Security Guardrails (LAN Mode)
- **Private Network Binding:** Host only accepts connections from RFC1918 / link-local / loopback addresses (rejects public IPs if a router accidentally forwards the port).
- **Short-Lived Pairing:** QR token (128-bit random) and 6-digit PIN expire after **120 seconds** or immediately after one successful claim (single-use).
- **Brute-Force Protection:** Max **5 failed PIN attempts per IP per 60 seconds** (`429 Too Many Requests`).
- **Token Hygiene:** Host only stores `SHA-256(device_token)` in SQLite; revoking a device marks `revoked_at` and actively terminates any open WebSocket holding that `device_id`.

---

## 8. Testing & Verification Plan

| Test Layer | Tooling | What It Verifies |
| :--- | :--- | :--- |
| **Host Unit & API Tests** | `pytest`, `FastAPI TestClient` | Pairing PIN/QR claim, expiry, 429 rate-limit, token hashing, WS auth reject (`4001`), live revocation (`4003`), message routing to mocked `InputDriver`/`AudioDriver`/`PowerDriver`, disconnect modifier cleanup |
| **Client Unit Tests** | `Vitest` | `trackpadFsm.ts` (1-finger move/tap, 2-finger tap/scroll, double-tap drag), `wsClient.ts` reconnect backoff & 60Hz delta coalescing, `hostStore.ts` Multi-PC switching |
| **Windows Integration** | Local run + smoke script | Real Win32 `SendInput` cursor movement, `pycaw` volume read/write sync, `pystray` + `tkinter` QR window lifecycle |
| **Physical iPhone QA** | iPhone Safari + Home Screen PWA | QR scan pairing (<15s), `<30 ms` median RTT readout, smooth 2-finger scroll without page bounce, keyboard typing, sleep/wake auto-reconnect (<3s), Multi-PC switching |
