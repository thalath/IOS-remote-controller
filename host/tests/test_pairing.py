"""Unit tests for device token storage and single-use pairing sessions."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from universal_remote.pairing import PairingManager
from universal_remote.protocol import (
    AuthMsg,
    MouseBtnMsg,
    MouseMoveMsg,
    MouseScrollMsg,
    PairClaimRequest,
)
from universal_remote.server import create_app
from universal_remote.storage import DeviceStore, generate_device_token, hash_token


class FakeClock:
    """Deterministic monotonic clock for TTL and rate-limit tests."""

    def __init__(self, initial: float = 1000.0) -> None:
        self.now = initial

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


def test_device_store_hashes_token_and_verifies_lifecycle(tmp_path: Path) -> None:
    db_path = tmp_path / "devices.db"
    store = DeviceStore(db_path)
    raw_token = generate_device_token()

    created = store.create_device("iPhone 15", raw_token, now=1_700_000_000)

    assert created.name == "iPhone 15"
    assert created.token_hash == hash_token(raw_token)
    assert created.token_hash != raw_token
    assert created.created_at == 1_700_000_000
    assert created.last_seen_at is None
    assert created.revoked_at is None
    assert created.is_revoked is False

    # Plaintext token must never appear in SQLite storage
    with sqlite3.connect(db_path) as conn:
        rows = conn.execute(
            "SELECT id, name, token_hash, created_at, last_seen_at, revoked_at FROM paired_devices"
        ).fetchall()
    assert len(rows) == 1
    assert raw_token not in rows[0]
    assert rows[0][2] == hash_token(raw_token)

    valid_res = store.verify_token(raw_token)
    assert valid_res.status == "valid"
    assert valid_res.device == created

    unknown_res = store.verify_token("not-a-registered-token")
    assert unknown_res.status == "unknown"
    assert unknown_res.device is None

    assert store.touch_last_seen(created.id, now=1_700_000_050) is True
    assert store.touch_last_seen("missing-id", now=1_700_000_060) is False
    updated_res = store.verify_token(raw_token)
    assert updated_res.status == "valid"
    assert updated_res.device is not None
    assert updated_res.device.last_seen_at == 1_700_000_050

    assert store.revoke_device(created.id, now=1_700_000_100) is True
    assert store.revoke_device(created.id, now=1_700_000_120) is False

    revoked_res = store.verify_token(raw_token)
    assert revoked_res.status == "revoked"
    assert revoked_res.device is not None
    assert revoked_res.device.is_revoked is True
    assert revoked_res.device.revoked_at == 1_700_000_100


def test_device_store_rejects_blank_name_or_token(tmp_path: Path) -> None:
    store = DeviceStore(tmp_path / "devices.db")

    with pytest.raises(ValueError):
        store.create_device("   ", generate_device_token())

    with pytest.raises(ValueError):
        store.create_device("iPhone", "   ")


def test_pairing_manager_pin_claim_is_single_use() -> None:
    clock = FakeClock()
    manager = PairingManager(clock=clock)

    session = manager.create_session()
    assert len(session.pin) == 6
    assert session.pin.isdigit()
    assert len(session.qr_code) >= 22  # 128-bit base64url is 22 chars
    assert manager.get_active_session() == session

    first = manager.claim(credential=session.pin, mode="pin", client_ip="192.168.1.20")
    assert first.status == "ok"
    assert first.retry_after is None
    assert manager.get_active_session() is None

    # Replaying the same PIN or QR code must fail
    replay_pin = manager.claim(credential=session.pin, mode="pin", client_ip="192.168.1.20")
    assert replay_pin.status == "invalid"

    replay_qr = manager.claim(credential=session.qr_code, mode="qr", client_ip="192.168.1.21")
    assert replay_qr.status == "invalid"


def test_pairing_manager_qr_claim_is_single_use() -> None:
    clock = FakeClock()
    manager = PairingManager(clock=clock)

    session = manager.create_session()
    claimed = manager.claim(credential=session.qr_code, mode="qr", client_ip="192.168.1.25")
    assert claimed.status == "ok"

    replay = manager.claim(credential=session.qr_code, mode="qr", client_ip="192.168.1.25")
    assert replay.status == "invalid"


def test_pairing_manager_expires_session_after_ttl() -> None:
    clock = FakeClock()
    manager = PairingManager(ttl_seconds=120, clock=clock)

    session = manager.create_session()
    clock.advance(119.9)
    assert manager.get_active_session() == session

    clock.advance(0.1)
    assert manager.get_active_session() is None

    expired = manager.claim(credential=session.pin, mode="pin", client_ip="192.168.1.30")
    assert expired.status == "expired"


def test_pairing_manager_rate_limits_sixth_failed_attempt_per_ip() -> None:
    clock = FakeClock()
    manager = PairingManager(
        ttl_seconds=120,
        max_failed_attempts=5,
        rate_limit_window_seconds=60,
        clock=clock,
    )
    session = manager.create_session()
    wrong_pin = "000000" if session.pin != "000000" else "999999"

    for _ in range(5):
        res = manager.claim(credential=wrong_pin, mode="pin", client_ip="192.168.1.40")
        assert res.status == "invalid"
        assert res.retry_after is None

    # 6th attempt within 60s must be rate-limited even if the valid PIN is supplied
    blocked = manager.claim(credential=session.pin, mode="pin", client_ip="192.168.1.40")
    assert blocked.status == "rate_limited"
    assert blocked.retry_after is not None
    assert 1 <= blocked.retry_after <= 60

    # Rate limiting is per IP: another LAN client can still claim the valid session
    other_ip = manager.claim(credential=session.pin, mode="pin", client_ip="192.168.1.41")
    assert other_ip.status == "ok"

    # Once the 60s window expires, the first IP is unblocked
    fresh_session = manager.create_session()
    clock.advance(60.1)
    unblocked = manager.claim(credential=fresh_session.pin, mode="pin", client_ip="192.168.1.40")
    assert unblocked.status == "ok"


def test_m1_protocol_schemas_validate_and_reject_bad_payloads() -> None:
    auth = AuthMsg.model_validate({"t": "auth", "token": "tok_123", "v": 1})
    assert auth.token == "tok_123"
    assert auth.v == 1

    move = MouseMoveMsg.model_validate({"t": "m_move", "dx": 12.5, "dy": -4.0})
    assert (move.dx, move.dy) == (12.5, -4.0)

    btn = MouseBtnMsg.model_validate({"t": "m_btn", "btn": "left", "act": "click"})
    assert (btn.btn, btn.act) == ("left", "click")

    scroll = MouseScrollMsg.model_validate({"t": "m_scroll", "dx": 0, "dy": -120})
    assert (scroll.dx, scroll.dy) == (0.0, -120.0)

    req = PairClaimRequest.model_validate({"credential": "123456", "mode": "pin"})
    assert req.device_name == "iPhone"

    with pytest.raises(ValidationError):
        MouseMoveMsg.model_validate({"t": "m_move", "dx": float("nan"), "dy": 0})

    with pytest.raises(ValidationError):
        MouseBtnMsg.model_validate({"t": "m_btn", "btn": "extra", "act": "click"})

    with pytest.raises(ValidationError):
        AuthMsg.model_validate({"t": "auth", "token": "abc", "v": 1, "extra_field": True})


def test_pair_claim_endpoint_pin_success_persists_hash_and_rejects_replay(tmp_path: Path) -> None:
    clock = FakeClock()
    manager = PairingManager(clock=clock)
    session = manager.create_session()
    app = create_app(
        data_dir=tmp_path,
        static_dir=tmp_path / "missing_static",
        pairing_manager=manager,
    )

    with TestClient(app, client=("192.168.1.50", 50000)) as client:
        resp = client.post(
            "/api/v1/pair/claim",
            json={"credential": session.pin, "mode": "pin", "device_name": "My iPhone"},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["device_id"]
        assert len(body["device_token"]) >= 32
        assert body["host"]["host_id"] == app.state.config.host_id
        assert body["host"]["host_name"] == app.state.config.host_name
        assert body["host"]["port"] == app.state.config.port
        assert body["host"]["mdns"].endswith(".local")
        assert body["host"]["ip"]

        # Token must be persisted as SHA-256 hash and verifiable in DeviceStore
        verified = app.state.device_store.verify_token(body["device_token"])
        assert verified.status == "valid"
        assert verified.device is not None
        assert verified.device.id == body["device_id"]
        assert verified.device.name == "My iPhone"

        # Single-use replay must fail with 401
        replay = client.post(
            "/api/v1/pair/claim",
            json={"credential": session.pin, "mode": "pin", "device_name": "My iPhone"},
        )
        assert replay.status_code == 401


def test_pair_claim_endpoint_qr_and_expiry_and_rate_limit(tmp_path: Path) -> None:
    clock = FakeClock()
    manager = PairingManager(
        ttl_seconds=120,
        max_failed_attempts=5,
        rate_limit_window_seconds=60,
        clock=clock,
    )
    app = create_app(
        data_dir=tmp_path,
        static_dir=tmp_path / "missing_static",
        pairing_manager=manager,
    )

    with TestClient(app, client=("192.168.1.60", 50000)) as client:
        qr_session = manager.create_session()
        ok_resp = client.post(
            "/api/v1/pair/claim",
            json={"credential": qr_session.qr_code, "mode": "qr", "device_name": "Safari QR"},
        )
        assert ok_resp.status_code == 200

        # Expired session -> 401
        expiring = manager.create_session()
        clock.advance(121)
        exp_resp = client.post(
            "/api/v1/pair/claim",
            json={"credential": expiring.pin, "mode": "pin", "device_name": "Late iPhone"},
        )
        assert exp_resp.status_code == 401

        # 4 more invalid attempts (total 5 failures in window) -> 401, then 6th -> 429
        fresh = manager.create_session()
        wrong_pin = "000000" if fresh.pin != "000000" else "999999"
        for _ in range(4):
            bad_resp = client.post(
                "/api/v1/pair/claim",
                json={"credential": wrong_pin, "mode": "pin", "device_name": "Brute"},
            )
            assert bad_resp.status_code == 401

        rate_limited = client.post(
            "/api/v1/pair/claim",
            json={"credential": fresh.pin, "mode": "pin", "device_name": "Brute"},
        )
        assert rate_limited.status_code == 429
        assert "retry-after" in rate_limited.headers
        assert int(rate_limited.headers["retry-after"]) >= 1
        assert rate_limited.json()["retry_after"] == int(rate_limited.headers["retry-after"])


def test_pair_claim_cors_preflight_and_cross_origin_info_handoff(tmp_path: Path) -> None:
    clock = FakeClock()
    manager = PairingManager(
        ttl_seconds=120,
        max_failed_attempts=2,
        rate_limit_window_seconds=60,
        clock=clock,
    )
    app = create_app(
        data_dir=tmp_path,
        static_dir=tmp_path / "missing_static",
        pairing_manager=manager,
    )
    origin = "http://192.168.1.10:8765"

    with TestClient(app, client=("192.168.1.70", 50000)) as client:
        # Preflight OPTIONS /api/v1/pair/claim
        preflight = client.options(
            "/api/v1/pair/claim",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        )
        assert preflight.status_code == 200
        assert preflight.headers.get("access-control-allow-origin") == "*"
        assert "POST" in preflight.headers.get("access-control-allow-methods", "")
        assert "content-type" in preflight.headers.get("access-control-allow-headers", "").lower()

        # Cross-origin claim succeeds with CORS header and yields a token valid for /api/v1/info
        session = manager.create_session()
        claim_resp = client.post(
            "/api/v1/pair/claim",
            headers={"Origin": origin},
            json={"credential": session.pin, "mode": "pin", "device_name": "PC1 PWA"},
        )
        assert claim_resp.status_code == 200
        assert claim_resp.headers.get("access-control-allow-origin") == "*"
        claim_body = claim_resp.json()

        info_resp = client.get(
            "/api/v1/info",
            headers={
                "Origin": origin,
                "Authorization": f"Bearer {claim_body['device_token']}",
            },
        )
        assert info_resp.status_code == 200
        assert info_resp.headers.get("access-control-allow-origin") == "*"
        info_body = info_resp.json()
        assert info_body["host_id"] == claim_body["host"]["host_id"]
        assert info_body["host_name"] == claim_body["host"]["host_name"]
        assert info_body["mdns"] == claim_body["host"]["mdns"]
        assert info_body["port"] == claim_body["host"]["port"]
        assert info_body["capabilities"] == ["input", "audio", "power"]

        # Cross-origin 401 and 429 preserve CORS headers and expose Retry-After
        fresh = manager.create_session()
        wrong_pin = "000000" if fresh.pin != "000000" else "999999"
        for _ in range(2):
            bad = client.post(
                "/api/v1/pair/claim",
                headers={"Origin": origin},
                json={"credential": wrong_pin, "mode": "pin", "device_name": "PC1 PWA"},
            )
            assert bad.status_code == 401
            assert bad.headers.get("access-control-allow-origin") == "*"

        limited = client.post(
            "/api/v1/pair/claim",
            headers={"Origin": origin},
            json={"credential": fresh.pin, "mode": "pin", "device_name": "PC1 PWA"},
        )
        assert limited.status_code == 429
        assert limited.headers.get("access-control-allow-origin") == "*"
        assert "retry-after" in limited.headers.get("access-control-expose-headers", "").lower()
        assert int(limited.headers["retry-after"]) >= 1
