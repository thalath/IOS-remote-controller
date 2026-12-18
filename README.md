# Universal PC Remote Controller

A local-first, low-latency wireless trackpad, keyboard, media, and power remote controller for personal computers, accessed from an iPhone Safari browser or installed Home Screen PWA over local Wi-Fi.

- **PC Host Agent (`host/`):** Python 3.11+ FastAPI + Uvicorn server with system tray (`pystray` + `tkinter`), Zeroconf `.local` mDNS advertisement, SQLite hashed device token store, and OS-abstracted input/audio/power drivers.
- **Mobile Controller (`web/`):** Lightweight Vite + Preact + TypeScript PWA built directly into `host/universal_remote/static/` for single-process LAN serving, with multi-touch trackpad, live keyboard + modifier bar, media/volume sync, couch D-pad, guarded power controls, and Multi-PC switching.
- **Docs (`docs/`):** [PRD.md](./docs/PRD.md) | [DESIGN.md](./docs/DESIGN.md) | [PLAN.md](./docs/PLAN.md) | [TASKS.md](./docs/TASKS.md)

> **v1.0 Status (M0–M4):** All v1 backend and frontend features are implemented and covered by automated unit & API integration tests (`pytest` + `Vitest`). **Windows 10/11** is the primary v1 target; **macOS** and **Linux** drivers are **experimental** until hardware-verified; final physical Windows + iPhone Home Screen PWA QA should be completed using the checklist below.

---

## Prerequisites

