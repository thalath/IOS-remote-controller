# Product Requirements Document (PRD): Universal PC Remote Controller

- **Document Status:** Draft v1.0
- **Target Release:** v1.0 (MVP)
- **Workspace:** `IOS-remote-controller`
- **Primary Platforms (v1):**
  - **Controller Client:** Mobile-first Web App (PWA) optimized for iPhone Safari (also works on Android & mobile browsers)
  - **PC Host:** Cross-platform Python system-tray agent (**Windows fully verified in v1**; macOS and Linux supported via an OS-abstracted driver interface as experimental until hardware-tested)

---

## 1. Overview & Vision

**Universal PC Remote Controller** turns any smartphone—starting with iPhone—into a smooth, low-latency wireless trackpad, keyboard, and media remote for a personal computer over local Wi-Fi (LAN).

Unlike heavy remote desktop tools or cloud-tethered apps, v1 runs entirely on the local network with a lightweight Python host agent that serves a mobile-first web controller directly to the phone's browser. Scanning a QR code from the PC tray opens an installable PWA with zero App Store friction and no Mac build toolchain required.

This project is also designed as a hands-on engineering & learning build focused on:
1. **Real-time LAN networking** (WebSockets, frame batching, low-latency input pipelines).
2. **OS-level input, audio, and power automation** behind clean cross-platform interfaces.
3. **Crisp mobile touch ergonomics** (multi-touch trackpad gestures, responsive layout, iOS Safari PWA polish).

---

## 2. Target Users & Primary Scenarios

### Primary Persona: Couch / Media & Everyday PC User
- **Context:** Watching movies, YouTube, Netflix, Spotify, or browsing on a PC/HTPC connected to a TV or monitor across the room.
- **Device:** iPhone in hand (or Android phone), connected to the same home Wi-Fi network as the PC.
- **Needs:**
  - Instantly pause/resume playback, skip tracks, or adjust volume without getting up.
  - Move the mouse accurately, scroll pages, and type search queries from the couch.
  - Switch apps (`Alt+Tab`), navigate media UIs with arrow keys, or put the PC to sleep when done.
  - Seamlessly switch between a living-room PC and a desk PC when multiple computers are on the same network.

---

## 3. Core Problem & Success Bar

### Problem Statement
Controlling a PC from across the room usually forces a bad tradeoff:
- Physical wireless keyboards/mice are bulky and easy to misplace.
- Many existing phone remote apps suffer from sluggish trackpad feel, flaky pairing, ads/paywalls, or unnecessary cloud accounts.
- Building a native iOS remote typically requires macOS + Xcode + Apple developer signing, creating unnecessary friction for an open, self-hosted learning project.

### Definition of v1 Success
v1 succeeds when a user can sit on the couch with an iPhone and:
1. **Pair in under 15 seconds** by scanning a QR code (or entering a 6-digit PIN) displayed by the PC host.
2. **Control the cursor, scroll, type, and adjust media/volume smoothly** with **<30 ms** end-to-end LAN input latency and no distracting jitter or lag.
3. **Auto-reconnect automatically** on returning to the PWA without re-pairing.
4. **Switch cleanly between multiple saved PCs** on the same LAN.

---

## 4. Scope

### 4.1 Must-Have Features (v1)

#### F1. Host Tray Agent, Discovery & Pairing
- **System Tray Host:** Lightweight background Python desktop agent with a tray icon showing server status, LAN URL, connected device count, and quick actions (*Show QR / PIN*, *Manage Paired Devices*, *Quit*).
- **QR Code & 6-Digit PIN Pairing:**
  - Host displays a pairing modal/popup with a scannable QR code (encoding the host URL + one-time pairing token) and a human-readable 6-digit PIN fallback.
  - Pairing exchanges the one-time code/PIN for a persistent per-device authentication token stored securely on the host and in the client's local storage.
- **mDNS / `.local` Hostname Advertisement:** Host advertises itself via Zeroconf/Bonjour (e.g., `my-pc.local:<port>`) alongside its LAN IP so iOS Safari can resolve the PC even when DHCP changes the IP.
- **Auto-Reconnect:** If the phone screen sleeps or Wi-Fi briefly drops, the client automatically reconnects with exponential backoff and displays clear connection state (*Connected*, *Reconnecting*, *Offline*).
- **Device Revocation:** Users can view and revoke paired devices from the host tray menu at any time.

