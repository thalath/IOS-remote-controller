"""Integration tests for FastAPI health endpoint, LAN guard, and WS ping/pong."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from universal_remote.config import CONFIG_FILENAME, load_config
from universal_remote.drivers.base import NoopAudioDriver, NoopInputDriver
from universal_remote.server import create_app, is_allowed_lan_host
from universal_remote.storage import DB_FILENAME, generate_device_token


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
    app = create_app(
        data_dir=tmp_path,
        static_dir=tmp_path / "missing_static",
        input_driver=NoopInputDriver(),
        audio_driver=NoopAudioDriver(initial_volume=40, initial_mute=False),
    )

    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        raw_token = generate_device_token()
        app.state.device_store.create_device("Test iPhone", raw_token)

        with client.websocket_connect("/ws/v1") as ws:
            ws.send_json({"t": "auth", "token": raw_token, "v": 1})
            auth_ok = ws.receive_json()
            assert auth_ok["t"] == "auth_ok"
            initial_state = ws.receive_json()
            assert initial_state == {
                "t": "state",
                "host": app.state.config.host_name,
                "vol": 40,
                "mute": False,
            }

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


def test_info_endpoint_returns_live_metadata_and_enforces_bearer_auth(tmp_path: Path) -> None:
    app = create_app(
        data_dir=tmp_path,
        static_dir=tmp_path / "missing_static",
        input_driver=NoopInputDriver(),
        audio_driver=NoopAudioDriver(),
    )

    with TestClient(app, client=("192.168.1.50", 50000)) as client:
        # Missing, malformed, or unknown Bearer credentials -> 401
        missing = client.get("/api/v1/info")
        assert missing.status_code == 401
        assert missing.headers.get("www-authenticate") == "Bearer"

        for bad_header in ("Basic dXNlcjpwYXNz", "Bearer", "Bearer   ", "Bearer a b"):
            malformed = client.get("/api/v1/info", headers={"Authorization": bad_header})
            assert malformed.status_code == 401
            assert malformed.headers.get("www-authenticate") == "Bearer"

        unknown = client.get("/api/v1/info", headers={"Authorization": "Bearer unknown-token"})
        assert unknown.status_code == 401
        assert unknown.headers.get("www-authenticate") == "Bearer"

        # Valid paired device token -> 200 + updates last_seen_at
        raw_token = generate_device_token()
        device = app.state.device_store.create_device("Living Room iPhone", raw_token)
        assert device.last_seen_at is None

        ok = client.get("/api/v1/info", headers={"Authorization": f"Bearer {raw_token}"})
        assert ok.status_code == 200
        persisted = load_config(tmp_path)
        body = ok.json()
        assert body["host_id"] == persisted.host_id
        assert body["host_name"] == persisted.host_name
        assert body["os"] in {"windows", "macos", "linux"}
        assert body["mdns"].endswith(".local")
        assert body["port"] == persisted.port
        assert body["capabilities"] == ["input", "audio", "power"]

        verified = app.state.device_store.verify_token(raw_token)
        assert verified.device is not None
        assert verified.device.last_seen_at is not None

        # Case-insensitive Bearer scheme is accepted per RFC 6750
        lower_ok = client.get("/api/v1/info", headers={"Authorization": f"bearer {raw_token}"})
        assert lower_ok.status_code == 200

        # Revoked token -> 403
        assert app.state.device_store.revoke_device(device.id) is True
        revoked = client.get("/api/v1/info", headers={"Authorization": f"Bearer {raw_token}"})
        assert revoked.status_code == 403

    # Non-LAN client is still rejected by LanOnlyMiddleware even with a valid token
    with TestClient(app, client=("8.8.8.8", 50000)) as public_client:
        public_token = generate_device_token()
        app.state.device_store.create_device("Public Test", public_token)
        blocked = public_client.get(
            "/api/v1/info",
            headers={"Authorization": f"Bearer {public_token}"},
        )
        assert blocked.status_code == 403


def test_cors_headers_and_options_preflight_for_health_and_info(tmp_path: Path) -> None:
    static_dir = tmp_path / "static"
    static_dir.mkdir()
    (static_dir / "index.html").write_text("<!doctype html><h1>Remote</h1>", encoding="utf-8")

    app = create_app(
        data_dir=tmp_path / "data",
        static_dir=static_dir,
        input_driver=NoopInputDriver(),
        audio_driver=NoopAudioDriver(),
    )
    origin = "http://pc1.local:8765"

    with TestClient(app, client=("192.168.1.50", 50000)) as client:
        raw_token = generate_device_token()
        device = app.state.device_store.create_device("Cross-Origin iPhone", raw_token)

        # Preflight OPTIONS /api/v1/health
        health_preflight = client.options(
            "/api/v1/health",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "GET",
            },
        )
        assert health_preflight.status_code == 200
        assert health_preflight.headers.get("access-control-allow-origin") == "*"
        assert "GET" in health_preflight.headers.get("access-control-allow-methods", "")

        # Cross-origin GET /api/v1/health
        health_resp = client.get("/api/v1/health", headers={"Origin": origin})
        assert health_resp.status_code == 200
        assert health_resp.headers.get("access-control-allow-origin") == "*"

        # Preflight OPTIONS /api/v1/info with Authorization header
        info_preflight = client.options(
            "/api/v1/info",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "authorization",
            },
        )
        assert info_preflight.status_code == 200
        assert info_preflight.headers.get("access-control-allow-origin") == "*"
        assert "GET" in info_preflight.headers.get("access-control-allow-methods", "")
        assert (
            "authorization"
            in info_preflight.headers.get("access-control-allow-headers", "").lower()
        )

        # Cross-origin GET /api/v1/info -> 200, 401, 403 all return CORS header
        info_ok = client.get(
            "/api/v1/info",
            headers={"Origin": origin, "Authorization": f"Bearer {raw_token}"},
        )
        assert info_ok.status_code == 200
        assert info_ok.headers.get("access-control-allow-origin") == "*"

        info_unauth = client.get("/api/v1/info", headers={"Origin": origin})
        assert info_unauth.status_code == 401
        assert info_unauth.headers.get("access-control-allow-origin") == "*"

        app.state.device_store.revoke_device(device.id)
        info_revoked = client.get(
            "/api/v1/info",
            headers={"Origin": origin, "Authorization": f"Bearer {raw_token}"},
        )
        assert info_revoked.status_code == 403
        assert info_revoked.headers.get("access-control-allow-origin") == "*"

    # Public IP preflight must still be blocked by LanOnlyMiddleware
    with TestClient(app, client=("8.8.8.8", 50000)) as public_client:
        blocked_preflight = public_client.options(
            "/api/v1/info",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "authorization",
            },
        )
        assert blocked_preflight.status_code == 403