- **Windows 10/11** (primary v1 host target; see [Experimental macOS & Linux Drivers](#experimental-macos--linux-drivers) for other platforms)
- **Python 3.11+**
- **Node.js 22+** (with `npm`)
- PC and iPhone connected to the **same home Wi-Fi / LAN**

---

## One-Time Setup

From the repository root in PowerShell:

```powershell
# 1. Create Python virtual environment and install host dependencies
python -m venv host/.venv
host/.venv/Scripts/pip install -e "host[dev]"

# 2. Install frontend dependencies
npm --prefix web ci
```

---

## Run on Local LAN (Single Command)

Build the PWA into `host/universal_remote/static/` and launch the host tray agent on your LAN:

```powershell
.\scripts\run-lan.ps1
```

On first launch (with zero paired devices), the host opens a pairing window displaying a **QR code** and a rotating **6-digit PIN** (valid for 2 minutes, rate-limited to 5 failed attempts/minute/IP), alongside the host's `.local` mDNS URL and LAN IP (e.g. `http://my-pc.local:8765` / `http://192.168.1.42:8765`).

Scan the QR code with the **iPhone Camera** app (or enter the URL and 6-digit PIN manually) to exchange the one-time credential for a persistent per-device token.

### Development Mode (Hot Reload)

To iterate on the frontend with Vite HMR while proxying `/api` and `/ws` to the Python host:

```powershell
# Terminal 1 — Python host API/WS server (:8765)
host/.venv/Scripts/python -m universal_remote.main

# Terminal 2 — Vite dev server (:5173, exposed on LAN)
npm --prefix web run dev
```

---

## Multi-PC Setup & Switching

You can pair and control multiple computers on the same LAN from one iPhone PWA:

1. Pair your first PC normally (QR scan or 6-digit PIN).
2. Tap the active PC name in the top bar (e.g., **Living Room PC ▾**) to open the **Saved PCs** sheet.
3. Tap **+ Add PC**, enter the second PC's **Host Address** (`desk-pc.local:8765` or `192.168.x.x:8765`) and its 6-digit PIN, then tap **Pair Device**.
4. Open the **Saved PCs** sheet any time to see live parallel health dots (**Green** = online, **Gray** = offline) and switch active control between PCs in two taps.
5. Each host profile stores both its `.local` hostname and `lastIp` (automatically falling back to `lastIp` after 1.5s if mDNS resolution fails).

---

## iOS Safari Home Screen PWA Installation

1. Open the host URL in **iPhone Safari** and pair your PC.
2. Tap Safari's **Share** button (`□↑`) → **Add to Home Screen** → **Add**.
3. Launch **PC Remote** from your Home Screen for full-screen standalone mode (`viewport-fit=cover`, safe-area insets, zero browser chrome).
4. **Offline App-Shell & Wake Reconnect:**
   - The app registers `/sw.js` in production builds to cache the static UI shell while keeping `/api/*` and `/ws/*` strictly live network-only.
   - *iOS LAN Note:* Plain `http://` LAN origins may restrict Service Worker registration in Safari unless served over trusted HTTPS (`mkcert`) or `localhost`; the app remains fully functional online either way.
   - When waking your iPhone from sleep, `visibilitychange` and `online` listeners immediately cancel backoff and trigger `reconnectNow()` to restore control in `<3s`.

---

## Experimental macOS & Linux Drivers

OS-specific automation is isolated behind `InputDriver`, `AudioDriver`, and `PowerDriver` interfaces selected at runtime in `host/universal_remote/drivers/factory.py`.

| Platform | Status | Backend Mechanism | Known Caveats |
| :--- | :--- | :--- | :--- |
| **Windows 10/11** | Verified target (v1) | Win32 `SendInput` (`ctypes`), `pycaw` Core Audio, `user32`/`powrprof`/`shutdown` | Non-elevated agent cannot inject input into elevated (Administrator/UAC) windows |
| **macOS** | **Experimental** (unit tested with mocks only) | Optional `pynput` + `osascript` / `pmset` CLI | Requires granting **Accessibility** permission to Python/Terminal in *System Settings → Privacy & Security*; not hardware-verified in v1 |
| **Linux** | **Experimental** (unit tested with mocks only) | Optional `pynput` + `pactl`/`amixer` + `systemctl`/`loginctl` | `pynput` works primarily on **X11**; **Wayland** compositors restrict synthetic pointer/keyboard injection without `uinput`/`ydotool`; not hardware-verified in v1 |

Install optional cross-platform input support on macOS/Linux with `pip install pynput` if needed.

---

## Running Tests, Linting & Builds

```powershell
# Host lint & unit/integration tests
host/.venv/Scripts/ruff check host
host/.venv/Scripts/pytest host/tests

# Web typecheck, unit tests & production build
npm --prefix web run typecheck
npm --prefix web test
npm --prefix web run build
```

GitHub Actions (`.github/workflows/ci.yml`) runs these checks automatically on pushes and pull requests to `main`.

---

## Final v1 Hardware QA Checklist (Windows + Physical iPhone)

Before calling v1 hardware-verified on your network, confirm on real hardware:

- [ ] **QR / PIN Pairing (<15s):** Scan QR from Windows tray window → lands on Trackpad in **Connected** state.
- [ ] **Latency (<30 ms):** Open **Settings** and verify median RTT `< 30 ms` on 5 GHz Wi-Fi while moving the cursor smoothly at 60Hz.
- [ ] **Trackpad & Keyboard:** 1-finger move/tap, 2-finger right-click/scroll (no Safari page bounce or zoom), double-tap drag, and soft keyboard + modifier bar (`Ctrl+C`/`Ctrl+V`).
- [ ] **Media, Audio & Power:** Play/Pause/Next/Prev, bidirectional Windows volume sync, D-Pad, Alt+Tab switcher, and Sleep/Shutdown confirmation modal.
- [ ] **Wake Auto-Reconnect (<3s):** Lock iPhone for 30s, unlock, and confirm status returns to **Connected** automatically without reload.
- [ ] **Multi-PC Switching (2 taps):** Add a second PC (or a second host instance on another port), open the top-bar switcher, verify health dots, and switch hosts cleanly.
- [ ] **Host Resource Budget:** Verify in Windows Task Manager that the idle host agent stays under `<2%` CPU and `<80 MB` RAM.
- [ ] **Live Device Revocation:** Revoke the iPhone from the host tray **Manage Paired Devices** window and verify immediate disconnect + re-pair prompt.

---

## Windows Defender Firewall & LAN Notes

- **Allow on Private Networks Only:** On first run, Windows Defender Firewall will prompt for `python.exe`. Check **Private networks** and leave **Public networks** unchecked.
- **Manual Firewall Rule (if needed):** If Safari cannot reach `http://<lan-ip>:8765`, run an elevated PowerShell rule to permit inbound TCP port `8765` on the **Private** profile only:
  ```powershell
  New-NetFirewallRule -DisplayName "Universal PC Remote (LAN)" -Direction Inbound -Protocol TCP -LocalPort 8765 -Profile Private -Action Allow
  ```
- **LAN-Only Guardrail:** The host middleware automatically rejects requests from non-private/public IP addresses (`HTTP 403` / WebSocket close `1008`). Do not port-forward port `8765` to the internet.
- **HTTP/WS Tradeoff (v1):** Default LAN mode runs over local `http://` and `ws://` to avoid iOS Safari self-signed certificate friction; all control endpoints require per-device token authentication, and optional TLS/WSS certificates (`tls_cert_path` / `tls_key_path`) are supported in `config.json`.
- **Windows UAC Limitation:** Non-elevated host processes cannot inject input into elevated Administrator windows (such as Task Manager or UAC prompts).
