# Universal PC Remote Controller

A local-first, low-latency wireless trackpad, keyboard, media, and power remote controller for Windows PCs, accessed from an iPhone Safari browser (PWA) over home Wi-Fi.

- **PC Host Agent (`host/`):** Python 3.11+ FastAPI + Uvicorn server with SQLite persistence.
- **Mobile Controller (`web/`):** Lightweight Vite + Preact + TypeScript PWA built directly into `host/universal_remote/static/` for single-process LAN serving.
- **Docs (`docs/`):** [PRD.md](./docs/PRD.md) | [DESIGN.md](./docs/DESIGN.md) | [PLAN.md](./docs/PLAN.md) | [TASKS.md](./docs/TASKS.md)

> **Current Status (M0 — Walking Skeleton):** Serves the mobile status/ping PWA over local LAN, persists host identity in `%APPDATA%\UniversalRemote\config.json`, initializes SQLite `devices.db`, enforces private-LAN-only access, and measures live WebSocket `ping`/`pong` RTT. Pairing/auth, Win32 input injection, audio sync, and system tray arrive in M1–M4.

---

## Prerequisites

- **Windows 10/11** (primary verified target for v1)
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

Build the PWA into `host/universal_remote/static/` and launch the host server on your LAN:

```powershell
.\scripts\run-lan.ps1
```

The script prints your PC's private LAN address (for example `http://192.168.1.42:8765`). Open that URL in **iPhone Safari** to view the persisted `host_name`, live WebSocket connection status, and tap **Ping** to measure round-trip latency (`ms`).

### Development Mode (Hot Reload)

To iterate on the frontend with Vite HMR while proxying `/api` and `/ws` to the Python host:

```powershell
# Terminal 1 — Python host API/WS server (:8765)
host/.venv/Scripts/python -m universal_remote.main

# Terminal 2 — Vite dev server (:5173, exposed on LAN)
npm --prefix web run dev
```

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

## Windows Defender Firewall & LAN Notes

- **Allow on Private Networks Only:** On first run, Windows Defender Firewall will prompt for `python.exe`. Check **Private networks** and leave **Public networks** unchecked.
- **Manual Firewall Rule (if needed):** If Safari cannot reach `http://<lan-ip>:8765`, open *Windows Defender Firewall → Allow an app or feature through Windows Defender Firewall* (or run an elevated PowerShell rule) to permit inbound TCP port `8765` on the **Private** profile only:
  ```powershell
  New-NetFirewallRule -DisplayName "Universal PC Remote (LAN)" -Direction Inbound -Protocol TCP -LocalPort 8765 -Profile Private -Action Allow
  ```
- **LAN-Only Guardrail:** The host middleware automatically rejects requests from non-private/public IP addresses (`HTTP 403` / WebSocket close `1008`). Do not port-forward port `8765` to the internet.
- **HTTP/WS Tradeoff (v1):** Default LAN mode runs over local `http://` and `ws://` to avoid iOS Safari self-signed certificate friction; per-device token authentication and rate-limited pairing are added in M1, with optional local TLS/WSS configuration supported later.
- **Windows UAC Limitation (M1+):** Non-elevated host processes cannot inject input into elevated Administrator windows (such as Task Manager or UAC prompts).
