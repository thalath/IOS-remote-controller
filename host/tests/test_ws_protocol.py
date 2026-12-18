"""Integration tests for authenticated WS /ws/v1 handshake, M1/M2 routing, and audio sync."""

from __future__ import annotations

import threading
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from starlette.websockets import WebSocketDisconnect

from universal_remote.config import HostConfig, load_config, save_config
from universal_remote.connection_manager import ConnectionManager
from universal_remote.drivers.base import (
    AudioDriver,
    InputDriver,
    NoopAudioDriver,
    PowerDriver,
)
from universal_remote.protocol import (
    KeyPressMsg,
    KeyTextMsg,
    MediaMsg,
    PowerAckMsg,
    PowerMsg,
    StateMsg,
    VolumeSetMsg,
    WindowMsg,
)
from universal_remote.server import create_app, revoke_device_live_sync
from universal_remote.storage import DeviceStore, generate_device_token


class RecordingInputDriver(InputDriver):
    """Records all InputDriver calls for deterministic assertion in tests."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, tuple[object, ...]]] = []

    def move_rel(self, dx: int, dy: int) -> None:
        self.calls.append(("move_rel", (dx, dy)))

    def mouse_button(self, btn: str, act: str) -> None:
        self.calls.append(("mouse_button", (btn, act)))

    def scroll(self, dx: int, dy: int) -> None:
        self.calls.append(("scroll", (dx, dy)))

    def type_text(self, text: str) -> None:
        self.calls.append(("type_text", (text,)))

    def press_key(self, key: str, mods: list[str] | None = None) -> None:
        self.calls.append(("press_key", (key, list(mods or []))))

    def media_key(self, cmd: str) -> None:
        self.calls.append(("media_key", (cmd,)))

    def window_action(self, cmd: str) -> None:
        self.calls.append(("window_action", (cmd,)))

    def release_held_keys(self) -> None:
        self.calls.append(("release_held_keys", ()))


class RecordingAudioDriver(AudioDriver):
    """Thread-safe mock AudioDriver supporting simulated external PC audio changes."""

    def __init__(self, initial_volume: int = 50, initial_mute: bool = False) -> None:
        self._lock = threading.Lock()
        self._volume = initial_volume
        self._mute = initial_mute
        self.calls: list[tuple[str, tuple[object, ...]]] = []
        self.closed = False

    def get_state(self) -> tuple[int, bool]:
        with self._lock:
            return (self._volume, self._mute)

    def set_volume(self, level: int) -> None:
        with self._lock:
            self._volume = max(0, min(100, int(level)))
            self.calls.append(("set_volume", (self._volume,)))

    def set_mute(self, mute: bool) -> None:
        with self._lock:
            self._mute = bool(mute)
            self.calls.append(("set_mute", (self._mute,)))

    def set_external_state(self, volume: int, mute: bool) -> None:
        """Simulate external OS volume/mute key press on the PC."""
        with self._lock:
            self._volume = max(0, min(100, int(volume)))
            self._mute = bool(mute)

    def close(self) -> None:
        self.closed = True


class RecordingPowerDriver(PowerDriver):
    """Records PowerDriver calls and optionally simulates failures or callbacks."""

    def __init__(self, *, fail_on: set[str] | None = None) -> None:
        self.calls: list[str] = []
        self._fail_on = set(fail_on or ())

    def lock(self) -> None:
        self.calls.append("lock")
        if "lock" in self._fail_on:
            raise OSError("Simulated lock failure")

    def sleep(self) -> None:
        self.calls.append("sleep")
        if "sleep" in self._fail_on:
            raise OSError("Simulated sleep failure")

    def shutdown(self) -> None:
        self.calls.append("shutdown")
        if "shutdown" in self._fail_on:
            raise OSError("Simulated shutdown failure")


class FakeSocket:
    """Minimal WebSocket double for testing ConnectionManager broadcast and close."""

    def __init__(self, *, fail_send: bool = False, fail_close: bool = False) -> None:
        self.fail_send = fail_send
        self.fail_close = fail_close
        self.sent: list[dict[str, Any]] = []
        self.closed_with: list[tuple[int, str]] = []

    async def send_json(self, payload: dict[str, Any]) -> None:
        if self.fail_send:
            raise RuntimeError("Simulated broken WebSocket")
        self.sent.append(payload)

    async def close(self, code: int = 1000, reason: str = "") -> None:
        self.closed_with.append((code, reason))
        if self.fail_close:
            raise RuntimeError("Simulated broken WebSocket close")


def test_host_config_media_seek_mode_defaults_and_persists(tmp_path: Path) -> None:
    default_cfg = load_config(tmp_path)
    assert default_cfg.media_seek_mode == "arrows"

    updated = HostConfig(
        host_id=default_cfg.host_id,
        host_name=default_cfg.host_name,
        media_seek_mode="jl",
    )
    save_config(updated, tmp_path)
    reloaded = load_config(tmp_path)
    assert reloaded.media_seek_mode == "jl"

    with pytest.raises(ValidationError):
        HostConfig(media_seek_mode="invalid")  # type: ignore[arg-type]


def test_m2_protocol_schemas_validate_and_reject_invalid_payloads() -> None:
    assert KeyTextMsg.model_validate({"t": "k_text", "text": "hello 🌍"}).text == "hello 🌍"
    key_msg = KeyPressMsg.model_validate({"t": "k_key", "key": "C", "mods": ["ctrl", "shift"]})
    assert key_msg.key == "c"
    assert key_msg.mods == ["ctrl", "shift"]
    assert MediaMsg.model_validate({"t": "media", "cmd": "play_pause"}).cmd == "play_pause"
    assert VolumeSetMsg.model_validate({"t": "vol_set", "level": 65}).level == 65
    assert VolumeSetMsg.model_validate({"t": "vol_set", "mute": True}).mute is True
    assert StateMsg(host="DeskPC", vol=55, mute=False).model_dump() == {
        "t": "state",
        "host": "DeskPC",
        "vol": 55,
        "mute": False,
    }

    with pytest.raises(ValidationError):
        KeyTextMsg.model_validate({"t": "k_text", "text": ""})
    with pytest.raises(ValidationError):
        KeyPressMsg.model_validate({"t": "k_key", "key": "unsupported_key"})
    with pytest.raises(ValidationError):
        KeyPressMsg.model_validate({"t": "k_key", "key": "a", "mods": ["meta"]})
    with pytest.raises(ValidationError):
        MediaMsg.model_validate({"t": "media", "cmd": "eject"})
    with pytest.raises(ValidationError):
        VolumeSetMsg.model_validate({"t": "vol_set"})
    with pytest.raises(ValidationError):
        VolumeSetMsg.model_validate({"t": "vol_set", "level": 101})
    with pytest.raises(ValidationError):
        VolumeSetMsg.model_validate({"t": "vol_set", "level": -1})


async def test_connection_manager_broadcasts_resiliently_and_drops_dead_sockets() -> None:
    manager = ConnectionManager()
    healthy = FakeSocket()
    broken = FakeSocket(fail_send=True)

    manager.register("dev-1", healthy)  # type: ignore[arg-type]
    manager.register("dev-2", broken)  # type: ignore[arg-type]
    assert manager.active_count() == 2

    payload = {"t": "state", "host": "DeskPC", "vol": 70, "mute": False}
    await manager.broadcast_json(payload)

    assert healthy.sent == [payload]
    assert manager.active_count() == 1
    assert manager.active_device_ids() == {"dev-1"}

    manager.unregister("dev-1", healthy)  # type: ignore[arg-type]
    assert manager.active_count() == 0


def test_ws_rejects_unauthenticated_control_message_with_4001(tmp_path: Path) -> None:
    driver = RecordingInputDriver()
    app = create_app(
        data_dir=tmp_path,
        static_dir=tmp_path / "missing_static",
        input_driver=driver,
        audio_driver=NoopAudioDriver(),
    )

    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        with client.websocket_connect("/ws/v1") as ws:
            ws.send_json({"t": "m_move", "dx": 10, "dy": -5})
            with pytest.raises(WebSocketDisconnect) as exc_info:
                ws.receive_json()

    assert exc_info.value.code == 4001
    assert driver.calls == []


def test_ws_rejects_unknown_token_and_bad_version_with_4001(tmp_path: Path) -> None:
    driver = RecordingInputDriver()
    app = create_app(
        data_dir=tmp_path,
        static_dir=tmp_path / "missing_static",
        input_driver=driver,
        audio_driver=NoopAudioDriver(),
    )

    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        raw_token = generate_device_token()
        app.state.device_store.create_device("iPhone", raw_token)

        with client.websocket_connect("/ws/v1") as ws:
            ws.send_json({"t": "auth", "token": "wrong-token", "v": 1})
            with pytest.raises(WebSocketDisconnect) as unknown_exc:
                ws.receive_json()
        assert unknown_exc.value.code == 4001

        with client.websocket_connect("/ws/v1") as ws:
            ws.send_json({"t": "auth", "token": raw_token, "v": 99})
            with pytest.raises(WebSocketDisconnect) as version_exc:
                ws.receive_json()
        assert version_exc.value.code == 4001


def test_ws_rejects_auth_timeout_with_4001(tmp_path: Path) -> None:
    driver = RecordingInputDriver()
    app = create_app(
        data_dir=tmp_path,
        static_dir=tmp_path / "missing_static",
        input_driver=driver,
        audio_driver=NoopAudioDriver(),
        auth_timeout_seconds=0.05,
    )

    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        with client.websocket_connect("/ws/v1") as ws:
            with pytest.raises(WebSocketDisconnect) as exc_info:
                ws.receive_json()

    assert exc_info.value.code == 4001
    assert driver.calls == []


def test_ws_rejects_revoked_token_with_4003(tmp_path: Path) -> None:
    driver = RecordingInputDriver()
    app = create_app(
        data_dir=tmp_path,
        static_dir=tmp_path / "missing_static",
        input_driver=driver,
        audio_driver=NoopAudioDriver(),
    )

    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        raw_token = generate_device_token()
        device = app.state.device_store.create_device("Old iPhone", raw_token)
        assert app.state.device_store.revoke_device(device.id) is True

        with client.websocket_connect("/ws/v1") as ws:
            ws.send_json({"t": "auth", "token": raw_token, "v": 1})
            with pytest.raises(WebSocketDisconnect) as exc_info:
                ws.receive_json()

    assert exc_info.value.code == 4003
    assert driver.calls == []


def test_ws_authenticates_pushes_state_routes_m1_m2_commands_and_releases_keys(
    tmp_path: Path,
) -> None:
    input_driver = RecordingInputDriver()
    audio_driver = RecordingAudioDriver(initial_volume=62, initial_mute=False)
    app = create_app(
        data_dir=tmp_path,
        static_dir=tmp_path / "missing_static",
        input_driver=input_driver,
        audio_driver=audio_driver,
        audio_poll_interval_seconds=10.0,
    )

    with TestClient(app, client=("192.168.1.50", 50000)) as client:
        raw_token = generate_device_token()
        device = app.state.device_store.create_device("iPhone 15", raw_token)
        assert device.last_seen_at is None

        with client.websocket_connect("/ws/v1") as ws:
            ws.send_json({"t": "auth", "token": raw_token, "v": 1})
            auth_ok = ws.receive_json()
            assert auth_ok["t"] == "auth_ok"
            assert auth_ok["host_name"] == app.state.config.host_name
            assert auth_ok["os"] in {"windows", "macos", "linux"}

            # Initial audio state pushed immediately after auth_ok
            initial_state = ws.receive_json()
            assert initial_state == {
                "t": "state",
                "host": app.state.config.host_name,
                "vol": 62,
                "mute": False,
            }

            ws.send_json({"t": "m_move", "dx": 12.6, "dy": -4.2})
            ws.send_json({"t": "m_btn", "btn": "left", "act": "down"})
            ws.send_json({"t": "m_scroll", "dx": 10.4, "dy": -120.0})
            ws.send_json({"t": "k_text", "text": "hello world"})
            ws.send_json({"t": "k_key", "key": "c", "mods": ["ctrl"]})
            ws.send_json({"t": "media", "cmd": "play_pause"})
            ws.send_json({"t": "media", "cmd": "seek_fwd"})

            # vol_set updates audio driver and broadcasts fresh state
            ws.send_json({"t": "vol_set", "level": 80})
            assert ws.receive_json() == {
                "t": "state",
                "host": app.state.config.host_name,
                "vol": 80,
                "mute": False,
            }

            ws.send_json({"t": "vol_set", "mute": True})
            assert ws.receive_json() == {
                "t": "state",
                "host": app.state.config.host_name,
                "vol": 80,
                "mute": True,
            }

            # Invalid vol_set (missing both level and mute) returns structured error
            ws.send_json({"t": "vol_set"})
            err = ws.receive_json()
            assert err["t"] == "error"
            assert err["code"] == "invalid_message"

            ws.send_json({"t": "ping", "ts": 1734500000555})
            assert ws.receive_json() == {"t": "pong", "ts": 1734500000555}

        verified = app.state.device_store.verify_token(raw_token)
        assert verified.device is not None
        assert verified.device.last_seen_at is not None

    assert input_driver.calls == [
        ("move_rel", (13, -4)),
        ("mouse_button", ("left", "down")),
        ("scroll", (10, -120)),
        ("type_text", ("hello world",)),
        ("press_key", ("c", ["ctrl"])),
        ("media_key", ("play_pause",)),
        ("media_key", ("seek_fwd",)),
        ("release_held_keys", ()),
    ]
    assert audio_driver.calls == [
        ("set_volume", (80,)),
        ("set_mute", (True,)),
    ]
    # Caller-injected audio_driver is owned by caller, not closed by app lifespan
    assert audio_driver.closed is False


def test_ws_broadcasts_external_audio_change_and_vol_set_to_multiple_clients(
    tmp_path: Path,
) -> None:
    audio_driver = RecordingAudioDriver(initial_volume=30, initial_mute=False)
    app = create_app(
        data_dir=tmp_path,
        static_dir=tmp_path / "missing_static",
        input_driver=RecordingInputDriver(),
        audio_driver=audio_driver,
        audio_poll_interval_seconds=0.02,
    )

    with TestClient(app, client=("192.168.1.50", 50000)) as client:
        token_a = generate_device_token()
        token_b = generate_device_token()
        app.state.device_store.create_device("iPhone A", token_a)
        app.state.device_store.create_device("iPhone B", token_b)

        with (
            client.websocket_connect("/ws/v1") as ws_a,
            client.websocket_connect("/ws/v1") as ws_b,
        ):
            ws_a.send_json({"t": "auth", "token": token_a, "v": 1})
            assert ws_a.receive_json()["t"] == "auth_ok"
            assert ws_a.receive_json()["vol"] == 30

            ws_b.send_json({"t": "auth", "token": token_b, "v": 1})
            assert ws_b.receive_json()["t"] == "auth_ok"
            assert ws_b.receive_json()["vol"] == 30

            # Client A changes volume -> both A and B receive state broadcast
            ws_a.send_json({"t": "vol_set", "level": 45, "mute": False})
            expected_client_update = {
                "t": "state",
                "host": app.state.config.host_name,
                "vol": 45,
                "mute": False,
            }
            assert ws_a.receive_json() == expected_client_update
            assert ws_b.receive_json() == expected_client_update

            # External PC volume key press -> poller broadcasts to both A and B
            audio_driver.set_external_state(volume=90, mute=True)
            expected_external = {
                "t": "state",
                "host": app.state.config.host_name,
                "vol": 90,
                "mute": True,
            }
            assert ws_a.receive_json() == expected_external
            assert ws_b.receive_json() == expected_external


def test_ws_ping_heartbeat_updates_last_seen_at(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    audio_driver = RecordingAudioDriver(initial_volume=20, initial_mute=False)
    app = create_app(
        data_dir=tmp_path,
        static_dir=tmp_path / "missing_static",
        input_driver=RecordingInputDriver(),
        audio_driver=audio_driver,
        audio_poll_interval_seconds=10.0,
    )

    now_value = [1_700_000_100.0]
    monkeypatch.setattr(time, "time", lambda: now_value[0])

    with TestClient(app, client=("192.168.1.50", 50000)) as client:
        raw_token = generate_device_token()
        app.state.device_store.create_device("iPhone Heartbeat", raw_token)

        with client.websocket_connect("/ws/v1") as ws:
            ws.send_json({"t": "auth", "token": raw_token, "v": 1})
            assert ws.receive_json()["t"] == "auth_ok"
            assert ws.receive_json()["t"] == "state"

            after_auth = app.state.device_store.verify_token(raw_token)
            assert after_auth.device is not None
            assert after_auth.device.last_seen_at == 1_700_000_100

            now_value[0] = 1_700_000_250.0
            ws.send_json({"t": "ping", "ts": 1734500001234})
            assert ws.receive_json() == {"t": "pong", "ts": 1734500001234}

            after_ping = app.state.device_store.verify_token(raw_token)
            assert after_ping.device is not None
            assert after_ping.device.last_seen_at == 1_700_000_250


def test_m3_protocol_schema_validation_window_and_power() -> None:
    assert WindowMsg.model_validate({"t": "window", "cmd": "alt_tab_start"}).cmd == "alt_tab_start"
    assert WindowMsg.model_validate({"t": "window", "cmd": "fullscreen"}).cmd == "fullscreen"
    assert PowerMsg.model_validate({"t": "power", "cmd": "lock"}).cmd == "lock"
    assert PowerAckMsg(cmd="shutdown").model_dump() == {"t": "power_ack", "cmd": "shutdown"}

    with pytest.raises(ValidationError):
        WindowMsg.model_validate({"t": "window", "cmd": "minimize_all"})

    with pytest.raises(ValidationError):
        PowerMsg.model_validate({"t": "power", "cmd": "reboot"})

    with pytest.raises(ValidationError):
        PowerMsg.model_validate({"t": "power", "cmd": "lock", "extra": True})


def test_device_store_list_active_devices_orders_by_recent_and_excludes_revoked(
    tmp_path: Path,
) -> None:
    store = DeviceStore(tmp_path / "devices.db")
    older = store.create_device("Old iPhone", generate_device_token(), now=100)
    newer = store.create_device("New iPhone", generate_device_token(), now=200)
    revoked = store.create_device("Lost iPhone", generate_device_token(), now=300)
    store.revoke_device(revoked.id, now=350)

    # Without last_seen_at, newer created_at comes first
    active = store.list_active_devices()
    assert [d.id for d in active] == [newer.id, older.id]

    # Updating last_seen_at on older moves it to the top
    store.touch_last_seen(older.id, now=400)
    active_after_seen = store.list_active_devices()
    assert [d.id for d in active_after_seen] == [older.id, newer.id]
    assert all(not d.is_revoked for d in active_after_seen)


async def test_connection_manager_observers_and_close_device_revocation() -> None:
    manager = ConnectionManager()
    observed_counts: list[int] = []

    def broken_observer(_count: int) -> None:
        raise RuntimeError("UI callback error should not break ConnectionManager")

    manager.add_observer(observed_counts.append)
    manager.add_observer(broken_observer)

    ws_a1 = FakeSocket()
    ws_a2 = FakeSocket(fail_close=True)
    ws_b = FakeSocket()

    manager.register("dev-a", ws_a1)  # type: ignore[arg-type]
    manager.register("dev-a", ws_a1)  # type: ignore[arg-type]  # duplicate is a no-op
    manager.register("dev-a", ws_a2)  # type: ignore[arg-type]
    manager.register("dev-b", ws_b)  # type: ignore[arg-type]

    assert observed_counts == [1, 2, 3]

    closed = await manager.close_device("dev-a", code=4003, reason="revoked")
    assert closed == 2
    assert ws_a1.closed_with == [(4003, "revoked")]
    assert ws_a2.closed_with == [(4003, "revoked")]
    assert ws_b.closed_with == []
    assert manager.active_count() == 1
    assert manager.active_device_ids() == {"dev-b"}
    assert observed_counts == [1, 2, 3, 1]

    # Closing an unknown/already-closed device is a no-op
    assert await manager.close_device("dev-a") == 0
    assert observed_counts == [1, 2, 3, 1]

    manager.remove_observer(observed_counts.append)
    manager.unregister("dev-b", ws_b)  # type: ignore[arg-type]
    assert observed_counts == [1, 2, 3, 1]


def test_ws_routes_window_and_power_commands_with_power_ack(tmp_path: Path) -> None:
    input_driver = RecordingInputDriver()
    power_driver = RecordingPowerDriver()
    app = create_app(
        data_dir=tmp_path,
        static_dir=tmp_path / "missing_static",
        input_driver=input_driver,
        audio_driver=NoopAudioDriver(initial_volume=50, initial_mute=False),
        power_driver=power_driver,
        audio_poll_interval_seconds=10.0,
    )

    with TestClient(app, client=("192.168.1.50", 50000)) as client:
        raw_token = generate_device_token()
        app.state.device_store.create_device("Couch iPhone", raw_token)

        with client.websocket_connect("/ws/v1") as ws:
            ws.send_json({"t": "auth", "token": raw_token, "v": 1})
            assert ws.receive_json()["t"] == "auth_ok"
            assert ws.receive_json()["t"] == "state"

            ws.send_json({"t": "window", "cmd": "alt_tab_start"})
            ws.send_json({"t": "window", "cmd": "alt_tab_next"})
            ws.send_json({"t": "window", "cmd": "alt_tab_commit"})
            ws.send_json({"t": "window", "cmd": "show_desktop"})
            ws.send_json({"t": "window", "cmd": "close_window"})
            ws.send_json({"t": "window", "cmd": "fullscreen"})

            # Invalid window command returns structured error
            ws.send_json({"t": "window", "cmd": "bad_cmd"})
            err = ws.receive_json()
            assert err["t"] == "error"
            assert err["code"] == "invalid_message"

            # Power commands send power_ack before executing power_driver
            for cmd in ("lock", "sleep", "shutdown"):
                ws.send_json({"t": "power", "cmd": cmd})
                ack = ws.receive_json()
                assert ack == {"t": "power_ack", "cmd": cmd}

            # Invalid power command rejected
            ws.send_json({"t": "power", "cmd": "format_disk"})
            err_power = ws.receive_json()
            assert err_power["t"] == "error"
            assert err_power["code"] == "invalid_message"

            # Sync barrier via ping so all commands complete before closing
            ws.send_json({"t": "ping", "ts": 1})
            assert ws.receive_json() == {"t": "pong", "ts": 1}

    assert input_driver.calls == [
        ("window_action", ("alt_tab_start",)),
        ("window_action", ("alt_tab_next",)),
        ("window_action", ("alt_tab_commit",)),
        ("window_action", ("show_desktop",)),
        ("window_action", ("close_window",)),
        ("window_action", ("fullscreen",)),
        ("release_held_keys", ()),
    ]
    assert power_driver.calls == ["lock", "sleep", "shutdown"]


def test_ws_alt_tab_safety_timer_auto_releases_and_cancels_on_commit_or_disconnect(
    tmp_path: Path,
) -> None:
    input_driver = RecordingInputDriver()
    app = create_app(
        data_dir=tmp_path,
        static_dir=tmp_path / "missing_static",
        input_driver=input_driver,
        audio_driver=NoopAudioDriver(),
        power_driver=RecordingPowerDriver(),
        audio_poll_interval_seconds=10.0,
        alt_tab_timeout_seconds=0.05,
    )

    with TestClient(app, client=("192.168.1.50", 50000)) as client:
        raw_token = generate_device_token()
        app.state.device_store.create_device("Timer iPhone", raw_token)

        # Case 1: Inactivity after alt_tab_start auto-calls release_held_keys()
        with client.websocket_connect("/ws/v1") as ws:
            ws.send_json({"t": "auth", "token": raw_token, "v": 1})
            assert ws.receive_json()["t"] == "auth_ok"
            assert ws.receive_json()["t"] == "state"

            ws.send_json({"t": "window", "cmd": "alt_tab_start"})
            ws.send_json({"t": "ping", "ts": 1})
            assert ws.receive_json() == {"t": "pong", "ts": 1}

            # Wait for 50ms safety timer to fire while still connected
            deadline = time.monotonic() + 1.0
            while ("release_held_keys", ()) not in input_driver.calls:
                assert time.monotonic() < deadline, "Alt+Tab safety timer did not fire"
                time.sleep(0.01)

            # Case 2: alt_tab_commit cancels timer so no extra timeout release fires
            input_driver.calls.clear()
            ws.send_json({"t": "window", "cmd": "alt_tab_start"})
            ws.send_json({"t": "window", "cmd": "alt_tab_commit"})
            ws.send_json({"t": "ping", "ts": 2})
            assert ws.receive_json() == {"t": "pong", "ts": 2}
            time.sleep(0.1)
            assert ("release_held_keys", ()) not in input_driver.calls

        # Case 3: Disconnect immediately releases held keys and cancels pending timer
        input_driver.calls.clear()
        with client.websocket_connect("/ws/v1") as ws:
            ws.send_json({"t": "auth", "token": raw_token, "v": 1})
            assert ws.receive_json()["t"] == "auth_ok"
            assert ws.receive_json()["t"] == "state"
            ws.send_json({"t": "window", "cmd": "alt_tab_start"})
            ws.send_json({"t": "ping", "ts": 3})
            assert ws.receive_json() == {"t": "pong", "ts": 3}

        # Disconnect releases once; waiting past timeout must NOT trigger a second release
        assert input_driver.calls.count(("release_held_keys", ())) == 1
        time.sleep(0.1)
        assert input_driver.calls.count(("release_held_keys", ())) == 1


def test_revoke_device_live_terminates_active_socket_with_4003_and_blocks_reconnect(
    tmp_path: Path,
) -> None:
    app = create_app(
        data_dir=tmp_path,
        static_dir=tmp_path / "missing_static",
        input_driver=RecordingInputDriver(),
        audio_driver=NoopAudioDriver(),
        power_driver=RecordingPowerDriver(),
        audio_poll_interval_seconds=10.0,
    )

    with TestClient(app, client=("192.168.1.50", 50000)) as client:
        token_a = generate_device_token()
        token_b = generate_device_token()
        dev_a = app.state.device_store.create_device("Phone A", token_a)
        dev_b = app.state.device_store.create_device("Phone B", token_b)

        with (
            client.websocket_connect("/ws/v1") as ws_a,
            client.websocket_connect("/ws/v1") as ws_b,
        ):
            ws_a.send_json({"t": "auth", "token": token_a, "v": 1})
            assert ws_a.receive_json()["t"] == "auth_ok"
            assert ws_a.receive_json()["t"] == "state"

            ws_b.send_json({"t": "auth", "token": token_b, "v": 1})
            assert ws_b.receive_json()["t"] == "auth_ok"
            assert ws_b.receive_json()["t"] == "state"

            assert app.state.connection_manager.active_count() == 2

            # Revoke device A live from caller thread -> immediately closes ws_a with 4003
            revoked = revoke_device_live_sync(app, dev_a.id)
            assert revoked is True

            with pytest.raises(WebSocketDisconnect) as exc_info:
                ws_a.receive_json()
            assert exc_info.value.code == 4003

            # Device B remains connected and responsive
            ws_b.send_json({"t": "ping", "ts": 999})
            assert ws_b.receive_json() == {"t": "pong", "ts": 999}
            assert app.state.connection_manager.active_device_ids() == {dev_b.id}

        # Active devices list no longer contains dev_a
        assert [d.id for d in app.state.device_store.list_active_devices()] == [dev_b.id]

        # Reconnect attempt with revoked token_a is rejected with 4003
        with client.websocket_connect("/ws/v1") as ws_retry:
            ws_retry.send_json({"t": "auth", "token": token_a, "v": 1})
            with pytest.raises(WebSocketDisconnect) as retry_exc:
                ws_retry.receive_json()
            assert retry_exc.value.code == 4003