#### F2. Multi-Touch Trackpad & Live Keyboard Input
- **Multi-Touch Trackpad Surface:**
  - **1-finger drag:** Smooth relative cursor movement with configurable sensitivity and subtle velocity acceleration.
  - **1-finger tap:** Left-click.
  - **2-finger tap:** Right-click.
  - **2-finger vertical & horizontal drag:** Smooth scrolling (natural/standard toggleable).
  - **Drag-and-drop:** Double-tap-and-hold (or dedicated tactile Left/Right click buttons below the trackpad).
- **Live Keyboard Input:**
  - Summons the native iOS/mobile soft keyboard for fast typing, sending characters/text to the active PC window.
  - Quick accessory toolbar for non-printable and modifier keys: `Esc`, `Tab`, `Enter`, `Backspace`, `Ctrl`, `Alt`, `Win/Cmd`, `Shift`, and common combos (`Ctrl+C`, `Ctrl+V`, `Ctrl+W`, `Alt+F4`).

#### F3. Media & Audio Controls
- **Playback Controls:** Play/Pause, Next Track, Previous Track, Seek Backward / Seek Forward (media keys + configurable arrow/J-L shortcuts).
- **Live Volume & Mute:**
  - Dedicated Mute toggle button and smooth volume slider (0–100%).
  - **Bidirectional state sync:** When the PC's system volume changes externally (or when connecting), the host pushes the current volume level and mute state to the client UI.

#### F4. Power & Window Navigation Shortcuts
- **Power Actions:** Lock Screen, Sleep, and Shutdown.
  - **Safety Guardrail:** Destructive actions (*Sleep*, *Shutdown*) require an explicit confirmation prompt on the phone to prevent accidental pocket/couch taps.
- **Window & Navigation Controls:**
  - App Switcher (`Alt+Tab` trigger with left/right selection or quick toggle).
  - Show Desktop / Minimize All, Close Window (`Alt+F4`), Fullscreen toggle (`F11` / `F`).
  - **Couch D-Pad:** Dedicated directional pad (`Up`, `Down`, `Left`, `Right`, `OK/Enter`, `Back/Esc`) ideal for media players and full-screen streaming UIs.

#### F5. Multi-PC Support
- **Saved Host Profiles:** Client persists multiple paired PCs (display name, `.local` hostname, last known LAN IP, port, per-device token).
- **Quick Switcher:** Top-bar host selector allows switching active connections between saved PCs in two taps, or adding/removing a host via QR/manual entry.
- **Connection Health Check:** Displays online/offline status for the active host (and optionally probes saved hosts on switcher open).

---

### 4.2 Explicitly Out of Scope (v1)

