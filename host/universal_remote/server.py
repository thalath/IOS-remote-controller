"""FastAPI application factory, LAN guard, REST endpoints, and WS /ws/v1."""

from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
import socket
import sys
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError
from starlette.types import ASGIApp, Receive, Scope, Send

from universal_remote.config import HostConfig, load_config, resolve_data_dir
from universal_remote.connection_manager import ConnectionManager
from universal_remote.discovery import (
    MdnsAdvertiserProtocol,
    create_mdns_advertiser,
    format_mdns_hostname,
)
from universal_remote.drivers import (
    AudioDriver,
    InputDriver,
    PowerDriver,
    create_audio_driver,
    create_input_driver,
    create_power_driver,
)
from universal_remote.pairing import PairingManager
from universal_remote.protocol import (
    PROTOCOL_VERSION,
    AuthMsg,
    AuthOkMsg,
    ErrorMsg,
    HealthResponse,
    HostCapability,
    HostInfoResponse,
    HostPlatform,
    KeyPressMsg,
    KeyTextMsg,
    MediaMsg,
    MouseBtnMsg,
    MouseMoveMsg,
    MouseScrollMsg,
    PairClaimRequest,
    PairClaimResponse,
    PairHostInfo,
    PingMsg,
    PongMsg,
    PowerAckMsg,
    PowerCmd,
    PowerMsg,
    StateMsg,
    VolumeSetMsg,
    WindowMsg,
)
from universal_remote.storage import DB_FILENAME, DeviceStore, PairedDevice, generate_device_token

logger = logging.getLogger(__name__)

DEFAULT_STATIC_DIR = Path(__file__).resolve().parent / "static"
DEFAULT_WS_AUTH_TIMEOUT_SECONDS = 3.0
DEFAULT_AUDIO_POLL_INTERVAL_SECONDS = 0.5
DEFAULT_ALT_TAB_TIMEOUT_SECONDS = 10.0
WS_CLOSE_UNAUTHORIZED = 4001
WS_CLOSE_REVOKED = 4003


def is_allowed_lan_host(host: str | None) -> bool:
    """Return True only for loopback, RFC1918 private, or link-local IP addresses."""
    if not host:
        return False
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False

    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped

    if ip.is_unspecified or ip.is_multicast:
        return False

    return ip.is_loopback or ip.is_private or ip.is_link_local


def format_mdns_host(host_name: str) -> str:
    """Convert a display host name into a valid .local hostname."""
    return format_mdns_hostname(host_name)


def detect_host_platform() -> HostPlatform:
    """Return normalized host platform string for WS auth_ok and host info payloads."""
    if sys.platform == "win32":
        return "windows"
    if sys.platform == "darwin":
        return "macos"
    return "linux"


def _extract_bearer_token(authorization: str | None) -> str | None:
    """Parse an HTTP 'Authorization: Bearer <token>' header safely."""
    if not authorization:
        return None
    parts = authorization.strip().split()
    if len(parts) != 2:
        return None
    scheme, token = parts
    if scheme.lower() != "bearer" or not token:
        return None
    return token


def _detect_host_capabilities(app: FastAPI) -> list[HostCapability]:
    """Return the active control capability list advertised by this host."""
    capabilities: list[HostCapability] = []
    if getattr(app.state, "input_driver", None) is not None:
        capabilities.append("input")
    if getattr(app.state, "audio_driver", None) is not None:
        capabilities.append("audio")
    if getattr(app.state, "power_driver", None) is not None:
        capabilities.append("power")
    return capabilities


