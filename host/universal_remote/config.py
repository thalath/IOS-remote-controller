"""Host configuration loading, validation, and atomic persistence."""

from __future__ import annotations

import json
import os
import socket
import sys
import uuid
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

CONFIG_FILENAME = "config.json"
DATA_DIR_ENV_VAR = "URC_DATA_DIR"
DEFAULT_PORT = 8765
MAX_HOST_NAME_LENGTH = 64

MediaSeekMode = Literal["arrows", "jl"]


class HostConfig(BaseModel):
    """Validated runtime configuration persisted in config.json."""

    model_config = ConfigDict(validate_assignment=True)

    host_id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    host_name: str = Field(
        default_factory=lambda: _default_host_name(),
        min_length=1,
        max_length=MAX_HOST_NAME_LENGTH,
    )
    port: int = Field(default=DEFAULT_PORT, ge=1, le=65535)
    bind_lan_only: bool = True
    media_seek_mode: MediaSeekMode = "arrows"
    tls_cert_path: str | None = None
    tls_key_path: str | None = None

    @field_validator("host_name")
    @classmethod
    def _validate_host_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("host_name cannot be blank")
        if len(cleaned) > MAX_HOST_NAME_LENGTH:
            raise ValueError(f"host_name must be at most {MAX_HOST_NAME_LENGTH} characters")
        return cleaned

    @field_validator("port", mode="before")
    @classmethod
    def _reject_bool_port(cls, value: object) -> object:
        if isinstance(value, bool):
            raise ValueError("port must be an integer between 1 and 65535")
        return value


def _default_host_name() -> str:
    hostname = socket.gethostname().strip()
    return hostname or "My PC"


def resolve_data_dir(data_dir: Path | None = None) -> Path:
    """Resolve the host data directory from argument, URC_DATA_DIR, or OS default."""
    if data_dir is not None:
        return Path(data_dir)

    env_override = os.environ.get(DATA_DIR_ENV_VAR)
    if env_override:
        return Path(env_override)

    if sys.platform == "win32":
        appdata = os.environ.get("APPDATA")
        if appdata:
            return Path(appdata) / "UniversalRemote"
        return Path.home() / "AppData" / "Roaming" / "UniversalRemote"

    return Path.home() / ".config" / "universal-remote"


def save_config(config: HostConfig, data_dir: Path | None = None) -> Path:
    """Validate and atomically write HostConfig to config.json in the data directory."""
    validated = HostConfig.model_validate(config.model_dump())
    target_dir = resolve_data_dir(data_dir)
    target_dir.mkdir(parents=True, exist_ok=True)

    config_path = target_dir / CONFIG_FILENAME
    tmp_path = target_dir / f"{CONFIG_FILENAME}.tmp"
    payload = json.dumps(validated.model_dump(), indent=2) + "\n"
    tmp_path.write_text(payload, encoding="utf-8")
    os.replace(tmp_path, config_path)
    return config_path


def load_config(data_dir: Path | None = None) -> HostConfig:
    """Load config.json from the data directory, creating defaults on first run."""
    target_dir = resolve_data_dir(data_dir)
    config_path = target_dir / CONFIG_FILENAME

    if not config_path.exists():
        config = HostConfig()
        save_config(config, target_dir)
        return config

    raw_data = json.loads(config_path.read_text(encoding="utf-8"))
    return HostConfig.model_validate(raw_data)
