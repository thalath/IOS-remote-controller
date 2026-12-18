# Tasks — M0: Walking Skeleton

- **Milestone:** [PLAN.md — M0](./PLAN.md#m0--walking-skeleton-runs-tested-ci-local-lan-deployed)
- **Reference Docs:** [PRD.md](./PRD.md) | [DESIGN.md](./DESIGN.md)
- **Scope:** Walking skeleton only (runs locally on LAN, UI + API + DB wired, automated tests, CI pipeline, single-command local LAN deploy).

---

## [x] T0.1 — Initialize Repo Hygiene & Python Host Package Config
- **Estimate:** 30 min
- **Requirement:** [PRD.md §6.2](./PRD.md#62-recommended-tech-stack)
- **Design:** [DESIGN.md §1](./DESIGN.md#1-tech-stack-summary--rationale), [§3.1](./DESIGN.md#31-repository-layout)
- **Files (3):**
  - `.gitignore`
  - `host/pyproject.toml`
  - `host/universal_remote/__init__.py`
- **Work:**
  - Initialize Git on `main` (if not already initialized) and add `.gitignore` covering Python `.venv/`, `__pycache__/`, `*.db`, Node `node_modules/`, `web/dist/`, and generated `host/universal_remote/static/`.
  - Create `host/pyproject.toml` (`requires-python = ">=3.11"`) with runtime dependencies (`fastapi`, `uvicorn[standard]`, `pydantic`) and dev dependencies (`pytest`, `httpx`, `pytest-asyncio`).
- **Done when:** `python -m venv host/.venv` and `host/.venv/Scripts/pip install -e "host[dev]"` exit `0`, `host/.venv/Scripts/python -c "import universal_remote, fastapi, uvicorn"` succeeds, and `git status` ignores `host/.venv/`.

---

## [x] T0.2 — Host Config (`config.json`) & SQLite Schema (`devices.db`)
- **Estimate:** 45 min
- **Requirement:** [PRD.md §4.1 F1.1 & F1.2](./PRD.md#f1-host-tray-agent-discovery--pairing)
- **Design:** [DESIGN.md §2 (F1.2, F1.5)](./DESIGN.md#2-requirement-to-screen-api--data-traceability-matrix), [§6.1](./DESIGN.md#61-host-storage-appdatauniversalremote-on-windows-configuniversal-remote-on-macoslinux)
- **Files (3):**
  - `host/universal_remote/config.py`
  - `host/universal_remote/storage.py`
  - `host/tests/test_storage.py`
- **Work:**
  - Implement `load_config(data_dir)` resolving `%APPDATA%/UniversalRemote` (overridable via `URC_DATA_DIR`), generating and persisting `host_id` (UUID), default `host_name`, `port=8765`, and `bind_lan_only=True` in `config.json`.
  - Implement `DeviceStore(db_path)` using stdlib `sqlite3` to initialize `paired_devices(id, name, token_hash, created_at, last_seen_at, revoked_at)` on startup.
  - Write unit tests in `host/tests/test_storage.py` using `tmp_path`.
- **Done when:** `host/.venv/Scripts/pytest host/tests/test_storage.py` passes, verifying `config.json` persists an identical `host_id` across two `load_config()` calls and `devices.db` contains the `paired_devices` table with all 6 expected columns.

---

## [x] T0.3 — FastAPI Health Endpoint, LAN Guard & WebSocket Ping/Pong
- **Estimate:** 60 min
- **Requirement:** [PRD.md §4.1 F1.4](./PRD.md#f1-host-tray-agent-discovery--pairing), [§6.3](./PRD.md#63-real-time-websocket-protocol-draft-contract)
- **Design:** [DESIGN.md §2 (F1.4, NFR-1)](./DESIGN.md#2-requirement-to-screen-api--data-traceability-matrix), [§5.1–§5.2](./DESIGN.md#5-api--protocol-specification), [§7.3](./DESIGN.md#73-security-guardrails-lan-mode)
- **Files (4):**
  - `host/universal_remote/protocol.py`
  - `host/universal_remote/server.py`
  - `host/universal_remote/main.py`
  - `host/tests/test_health_ws.py`
- **Work:**
  - Define Pydantic schemas (`HealthResponse`, `PingMsg`, `PongMsg`) in `protocol.py`.
  - Implement `create_app()` in `server.py` with:
    - Private-LAN / loopback middleware rejecting public non-RFC1918 client IPs with `403`.
    - Lifespan hook initializing `config.json` and `devices.db`.
    - `GET /api/v1/health` returning `{"ok": true, "host_id": ..., "host_name": ..., "version": 1}`.
    - `WS /ws/v1` echoing `{"t": "ping", "ts": <int>}` as `{"t": "pong", "ts": <int>}` (auth handshake deferred to M1).
    - Static mount serving `host/universal_remote/static/` at `/` when present.
  - Add `main.py` launching `uvicorn` on `0.0.0.0:<port>`.
  - Write API + WebSocket integration tests in `host/tests/test_health_ws.py`.
- **Done when:** `host/.venv/Scripts/pytest host/tests/test_health_ws.py` passes, verifying `GET /api/v1/health` returns `200` with `host_id`/`host_name`, `WS /ws/v1` echoes `pong` with matching `ts`, and a mocked public IP request is rejected with `403`.

---

## [x] T0.4 — Scaffold Vite + Preact + TypeScript PWA Shell & Client Store
- **Estimate:** 60 min
- **Requirement:** [PRD.md §6.2](./PRD.md#62-recommended-tech-stack), [§6.4 #4](./PRD.md#64-critical-technical-constraints--mitigations)
- **Design:** [DESIGN.md §1](./DESIGN.md#1-tech-stack-summary--rationale), [§3.1](./DESIGN.md#31-repository-layout), [§6.2](./DESIGN.md#62-client-storage-localstorage)
- **Files (5):**
  - `web/package.json`
  - `web/tsconfig.json`
  - `web/vite.config.ts`
  - `web/index.html`
  - `web/src/services/hostStore.ts`
- **Work:**
  - Initialize `web/` with `preact`, `vite`, `@preact/preset-vite`, `typescript`, and `vitest` (`jsdom`).
  - Configure `vite.config.ts` to proxy `/api` and `/ws` to `http://127.0.0.1:8765` in dev and emit production builds to `../host/universal_remote/static/` (`emptyOutDir: true`).
  - Add mobile viewport meta (`width=device-width, initial-scale=1, viewport-fit=cover`) in `web/index.html`.
  - Implement `hostStore.ts` to bootstrap, read, and save `urc_prefs_v1` (`sensitivity`, `accelEnabled`, `naturalScroll`) in `localStorage`.
- **Done when:** `npm --prefix web install`, `npm --prefix web exec tsc -- --noEmit`, and `npm --prefix web run build` all exit `0`, generating `host/universal_remote/static/index.html`.

---

## [x] T0.5 — Walking Skeleton Status/Ping Screen & Client Smoke Test
- **Estimate:** 60 min
- **Requirement:** [PRD.md §3](./PRD.md#3-core-problem--success-bar), [§7 (Latency & Usability)](./PRD.md#7-non-functional-requirements--acceptance-criteria)
- **Design:** [DESIGN.md §2 (F1.4, NFR-1)](./DESIGN.md#2-requirement-to-screen-api--data-traceability-matrix), [§4](./DESIGN.md#4-screen--ux-architecture-mobile-first-ios-safari-pwa)
- **Files (5):**
  - `web/src/protocol/types.ts`
  - `web/src/styles.css`
  - `web/src/main.tsx`
  - `web/src/app.tsx`
  - `web/src/services/hostStore.test.ts`
- **Work:**
  - Mirror `HealthResponse`, `PingMsg`, and `PongMsg` in `web/src/protocol/types.ts`.
  - Lock root layout to `100dvh` with `overflow: hidden` and iOS safe-area insets in `styles.css`.
  - Build `app.tsx` to fetch `/api/v1/health`, open `WS /ws/v1` showing live status (*Connected* / *Disconnected*), and render a **Ping** button displaying measured round-trip latency in ms.
  - Write Vitest smoke test in `web/src/services/hostStore.test.ts` verifying default prefs creation and persistence round-trip.
- **Done when:** `npm --prefix web test` (Vitest) passes and `npm --prefix web run build` succeeds with zero warnings/errors.

---

## [x] T0.6 — GitHub Actions CI Pipeline & Local LAN Deploy Script
- **Estimate:** 45 min
- **Requirement:** [PRD.md §3](./PRD.md#3-core-problem--success-bar), [§6.4 #5](./PRD.md#64-critical-technical-constraints--mitigations)
- **Design:** [DESIGN.md §1 (Dev vs. Production Serving Flow)](./DESIGN.md#dev-vs-production-serving-flow), [PLAN.md M0](./PLAN.md#m0--walking-skeleton-runs-tested-ci-local-lan-deployed)
- **Files (3):**
  - `.github/workflows/ci.yml`
  - `scripts/run-lan.ps1`
  - `README.md`
- **Work:**
  - Add `.github/workflows/ci.yml` with two jobs (or sequential steps) running `pytest` on Python 3.12 and `npm ci && npm run build && npm test` on Node 22 on push/PR to `main`.
  - Create `scripts/run-lan.ps1` that runs `npm --prefix web run build`, resolves the PC's private LAN IPv4 address, prints `http://<lan-ip>:8765`, and starts `host/.venv/Scripts/python -m universal_remote.main`.
  - Write concise `README.md` documenting setup, running `scripts/run-lan.ps1`, running tests, and allowing Windows Defender Firewall on private networks.
- **Done when:** `host/.venv/Scripts/pytest` and `npm --prefix web test` both pass, and running `scripts/run-lan.ps1` serves the built Preact app at `http://<pc-lan-ip>:8765` on iPhone Safari showing the persisted `host_name` and `<30 ms` Ping RTT.