def detect_lan_ip() -> str:
    """Best-effort detection of the PC's private LAN IPv4 address without network I/O."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("192.0.2.1", 80))
            candidate = str(sock.getsockname()[0])
            if is_allowed_lan_host(candidate) and not candidate.startswith("127."):
                return candidate
    except OSError:
        pass

    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            candidate = str(info[4][0])
            if is_allowed_lan_host(candidate) and not candidate.startswith("127."):
                return candidate
    except OSError:
        pass

    return "127.0.0.1"


async def _authenticate_websocket(
    websocket: WebSocket,
    device_store: DeviceStore,
    config: HostConfig,
    auth_timeout_seconds: float,
) -> PairedDevice | None:
    """Require an initial valid auth frame within auth_timeout_seconds."""
    try:
        raw_text = await asyncio.wait_for(
            websocket.receive_text(),
            timeout=auth_timeout_seconds,
        )
    except TimeoutError:
        await websocket.close(code=WS_CLOSE_UNAUTHORIZED, reason="auth_timeout")
        return None
    except WebSocketDisconnect:
        return None

    try:
        payload = json.loads(raw_text)
        auth_msg = AuthMsg.model_validate(payload)
    except (json.JSONDecodeError, ValidationError):
        await websocket.close(code=WS_CLOSE_UNAUTHORIZED, reason="unauthorized")
        return None

    if auth_msg.v != PROTOCOL_VERSION:
        await websocket.close(code=WS_CLOSE_UNAUTHORIZED, reason="unsupported_version")
        return None

    verification = device_store.verify_token(auth_msg.token)
    if verification.status == "revoked":
        await websocket.close(code=WS_CLOSE_REVOKED, reason="revoked")
        return None

    if verification.status != "valid" or verification.device is None:
        await websocket.close(code=WS_CLOSE_UNAUTHORIZED, reason="unauthorized")
        return None

    device = verification.device
    device_store.touch_last_seen(device.id)
    auth_ok = AuthOkMsg(host_name=config.host_name, os=detect_host_platform())
    await websocket.send_json(auth_ok.model_dump())
    return device


def _apply_volume_update(
    audio_driver: AudioDriver,
    level: int | None,
    mute: bool | None,
) -> tuple[int, bool]:
    """Execute blocking audio volume/mute updates and return fresh state."""
    if level is not None:
        audio_driver.set_volume(level)
    if mute is not None:
        audio_driver.set_mute(mute)
    return audio_driver.get_state()


def _execute_power_command(power_driver: PowerDriver, cmd: PowerCmd) -> None:
    """Dispatch an allowlisted power command to the OS PowerDriver."""
    if cmd == "lock":
        power_driver.lock()
        return
    if cmd == "sleep":
        power_driver.sleep()
        return
    if cmd == "shutdown":
        power_driver.shutdown()
        return
    raise ValueError(f"Unsupported power command: {cmd!r}")


class _AltTabSafetyTimer:
    """Per-connection inactivity guard ensuring Alt+Tab never leaves Alt stuck."""

    def __init__(self, input_driver: InputDriver, timeout_seconds: float) -> None:
        self._input_driver = input_driver
        self._timeout_seconds = timeout_seconds
        self._task: asyncio.Task[None] | None = None

    def arm(self) -> None:
        self.cancel()
        self._task = asyncio.create_task(self._wait_and_release())

    def cancel(self) -> None:
        if self._task is not None and not self._task.done():
            self._task.cancel()
        self._task = None

    async def aclose(self) -> None:
        task = self._task
        self._task = None
        if task is not None and not task.done():
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    async def _wait_and_release(self) -> None:
        await asyncio.sleep(self._timeout_seconds)
        logger.warning(
            "Alt+Tab safety timeout (%.2fs) expired; releasing held keys",
            self._timeout_seconds,
        )
        self._input_driver.release_held_keys()


async def revoke_device_live(app: FastAPI, device_id: str) -> bool:
    """Mark a device revoked in SQLite and immediately terminate its active WS sockets."""
    device_store: DeviceStore = app.state.device_store
    connection_manager: ConnectionManager = app.state.connection_manager
    revoked = device_store.revoke_device(device_id)
    closed_count = await connection_manager.close_device(
        device_id,
        code=WS_CLOSE_REVOKED,
        reason="revoked",
    )
    logger.info(
        "Revoked device %s (updated=%s, closed_sockets=%d)",
        device_id,
        revoked,
        closed_count,
    )
    return revoked


def revoke_device_live_sync(
    app: FastAPI,
    device_id: str,
    *,
    timeout: float = 5.0,
) -> bool:
    """Thread-safe bridge to revoke_device_live() for desktop tray/UI threads."""
    loop: asyncio.AbstractEventLoop | None = getattr(app.state, "loop", None)
    if loop is not None and loop.is_running():
        try:
            running_loop = asyncio.get_running_loop()
        except RuntimeError:
            running_loop = None
        if running_loop is loop:
            raise RuntimeError(
                "revoke_device_live_sync cannot be called from the server event loop thread; "
                "await revoke_device_live() instead"
            )
        future = asyncio.run_coroutine_threadsafe(revoke_device_live(app, device_id), loop)
        return bool(future.result(timeout=timeout))

    device_store: DeviceStore = app.state.device_store
    return device_store.revoke_device(device_id)


async def _audio_poll_loop(app: FastAPI, poll_interval_seconds: float) -> None:
    """Poll host audio state periodically and broadcast external changes."""
    while True:
        await asyncio.sleep(poll_interval_seconds)
        try:
            audio_driver: AudioDriver = app.state.audio_driver
            current_state = await asyncio.to_thread(audio_driver.get_state)
        except Exception as exc:
            logger.debug("Audio state poll failed: %s", exc)
            continue

        if current_state != app.state.last_audio_state:
            app.state.last_audio_state = current_state
            vol, mute = current_state
            config: HostConfig = app.state.config
            manager: ConnectionManager = app.state.connection_manager
            await manager.broadcast_json(
                StateMsg(host=config.host_name, vol=vol, mute=mute).model_dump()
            )


async def _dispatch_ws_message(
    raw_text: str,
    websocket: WebSocket,
    device: PairedDevice,
    input_driver: InputDriver,
    audio_driver: AudioDriver,
    power_driver: PowerDriver,
    alt_tab_timer: _AltTabSafetyTimer,
    device_store: DeviceStore,
    connection_manager: ConnectionManager,
    config: HostConfig,
) -> None:
    """Validate and route a single authenticated WebSocket command."""
    try:
        payload = json.loads(raw_text)
    except json.JSONDecodeError:
        await websocket.send_json(
            ErrorMsg(code="invalid_message", msg="Malformed JSON payload").model_dump()
        )
        return

    if not isinstance(payload, dict):
        await websocket.send_json(
            ErrorMsg(code="invalid_message", msg="Expected JSON object").model_dump()
        )
        return

    msg_type = payload.get("t")
    try:
        if msg_type == "m_move":
            move = MouseMoveMsg.model_validate(payload)
            input_driver.move_rel(round(move.dx), round(move.dy))
            return

        if msg_type == "m_btn":
            btn = MouseBtnMsg.model_validate(payload)
            input_driver.mouse_button(btn.btn, btn.act)
            return

        if msg_type == "m_scroll":
            scroll = MouseScrollMsg.model_validate(payload)
            input_driver.scroll(round(scroll.dx), round(scroll.dy))
            return

        if msg_type == "k_text":
            text_msg = KeyTextMsg.model_validate(payload)
            input_driver.type_text(text_msg.text)
            return

        if msg_type == "k_key":
            key_msg = KeyPressMsg.model_validate(payload)
            input_driver.press_key(key_msg.key, key_msg.mods)
            return

        if msg_type == "media":
            media_msg = MediaMsg.model_validate(payload)
            input_driver.media_key(media_msg.cmd)
            return

        if msg_type == "vol_set":
            vol_msg = VolumeSetMsg.model_validate(payload)
            vol, mute = await asyncio.to_thread(
                _apply_volume_update,
                audio_driver,
                vol_msg.level,
                vol_msg.mute,
            )
            websocket.app.state.last_audio_state = (vol, mute)
            await connection_manager.broadcast_json(
                StateMsg(host=config.host_name, vol=vol, mute=mute).model_dump()
            )
            return

        if msg_type == "window":
            window_msg = WindowMsg.model_validate(payload)
            if window_msg.cmd == "alt_tab_commit":
                alt_tab_timer.cancel()
            input_driver.window_action(window_msg.cmd)
            if window_msg.cmd in ("alt_tab_start", "alt_tab_next"):
                alt_tab_timer.arm()
            return

        if msg_type == "power":
            power_msg = PowerMsg.model_validate(payload)
            await websocket.send_json(PowerAckMsg(cmd=power_msg.cmd).model_dump())
            try:
                await asyncio.to_thread(_execute_power_command, power_driver, power_msg.cmd)
            except Exception as exc:
                logger.error("Power command %r failed: %s", power_msg.cmd, exc)
                with suppress(Exception):
                    await websocket.send_json(
                        ErrorMsg(
                            code="power_failed",
                            msg=f"Failed to execute power action '{power_msg.cmd}'",
                        ).model_dump()
                    )
            return

        if msg_type == "ping":
            ping = PingMsg.model_validate(payload)
            device_store.touch_last_seen(device.id)
            await websocket.send_json(PongMsg(ts=ping.ts).model_dump())
            return
    except (ValidationError, ValueError):
        await websocket.send_json(
            ErrorMsg(code="invalid_message", msg="Invalid command payload").model_dump()
        )
        return

    await websocket.send_json(
        ErrorMsg(code="invalid_message", msg="Unknown command type").model_dump()
    )


class LanOnlyMiddleware:
    """ASGI middleware rejecting non-LAN clients when bind_lan_only is enabled."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        scope_type = scope["type"]
        if scope_type not in {"http", "websocket"}:
            await self.app(scope, receive, send)
            return

        fastapi_app: Any = scope.get("app")
        config: HostConfig | None = getattr(getattr(fastapi_app, "state", None), "config", None)
        bind_lan_only = True if config is None else config.bind_lan_only

        client = scope.get("client")
        client_host = client[0] if client else None

        if bind_lan_only and not is_allowed_lan_host(client_host):
            logger.warning("Rejected non-LAN %s request from %s", scope_type, client_host)
            if scope_type == "http":
                response = JSONResponse({"detail": "LAN access only"}, status_code=403)
                await response(scope, receive, send)
            else:
                await send({"type": "websocket.close", "code": 1008})
            return

        await self.app(scope, receive, send)


