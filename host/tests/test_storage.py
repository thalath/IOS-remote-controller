"""Unit tests for host configuration and SQLite device storage."""

from __future__ import annotations

import json
import sqlite3
import uuid
from pathlib import Path

import pytest
from pydantic import ValidationError

from universal_remote.config import HostConfig, load_config, resolve_data_dir
from universal_remote.storage import DeviceStore


def test_resolve_data_dir_prefers_explicit_then_env(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    env_dir = tmp_path / "from_env"
    explicit_dir = tmp_path / "from_arg"

    monkeypatch.setenv("URC_DATA_DIR", str(env_dir))
    assert resolve_data_dir() == env_dir
    assert resolve_data_dir(explicit_dir) == explicit_dir


def test_load_config_creates_and_persists_stable_host_id(tmp_path: Path) -> None:
    first = load_config(tmp_path)
    config_file = tmp_path / "config.json"

    assert config_file.exists()
    # host_id must be a valid UUID4 string
    parsed_uuid = uuid.UUID(first.host_id)
    assert str(parsed_uuid) == first.host_id
    assert first.host_name
    assert first.port == 8765
    assert first.bind_lan_only is True
    assert first.tls_cert_path is None
    assert first.tls_key_path is None

    second = load_config(tmp_path)
    assert second.host_id == first.host_id
    assert second == first


def test_load_config_reads_custom_values_from_disk(tmp_path: Path) -> None:
    custom = {
        "host_id": str(uuid.uuid4()),
        "host_name": "Living Room PC",
        "port": 9000,
        "bind_lan_only": True,
        "tls_cert_path": None,
        "tls_key_path": None,
    }
    (tmp_path / "config.json").write_text(json.dumps(custom), encoding="utf-8")

    loaded = load_config(tmp_path)
    assert isinstance(loaded, HostConfig)
    assert loaded.host_id == custom["host_id"]
    assert loaded.host_name == "Living Room PC"
    assert loaded.port == 9000


def test_load_config_rejects_invalid_port(tmp_path: Path) -> None:
    invalid = {
        "host_id": str(uuid.uuid4()),
        "host_name": "Bad PC",
        "port": 99999,
        "bind_lan_only": True,
    }
    (tmp_path / "config.json").write_text(json.dumps(invalid), encoding="utf-8")

    with pytest.raises(ValidationError):
        load_config(tmp_path)


def test_device_store_initializes_paired_devices_schema(tmp_path: Path) -> None:
    db_path = tmp_path / "nested" / "devices.db"
    store = DeviceStore(db_path)

    assert db_path.exists()

    # Re-initializing on existing database must be idempotent
    store.init_schema()
    DeviceStore(db_path)

    with sqlite3.connect(db_path) as conn:
        columns = [row[1] for row in conn.execute("PRAGMA table_info(paired_devices)").fetchall()]
        indexes = conn.execute("PRAGMA index_list(paired_devices)").fetchall()

    assert columns == [
        "id",
        "name",
        "token_hash",
        "created_at",
        "last_seen_at",
        "revoked_at",
    ]
    # UNIQUE constraint on token_hash creates a unique autoindex
    assert any(idx[2] == 1 for idx in indexes)
