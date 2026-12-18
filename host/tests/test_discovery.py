"""Unit and integration tests for Zeroconf mDNS discovery and editable HostConfig."""

from __future__ import annotations

import socket
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from universal_remote.config import HostConfig, load_config, save_config
from universal_remote.discovery import (
    MDNS_SERVICE_TYPE,
    MdnsAdvertiser,
    NoopMdnsAdvertiser,
    format_mdns_hostname,
    format_mdns_slug,
)
from universal_remote.drivers.base import NoopAudioDriver, NoopInputDriver, NoopPowerDriver
from universal_remote.server import create_app


class FakeZeroconf:
    """In-memory stand-in for zeroconf.Zeroconf avoiding real UDP multicast I/O."""

    def __init__(
        self,
        *,
        fail_register: bool = False,
        fail_unregister: bool = False,
        fail_close: bool = False,
    ) -> None:
        self.fail_register = fail_register
        self.fail_unregister = fail_unregister
        self.fail_close = fail_close
        self.registered: list[Any] = []
        self.unregistered: list[Any] = []
        self.closed_count = 0

    def register_service(self, info: Any) -> None:
        if self.fail_register:
            raise OSError("Simulated multicast permission error")
        self.registered.append(info)

    def unregister_service(self, info: Any) -> None:
        self.unregistered.append(info)
        if self.fail_unregister:
            raise OSError("Simulated unregister error")

    def close(self) -> None:
        self.closed_count += 1
        if self.fail_close:
            raise OSError("Simulated close error")


class RecordingAdvertiser:
    """Records lifespan start/stop calls injected into create_app()."""

    def __init__(self) -> None:
        self.events: list[str] = []
        self._running = False

    @property
    def is_running(self) -> bool:
        return self._running

    @property
    def mdns_host(self) -> str:
        return "recording-pc.local"

    def start(self) -> bool:
        self.events.append("start")
        self._running = True
        return True

    def stop(self) -> None:
        self.events.append("stop")
        self._running = False


def test_format_mdns_slug_and_hostname() -> None:
    assert format_mdns_slug("Living Room PC!") == "living-room-pc"
    assert format_mdns_hostname("Living Room PC!") == "living-room-pc.local"
    assert format_mdns_slug("   !!!   ") == "pc"
    assert format_mdns_hostname("   ") == "pc.local"


def test_mdns_advertiser_builds_service_info_and_is_idempotent() -> None:
    fake_zc = FakeZeroconf()
    factory_calls = 0

    def zc_factory() -> FakeZeroconf:
        nonlocal factory_calls
        factory_calls += 1
        return fake_zc

    advertiser = MdnsAdvertiser(
        host_name="Living Room PC",
        host_id="host-uuid-123",
        port=8765,
        ip="192.168.1.42",
        version=1,
        zeroconf_factory=zc_factory,
    )

    assert advertiser.mdns_host == "living-room-pc.local"
    assert advertiser.is_running is False

    # First start registers ServiceInfo with expected fields
    assert advertiser.start() is True
    assert advertiser.is_running is True
    assert factory_calls == 1
    assert len(fake_zc.registered) == 1

    info = fake_zc.registered[0]
    assert info.type == MDNS_SERVICE_TYPE
    assert info.name == f"living-room-pc.{MDNS_SERVICE_TYPE}"
    assert info.server == "living-room-pc.local."
    assert info.port == 8765
    assert info.addresses == [socket.inet_aton("192.168.1.42")]
    assert info.properties[b"host_id"] == b"host-uuid-123"
    assert info.properties[b"version"] == b"1"

    # Second start is an idempotent no-op
    assert advertiser.start() is True
    assert factory_calls == 1
    assert len(fake_zc.registered) == 1

    # Stop unregisters and closes cleanly
    advertiser.stop()
    assert advertiser.is_running is False
    assert fake_zc.unregistered == [info]
    assert fake_zc.closed_count == 1

    # Second stop is an idempotent no-op
    advertiser.stop()
    assert fake_zc.closed_count == 1


