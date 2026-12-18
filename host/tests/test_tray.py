"""Unit tests for TrayController view-model, QR/icon rendering, revocation, and shutdown."""

from __future__ import annotations

import io
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image

from universal_remote.config import HostConfig
from universal_remote.connection_manager import ConnectionManager
from universal_remote.drivers.base import NoopAudioDriver, NoopInputDriver, NoopPowerDriver
from universal_remote.pairing import PairingManager
from universal_remote.server import create_app, revoke_device_live_sync
from universal_remote.storage import DeviceStore, generate_device_token
from universal_remote.tray import (
    TrayController,
    build_qr_image,
    build_qr_png_bytes,
    build_tray_icon_image,
    format_last_seen,
    format_pin_display,
)


class _DummySocket:
    pass


def test_tray_controller_state_tooltip_and_auto_open_pairing(tmp_path: Path) -> None:
    store = DeviceStore(tmp_path / "devices.db")
    connections = ConnectionManager()
    pairing = PairingManager(ttl_seconds=120)
    config = HostConfig(host_name="Living Room PC", port=8765)

    controller = TrayController(
        config=config,
        pairing_manager=pairing,
        device_store=store,
        connection_manager=connections,
        lan_ip="192.168.1.42",
        revoke_device=lambda _device_id: False,
        on_shutdown=lambda: None,
    )

    # Initially stopped with 0 active paired devices -> should auto-open pairing window
    assert controller.should_auto_open_pairing() is True
    snap_stopped = controller.get_snapshot()
    assert snap_stopped.server_running is False
    assert snap_stopped.connected_count == 0
    assert snap_stopped.lan_url == "http://192.168.1.42:8765"
    assert snap_stopped.mdns_url == "http://living-room-pc.local:8765"
    assert "Stopped" in controller.format_status_line()

    controller.set_server_running(True)
    assert "Running" in controller.format_tooltip()
    assert "0 connected" in controller.format_tooltip()
    assert "192.168.1.42:8765" in controller.format_address_line()
    assert "living-room-pc.local" in controller.format_address_line()

    # Pair a device and register an active connection
    dev = store.create_device("Khal's iPhone", generate_device_token(), now=1000)
    assert controller.should_auto_open_pairing() is False
    connections.register(dev.id, _DummySocket())  # type: ignore[arg-type]

    assert "1 connected" in controller.format_tooltip()
    assert "1 device connected" in controller.format_status_line()

    # Revoking the only device makes should_auto_open_pairing() True again
    store.revoke_device(dev.id, now=1050)
    assert controller.should_auto_open_pairing() is True


def test_tray_controller_pairing_countdown_regeneration_and_qr_generation(tmp_path: Path) -> None:
    now = [100.0]
    pairing = PairingManager(ttl_seconds=120, clock=lambda: now[0])
    store = DeviceStore(tmp_path / "devices.db")
    connections = ConnectionManager()
    config = HostConfig(host_name="Desk PC", port=9000)

    controller = TrayController(
        config=config,
        pairing_manager=pairing,
        device_store=store,
        connection_manager=connections,
        lan_ip="10.0.0.5",
        revoke_device=lambda _device_id: False,
        on_shutdown=lambda: None,
        clock=lambda: now[0],
    )

    first = controller.get_or_create_pairing_view()
    assert len(first.pin) == 6
    assert format_pin_display(first.pin) == f"{first.pin[:3]} {first.pin[3:]}"
    assert first.remaining_seconds == 120
    assert first.expired is False
    assert first.pair_url == f"http://10.0.0.5:9000/?pair={first.qr_code}"

    # Advancing clock updates countdown without replacing the active session
    now[0] = 145.2
    same = controller.get_or_create_pairing_view()
    assert same.pin == first.pin
    assert same.qr_code == first.qr_code
    assert same.remaining_seconds == 75
    assert same.expired is False

    # Reading countdown after expiry reports None (expired)
    now[0] = 225.0
    assert controller.get_pairing_countdown_view() is None

    # force_new or calling get_or_create_pairing_view after expiry creates a fresh session
    regenerated = controller.get_or_create_pairing_view(force_new=True)
    assert regenerated.qr_code != first.qr_code
    assert regenerated.remaining_seconds == 120
    assert regenerated.expired is False

    # QR code and tray icon image generation produce valid Pillow/PNG outputs
    qr_img = build_qr_image(regenerated.pair_url)
    assert isinstance(qr_img, Image.Image)
    assert qr_img.width >= 100 and qr_img.height == qr_img.width

    png_bytes = build_qr_png_bytes(regenerated.pair_url)
    assert png_bytes.startswith(b"\x89PNG\r\n\x1a\n")
    decoded = Image.open(io.BytesIO(png_bytes))
    assert decoded.size == qr_img.size

    tray_icon = build_tray_icon_image(size=64, running=True, connected_count=1)
    assert tray_icon.size == (64, 64)
    assert tray_icon.mode == "RGBA"


