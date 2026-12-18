"""Shared Pydantic schemas for REST and WebSocket protocol messages."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

PROTOCOL_VERSION = 1
MAX_MOUSE_DELTA = 5000.0
MAX_TEXT_LENGTH = 512

HostPlatform = Literal["windows", "macos", "linux"]
HostCapability = Literal["input", "audio", "power"]
MouseButton = Literal["left", "right", "middle"]
MouseButtonAction = Literal["click", "down", "up"]
PairingMode = Literal["pin", "qr"]
ModKey = Literal["ctrl", "alt", "shift", "win"]
MediaCmd = Literal["play_pause", "next", "prev", "seek_fwd", "seek_back"]
WindowCmd = Literal[
    "alt_tab_start",
    "alt_tab_next",
    "alt_tab_commit",
    "show_desktop",
    "close_window",
    "fullscreen",
]
PowerCmd = Literal["lock", "sleep", "shutdown"]

ALLOWED_KEY_NAMES: frozenset[str] = frozenset(
    {
        "backspace",
        "tab",
        "enter",
        "escape",
        "space",
        "page_up",
        "page_down",
        "end",
        "home",
        "left",
        "up",
        "right",
        "down",
        "insert",
        "delete",
        *(f"f{n}" for n in range(1, 13)),
        *(str(n) for n in range(10)),
        *(chr(code) for code in range(ord("a"), ord("z") + 1)),
    }
)


class HealthResponse(BaseModel):
    """Response payload for GET /api/v1/health."""

    ok: bool = True
    host_id: str
    host_name: str
    version: int = PROTOCOL_VERSION


class HostInfoResponse(BaseModel):
    """Response payload for authenticated GET /api/v1/info."""

    host_id: str
    host_name: str
    os: HostPlatform
    mdns: str
    port: int
    capabilities: list[HostCapability]


class PairClaimRequest(BaseModel):
    """Request payload for POST /api/v1/pair/claim."""

    model_config = ConfigDict(extra="forbid")

    credential: str = Field(min_length=1, max_length=128)
    mode: PairingMode
    device_name: str = Field(default="iPhone", min_length=1, max_length=64)

    @field_validator("device_name")
    @classmethod
    def _strip_device_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("device_name cannot be blank")
        return cleaned


class PairHostInfo(BaseModel):
    """Host metadata returned after a successful pairing claim."""

    host_id: str
    host_name: str
    mdns: str
    ip: str
    port: int


class PairClaimResponse(BaseModel):
    """Response payload for POST /api/v1/pair/claim."""

    device_id: str
    device_token: str
    host: PairHostInfo


class AuthMsg(BaseModel):
    """Client -> Host initial WebSocket authentication frame."""

    model_config = ConfigDict(extra="forbid")

    t: Literal["auth"] = "auth"
    token: str = Field(min_length=1, max_length=256)
    v: int


class AuthOkMsg(BaseModel):
    """Host -> Client successful authentication acknowledgement."""

    t: Literal["auth_ok"] = "auth_ok"
    host_name: str
    os: HostPlatform


class MouseMoveMsg(BaseModel):
    """Client -> Host relative cursor movement delta."""

    model_config = ConfigDict(extra="forbid")

    t: Literal["m_move"] = "m_move"
    dx: float = Field(allow_inf_nan=False, ge=-MAX_MOUSE_DELTA, le=MAX_MOUSE_DELTA)
    dy: float = Field(allow_inf_nan=False, ge=-MAX_MOUSE_DELTA, le=MAX_MOUSE_DELTA)


class MouseBtnMsg(BaseModel):
    """Client -> Host mouse button click/press/release frame."""

    model_config = ConfigDict(extra="forbid")

    t: Literal["m_btn"] = "m_btn"
    btn: MouseButton
    act: MouseButtonAction


class MouseScrollMsg(BaseModel):
    """Client -> Host smooth 2-finger scroll delta."""

    model_config = ConfigDict(extra="forbid")

    t: Literal["m_scroll"] = "m_scroll"
    dx: float = Field(allow_inf_nan=False, ge=-MAX_MOUSE_DELTA, le=MAX_MOUSE_DELTA)
    dy: float = Field(allow_inf_nan=False, ge=-MAX_MOUSE_DELTA, le=MAX_MOUSE_DELTA)


class KeyTextMsg(BaseModel):
    """Client -> Host Unicode text injection frame."""

    model_config = ConfigDict(extra="forbid")

    t: Literal["k_text"] = "k_text"
    text: str = Field(min_length=1, max_length=MAX_TEXT_LENGTH)


class KeyPressMsg(BaseModel):
    """Client -> Host allowlisted special key / modifier chord frame."""

    model_config = ConfigDict(extra="forbid")

    t: Literal["k_key"] = "k_key"
    key: str = Field(min_length=1, max_length=32)
    mods: list[ModKey] = Field(default_factory=list, max_length=4)

    @field_validator("key")
    @classmethod
    def _validate_key(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in ALLOWED_KEY_NAMES:
            raise ValueError(f"Unsupported key: {value!r}")
        return normalized


class MediaMsg(BaseModel):
    """Client -> Host media transport command."""

    model_config = ConfigDict(extra="forbid")

    t: Literal["media"] = "media"
    cmd: MediaCmd


class VolumeSetMsg(BaseModel):
    """Client -> Host master volume and/or mute update."""

    model_config = ConfigDict(extra="forbid")

    t: Literal["vol_set"] = "vol_set"
    level: int | None = Field(default=None, ge=0, le=100)
    mute: bool | None = None

    @field_validator("level", mode="before")
    @classmethod
    def _reject_bool_level(cls, value: object) -> object:
        if isinstance(value, bool):
            raise ValueError("level must be an integer between 0 and 100")
        return value

    @model_validator(mode="after")
    def _require_level_or_mute(self) -> VolumeSetMsg:
        if self.level is None and self.mute is None:
            raise ValueError("vol_set requires at least one of 'level' or 'mute'")
        return self


class StateMsg(BaseModel):
    """Host -> Client live system audio state broadcast."""

    t: Literal["state"] = "state"
    host: str
    vol: int = Field(ge=0, le=100)
    mute: bool


class WindowMsg(BaseModel):
    """Client -> Host window navigation shortcut command."""

    model_config = ConfigDict(extra="forbid")

    t: Literal["window"] = "window"
    cmd: WindowCmd


class PowerMsg(BaseModel):
    """Client -> Host allowlisted power management command."""

    model_config = ConfigDict(extra="forbid")

    t: Literal["power"] = "power"
    cmd: PowerCmd


class PowerAckMsg(BaseModel):
    """Host -> Client acknowledgement sent before executing a power command."""

    t: Literal["power_ack"] = "power_ack"
    cmd: PowerCmd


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