def test_mdns_advertiser_degrades_gracefully_on_registration_and_teardown_errors() -> None:
    # Case 1: Zeroconf constructor fails (e.g., restricted network interface)
    def failing_factory() -> FakeZeroconf:
        raise OSError("Network interface unavailable")

    advertiser_init_fail = MdnsAdvertiser(
        host_name="DeskPC",
        host_id="host-1",
        port=8765,
        ip="192.168.1.10",
        zeroconf_factory=failing_factory,
    )
    assert advertiser_init_fail.start() is False
    assert advertiser_init_fail.is_running is False
    advertiser_init_fail.stop()  # Must not raise

    # Case 2: register_service fails -> cleans up partially opened Zeroconf instance
    fake_zc_reg_fail = FakeZeroconf(fail_register=True)
    advertiser_reg_fail = MdnsAdvertiser(
        host_name="DeskPC",
        host_id="host-2",
        port=8765,
        ip="192.168.1.10",
        zeroconf_factory=lambda: fake_zc_reg_fail,
    )
    assert advertiser_reg_fail.start() is False
    assert advertiser_reg_fail.is_running is False
    assert fake_zc_reg_fail.closed_count == 1

    # Case 3: unregister/close fail during stop -> does not crash shutdown
    fake_zc_stop_fail = FakeZeroconf(fail_unregister=True, fail_close=True)
    advertiser_stop_fail = MdnsAdvertiser(
        host_name="DeskPC",
        host_id="host-3",
        port=8765,
        ip="192.168.1.10",
        zeroconf_factory=lambda: fake_zc_stop_fail,
    )
    assert advertiser_stop_fail.start() is True
    advertiser_stop_fail.stop()
    assert advertiser_stop_fail.is_running is False
    assert fake_zc_stop_fail.closed_count == 1


def test_noop_mdns_advertiser_and_server_lifespan_hooks(tmp_path: Path) -> None:
    noop = NoopMdnsAdvertiser(host_name="Test PC")
    assert noop.mdns_host == "test-pc.local"
    assert noop.start() is False
    assert noop.is_running is False
    noop.stop()

    recording = RecordingAdvertiser()
    app = create_app(
        data_dir=tmp_path,
        static_dir=tmp_path / "missing_static",
        input_driver=NoopInputDriver(),
        audio_driver=NoopAudioDriver(),
        power_driver=NoopPowerDriver(),
        mdns_advertiser=recording,
        audio_poll_interval_seconds=10.0,
    )

    assert recording.events == []
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        assert recording.events == ["start"]
        assert app.state.mdns_advertiser is recording
        resp = client.get("/api/v1/health")
        assert resp.status_code == 200

    assert recording.events == ["start", "stop"]


def test_save_config_validates_editable_host_name_and_port_round_trip(tmp_path: Path) -> None:
    initial = load_config(tmp_path)
    edited = HostConfig(
        host_id=initial.host_id,
        host_name="  Media HTPC  ",
        port=9123,
        bind_lan_only=True,
        media_seek_mode="jl",
    )

    saved_path = save_config(edited, tmp_path)
    assert saved_path == tmp_path / "config.json"

    reloaded = load_config(tmp_path)
    assert reloaded.host_id == initial.host_id
    assert reloaded.host_name == "Media HTPC"
    assert reloaded.port == 9123
    assert reloaded.media_seek_mode == "jl"

    with pytest.raises(ValidationError):
        HostConfig(host_name="   ", port=8765)

    with pytest.raises(ValidationError):
        HostConfig(host_name="Valid PC", port=0)

    with pytest.raises(ValidationError):
        HostConfig(host_name="Valid PC", port=65536)

    with pytest.raises(ValidationError):
        HostConfig(host_name="Valid PC", port=True)  # type: ignore[arg-type]

    # Mutating an existing HostConfig with invalid values is also rejected
    with pytest.raises(ValidationError):
        reloaded.port = 70000
    with pytest.raises(ValidationError):
        reloaded.host_name = "   "
