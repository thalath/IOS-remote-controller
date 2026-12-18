"""Shared Pydantic schemas for REST and WebSocket protocol messages."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict

PROTOCOL_VERSION = 1


class HealthResponse(BaseModel):
    """Response payload for GET /api/v1/health."""

    ok: bool = True
    host_id: str
    host_name: str
    version: int = PROTOCOL_VERSION


class PingMsg(BaseModel):
    """Client -> Host latency ping frame."""

    model_config = ConfigDict(extra="forbid")

    t: Literal["ping"] = "ping"
    ts: int


class PongMsg(BaseModel):
    """Host -> Client latency pong response."""

    t: Literal["pong"] = "pong"
    ts: int


class ErrorMsg(BaseModel):
    """Host -> Client structured error frame."""

    t: Literal["error"] = "error"
    code: str
    msg: str
