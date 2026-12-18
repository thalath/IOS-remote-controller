"""Entrypoint for launching the Universal PC Remote Controller host agent."""

from __future__ import annotations

import argparse
import logging
import threading
import time
from collections.abc import Sequence
from pathlib import Path

import uvicorn
from fastapi import FastAPI

from universal_remote.config import HostConfig, load_config, resolve_data_dir
from universal_remote.discovery import format_mdns_hostname
from universal_remote.pairing import DEFAULT_PAIRING_TTL_SECONDS, PairingManager
from universal_remote.server import create_app, detect_lan_ip, revoke_device_live_sync
from universal_remote.storage import DB_FILENAME, DeviceStore
from universal_remote.tray import DesktopTrayApp, TrayController

logger = logging.getLogger(__name__)


def format_pairing_banner(
    *,
    pin: str,
    qr_code: str,
    lan_ip: str,
    port: int,
    mdns_host: str | None = None,
    ttl_seconds: int = DEFAULT_PAIRING_TTL_SECONDS,
) -> str:
    """Format console pairing instructions for --headless mode."""
    pair_url = f"http://{lan_ip}:{port}/?pair={qr_code}"
    mdns_line = f"  mDNS URL    : http://{mdns_host}:{port}\n" if mdns_host else ""
    return (
        "\n"
        "=== Pair a New Device (single-use, expires in "
        f"{ttl_seconds}s) ===\n"
        f"  6-Digit PIN : {pin}\n"
        f"  Direct URL  : {pair_url}\n"
        f"{mdns_line}"
        "=============================================================\n"
    )


class _ManagedUvicornServer(uvicorn.Server):
    """Uvicorn server variant safe to run inside a non-main daemon thread."""

    def install_signal_handlers(self) -> None:
        return None


class BackgroundUvicornServer:
    """Runs FastAPI/uvicorn in a dedicated daemon thread with graceful shutdown."""

    def __init__(self, app: FastAPI, *, host: str = "0.0.0.0", port: int = 8765) -> None:
        self._config = uvicorn.Config(app, host=host, port=port, log_level="info")
        self._server = _ManagedUvicornServer(self._config)
        self._thread: threading.Thread | None = None
        self._startup_error: BaseException | None = None

    @property
    def is_running(self) -> bool:
        return bool(
            self._thread is not None
            and self._thread.is_alive()
            and self._server.started
            and not self._server.should_exit
        )

    def _run(self) -> None:
        try:
            self._server.run()
        except BaseException as exc:  # pragma: no cover - defensive thread boundary
            self._startup_error = exc
            logger.exception("Background uvicorn server terminated with error")

    def start(self, *, timeout: float = 10.0) -> None:
        if self._thread is not None and self._thread.is_alive():
            return

        self._startup_error = None
        self._thread = threading.Thread(
            target=self._run,
            name="uvicorn-server",
            daemon=True,
        )
        self._thread.start()

        deadline = time.monotonic() + timeout
        while not self._server.started:
            if self._startup_error is not None:
                raise RuntimeError("Background server failed to start") from self._startup_error
            if not self._thread.is_alive():
                raise RuntimeError("Background server exited before startup completed")
            if time.monotonic() >= deadline:
                self.stop()
                raise TimeoutError(f"Background server did not start within {timeout:.1f}s")
            time.sleep(0.05)

    def stop(self, *, timeout: float = 5.0) -> None:
        self._server.should_exit = True
        thread = self._thread
        if thread is not None and thread.is_alive():
            thread.join(timeout=timeout)


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="universal-remote-host",
        description="Universal PC Remote Controller host agent",
    )
    parser.add_argument(
        "--headless",
        action="store_true",
        help="Run the HTTP/WebSocket server in terminal mode without system tray UI.",
    )
    parser.add_argument(
        "--host",
        default="0.0.0.0",
        help="Interface address to bind uvicorn to (default: 0.0.0.0).",
    )
    parser.add_argument(
        "--data-dir",
        type=Path,
        default=None,
        help="Override host data directory for config.json and devices.db.",
    )
    return parser.parse_args(argv)


def _run_headless(
    *,
    config: HostConfig,
    pairing_manager: PairingManager,
    data_dir: Path | None,
    bind_host: str,
) -> None:
    session = pairing_manager.create_session()
    lan_ip = detect_lan_ip()
    print(
        format_pairing_banner(
            pin=session.pin,
            qr_code=session.qr_code,
            lan_ip=lan_ip,
            port=config.port,
            mdns_host=format_mdns_hostname(config.host_name),
        ),
        flush=True,
    )
    app = create_app(data_dir=data_dir, pairing_manager=pairing_manager)
    uvicorn.run(app, host=bind_host, port=config.port)


def _run_tray(
    *,
    config: HostConfig,
    pairing_manager: PairingManager,
    data_dir: Path | None,
    bind_host: str,
) -> None:
    resolved_dir = resolve_data_dir(data_dir)
    app = create_app(data_dir=resolved_dir, pairing_manager=pairing_manager)
    bg_server = BackgroundUvicornServer(app, host=bind_host, port=config.port)
    bg_server.start()

    device_store: DeviceStore = getattr(
        app.state,
        "device_store",
        DeviceStore(resolved_dir / DB_FILENAME),
    )
    controller = TrayController(
        config=config,
        pairing_manager=pairing_manager,
        device_store=device_store,
        connection_manager=app.state.connection_manager,
        lan_ip=detect_lan_ip(),
        revoke_device=lambda device_id: revoke_device_live_sync(app, device_id),
        on_shutdown=bg_server.stop,
    )
    controller.set_server_running(True)

    try:
        DesktopTrayApp(controller, app.state.connection_manager).run()
    finally:
        controller.request_shutdown()
        bg_server.stop()


def main(argv: Sequence[str] | None = None) -> None:
    """Configure logging and launch the host agent in tray or --headless mode."""
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    )
    args = parse_args(argv)
    config = load_config(args.data_dir)
    pairing_manager = PairingManager()

    if args.headless:
        _run_headless(
            config=config,
            pairing_manager=pairing_manager,
            data_dir=args.data_dir,
            bind_host=args.host,
        )
        return

    try:
        _run_tray(
            config=config,
            pairing_manager=pairing_manager,
            data_dir=args.data_dir,
            bind_host=args.host,
        )
    except Exception as exc:
        logger.warning(
            "System tray UI unavailable (%s); falling back to --headless mode",
            exc,
        )
        _run_headless(
            config=config,
            pairing_manager=pairing_manager,
            data_dir=args.data_dir,
            bind_host=args.host,
        )


if __name__ == "__main__":
    main()