def test_tray_controller_lists_paired_devices_and_invokes_revocation_bridge(
    tmp_path: Path,
) -> None:
    app = create_app(
        data_dir=tmp_path,
        static_dir=tmp_path / "missing_static",
        input_driver=NoopInputDriver(),
        audio_driver=NoopAudioDriver(),
        power_driver=NoopPowerDriver(),
        audio_poll_interval_seconds=10.0,
    )

    with TestClient(app, client=("192.168.1.50", 50000)) as client:
        token_online = generate_device_token()
        token_offline = generate_device_token()
        dev_online = app.state.device_store.create_device("iPhone Online", token_online, now=1000)
        dev_offline = app.state.device_store.create_device(
            "iPad Offline", token_offline, now=900
        )

        revoked_ids: list[str] = []

        def bridge_revoke(device_id: str) -> bool:
            revoked_ids.append(device_id)
            return revoke_device_live_sync(app, device_id)

        shutdown_calls = 0

        def on_shutdown() -> None:
            nonlocal shutdown_calls
            shutdown_calls += 1

        controller = TrayController(
            config=app.state.config,
            pairing_manager=app.state.pairing_manager,
            device_store=app.state.device_store,
            connection_manager=app.state.connection_manager,
            lan_ip="192.168.1.42",
            revoke_device=bridge_revoke,
            on_shutdown=on_shutdown,
            wall_clock=lambda: 1060.0,
        )
        controller.set_server_running(True)

        with client.websocket_connect("/ws/v1") as ws:
            ws.send_json({"t": "auth", "token": token_online, "v": 1})
            assert ws.receive_json()["t"] == "auth_ok"
            assert ws.receive_json()["t"] == "state"

            rows = controller.list_paired_device_rows()
            assert [row.id for row in rows] == [dev_online.id, dev_offline.id]
            assert rows[0].is_online is True
            assert rows[1].is_online is False
            assert rows[1].last_seen_label == "Never"

            # Revoke online device through controller -> calls live revocation bridge
            assert controller.revoke_device(dev_online.id) is True
            assert revoked_ids == [dev_online.id]

        # After revocation, only offline device remains in active list
        remaining = controller.list_paired_device_rows()
        assert [row.id for row in remaining] == [dev_offline.id]

        # Shutdown coordination is idempotent
        controller.request_shutdown()
        controller.request_shutdown()
        assert shutdown_calls == 1
        assert controller.get_snapshot().server_running is False


def test_format_last_seen_human_readable_labels() -> None:
    assert format_last_seen(None, now=1000.0) == "Never"
    assert format_last_seen(995, now=1000.0) == "Just now"
    assert format_last_seen(880, now=1000.0) == "2m ago"
    assert format_last_seen(1000 - 7200, now=1000.0) == "2h ago"
    assert format_last_seen(1000 - 172800, now=1000.0) == "2d ago"


def test_main_cli_parse_args_and_pairing_banner(tmp_path: Path) -> None:
    from universal_remote.main import format_pairing_banner, parse_args

    default_args = parse_args([])
    assert default_args.headless is False
    assert default_args.host == "0.0.0.0"
    assert default_args.data_dir is None

    headless_args = parse_args(["--headless", "--data-dir", str(tmp_path)])
    assert headless_args.headless is True
    assert headless_args.data_dir == tmp_path

    banner = format_pairing_banner(
        pin="123456",
        qr_code="abcDEF",
        lan_ip="192.168.1.42",
        port=8765,
        mdns_host="desk-pc.local",
    )
    assert "123456" in banner
    assert "http://192.168.1.42:8765/?pair=abcDEF" in banner
    assert "http://desk-pc.local:8765" in banner
