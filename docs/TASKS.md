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

---

# Tasks — M1: Authenticated Pairing & `<30 ms` Multi-Touch Trackpad

- **Milestone:** [PLAN.md — M1](./PLAN.md#m1--riskiest-flow-authenticated-pairing--30-ms-multi-touch-trackpad-f12-f21f23-nfr-1-nfr-2)
- **Reference Docs:** [PRD.md](./PRD.md) | [DESIGN.md](./DESIGN.md)
- **Scope:** Single-use PIN/QR pairing with rate limiting, SHA-256 device token persistence, authenticated `WS /ws/v1` handshake, direct Win32 `SendInput` mouse driver, pure multi-touch gesture FSM, 60Hz pointer delta coalescer, and mobile Pair/Trackpad/Settings UI.

---

## [x] T1.1 — Device Token Repository & Pairing Service
- **Estimate:** 60 min
- **Requirement:** [PRD.md §4.1 F1.2](./PRD.md#f1-host-tray-agent-discovery--pairing), [§7 Security](./PRD.md#7-non-functional-requirements--acceptance-criteria)
- **Design:** [DESIGN.md §6.1](./DESIGN.md#61-host-storage-appdatauniversalremote-on-windows-configuniversal-remote-on-macoslinux), [§7.3](./DESIGN.md#73-security-guardrails-lan-mode)
- **Files (3):**
  - `host/universal_remote/storage.py`
  - `host/universal_remote/pairing.py`
  - `host/tests/test_pairing.py`
- **Work:**
  - Extend `DeviceStore` in `storage.py` with `hash_token()` (SHA-256 hex digest), `create_device(name, token)` (storing only `token_hash`), `verify_token(token)` (distinguishing active, revoked, and unknown tokens), and `touch_last_seen(device_id)`.
  - Implement `PairingManager` in `pairing.py` generating single-use 6-digit PINs and 128-bit URL-safe QR codes with 120-second TTL, immediate single-use invalidation on successful claim, and an in-memory per-IP sliding-window rate limiter (5 failed attempts / 60s → rate-limited with `retry_after` seconds).
  - Write unit tests in `host/tests/test_pairing.py` covering PIN/QR claim happy paths, SHA-256 hashing (no plaintext token persisted), TTL expiry, single-use replay rejection, and per-IP rate limiting.
- **Done when:** `host/.venv/Scripts/pytest host/tests/test_pairing.py` and `host/.venv/Scripts/ruff check host` pass, proving tokens are stored hashed, expired/replayed credentials fail, and the 6th failed attempt within 60s is rate-limited.

---

## [x] T1.2 — Pairing Claim API, Protocol Schemas & CLI Pairing Output
- **Estimate:** 60 min
- **Requirement:** [PRD.md §4.1 F1.2](./PRD.md#f1-host-tray-agent-discovery--pairing), [§6.3](./PRD.md#63-real-time-websocket-protocol-draft-contract)
- **Design:** [DESIGN.md §5.1–§5.2](./DESIGN.md#5-api--protocol-specification), [§7.3](./DESIGN.md#73-security-guardrails-lan-mode)
- **Files (4):**
  - `host/universal_remote/protocol.py`
  - `host/universal_remote/server.py`
  - `host/universal_remote/main.py`
  - `host/tests/test_pairing.py`
- **Work:**
  - Add M1 REST & WebSocket Pydantic models to `protocol.py`: `PairClaimRequest`, `PairHostInfo`, `PairClaimResponse`, `AuthMsg`, `AuthOkMsg`, `MouseMoveMsg` (`m_move`), `MouseBtnMsg` (`m_btn`), and `MouseScrollMsg` (`m_scroll`).
  - Add `POST /api/v1/pair/claim` in `server.py` validating credentials via `PairingManager`, persisting a new 32-byte URL-safe device token in `DeviceStore`, and returning `200` on success, `401` on invalid/expired/replayed credentials, and `429` (with `Retry-After`) when rate-limited.
  - Initialize an active pairing session on startup in M1 CLI mode and log the 6-digit PIN and pairing URL (`http://<lan-ip>:<port>/?pair=<code>`) to console (never logging issued device tokens).
  - Extend `host/tests/test_pairing.py` with `TestClient` tests for `POST /api/v1/pair/claim` (`200`, `401`, single-use replay `401`, and `429`).
- **Done when:** `host/.venv/Scripts/pytest host/tests/test_pairing.py` passes and launching `host/.venv/Scripts/python -m universal_remote.main` logs a fresh 6-digit PIN and `?pair=` URL valid for 2 minutes.

---

## [x] T1.3 — OS-Abstracted `InputDriver` & Windows Win32 `SendInput` Mouse Driver
- **Estimate:** 60 min
- **Requirement:** [PRD.md §4.1 F2.1–F2.3](./PRD.md#f2-multi-touch-trackpad--live-keyboard-input), [§6.4 #3](./PRD.md#64-critical-technical-constraints--mitigations), [§7 Portability](./PRD.md#7-non-functional-requirements--acceptance-criteria)
- **Design:** [DESIGN.md §3.2](./DESIGN.md#32-host-concurrency--threading-model), [§7.2](./DESIGN.md#72-os-abstracted-drivers-hostuniversal_remotedrivers)
- **Files (4):**
  - `host/universal_remote/drivers/__init__.py`
  - `host/universal_remote/drivers/base.py`
  - `host/universal_remote/drivers/windows.py`
  - `host/tests/test_drivers_mock.py`
- **Work:**
  - Define `InputDriver` ABC in `drivers/base.py` (`move_rel`, `mouse_button`, `scroll`, `release_held_keys`) plus a lightweight `NoopInputDriver` fallback for non-Windows test environments until M4 adds macOS/Linux stubs.
  - Implement `WindowsInputDriver` in `drivers/windows.py` using `ctypes` + Win32 `user32.SendInput` (`MOUSEEVENTF_MOVE`, left/right/middle down/up/click, `MOUSEEVENTF_WHEEL`, `MOUSEEVENTF_HWHEEL`) with zero artificial delays and held-button tracking so `release_held_keys()` releases any active drag button safely. Guard `ctypes.windll` lazily so the module imports cleanly on Linux CI.
  - Write `host/tests/test_drivers_mock.py` injecting a mock `send_input` callable to assert Win32 `INPUT` struct flags/deltas for move, click, down/up, vertical/horizontal scroll, and `release_held_keys()`.
- **Done when:** `host/.venv/Scripts/pytest host/tests/test_drivers_mock.py` and `host/.venv/Scripts/ruff check host` pass on both Windows and Linux CI without requiring real desktop input injection.

---

## [x] T1.4 — Authenticated `WS /ws/v1` Handshake & Mouse Input Routing
- **Estimate:** 60 min
- **Requirement:** [PRD.md §4.1 F2.1–F2.3](./PRD.md#f2-multi-touch-trackpad--live-keyboard-input), [§6.3](./PRD.md#63-real-time-websocket-protocol-draft-contract), [§7 Security](./PRD.md#7-non-functional-requirements--acceptance-criteria)
- **Design:** [DESIGN.md §3.2](./DESIGN.md#32-host-concurrency--threading-model), [§5.2](./DESIGN.md#5-api--protocol-specification)
- **Files (3):**
  - `host/universal_remote/server.py`
  - `host/tests/test_health_ws.py`
  - `host/tests/test_ws_protocol.py`
- **Work:**
  - Inject `input_driver` into `create_app()` (defaulting to `WindowsInputDriver` on Windows, `NoopInputDriver` otherwise).
  - Enforce `WS /ws/v1` authentication: require `{"t":"auth","token":"...","v":1}` within 3 seconds; close `4001` on timeout, non-`auth` first frame, unsupported version, or unknown token; close `4003` on revoked token.
  - On valid auth, update `last_seen_at`, send `{"t":"auth_ok","host_name":...,"os":...}`, and route `m_move`, `m_btn`, `m_scroll` directly to `InputDriver` alongside `ping` → `pong`.
  - Always invoke `input_driver.release_held_keys()` in a `finally` block on WebSocket disconnect.
  - Update `test_health_ws.py` for authenticated WS ping/pong and add `host/tests/test_ws_protocol.py` verifying `4001`/`4003` rejection, mocked `InputDriver` assertions for move/click/scroll, and disconnect cleanup.
- **Done when:** `host/.venv/Scripts/pytest host/tests` passes with all unauthenticated sockets rejected (`4001`), revoked tokens rejected (`4003`), mouse events routed to the mocked driver, and `release_held_keys()` verified on disconnect.

---

## [x] T1.5 — Client Protocol Types, Saved Host Store & Pairing API
- **Estimate:** 45 min
- **Requirement:** [PRD.md §4.1 F1.2](./PRD.md#f1-host-tray-agent-discovery--pairing), [§6.3](./PRD.md#63-real-time-websocket-protocol-draft-contract)
- **Design:** [DESIGN.md §5.1–§5.2](./DESIGN.md#5-api--protocol-specification), [§6.2](./DESIGN.md#62-client-storage-localstorage)
- **Files (4):**
  - `web/src/protocol/types.ts`
  - `web/src/services/hostStore.ts`
  - `web/src/services/pairingApi.ts`
  - `web/src/services/hostStore.test.ts`
- **Work:**
  - Mirror `PairClaimRequest`, `PairHostInfo`, `PairClaimResponse`, `AuthMsg`, `AuthOkMsg`, `MouseMoveMsg`, `MouseBtnMsg`, and `MouseScrollMsg` in `web/src/protocol/types.ts` with strict runtime guards.
  - Extend `hostStore.ts` to read/write `urc_hosts_v1` and `urc_active_host_id` (`getSavedHosts`, `getActiveHost`, `upsertHost`, `setActiveHost`, `removeHost`).
  - Implement `web/src/services/pairingApi.ts` (`claimPairing`) calling `POST /api/v1/pair/claim` and returning typed outcomes for success (`200`), invalid/expired (`401`), and rate-limited (`429` with `retryAfterSec`).
  - Extend `hostStore.test.ts` testing saved host CRUD, active host switching/removal, and mocked `claimPairing` `200`/`401`/`429` handling.
- **Done when:** `npm --prefix web run typecheck` and `npm --prefix web test` pass with full coverage of host storage and pairing API responses.

---

## [x] T1.6 — Authenticated WebSocket Client & 60Hz Pointer Coalescer
- **Estimate:** 60 min
- **Requirement:** [PRD.md §4.1 F1.4, F2.1](./PRD.md#f2-multi-touch-trackpad--live-keyboard-input), [§6.4 #3](./PRD.md#64-critical-technical-constraints--mitigations), [§7 Latency](./PRD.md#7-non-functional-requirements--acceptance-criteria)
- **Design:** [DESIGN.md §5.2](./DESIGN.md#5-api--protocol-specification), [§7.1](./DESIGN.md#71-trackpad-gesture-state-machine-trackpadfsmts--30-ms-pipeline)
- **Files (2):**
  - `web/src/services/wsClient.ts`
  - `web/src/services/wsClient.test.ts`
- **Work:**
  - Implement `WsClient` managing `WS /ws/v1` connection, sending `auth` immediately on open, transitioning to `connected` on `auth_ok`, surfacing `unauthorized` (`4001`) / `revoked` (`4003`) without blind retry, and running 5-second `ping`/`pong` telemetry with a rolling median `rttMs`.
  - Implement the 60Hz `requestAnimationFrame` pointer coalescer accumulating raw `(dx, dy)` deltas, applying configurable `sensitivity` + velocity acceleration (`clamp(1 + speed * k, 1, 2.5)` when `accelEnabled`), and preserving sub-pixel fractional remainders across frames.
  - Write `web/src/services/wsClient.test.ts` verifying frame coalescing, sub-pixel remainder preservation, velocity curve bounds, rolling median RTT math, and `auth` / `4001` / `4003` transitions.
- **Done when:** `npm --prefix web run typecheck` and `npm --prefix web test` pass, proving pointer deltas coalesce cleanly to one frame per animation tick with accurate remainder preservation and rolling median RTT.

---

## [x] T1.7 — Pure Multi-Touch Trackpad Gesture State Machine
- **Estimate:** 60 min
- **Requirement:** [PRD.md §4.1 F2.1–F2.3](./PRD.md#f2-multi-touch-trackpad--live-keyboard-input)
- **Design:** [DESIGN.md §7.1](./DESIGN.md#71-trackpad-gesture-state-machine-trackpadfsmts--30-ms-pipeline)
- **Files (2):**
  - `web/src/gestures/trackpadFsm.ts`
  - `web/src/gestures/trackpadFsm.test.ts`
- **Work:**
  - Implement pure, DOM-free `TrackpadFsm` recognizing:
    - 1-finger move → relative `(dx, dy)` move callbacks.
    - 1-finger tap (`<10 px` travel, `<220 ms` duration) → left click.
    - 2-finger tap (`<10 px` travel, `<220 ms` duration) → right click.
    - 2-finger vertical & horizontal drag → scroll deltas honoring `naturalScroll`.
    - Double-tap-and-hold (2nd touch within `250 ms` of tap) → `left down`, continuous move, `left up` on lift or touch cancel.
  - Write unit tests in `web/src/gestures/trackpadFsm.test.ts` covering all state transitions, threshold edge cases, touch cancellation cleanup, and natural vs. standard scroll direction.
- **Done when:** `npm --prefix web test` passes with deterministic unit coverage of every trackpad gesture transition in `trackpadFsm.test.ts`.

---

## [x] T1.8 — Pair Screen, Full-Bleed Trackpad Screen, Settings Sheet & iPhone QA
- **Estimate:** 60 min
- **Requirement:** [PRD.md §3](./PRD.md#3-core-problem--success-bar), [§4.1 F1.2, F2.1–F2.3](./PRD.md#f2-multi-touch-trackpad--live-keyboard-input), [§6.4 #4](./PRD.md#64-critical-technical-constraints--mitigations), [§7](./PRD.md#7-non-functional-requirements--acceptance-criteria)
- **Design:** [DESIGN.md §4](./DESIGN.md#4-screen--ux-architecture-mobile-first-ios-safari-pwa), [§7.1](./DESIGN.md#71-trackpad-gesture-state-machine-trackpadfsmts--30-ms-pipeline)
- **Files (5):**
  - `web/src/screens/PairScreen.tsx`
  - `web/src/screens/TrackpadScreen.tsx`
  - `web/src/screens/components/SettingsSheet.tsx`
  - `web/src/app.tsx`
  - `web/src/styles.css`
- **Work:**
  - Build `PairScreen.tsx`: auto-claims `?pair=<code>` from URL (removing it via `history.replaceState`), or displays manual 6-digit PIN + device name entry with live `429` lockout countdown.
  - Build `TrackpadScreen.tsx`: full-bleed touch canvas (`touch-action: none`, `overscroll-behavior: none`, `-webkit-user-select: none`, `passive: false` + `preventDefault()`) connected to `TrackpadFsm` and `WsClient`, plus a tactile bottom Left / Right click bar.
  - Build `SettingsSheet.tsx`: sensitivity slider (`0.5–3.0`), velocity acceleration toggle, natural scroll toggle (persisted to `urc_prefs_v1`), live rolling median RTT badge (`ms`), and **Unpair** button.
  - Wire `app.tsx` to route between `PairScreen` (when unpaired or `4001`/`4003`) and `TrackpadScreen` with a compact top header (host name, live status pill, Settings button).
- **Done when:** `host/.venv/Scripts/pytest`, `host/.venv/Scripts/ruff check host`, `npm --prefix web run typecheck`, `npm --prefix web test`, and `npm --prefix web run build` all pass, and on physical iPhone Safari over LAN you can pair via PIN/`?pair=`, move the Windows cursor smoothly, 1-finger left-click, 2-finger right-click, drag a window, 2-finger scroll with zero page bounce, and see `<30 ms` median RTT in Settings.


---

# Tasks — M2: Live Keyboard, Media Playback & Bidirectional Windows Audio

- **Milestone:** [PLAN.md — M2](./PLAN.md#m2--live-keyboard-media-playback--bidirectional-windows-audio-f24f25-f31f33)
- **Reference Docs:** [PRD.md](./PRD.md) | [DESIGN.md](./DESIGN.md)
- **Scope:** Win32 Unicode keyboard & media key injection, COM-safe Windows `pycaw` audio worker with 500ms external change polling, `WS /ws/v1` M2 commands & multi-client `state` broadcasts, bottom tab shell, iOS soft keyboard overlay with sticky modifiers, and Media screen with drag-safe bidirectional volume sync.

---

## [x] T2.1 — Extend `InputDriver` & Windows Win32 `SendInput` Keyboard and Media Keys
- **Estimate:** 60 min
- **Requirement:** [PRD.md §4.1 F2.4–F2.5, F3.1](./PRD.md#f2-multi-touch-trackpad--live-keyboard-input), [§7 Portability](./PRD.md#7-non-functional-requirements--acceptance-criteria)
- **Design:** [DESIGN.md §7.2](./DESIGN.md#72-os-abstracted-drivers-hostuniversal_remotedrivers)
- **Files (3):**
  - `host/universal_remote/drivers/base.py`
  - `host/universal_remote/drivers/windows.py`
  - `host/tests/test_drivers_mock.py`
- **Work:**
  - Extend `InputDriver` ABC and `NoopInputDriver` in `drivers/base.py` with `type_text(text: str)`, `press_key(key: str, mods: list[str])`, and `media_key(cmd: str)`.
  - Implement Win32 `INPUT_KEYBOARD` injection in `WindowsInputDriver`:
    - `type_text`: UTF-16 `KEYEVENTF_UNICODE` key-down/key-up pairs per code unit (handling newline/tab cleanly with zero artificial sleep).
    - `press_key`: allowlisted virtual-key map (`enter`, `backspace`, `tab`, `escape`, `space`, arrows, `delete`, `home`, `end`, `page_up`, `page_down`, `f1`–`f12`, `a`–`z`, `0`–`9`) + allowlisted modifier chords (`ctrl`, `alt`, `win`, `shift`) pressed in order and released in reverse order, tracking held modifiers so `release_held_keys()` always releases stuck modifiers.
    - `media_key`: `play_pause` (`VK_MEDIA_PLAY_PAUSE`), `next` (`VK_MEDIA_NEXT_TRACK`), `prev` (`VK_MEDIA_PREV_TRACK`), and `seek_fwd`/`seek_back` (configurable arrow keys vs. `L`/`J` shortcuts).
  - Extend `host/tests/test_drivers_mock.py` with mock `send_input` assertions for Unicode text, modifier chords, media keys, invalid key/command rejection, and `release_held_keys()` modifier cleanup.
- **Done when:** `host/.venv/Scripts/pytest host/tests/test_drivers_mock.py` and `host/.venv/Scripts/ruff check host` pass on both Windows and Linux CI without requiring real desktop input injection.

---

## [x] T2.2 — `AudioDriver` Abstraction & COM-Safe Windows `pycaw` Worker Thread
- **Estimate:** 60 min
- **Requirement:** [PRD.md §4.1 F3.2–F3.3](./PRD.md#f3-media--audio-controls), [§6.2](./PRD.md#62-recommended-tech-stack), [§7 Portability](./PRD.md#7-non-functional-requirements--acceptance-criteria)
- **Design:** [DESIGN.md §3.2](./DESIGN.md#32-host-concurrency--threading-model), [§7.2](./DESIGN.md#72-os-abstracted-drivers-hostuniversal_remotedrivers)
- **Files (5):**
  - `host/pyproject.toml`
  - `host/universal_remote/drivers/base.py`
  - `host/universal_remote/drivers/__init__.py`
  - `host/universal_remote/drivers/windows_audio.py`
  - `host/tests/test_audio_driver.py`
- **Work:**
  - Add Windows-only runtime dependencies (`pycaw`, `comtypes` gated by `sys_platform == "win32"`) to `host/pyproject.toml` (confirming with user before installing).
  - Define `AudioDriver` ABC (`get_state() -> tuple[int, bool]`, `set_volume(level: int)`, `set_mute(mute: bool)`, `close()`) and `NoopAudioDriver` in `drivers/base.py`, and expose `create_audio_driver()` in `drivers/__init__.py`.
  - Implement `WindowsAudioDriver` in `drivers/windows_audio.py` running all Core Audio operations on a dedicated single-threaded COM worker (`comtypes.CoInitialize()` on worker start, `CoUninitialize()` on `close()`), clamping volume to `0..100`, and degrading gracefully if no active audio device is present.
  - Write `host/tests/test_audio_driver.py` using an injected mock COM endpoint factory to verify worker-thread COM init/uninit, volume clamping/scalar conversion, mute toggles, and clean shutdown.
- **Done when:** `host/.venv/Scripts/pytest host/tests/test_audio_driver.py` and `host/.venv/Scripts/ruff check host` pass cleanly with mocked COM endpoints, and `AudioDriver` imports cleanly on non-Windows environments.

---

## [x] T2.3 — M2 Host Protocol, `ConnectionManager`, Audio Poller & WS Command Routing
- **Estimate:** 60 min
- **Requirement:** [PRD.md §4.1 F2.4–F2.5, F3.1–F3.3](./PRD.md#f3-media--audio-controls), [§6.3](./PRD.md#63-real-time-websocket-protocol-draft-contract)
- **Design:** [DESIGN.md §2 (F2.4–F3.3)](./DESIGN.md#2-requirement-to-screen-api--data-traceability-matrix), [§3.2](./DESIGN.md#32-host-concurrency--threading-model), [§5.2](./DESIGN.md#5-api--protocol-specification)
- **Files (5):**
  - `host/universal_remote/config.py`
  - `host/universal_remote/protocol.py`
  - `host/universal_remote/connection_manager.py`
  - `host/universal_remote/server.py`
  - `host/tests/test_ws_protocol.py`
- **Work:**
  - Add optional `media_seek_mode` (`"arrows" | "jl"`, default `"arrows"`) to `HostConfig` in `config.py`.
  - Add M2 Pydantic models in `protocol.py`: `KeyTextMsg` (`k_text`), `KeyPressMsg` (`k_key`), `MediaMsg` (`media`), `VolumeSetMsg` (`vol_set`, requiring at least one of `level` or `mute`), and `StateMsg` (`state`: `host`, `vol`, `mute`).
  - Add `ConnectionManager` in `connection_manager.py` tracking authenticated sockets by `device_id` with resilient `broadcast_json()` delivery.
  - Update `server.py`: inject `audio_driver` into `create_app()`, push initial `state` immediately after `auth_ok`, route `k_text`/`k_key`/`media`/`vol_set` (broadcasting updated `state` after `vol_set`), update `last_seen_at` on `ping` heartbeats, and run a 500ms background audio poller task in `lifespan` broadcasting `state` whenever external PC volume or mute changes.
  - Extend `host/tests/test_ws_protocol.py` verifying `k_text`, `k_key` with modifiers, `media`, `vol_set`, initial `state` push, multi-client broadcast on simulated external audio change, and `last_seen_at` heartbeat update.
- **Done when:** `host/.venv/Scripts/pytest host/tests` and `host/.venv/Scripts/ruff check host` pass with full M2 protocol routing and live audio broadcast coverage.

---

## [x] T2.4 — Client M2 Protocol Types, Persisted Tab Prefs & `WsClient` Commands/State
- **Estimate:** 45 min
- **Requirement:** [PRD.md §4.1 F2.4–F2.5, F3.1–F3.3](./PRD.md#f3-media--audio-controls), [§6.3](./PRD.md#63-real-time-websocket-protocol-draft-contract)
- **Design:** [DESIGN.md §5.2](./DESIGN.md#5-api--protocol-specification), [§6.2](./DESIGN.md#62-client-storage-localstorage)
- **Files (5):**
  - `web/src/protocol/types.ts`
  - `web/src/services/hostStore.ts`
  - `web/src/services/wsClient.ts`
  - `web/src/services/hostStore.test.ts`
  - `web/src/services/wsClient.test.ts`
- **Work:**
  - Mirror `KeyName`, `ModKey`, `MediaCmd`, `KeyTextMsg`, `KeyPressMsg`, `MediaMsg`, `VolumeSetMsg`, and `StateMsg` in `web/src/protocol/types.ts` and extend `parseHostMsg()`.
  - Extend `UserPrefs` (`urc_prefs_v1`) in `hostStore.ts` with `activeTab: "trackpad" | "media" | "nav"` (default `"trackpad"`), preserving backward compatibility with existing stored prefs.
  - Extend `WsClient` in `wsClient.ts` to store `audio: { vol: number; mute: boolean } | null` in `WsClientSnapshot` upon receiving `state`, and expose `sendText`, `sendKey`, `sendMedia`, and `sendVolume`.
  - Extend `hostStore.test.ts` and `wsClient.test.ts` covering `activeTab` persistence, `state` parsing/snapshot updates, and M2 outbound message serialization.
- **Done when:** `npm --prefix web run typecheck` and `npm --prefix web test` pass with complete unit coverage of M2 client protocol and storage changes.

---

## [x] T2.5 — Sticky-Modifier Keyboard Controller, iOS Keyboard Overlay & Trackpad Trigger
- **Estimate:** 60 min
- **Requirement:** [PRD.md §4.1 F2.4–F2.5](./PRD.md#f2-multi-touch-trackpad--live-keyboard-input)
- **Design:** [DESIGN.md §2 (F2.4, F2.5)](./DESIGN.md#2-requirement-to-screen-api--data-traceability-matrix), [§4](./DESIGN.md#4-screen--ux-architecture-mobile-first-ios-safari-pwa)
- **Files (4):**
  - `web/src/services/keyboardController.ts`
  - `web/src/services/keyboardController.test.ts`
  - `web/src/screens/components/KeyboardOverlay.tsx`
  - `web/src/screens/TrackpadScreen.tsx`
- **Work:**
  - Implement pure `KeyboardController` in `keyboardController.ts` managing sticky modifiers (`Ctrl`, `Alt`, `Win`, `Shift` — toggle on/off, auto-clear after emitting a chorded key or single character), one-tap shortcuts (`Copy`, `Paste`, `Close Tab`), and reliable iOS soft-keyboard input diffing (sentinel-buffer technique so Backspace works even when the input looks empty).
  - Build `KeyboardOverlay.tsx` with a focused `<input>` summoning the iOS keyboard, live typed preview strip, and pinned accessory toolbar (`Esc`, `Tab`, `Ctrl`, `Alt`, `Win`, `Shift`, `Copy`, `Paste`, `Close Tab`).
  - Add a floating Keyboard toggle button on `TrackpadScreen.tsx` opening/closing the overlay without interfering with touch trackpad events.
  - Write unit tests in `keyboardController.test.ts` verifying sticky modifier chords, auto-clear, quick combos, and Backspace/Enter/Unicode input handling.
- **Done when:** `npm --prefix web run typecheck` and `npm --prefix web test` pass with deterministic unit tests for sticky modifiers and iOS keyboard input diffing.

---

## [x] T2.6 — Media & Audio Screen with Drag-Safe Bidirectional Volume Sync
- **Estimate:** 60 min
- **Requirement:** [PRD.md §4.1 F3.1–F3.3](./PRD.md#f3-media--audio-controls), [§7 Usability](./PRD.md#7-non-functional-requirements--acceptance-criteria)
- **Design:** [DESIGN.md §2 (F3.1–F3.3)](./DESIGN.md#2-requirement-to-screen-api--data-traceability-matrix), [§4](./DESIGN.md#4-screen--ux-architecture-mobile-first-ios-safari-pwa)
- **Files (2):**
  - `web/src/screens/MediaScreen.tsx`
  - `web/src/screens/MediaScreen.test.tsx`
- **Work:**
  - Build one-handed `MediaScreen.tsx` with large centered **Play/Pause**, **Previous**, **Next**, **Seek -10s**, **Seek +10s**, dedicated **Mute** toggle, and wide thumb **Volume Slider (`0–100%`)** with live `%` readout.
  - Implement drag-vs-remote-sync conflict suppression: suppress inbound host `state` volume overwrites while the user's thumb is dragging (plus a short ~300ms post-release settle window), throttle outbound `vol_set` frames during continuous drag (~50ms), and always flush the final volume value on pointer/touch release.
  - Write `web/src/screens/MediaScreen.test.tsx` verifying media transport commands, mute toggle, live remote volume updates while idle, throttling during drag, and suppression of stale remote `state` updates mid-drag.
- **Done when:** `npm --prefix web run typecheck` and `npm --prefix web test` pass, proving remote audio sync updates cleanly when idle without fighting active slider drags.

---

## [x] T2.7 — Bottom Tab Bar Shell (`Trackpad` | `Media` | `Nav & Power` Stub) & M2 QA
- **Estimate:** 45 min
- **Requirement:** [PRD.md §4.1 F2.4–F2.5, F3.1–F3.3](./PRD.md#f3-media--audio-controls), [§7 Usability](./PRD.md#7-non-functional-requirements--acceptance-criteria)
- **Design:** [DESIGN.md §4](./DESIGN.md#4-screen--ux-architecture-mobile-first-ios-safari-pwa), [PLAN.md M2](./PLAN.md#m2--live-keyboard-media-playback--bidirectional-windows-audio-f24f25-f31f33)
- **Files (3):**
  - `web/src/app.tsx`
  - `web/src/styles.css`
  - `web/src/screens/screens.test.tsx`
- **Work:**
  - Add the mobile-first Bottom Tab Bar (`56px + safe-area-inset-bottom`) switching between **Trackpad**, **Media**, and a clean **Nav & Power** placeholder stub (implemented in M3), persisting the active tab in `urc_prefs_v1`.
  - Wire `KeyboardOverlay` (on `TrackpadScreen`) and `MediaScreen` to `WsClient` callbacks and live `wsSnapshot.audio` state, closing the keyboard overlay automatically when switching tabs.
  - Add responsive styling in `styles.css` for the bottom tab bar, keyboard overlay + sticky modifier toolbar, and one-handed media/volume layout within the locked `100dvh` viewport.
  - Extend `web/src/screens/screens.test.tsx` verifying tab navigation, active tab persistence across reloads, keyboard overlay toggle, and Media tab volume synchronization.
- **Done when:** `host/.venv/Scripts/pytest`, `host/.venv/Scripts/ruff check host`, `npm --prefix web run typecheck`, `npm --prefix web test`, and `npm --prefix web run build` all pass, and on physical iPhone Safari + Windows you can type into a PC search box via the iOS keyboard, trigger sticky modifier shortcuts, pause/skip/seek media, adjust PC volume from the phone slider, and watch external PC volume key presses move the iPhone slider in real time.


---

# Tasks — M3: System Tray, QR Pairing, Device Revocation, Zeroconf & Couch Power/Nav

- **Milestone:** [PLAN.md — M3](./PLAN.md#m3--system-tray-qr-pairing-device-revocation-zeroconf--couch-powernav-f11f13-f15-f41f43)
- **Reference Docs:** [PRD.md](./PRD.md) | [DESIGN.md](./DESIGN.md)
- **Scope:** OS-abstracted `PowerDriver` and `window_action` (`Alt+Tab` safety cleanup), M3 host WebSocket routing (`window`, `power` → `power_ack`), live `4003` device revocation, Zeroconf `.local` mDNS advertisement, `pystray` system tray + `tkinter` QR/PIN & paired devices UI on the main desktop thread, and the mobile `PowerNavScreen` with Couch D-Pad press-and-hold repeat, window shortcuts, and mandatory `ConfirmModal` guardrails.

---

## [x] T3.1 — `PowerDriver` Abstraction, Windows Power Driver & Window-Action `InputDriver`
- **Estimate:** 60 min
- **Requirement:** [PRD.md §4.1 F4.1–F4.2](./PRD.md#f4-power--window-navigation-shortcuts), [§7 Portability](./PRD.md#7-non-functional-requirements--acceptance-criteria)
- **Design:** [DESIGN.md §3.2](./DESIGN.md#32-host-concurrency--threading-model), [§7.2](./DESIGN.md#72-os-abstracted-drivers-hostuniversal_remotedrivers)
- **Files (5):**
  - `host/universal_remote/drivers/base.py`
  - `host/universal_remote/drivers/__init__.py`
  - `host/universal_remote/drivers/windows.py`
  - `host/universal_remote/drivers/windows_power.py`
  - `host/tests/test_drivers_mock.py`
- **Work:**
  - Define `PowerDriver` ABC (`lock()`, `sleep()`, `shutdown()`) and `NoopPowerDriver` in `drivers/base.py`, extend `InputDriver` / `NoopInputDriver` with `window_action(cmd: str)`, and expose `create_power_driver()` in `drivers/__init__.py`.
  - Implement `WindowsPowerDriver` in `drivers/windows_power.py` using injectable callables for Win32 `user32.LockWorkStation()`, `powrprof.SetSuspendState(0, 1, 0)`, and `subprocess.run(["shutdown", "/s", "/t", "0"], check=True)` (guarding `ctypes.windll` lazily so the module imports cleanly on Linux CI; never executing arbitrary shell strings).
  - Implement `window_action(cmd)` in `WindowsInputDriver`:
    - `alt_tab_start` (hold `Alt` + tap `Tab`), `alt_tab_next` (ensure `Alt` held + tap `Tab`), `alt_tab_commit` (release held `Alt`), `show_desktop` (`Win+D`), `close_window` (`Alt+F4`), and `fullscreen` (`F11`).
    - Track held `Alt` inside the existing held-modifier set so `release_held_keys()` reliably releases `Alt` on disconnect or timeout.
  - Extend `host/tests/test_drivers_mock.py` with mock assertions for `WindowsPowerDriver` (`lock`/`sleep`/`shutdown`) and `window_action` (`alt_tab_*`, `show_desktop`, `close_window`, `fullscreen`, invalid command rejection, and `release_held_keys()` releasing stuck `Alt`).
- **Done when:** `host/.venv/Scripts/pytest host/tests/test_drivers_mock.py` and `host/.venv/Scripts/ruff check host` pass on both Windows and Linux CI without triggering real OS power actions or input injection.

---

## [x] T3.2 — M3 Host Protocol, Live `4003` Device Revocation, `Alt+Tab` Safety Timer & WS Routing
- **Estimate:** 60 min
- **Requirement:** [PRD.md §4.1 F1.5](./PRD.md#f1-host-tray-agent-discovery--pairing), [F4.1–F4.2](./PRD.md#f4-power--window-navigation-shortcuts), [§6.3](./PRD.md#63-real-time-websocket-protocol-draft-contract), [§7 Security](./PRD.md#7-non-functional-requirements--acceptance-criteria)
- **Design:** [DESIGN.md §2 (F1.5, F4.1, F4.2)](./DESIGN.md#2-requirement-to-screen-api--data-traceability-matrix), [§3.2](./DESIGN.md#32-host-concurrency--threading-model), [§5](./DESIGN.md#5-api--protocol-specification)
- **Files (5):**
  - `host/universal_remote/storage.py`
  - `host/universal_remote/connection_manager.py`
  - `host/universal_remote/protocol.py`
  - `host/universal_remote/server.py`
  - `host/tests/test_ws_protocol.py`
- **Work:**
  - Extend `DeviceStore` in `storage.py` with `list_active_devices()` returning non-revoked paired devices ordered by most recently seen/created.
  - Extend `ConnectionManager` in `connection_manager.py` with `close_device(device_id, code=4003, reason="revoked")` and optional connection-count observer callbacks so the tray UI updates live as devices connect/disconnect.
  - Add M3 Pydantic schemas in `protocol.py`: `WindowMsg` (`window`: `alt_tab_start`, `alt_tab_next`, `alt_tab_commit`, `show_desktop`, `close_window`, `fullscreen`), `PowerMsg` (`power`: `lock`, `sleep`, `shutdown`), and `PowerAckMsg` (`power_ack`).
  - Update `server.py`:
    - Inject `power_driver` into `create_app()` (defaulting via `create_power_driver()`).
    - Route `window` commands to `input_driver.window_action()` with an `Alt+Tab` auto-release safety timeout (e.g., 10s inactivity auto-calling `release_held_keys()`, cancelled on `alt_tab_commit` or WS disconnect).
    - Route allowlisted `power` commands by sending `{"t": "power_ack", "cmd": ...}` before invoking `power_driver`.
    - Expose an async/thread-safe `revoke_device_live(device_id)` helper that marks `revoked_at` in SQLite and immediately terminates any active sockets for that `device_id` with close code `4003`.
  - Extend `host/tests/test_ws_protocol.py` verifying `window` and `power` → `power_ack` routing, `Alt+Tab` auto-release timeout + disconnect cleanup, `list_active_devices()`, and live `4003` socket termination upon revocation.
- **Done when:** `host/.venv/Scripts/pytest host/tests` and `host/.venv/Scripts/ruff check host` pass, proving revoked devices disconnect immediately with `4003` and `Alt+Tab` never leaves `Alt` stuck.

---

## [x] T3.3 — Zeroconf (`.local`) mDNS Discovery Service & Editable Host Config
- **Estimate:** 45 min
- **Requirement:** [PRD.md §4.1 F1.3](./PRD.md#f1-host-tray-agent-discovery--pairing), [§6.2](./PRD.md#62-recommended-tech-stack)
- **Design:** [DESIGN.md §2 (F1.3)](./DESIGN.md#2-requirement-to-screen-api--data-traceability-matrix), [§6.1](./DESIGN.md#61-host-storage-appdatauniversalremote-on-windows-configuniversal-remote-on-macoslinux)
- **Files (5):**
  - `host/pyproject.toml`
  - `host/universal_remote/config.py`
  - `host/universal_remote/discovery.py`
  - `host/universal_remote/server.py`
  - `host/tests/test_discovery.py`
- **Work:**
  - Add `zeroconf` runtime dependency to `host/pyproject.toml` (confirming with user before installing).
  - Add `save_config(config, data_dir)` in `config.py` with validation for editable `host_name` and `port` (`1..65535`).
  - Implement `MdnsAdvertiser` in `discovery.py` registering `_http._tcp.local.` with `<mdns_slug>.local`, LAN IPv4 address, port, and TXT metadata (`host_id`, `version`), unregistering cleanly on stop, and degrading gracefully if Zeroconf registration fails on restricted networks.
  - Wire an injectable `mdns_advertiser` into `server.py` `lifespan` so startup registers and shutdown unregisters automatically (with unit tests injecting a mock/disabled advertiser to avoid real multicast I/O).
  - Write `host/tests/test_discovery.py` verifying service info construction, start/stop idempotency, graceful error handling, and `save_config()` round-trip persistence.
- **Done when:** `host/.venv/Scripts/pytest host/tests` and `host/.venv/Scripts/ruff check host` pass cleanly without real network multicast side effects.

---

## [x] T3.4 — System Tray Agent (`pystray`), `tkinter` QR/PIN Popup & Paired Devices Manager
- **Estimate:** 60 min
- **Requirement:** [PRD.md §4.1 F1.1, F1.2, F1.5](./PRD.md#f1-host-tray-agent-discovery--pairing), [§5.1](./PRD.md#51-first-time-pairing-flow)
- **Design:** [DESIGN.md §2 (F1.1, F1.2, F1.5)](./DESIGN.md#2-requirement-to-screen-api--data-traceability-matrix), [§3.2](./DESIGN.md#32-host-concurrency--threading-model)
- **Files (5):**
  - `host/pyproject.toml`
  - `host/universal_remote/tray.py`
  - `host/universal_remote/main.py`
  - `host/tests/test_tray.py`
  - `scripts/run-lan.ps1`
- **Work:**
  - Add `pystray`, `Pillow`, and `qrcode` runtime dependencies to `host/pyproject.toml` (confirming with user before installing).
  - Implement `host/universal_remote/tray.py` separating testable view-model/controller logic (`TrayController`, QR image generation, tooltip/menu formatting, pairing countdown calculation) from GUI widgets:
    - `pystray` icon running on the main desktop UI thread with live tooltip/menu status (server running state, LAN IP & `.local` URL, connected device count), **Pair New Device**, **Paired Devices**, and **Quit**.
    - `tkinter` **Pair New Device** window rendering a scannable QR code (`http://<host>:<port>/?pair=<code>`), 6-digit PIN, live 120s countdown, **Regenerate** button, and LAN/mDNS URL (auto-opening on first launch when 0 active paired devices exist).
    - `tkinter` **Paired Devices** window listing active devices (name, last seen, online indicator) with one-click **Revoke** wired to `revoke_device_live(device_id)` on the server's asyncio loop.
  - Refactor `host/universal_remote/main.py` to run `uvicorn.Server` in a dedicated daemon thread while the main thread owns `pystray`/`tkinter` (retaining a `--headless` CLI flag for terminal/dev runs), ensuring **Quit** shuts down `uvicorn`, Zeroconf, `AudioDriver`, and active sockets cleanly.
  - Write `host/tests/test_tray.py` testing `TrayController` state formatting, QR PNG/image generation, revocation bridge invocation, and graceful shutdown coordination without spawning a real GUI window.
- **Done when:** `host/.venv/Scripts/pytest host/tests` and `host/.venv/Scripts/ruff check host` pass, and launching `host/.venv/Scripts/python -m universal_remote.main` on Windows shows the tray icon, opens the QR/PIN window, and exits cleanly on **Quit**.

---

## [x] T3.5 — Client M3 Protocol Types & `WsClient` Window / Power Support
- **Estimate:** 45 min
- **Requirement:** [PRD.md §4.1 F1.5](./PRD.md#f1-host-tray-agent-discovery--pairing), [F4.1–F4.3](./PRD.md#f4-power--window-navigation-shortcuts), [§6.3](./PRD.md#63-real-time-websocket-protocol-draft-contract)
- **Design:** [DESIGN.md §5](./DESIGN.md#5-api--protocol-specification)
- **Files (4):**
  - `web/src/protocol/types.ts`
  - `web/src/services/wsClient.ts`
  - `web/src/services/wsClient.test.ts`
  - `web/src/services/hostStore.test.ts`
- **Work:**
  - Mirror `WindowCmd`, `PowerCmd`, `WindowMsg`, `PowerMsg`, and `PowerAckMsg` in `web/src/protocol/types.ts`, extend `ClientMsg` / `HostMsg`, and parse `power_ack` in `parseHostMsg()`.
  - Extend `WsClient` in `wsClient.ts` with `sendWindow(cmd: WindowCmd)`, `sendPower(cmd: PowerCmd)`, and `lastPowerAck: { cmd: PowerCmd; ts: number } | null` in `WsClientSnapshot`.
  - Extend `web/src/services/wsClient.test.ts` covering `window` and `power` frame serialization, `power_ack` snapshot updates, and verifying `4003` revoked close halts all auto-reconnect timers cleanly.
- **Done when:** `npm --prefix web run typecheck` and `npm --prefix web test` pass with complete coverage of M3 client WebSocket types and `4003` reconnect-halt behavior.

---

## [x] T3.6 — `ConfirmModal` & `PowerNavScreen` (Couch D-Pad, Window Shortcuts & Guarded Power)
- **Estimate:** 60 min
- **Requirement:** [PRD.md §4.1 F4.1–F4.3](./PRD.md#f4-power--window-navigation-shortcuts), [§5.4](./PRD.md#54-destructive-power-action), [§7 Usability](./PRD.md#7-non-functional-requirements--acceptance-criteria)
- **Design:** [DESIGN.md §2 (F4.1–F4.3)](./DESIGN.md#2-requirement-to-screen-api--data-traceability-matrix), [§4](./DESIGN.md#4-screen--ux-architecture-mobile-first-ios-safari-pwa)
- **Files (3):**
  - `web/src/screens/components/ConfirmModal.tsx`
  - `web/src/screens/PowerNavScreen.tsx`
  - `web/src/screens/PowerNavScreen.test.tsx`
- **Work:**
  - Build `ConfirmModal.tsx` (`role="dialog"`, `aria-modal="true"`) displaying the destructive action prompt (e.g., *"Shut down Living Room PC?"*) with **Cancel** focused by default and an explicit **Confirm** button.
  - Build one-handed `PowerNavScreen.tsx`:
    - Lower-half **Couch D-Pad** (`Up`, `Down`, `Left`, `Right`, centered `OK` → `enter`, and `Back` → `escape`) with press-and-hold key repeat on directional arrows (initial ~350ms delay, ~100ms repeat interval; cancelling cleanly on release, cancel, disconnect, or unmount).
    - **Window Shortcuts** section: `Alt+Tab` switcher controls (`Alt+Tab` start → `Next` / `Done` commit bar while active), `Show Desktop`, `Fullscreen`, and `Close Window`.
    - **Power Actions** section: `Lock` (sends immediately), `Sleep` and `Shutdown` (open `ConfirmModal`, never emitting `power` until explicitly confirmed, and displaying brief confirmation status on `power_ack`).
  - Write `web/src/screens/PowerNavScreen.test.tsx` verifying D-Pad single taps + press-and-hold repeat & release cleanup, `Alt+Tab` switcher lifecycle, window shortcuts, immediate `Lock`, and `ConfirmModal` blocking `Sleep`/`Shutdown` until confirmed.
- **Done when:** `npm --prefix web run typecheck` and `npm --prefix web test` pass, proving destructive power actions cannot fire unconfirmed and D-Pad hold-repeat stops cleanly on release/disconnect.

---

## [x] T3.7 — Wire `PowerNavScreen` into `App`, Responsive Styling & M3 End-to-End QA
- **Estimate:** 45 min
- **Requirement:** [PRD.md §4.1 F1.1–F1.3, F1.5, F4.1–F4.3](./PRD.md#f4-power--window-navigation-shortcuts), [§7](./PRD.md#7-non-functional-requirements--acceptance-criteria)
- **Design:** [DESIGN.md §4](./DESIGN.md#4-screen--ux-architecture-mobile-first-ios-safari-pwa), [PLAN.md M3](./PLAN.md#m3--system-tray-qr-pairing-device-revocation-zeroconf--couch-powernav-f11f13-f15-f41f43)
- **Files (3):**
  - `web/src/app.tsx`
  - `web/src/styles.css`
  - `web/src/screens/screens.test.tsx`
- **Work:**
  - Replace the M2 **Nav & Power** placeholder stub in `app.tsx` with `PowerNavScreen` wired to `WsClient` (`sendKey`, `sendWindow`, `sendPower`, `hostDisplayName`, `wsSnapshot.lastPowerAck`).
  - Add responsive dark-theme mobile styling in `styles.css` for the Couch D-Pad cross layout, Window Shortcuts + `Alt+Tab` bar, Power actions, and `ConfirmModal` fitting comfortably inside the locked `100dvh` viewport.
  - Extend `web/src/screens/screens.test.tsx` verifying the **Nav & Power** tab routes D-Pad keys, `Alt+Tab` window commands, and confirmed `Sleep`/`Shutdown` power frames over `FakeSocket`, plus `4003` revoked device cleanup.
- **Done when:** `host/.venv/Scripts/pytest host/tests`, `host/.venv/Scripts/ruff check host`, `npm --prefix web run typecheck`, `npm --prefix web test`, and `npm --prefix web run build` all pass, and on physical Windows + iPhone Safari you can launch the tray app, scan the QR code via `http://<pc>.local:8765`, navigate with the Couch D-Pad and `Alt+Tab` switcher, click **Revoke** in the tray to drop the iPhone instantly (`4003`), then re-pair and test **Lock** + the **Shutdown** confirmation modal.


---

# Tasks — M4: Multi-PC Switching, Installable Offline PWA & Cross-Platform Driver Abstraction

- **Milestone:** [PLAN.md — M4](./PLAN.md#m4--multi-pc-switching-installable-offline-pwa--cross-platform-driver-abstraction-f14-f51f53)
- **Reference Docs:** [PRD.md](./PRD.md) | [DESIGN.md](./DESIGN.md)
- **Scope:** Authenticated `GET /api/v1/info` + cross-origin LAN CORS hardening, experimental macOS/Linux drivers behind `drivers/factory.py`, client `.local` → `lastIp` fallback + fast wake reconnect, `TopBar` + `HostSwitcherSheet` with live online/offline health dots, installable PWA manifest + offline app-shell Service Worker, and final v1 Multi-PC QA.

---

## [x] T4.1 — Host `GET /api/v1/info` (Bearer Auth) & Cross-Origin LAN CORS Hardening
- **Estimate:** 45 min
- **Requirement:** [PRD.md §4.1 F1.3, F5.1](./PRD.md#f5-multi-pc-support), [§6.4 #1](./PRD.md#64-critical-technical-constraints--mitigations)
- **Design:** [DESIGN.md §5.1](./DESIGN.md#51-rest-endpoints-host)
- **Files (4):**
  - `host/universal_remote/protocol.py`
  - `host/universal_remote/server.py`
  - `host/tests/test_health_ws.py`
  - `host/tests/test_pairing.py`
- **Work:**
  - Add `HostInfoResponse` (`host_id`, `host_name`, `os`, `mdns`, `port`, `capabilities`) to `protocol.py`.
  - Implement `GET /api/v1/info` in `server.py` authenticating `Authorization: Bearer <device_token>` against `DeviceStore` (`401` on missing/unknown token, `403` on revoked token, `200` with live host metadata and capabilities).
  - Verify explicit CORS headers and `OPTIONS` preflight handling on `/api/v1/health`, `/api/v1/info`, and `/api/v1/pair/claim` so a PWA installed from PC #1 can probe, pair, and connect to PC #2 over LAN.
  - Extend `host/tests/test_health_ws.py` and `host/tests/test_pairing.py` verifying `GET /api/v1/info` (`200`, `401`, `403` revoked) and cross-origin `Origin` CORS headers.
- **Done when:** `host/.venv/Scripts/pytest host/tests` and `host/.venv/Scripts/ruff check host` pass, proving `/api/v1/info` enforces Bearer token auth and cross-origin LAN requests succeed with CORS headers.

---

## [x] T4.2 — Experimental macOS & Linux Drivers and `drivers/factory.py` OS Selector
- **Estimate:** 60 min
- **Requirement:** [PRD.md §6.2](./PRD.md#62-recommended-tech-stack), [§7 Portability](./PRD.md#7-non-functional-requirements--acceptance-criteria)
- **Design:** [DESIGN.md §3.1](./DESIGN.md#31-repository-layout), [§7.2](./DESIGN.md#72-os-abstracted-drivers-hostuniversal_remotedrivers)
- **Files (5):**
  - `host/universal_remote/drivers/macos.py`
  - `host/universal_remote/drivers/linux.py`
  - `host/universal_remote/drivers/factory.py`
  - `host/universal_remote/drivers/__init__.py`
  - `host/tests/test_drivers_mock.py`
- **Work:**
  - Implement experimental macOS driver classes (`MacOSInputDriver`, `MacOSAudioDriver`, `MacOSPowerDriver`) in `drivers/macos.py` using lazy `pynput` imports and injectable `osascript`/`pmset` CLI runners with clear error messages when optional tooling or Accessibility permissions are unavailable.
  - Implement experimental Linux driver classes (`LinuxInputDriver`, `LinuxAudioDriver`, `LinuxPowerDriver`) in `drivers/linux.py` using lazy `pynput` imports and injectable `pactl`/`amixer`/`systemctl` CLI runners with documented Wayland caveats.
  - Extract platform detection and driver construction into `drivers/factory.py` (`create_input_driver`, `create_audio_driver`, `create_power_driver` accepting an optional `platform` override for tests) and re-export from `drivers/__init__.py`.
  - Extend `host/tests/test_drivers_mock.py` verifying factory selection for mocked `"win32"`, `"darwin"`, `"linux"`, and unknown platforms, plus mocked macOS/Linux driver behavior without executing real OS binaries.
- **Done when:** `host/.venv/Scripts/pytest host/tests/test_drivers_mock.py` and `host/.venv/Scripts/ruff check host` pass cleanly on Windows and Linux CI with zero Windows-only top-level imports.

---

## [x] T4.3 — Client Multi-PC API (`fetchHostHealth`, `fetchHostInfo`) & `.local` → `lastIp` Fallback
- **Estimate:** 60 min
- **Requirement:** [PRD.md §4.1 F1.3–F1.4, F5.1–F5.3](./PRD.md#f5-multi-pc-support), [§7 Reliability](./PRD.md#7-non-functional-requirements--acceptance-criteria)
- **Design:** [DESIGN.md §5.1–§5.2](./DESIGN.md#5-api--protocol-specification), [§6.2](./DESIGN.md#62-client-storage-localstorage)
- **Files (5):**
  - `web/src/protocol/types.ts`
  - `web/src/services/pairingApi.ts`
  - `web/src/services/wsClient.ts`
  - `web/src/services/hostStore.test.ts`
  - `web/src/services/wsClient.test.ts`
- **Work:**
  - Add `HostInfoResponse` and `isHostInfoResponse()` in `web/src/protocol/types.ts`.
  - Extend `pairingApi.ts` with `buildHostBaseUrl(host, port)`, `normalizeHostAddress(input)`, `fetchHostHealth(host, timeoutMs = 1500)` (probing `mdnsHost` and `lastIp` with AbortController timeout), `fetchHostInfo(baseUrl, token)`, and `claimPairing(..., { baseUrl })` for pairing against any LAN host address.
  - Extend `WsClient` in `wsClient.ts` with `connectCandidates(urls, token)` (trying `mdnsHost` first, falling back to `lastIp` after 1.5s connect timeout or socket error), `"reconnecting"` status visibility during backoff, and `reconnectNow()` to recover immediately (`<3s`) on screen wake.
  - Extend `hostStore.test.ts` and `wsClient.test.ts` covering `/health` timeout/fallback, `/info` Bearer auth, `.local` → `lastIp` WS fallback, and instant `reconnectNow()` backoff reset.
- **Done when:** `npm --prefix web run typecheck` and `npm --prefix web test` pass with complete unit coverage of Multi-PC API probes and `.local` → `lastIp` fallback reconnection.

---

## [x] T4.4 — `TopBar`, `HostSwitcherSheet` & Cross-Host Manual Pairing
- **Estimate:** 60 min
- **Requirement:** [PRD.md §4.1 F5.1–F5.3](./PRD.md#f5-multi-pc-support), [§5.3](./PRD.md#53-switching-between-multiple-pcs)
- **Design:** [DESIGN.md §2 (F5.1–F5.3)](./DESIGN.md#2-requirement-to-screen-api--data-traceability-matrix), [§4](./DESIGN.md#4-screen--ux-architecture-mobile-first-ios-safari-pwa)
- **Files (4):**
  - `web/src/screens/components/TopBar.tsx`
  - `web/src/screens/components/HostSwitcherSheet.tsx`
  - `web/src/screens/PairScreen.tsx`
  - `web/src/screens/HostSwitcherSheet.test.tsx`
- **Work:**
  - Build `TopBar.tsx` with active PC selector button (`Living Room PC ▾`), live status pill (`Connected` / `Reconnecting` / `Offline`), and Settings trigger.
  - Build `HostSwitcherSheet.tsx` listing all saved PCs from `urc_hosts_v1` with parallel `/api/v1/health` probing (`online` / `offline` / `checking` dots), one-tap host switching, **Remove** host action, and **+ Add PC** button.
  - Extend `PairScreen.tsx` with an optional **Host Address** field (`my-pc.local:8765` or `192.168.x.x:8765`, defaulting to current origin) and a **Cancel** button when launched via **+ Add PC** so users can add a second PC without losing existing profiles.
  - Write `web/src/screens/HostSwitcherSheet.test.tsx` verifying parallel health probes, online/offline dots, host switching, host removal, and cross-host manual pairing submission.
- **Done when:** `npm --prefix web run typecheck` and `npm --prefix web test` pass, proving saved hosts probe in parallel and switch cleanly in two taps.

---

## [x] T4.5 — Installable PWA Manifest, Touch Icons & Offline App-Shell Service Worker
- **Estimate:** 45 min
- **Requirement:** [PRD.md §6.2](./PRD.md#62-recommended-tech-stack), [§6.4 #4](./PRD.md#64-critical-technical-constraints--mitigations)
- **Design:** [DESIGN.md §1](./DESIGN.md#1-tech-stack-summary--rationale), [§3.1](./DESIGN.md#31-repository-layout)
- **Files (6):**
  - `web/public/manifest.json`
  - `web/public/sw.js`
  - `web/public/icons/icon-192.png`
  - `web/public/icons/icon-512.png`
  - `web/index.html`
  - `web/src/main.tsx`
- **Work:**
  - Create `web/public/manifest.json` (`display: "standalone"`, `theme_color: "#0f172a"`, `background_color: "#0f172a"`, icons) and generate clean `192x192` and `512x512` app icons.
  - Add manifest link, `apple-mobile-web-app-capable`, `apple-mobile-web-app-status-bar-style`, and `apple-touch-icon` tags to `web/index.html`.
  - Implement versioned cache-first app-shell Service Worker in `web/public/sw.js` caching static shell assets while passing `/api/*` and `/ws/*` straight to network (never caching auth tokens or live API calls), so Home Screen launch works even when the original host PC is offline.
  - Register `/sw.js` safely in `web/src/main.tsx` (production browser guard only).
- **Done when:** `npm --prefix web run build` copies `manifest.json`, `sw.js`, and icons into `host/universal_remote/static/` and `npm --prefix web test` stays green.

---

## [ ] T4.6 — Wire Multi-PC Switching, Wake Reconnect & Final v1 Hardware QA
- **Estimate:** 60 min
- **Requirement:** [PRD.md §3](./PRD.md#3-core-problem--success-bar), [§4.1 F1.4, F5.1–F5.3](./PRD.md#f5-multi-pc-support), [§7](./PRD.md#7-non-functional-requirements--acceptance-criteria)
- **Design:** [DESIGN.md §4](./DESIGN.md#4-screen--ux-architecture-mobile-first-ios-safari-pwa), [PLAN.md M4](./PLAN.md#m4--multi-pc-switching-installable-offline-pwa--cross-platform-driver-abstraction-f14-f51f53)
- **Files (4):**
  - `web/src/app.tsx`
  - `web/src/styles.css`
  - `web/src/screens/screens.test.tsx`
  - `README.md`
- **Work:**
  - Integrate `TopBar`, `HostSwitcherSheet`, **+ Add PC** pairing flow, `GET /api/v1/info` host metadata refresh on connect, `.local` → `lastIp` candidate connection, and `visibilitychange`/`online` `reconnectNow()` handling into `app.tsx`.
  - Add responsive dark-theme styles for `TopBar`, `HostSwitcherSheet`, online/offline health dots, and standalone PWA polish in `styles.css`.
  - Extend `web/src/screens/screens.test.tsx` verifying Multi-PC switching closes the old WebSocket and opens PC #2 with its saved token, refreshes host info from `/api/v1/info`, and triggers instant reconnect on `visibilitychange`.
  - Update `README.md` with Multi-PC setup, iOS Home Screen PWA installation, and experimental macOS/Linux driver notes.
- **Done when:** `host/.venv/Scripts/pytest host/tests`, `host/.venv/Scripts/ruff check host`, `npm --prefix web run typecheck`, `npm --prefix web test`, and `npm --prefix web run build` all pass, and physical Windows + iPhone Home Screen PWA QA verifies `<30 ms` median RTT, `<3s` wake auto-reconnect, two-tap Multi-PC switching, and `<2%` idle host CPU / `<80 MB` RAM.