def create_app(
    data_dir: Path | None = None,
    static_dir: Path | None = None,
    pairing_manager: PairingManager | None = None,
    input_driver: InputDriver | None = None,
    audio_driver: AudioDriver | None = None,
    power_driver: PowerDriver | None = None,
    mdns_advertiser: MdnsAdvertiserProtocol | None = None,
    auth_timeout_seconds: float = DEFAULT_WS_AUTH_TIMEOUT_SECONDS,
    audio_poll_interval_seconds: float = DEFAULT_AUDIO_POLL_INTERVAL_SECONDS,
    alt_tab_timeout_seconds: float = DEFAULT_ALT_TAB_TIMEOUT_SECONDS,
) -> FastAPI:
    """Create and configure the FastAPI host application."""
    resolved_static_dir = DEFAULT_STATIC_DIR if static_dir is None else Path(static_dir)
    resolved_pairing_manager = PairingManager() if pairing_manager is None else pairing_manager
    connection_manager = ConnectionManager()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        resolved_data_dir = resolve_data_dir(data_dir)
        config = load_config(resolved_data_dir)
        device_store = DeviceStore(resolved_data_dir / DB_FILENAME)
        resolved_input_driver = (
            create_input_driver(seek_mode=config.media_seek_mode)
            if input_driver is None
            else input_driver
        )
        owns_audio_driver = audio_driver is None
        resolved_audio_driver = create_audio_driver() if audio_driver is None else audio_driver
        resolved_power_driver = create_power_driver() if power_driver is None else power_driver
        resolved_mdns_advertiser = (
            create_mdns_advertiser(config=config, ip=detect_lan_ip(), version=PROTOCOL_VERSION)
            if mdns_advertiser is None
            else mdns_advertiser
        )
        initial_audio_state = await asyncio.to_thread(resolved_audio_driver.get_state)

        app.state.config = config
        app.state.device_store = device_store
        app.state.pairing_manager = resolved_pairing_manager
        app.state.input_driver = resolved_input_driver
        app.state.audio_driver = resolved_audio_driver
        app.state.power_driver = resolved_power_driver
        app.state.mdns_advertiser = resolved_mdns_advertiser
        app.state.connection_manager = connection_manager
        app.state.last_audio_state = initial_audio_state
        app.state.loop = asyncio.get_running_loop()
        await asyncio.to_thread(resolved_mdns_advertiser.start)
        logger.info(
            "Host '%s' (%s) ready on port %d", config.host_name, config.host_id, config.port
        )

        poll_task = asyncio.create_task(_audio_poll_loop(app, audio_poll_interval_seconds))
        try:
            yield
        finally:
            app.state.loop = None
            poll_task.cancel()
            with suppress(asyncio.CancelledError):
                await poll_task
            await asyncio.to_thread(resolved_mdns_advertiser.stop)
            if owns_audio_driver:
                await asyncio.to_thread(resolved_audio_driver.close)

    app = FastAPI(title="Universal PC Remote Controller Host", lifespan=lifespan)
    app.state.pairing_manager = resolved_pairing_manager
    app.state.connection_manager = connection_manager
    app.state.loop = None
    if input_driver is not None:
        app.state.input_driver = input_driver
    if audio_driver is not None:
        app.state.audio_driver = audio_driver
    if power_driver is not None:
        app.state.power_driver = power_driver
    if mdns_advertiser is not None:
        app.state.mdns_advertiser = mdns_advertiser

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
        expose_headers=["Retry-After", "WWW-Authenticate"],
    )
    app.add_middleware(LanOnlyMiddleware)

    @app.get("/api/v1/health", response_model=HealthResponse)
    async def health(request: Request) -> HealthResponse:
        config: HostConfig = request.app.state.config
        return HealthResponse(
            ok=True,
            host_id=config.host_id,
            host_name=config.host_name,
        )

    @app.get("/api/v1/info", response_model=HostInfoResponse)
    async def host_info(request: Request) -> HostInfoResponse | JSONResponse:
        token = _extract_bearer_token(request.headers.get("authorization"))
        if token is None:
            return JSONResponse(
                {"detail": "Missing or invalid Authorization header"},
                status_code=401,
                headers={"WWW-Authenticate": "Bearer"},
            )

        device_store: DeviceStore = request.app.state.device_store
        verification = device_store.verify_token(token)
        if verification.status == "revoked":
            return JSONResponse({"detail": "Device token revoked"}, status_code=403)
        if verification.status != "valid" or verification.device is None:
            return JSONResponse(
                {"detail": "Invalid device token"},
                status_code=401,
                headers={"WWW-Authenticate": "Bearer"},
            )

        device_store.touch_last_seen(verification.device.id)
        config: HostConfig = request.app.state.config
        return HostInfoResponse(
            host_id=config.host_id,
            host_name=config.host_name,
            os=detect_host_platform(),
            mdns=format_mdns_host(config.host_name),
            port=config.port,
            capabilities=_detect_host_capabilities(request.app),
        )

    @app.post("/api/v1/pair/claim", response_model=PairClaimResponse)
    async def pair_claim(
        payload: PairClaimRequest,
        request: Request,
    ) -> PairClaimResponse | JSONResponse:
        manager: PairingManager = request.app.state.pairing_manager
        client_ip = request.client.host if request.client else "unknown"

        result = manager.claim(
            credential=payload.credential,
            mode=payload.mode,
            client_ip=client_ip,
        )

        if result.status == "rate_limited":
            retry_after = result.retry_after or 60
            return JSONResponse(
                {
                    "detail": "Too many failed pairing attempts",
                    "retry_after": retry_after,
                },
                status_code=429,
                headers={"Retry-After": str(retry_after)},
            )

        if result.status == "expired":
            return JSONResponse({"detail": "Pairing code expired"}, status_code=401)

        if result.status != "ok":
            return JSONResponse({"detail": "Invalid pairing credential"}, status_code=401)

        device_store: DeviceStore = request.app.state.device_store
        config: HostConfig = request.app.state.config

        raw_token = generate_device_token()
        device = device_store.create_device(payload.device_name, raw_token)
        logger.info("Paired device '%s' (%s) from %s", device.name, device.id, client_ip)

        return PairClaimResponse(
            device_id=device.id,
            device_token=raw_token,
            host=PairHostInfo(
                host_id=config.host_id,
                host_name=config.host_name,
                mdns=format_mdns_host(config.host_name),
                ip=detect_lan_ip(),
                port=config.port,
            ),
        )

    @app.websocket("/ws/v1")
    async def websocket_endpoint(websocket: WebSocket) -> None:
        await websocket.accept()
        device_store: DeviceStore = websocket.app.state.device_store
        config: HostConfig = websocket.app.state.config
        driver: InputDriver = websocket.app.state.input_driver
        active_audio_driver: AudioDriver = websocket.app.state.audio_driver
        active_power_driver: PowerDriver = websocket.app.state.power_driver
        active_connections: ConnectionManager = websocket.app.state.connection_manager

        device = await _authenticate_websocket(
            websocket=websocket,
            device_store=device_store,
            config=config,
            auth_timeout_seconds=auth_timeout_seconds,
        )
        if device is None:
            return

        logger.info("WebSocket authenticated for device '%s' (%s)", device.name, device.id)
        active_connections.register(device.id, websocket)
        alt_tab_timer = _AltTabSafetyTimer(driver, alt_tab_timeout_seconds)
        try:
            vol, mute = await asyncio.to_thread(active_audio_driver.get_state)
            await websocket.send_json(
                StateMsg(host=config.host_name, vol=vol, mute=mute).model_dump()
            )
            while True:
                raw_text = await websocket.receive_text()
                await _dispatch_ws_message(
                    raw_text=raw_text,
                    websocket=websocket,
                    device=device,
                    input_driver=driver,
                    audio_driver=active_audio_driver,
                    power_driver=active_power_driver,
                    alt_tab_timer=alt_tab_timer,
                    device_store=device_store,
                    connection_manager=active_connections,
                    config=config,
                )
        except (WebSocketDisconnect, RuntimeError):
            logger.debug("WebSocket client disconnected for device %s", device.id)
        finally:
            await alt_tab_timer.aclose()
            active_connections.unregister(device.id, websocket)
            driver.release_held_keys()

    if resolved_static_dir.is_dir():
        app.mount("/", StaticFiles(directory=resolved_static_dir, html=True), name="static")

    return app
