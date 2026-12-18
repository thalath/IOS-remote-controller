"""Integration tests for FastAPI health endpoint, LAN guard, and WS ping/pong."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from universal_remote.config import CONFIG_FILENAME, load_config
from universal_remote.server import create_app, is_allowed_lan_host
from universal_remote.storage import DB_FILENAME


def test_is_allowed_lan_host_accepts_private_and_rejects_public() -> None:
    assert is_allowed_lan_host("127.0.0.1") is True
    assert is_allowed_lan_host("::1") is True
    assert is_allowed_lan_host("192.168.1.42") is True
    assert is_allowed_lan_host("10.0.0.5") is True
    assert is_allowed_lan_host("172.16.5.9") is True
    assert is_allowed_lan_host("169.254.10.20") is True
    assert is_allowed_lan_host("::ffff:192.168.1.42") is True

    assert is_allowed_lan_host("8.8.8.8") is False
    assert is_allowed_lan_host("1.1.1.1") is False
    assert is_allowed_lan_host("2001:4860:4860::8888") is False
    assert is_allowed_lan_host("not-an-ip") is False
    assert is_allowed_lan_host(None) is False


def test_health_endpoint_initializes_storage_and_returns_host_metadata(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path, static_dir=tmp_path / "missing_static")

    with TestClient(app, client=("192.168.1.50", 50000)) as client:
        response = client.get("/api/v1/health")

    assert response.status_code == 200
    body = response.json()
    persisted = load_config(tmp_path)

    assert body == {
        "ok": True,
        "host_id": persisted.host_id,
        "host_name": persisted.host_name,
        "version": 1,
    }
    assert (tmp_path / CONFIG_FILENAME).exists()
    assert (tmp_path / DB_FILENAME).exists()


def test_websocket_ping_pong_and_invalid_message_handling(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path, static_dir=tmp_path / "missing_static")

    with (
        TestClient(app, client=("127.0.0.1", 50000)) as client,
        client.websocket_connect("/ws/v1") as ws,
    ):
        ws.send_json({"t": "ping", "ts": 1734500000123})
        assert ws.receive_json() == {"t": "pong", "ts": 1734500000123}

        ws.send_json({"t": "unknown_cmd"})
        err = ws.receive_json()
        assert err["t"] == "error"
        assert err["code"] == "invalid_message"

        # Socket remains usable for subsequent valid pings
        ws.send_json({"t": "ping", "ts": 1734500000999})
        assert ws.receive_json() == {"t": "pong", "ts": 1734500000999}


def test_lan_guard_rejects_public_ip_on_http_and_websocket(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path, static_dir=tmp_path / "missing_static")

    with TestClient(app, client=("8.8.8.8", 50000)) as client:
        response = client.get("/api/v1/health")
        assert response.status_code == 403

        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect("/ws/v1"):
                pass


def test_static_dir_serves_spa_without_shadowing_api(tmp_path: Path) -> None:
    static_dir = tmp_path / "static"
    static_dir.mkdir()
    (static_dir / "index.html").write_text("<!doctype html><h1>Remote</h1>", encoding="utf-8")

    app = create_app(data_dir=tmp_path / "data", static_dir=static_dir)

    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        page = client.get("/")
        assert page.status_code == 200
        assert "<h1>Remote</h1>" in page.text

        health = client.get("/api/v1/health")
        assert health.status_code == 200
        assert health.json()["ok"] is True