The following features are intentionally deferred to keep v1 focused and shippable:
- **Live screen mirroring / remote desktop video streaming** (VNC/RDP-style display view on the phone).
- **File transfer, remote file browser, and bidirectional clipboard sync.**
- **Internet / outside-LAN remote access, cloud relay servers, and user accounts.**
- **Custom macro/layout builder** (user-authored button grids or per-app profile editor).
- **Virtual gamepad / controller emulation** (XInput/DirectInput/ViGEm).
- **Native iOS App Store binary & Bluetooth HID mode** (deferred to v2+; v1's clean WebSocket protocol ensures a future native SwiftUI client can connect without changing the host).
- **Full verification on macOS and Linux** (driver abstractions exist in v1, but only Windows 10/11 is guaranteed and tested for v1 launch).

---

## 5. User Flows

### 5.1 First-Time Pairing Flow
1. User launches the PC host agent on Windows; a tray icon appears and starts the LAN server + Zeroconf advertisement.
2. User clicks **Pair Device** from the tray menu (or it opens automatically on first launch when zero devices are paired).
3. A compact window shows a **QR code** and a **6-digit rotating PIN** (valid for 2 minutes).
4. User scans the QR code with the iPhone Camera app and opens the link in Safari.
5. The PWA loads, automatically exchanges the QR pairing code for a persistent device token, saves the PC profile, and lands directly on the Trackpad/Remote screen in a **Connected** state.
6. User optionally taps Safari's **Share → Add to Home Screen** to install the controller as a full-screen PWA.

### 5.2 Returning Session (Couch Use)
1. User taps the Home Screen PWA icon on iPhone.
2. The PWA loads the last active PC profile and immediately opens a WebSocket connection using its stored device token (trying `.local` hostname with fallback to last-known LAN IP).
3. Within ~1–2 seconds, the status pill turns green (**Connected**) and the host pushes current volume/mute state.
4. User controls cursor, media, volume, or D-pad seamlessly.

### 5.3 Switching Between Multiple PCs
1. User taps the active PC name in the top header.
2. A bottom sheet lists saved PCs (e.g., *Living Room HTPC*, *Desk PC*) plus **+ Add PC**.
3. Tapping another PC closes the current WebSocket and connects to the selected host's endpoint using its saved token.

### 5.4 Destructive Power Action
1. User navigates to the **Power / Shortcuts** tab and taps **Shutdown**.
2. A confirmation modal appears: *"Shut down Living Room HTPC?"* with **Cancel** (default) and **Confirm Shutdown**.
3. Upon confirmation, the host executes the OS shutdown command and notifies connected clients before terminating.

---

## 6. Technical Architecture & Constraints

### 6.1 High-Level Architecture

```
+---------------------------------------+         LAN (Wi-Fi)         +-----------------------------------------------+
|   iPhone / Mobile Browser (PWA)       | <=========================> |   Python PC Host Agent (System Tray)          |
|                                       |   HTTP (static UI + pair)   |                                               |
|  - Trackpad / Gesture Engine          |   WebSocket (real-time I/O) |  - HTTP/WS Server (FastAPI/uvicorn or aiohttp)|
|  - Keyboard, Media, D-Pad, Power UI   |                             |  - Auth & Pairing Manager (QR / PIN / Tokens) |
|  - Multi-PC Profile Store (localStore)|                             |  - Zeroconf (.local) Advertiser               |
|  - Auto-Reconnect WS Client           |                             |  - OS-Abstracted Drivers:                     |
|                                       |                             |      * InputDriver  (Win32 SendInput / pynput)|
|                                       |                             |      * AudioDriver  (pycaw on Windows)        |
|                                       |                             |      * PowerDriver  (OS commands)             |
+---------------------------------------+                             +-----------------------------------------------+
```

### 6.2 Recommended Tech Stack
- **PC Host (Python 3.11+):**
  - **Web & WebSocket Server:** `FastAPI` + `uvicorn` (or `aiohttp`) — serves both the static frontend bundle and the `/ws` real-time socket.
  - **Tray & Pairing UI:** `pystray` + `Pillow` + `qrcode` (using lightweight `tkinter` or system-native popup window to display the QR code and 6-digit PIN).
  - **mDNS Advertisement:** `zeroconf` to register `<hostname>.local`.
  - **OS Drivers:**
    - *Windows (Verified v1):* Direct Win32 `SendInput` via `ctypes` (for low-latency mouse/keyboard/media keys without artificial delays) + `pycaw` (for real-time Windows Core Audio volume read/write/mute).
    - *macOS / Linux (Experimental v1):* Clean abstract base classes (`InputDriver`, `AudioDriver`, `PowerDriver`) with fallback implementations using `pynput` / OS CLI tools (`osascript`, `pactl`/`amixer`, `systemctl`), clearly documented with platform caveats (macOS Accessibility permissions; Linux Wayland input restrictions).
- **Controller Client (Lightweight Mobile Web / PWA):**
  - Lightweight HTML/CSS/TypeScript (vanilla TypeScript or minimal Vite build — zero heavy runtime overhead, bundled into a static directory served directly by the Python host).
  - PWA `manifest.json` + service worker (caching UI shell for instant launch and multi-PC switching even if the original host is offline).

### 6.3 Real-Time WebSocket Protocol (Draft Contract)
Keeping the protocol versioned, minimal, and JSON-based (with compact keys for hot-path pointer events) ensures easy debugging for learning while remaining fast enough for `<30 ms` latency—and allows a future native SwiftUI app to reuse the exact same API.

| Direction | Event Type | Payload Example | Notes |
| :--- | :--- | :--- | :--- |
| Client → Host | `auth` | `{"t":"auth","token":"<device_token>","v":1}` | First frame after WS open |
| Client → Host | `m_move` | `{"t":"m_move","dx":12.5,"dy":-4.0}` | Batched at `requestAnimationFrame` (~60Hz) |
| Client → Host | `m_btn` | `{"t":"m_btn","btn":"left","act":"click"}` | `left`/`right`/`middle`; `click`/`down`/`up` |
| Client → Host | `m_scroll` | `{"t":"m_scroll","dx":0,"dy":-120}` | Smooth 2-finger scroll deltas |
| Client → Host | `k_text` | `{"t":"k_text","text":"hello"}` | Unicode text injection |
| Client → Host | `k_key` | `{"t":"k_key","key":"enter","mods":["ctrl"]}` | Special keys & shortcuts |
| Client → Host | `media` | `{"t":"media","cmd":"play_pause"}` | `play_pause`, `next`, `prev`, `seek_fwd`, `seek_back` |
| Client → Host | `vol_set` | `{"t":"vol_set","level":65,"mute":false}` | Sets system volume / mute |
| Client → Host | `power` | `{"t":"power","cmd":"sleep"}` | `lock`, `sleep`, `shutdown` |
| Client → Host | `ping` | `{"t":"ping","ts":1734500000123}` | Latency measurement & keepalive |
| Host → Client | `state` | `{"t":"state","host":"LivingRoomPC","vol":65,"mute":false}` | Synced on connect & volume changes |
| Host → Client | `pong` | `{"t":"pong","ts":1734500000123}` | RTT calculation in UI diagnostics |

### 6.4 Critical Technical Constraints & Mitigations

1. **No Raw mDNS Service Discovery in Mobile Browsers:**
   - *Constraint:* iOS Safari and web apps cannot browse local `_remote._tcp` mDNS services directly.
   - *Mitigation:* Pairing uses QR code / manual IP+PIN; the host advertises a `.local` hostname via Zeroconf (which iOS Safari resolves natively); and the PWA stores saved host profiles locally for Multi-PC switching.
   - *Cross-Origin Multi-PC Note:* Because a PWA installed from PC #1 may connect to PC #2's WebSocket endpoint, the Python host must return explicit CORS / WebSocket origin handling that allows paired LAN clients (authenticated by per-device token) to connect cleanly.

2. **iOS Safari LAN TLS (`wss://`) Friction vs. Security:**
   - *Constraint:* Serving self-signed HTTPS/WSS on a LAN IP triggers full-screen Safari trust warnings and breaks Home Screen PWA installation unless users manually install and trust a custom Root CA certificate on iOS.
   - *Mitigation:*
     - Default v1 LAN mode runs over `http://` + `ws://` bound strictly to private LAN interfaces (never exposed to the internet), protected by **short-lived pairing PINs (rate-limited, 2-minute TTL)** and **per-device secret tokens (or HMAC-signed session challenges)** with instant device revocation from the host tray.
     - Optional TLS/WSS mode can be enabled via host config for advanced users who provision a trusted local certificate (e.g., `mkcert`).
     - Sensitive endpoints (all control messages) reject any unauthenticated socket immediately.

3. **Python Input Latency (<30 ms Target):**
   - *Constraint:* `pyautogui` enforces a default `PAUSE = 0.1` seconds (100 ms) per call and incurs heavy overhead—making smooth trackpad movement feel laggy.
   - *Mitigation:* Do **not** use `pyautogui` on the cursor hot path. Use direct Win32 `SendInput` (via `ctypes`) on Windows and batch touch deltas per animation frame (`~16 ms` at 60Hz) on the client, skipping intermediate redraws and avoiding synchronous blocking inside the WebSocket event loop.

4. **iOS Safari Touch Ergonomics:**
   - *Constraint:* Mobile browsers hijack swipes for pull-to-refresh, edge back-navigation, double-tap zoom, and elastic bounce scrolling.
   - *Mitigation:* Apply `touch-action: none`, `overscroll-behavior: none`, `user-select: none`, `-webkit-user-select: none`, and `viewport-fit=cover` across the trackpad surface, and handle pointer/touch events with `passive: false` + `preventDefault()` to deliver native-grade trackpad feel.

5. **Windows Firewall & Elevation:**
   - *Constraint:* Windows Defender Firewall will prompt on first listen on LAN; Windows UAC prevents non-elevated processes from injecting input into elevated (Administrator) windows (e.g., Task Manager, UAC prompts).
   - *Mitigation:* Document the one-time Windows Firewall private-network allow prompt and clearly note the UAC limitation (with optional "Run as Administrator" documentation for power users).

---

## 7. Non-Functional Requirements & Acceptance Criteria

| Category | Requirement / Target | How to Verify |
| :--- | :--- | :--- |
| **Latency** | **<30 ms** median round-trip / input-to-cursor latency on 5 GHz home Wi-Fi | Built-in WebSocket `ping`/`pong` telemetry + visual cursor responsiveness check during continuous 60Hz drag |
| **Reliability** | Auto-reconnect within **<3 seconds** after iPhone screen wake or brief Wi-Fi hiccup | Lock iPhone for 30s, unlock, verify status returns to *Connected* without reload |
| **Security** | Unauthenticated WebSocket clients cannot send any input/power commands; failed PIN attempts rate-limited (e.g., 5 attempts / minute); revoked tokens disconnected immediately | Automated unit/integration tests for auth handshake, invalid token rejection, PIN expiry, and token revocation |
| **Usability** | One-handed thumb reachability for media/D-pad controls; zero accidental browser zoom/scroll while using trackpad on iPhone Safari | Manual verification on physical iPhone (Safari + Add to Home Screen PWA mode) |
| **Portability** | Host driver interfaces isolate OS-specific imports so the server boots and passes unit tests across OSes with mocked drivers | Automated unit test suite with mock `InputDriver`/`AudioDriver`/`PowerDriver` |
| **Resource Footprint** | Host agent uses **<2% CPU** when idle and **<80 MB RAM** on Windows | Task Manager measurement during idle and active 60Hz trackpad streaming |

---

## 8. Suggested v1 Build Milestones

To keep learning steady and verify latency early:

1. **Milestone 1 — Core Pipeline & Trackpad Prototype:**
   - FastAPI/WebSocket server + Windows Win32 `SendInput` `InputDriver`.
   - Minimal mobile web page with full-screen touch trackpad (move, tap-click, 2-finger scroll) + RTT latency readout.
   - *Exit gate:* Smooth cursor control from iPhone Safari on Windows with `<30 ms` RTT.
2. **Milestone 2 — Keyboard, Media, Audio & Power Controls:**
   - Add live keyboard input + modifier bar, `pycaw` bidirectional volume/mute sync, media keys, D-pad, window shortcuts, and confirmed Sleep/Lock/Shutdown.
3. **Milestone 3 — System Tray, Pairing & Security:**
   - Add `pystray` tray icon, QR code & 6-digit PIN pairing flow, persistent per-device token auth, device revocation, and `zeroconf` `.local` advertisement.
4. **Milestone 4 — Multi-PC Support, PWA Polish & Cross-Platform Stubs:**
   - Add Multi-PC saved host switcher, PWA manifest + service worker + auto-reconnect UX, iOS Safari gesture polish, and structured experimental macOS/Linux driver stubs + test suite.

---

## 9. Future Roadmap (v2+ Ideas)
- Native **SwiftUI iOS app** (and/or Android client) connecting to the same WebSocket protocol with native Bonjour/mDNS browsing and Core Haptics feedback.
- Hardware-verified **macOS** and **Linux (X11 + Wayland `uinput`)** host drivers with single-file packaged installers.
- **Wake-on-LAN (WoL)** magic packet support to wake sleeping PCs.
- App-aware remote layouts (YouTube, VLC, Spotify) and custom macro pads.
- Clipboard sync and optional encrypted relay/Tailscale integration.
