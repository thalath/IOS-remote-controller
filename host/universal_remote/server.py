"""FastAPI application factory, LAN guard, REST health endpoint, and WS /ws/v1."""

from __future__ import annotations

import ipaddress
import json
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError
from starlette.types import ASGIApp, Receive, Scope, Send

from universal_remote.config import HostConfig, load_config, resolve_data_dir
from universal_remote.protocol import ErrorMsg, HealthResponse, PingMsg, PongMsg
from universal_remote.storage import DB_FILENAME, DeviceStore

logger = logging.getLogger(__name__)

DEFAULT_STATIC_DIR = Path(__file__).resolve().parent / "static"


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
) -> FastAPI:
    """Create and configure the FastAPI host application."""
    resolved_static_dir = DEFAULT_STATIC_DIR if static_dir is None else Path(static_dir)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        resolved_data_dir = resolve_data_dir(data_dir)
        config = load_config(resolved_data_dir)
        device_store = DeviceStore(resolved_data_dir / DB_FILENAME)
        app.state.config = config
        app.state.device_store = device_store
        logger.info(
            "Host '%s' (%s) ready on port %d", config.host_name, config.host_id, config.port
        )
        yield

    app = FastAPI(title="Universal PC Remote Controller Host", lifespan=lifespan)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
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

    @app.websocket("/ws/v1")
    async def websocket_endpoint(websocket: WebSocket) -> None:
        await websocket.accept()
        try:
            while True:
                raw_text = await websocket.receive_text()
                try:
                    payload = json.loads(raw_text)
                    msg = PingMsg.model_validate(payload)
                except (json.JSONDecodeError, ValidationError):
                    err = ErrorMsg(
                        code="invalid_message",
                        msg="Expected a valid ping frame",
                    )
                    await websocket.send_json(err.model_dump())
                    continue

                await websocket.send_json(PongMsg(ts=msg.ts).model_dump())
        except WebSocketDisconnect:
            logger.debug("WebSocket client disconnected")

    if resolved_static_dir.is_dir():
        app.mount("/", StaticFiles(directory=resolved_static_dir, html=True), name="static")

    return app
