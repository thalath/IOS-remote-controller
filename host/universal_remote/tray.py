"""System tray controller, QR/icon rendering, and tkinter desktop UI."""

from __future__ import annotations

import io
import logging
import math
import queue
import signal
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import qrcode
from PIL import Image, ImageDraw
from qrcode.constants import ERROR_CORRECT_M

from universal_remote.config import HostConfig
from universal_remote.connection_manager import ConnectionManager
from universal_remote.discovery import format_mdns_hostname
from universal_remote.pairing import PairingManager, PairingSession
from universal_remote.storage import DeviceStore

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class TraySnapshot:
    """Point-in-time status summary rendered in the tray tooltip and menu."""

    host_name: str
    server_running: bool
    lan_ip: str
    mdns_host: str
    port: int
    connected_count: int
    lan_url: str
    mdns_url: str


@dataclass(frozen=True)
class PairingViewState:
    """Formatted pairing QR/PIN state for the Pair New Device popup."""

    pin: str
    qr_code: str
    pair_url: str
    lan_url: str
    mdns_url: str
    remaining_seconds: int
    expired: bool


@dataclass(frozen=True)
class PairedDeviceRow:
    """Display row for a non-revoked device in the Paired Devices dialog."""

    id: str
    name: str
    created_at: int
    last_seen_at: int | None
    last_seen_label: str
    is_online: bool


def format_pin_display(pin: str) -> str:
    """Format a 6-digit pairing PIN as '123 456' for glanceable reading."""
    clean = pin.strip()
    if len(clean) == 6:
        return f"{clean[:3]} {clean[3:]}"
    return clean


def format_last_seen(last_seen_at: int | None, *, now: float | None = None) -> str:
    """Format a Unix epoch timestamp into a compact relative age label."""
    if last_seen_at is None:
        return "Never"
    current = time.time() if now is None else now
    elapsed = max(0, int(current - last_seen_at))
    if elapsed < 60:
        return "Just now"
    if elapsed < 3600:
        return f"{elapsed // 60}m ago"
    if elapsed < 86400:
        return f"{elapsed // 3600}h ago"
    return f"{elapsed // 86400}d ago"


def build_qr_image(data: str, *, box_size: int = 8, border: int = 2) -> Image.Image:
    """Generate a high-contrast RGB Pillow QR code image for the pairing URL."""
    qr = qrcode.QRCode(
        version=None,
        error_correction=ERROR_CORRECT_M,
        box_size=box_size,
        border=border,
    )
    qr.add_data(data)
    qr.make(fit=True)
    rendered = qr.make_image(fill_color="#111827", back_color="white")
    return rendered.convert("RGB")


def build_qr_png_bytes(data: str, *, box_size: int = 8, border: int = 2) -> bytes:
    """Encode the pairing QR code image into PNG bytes."""
    image = build_qr_image(data, box_size=box_size, border=border)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def build_tray_icon_image(
    size: int = 64,
    *,
    running: bool = True,
    connected_count: int = 0,
) -> Image.Image:
    """Draw a clean RGBA tray icon indicating server and connection state."""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    pad = max(2, size // 16)
    radius = max(8, size // 5)
    draw.rounded_rectangle(
        (pad, pad, size - pad, size - pad),
        radius=radius,
        fill=(24, 30, 44, 255),
        outline=(71, 85, 105, 255),
        width=max(1, size // 32),
    )

    # Trackpad outline inside the badge
    inner_left = size // 4
    inner_top = size // 4
    inner_right = size - size // 4
    inner_bottom = size - size // 4
    draw.rounded_rectangle(
        (inner_left, inner_top, inner_right, inner_bottom),
        radius=max(4, size // 12),
        fill=(38, 48, 68, 255),
        outline=(148, 163, 184, 255),
        width=max(1, size // 32),
    )

    # Status indicator dot (green=connected, blue=running idle, gray=stopped)
    if not running:
        dot_color = (148, 163, 184, 255)
    elif connected_count > 0:
        dot_color = (34, 197, 94, 255)
    else:
        dot_color = (59, 130, 246, 255)

    dot_r = max(4, size // 9)
    dot_cx = size - pad - dot_r - 2
    dot_cy = pad + dot_r + 2
    draw.ellipse(
        (dot_cx - dot_r, dot_cy - dot_r, dot_cx + dot_r, dot_cy + dot_r),
        fill=dot_color,
        outline=(15, 23, 42, 255),
        width=max(1, size // 32),
    )
    return img


class TrayController:
    """Testable view-model & command bridge decoupled from pystray/tkinter widgets."""

    def __init__(
        self,
        *,
        config: HostConfig,
        pairing_manager: PairingManager,
        device_store: DeviceStore,
        connection_manager: ConnectionManager,
        lan_ip: str,
        revoke_device: Callable[[str], bool],
        on_shutdown: Callable[[], None],
        clock: Callable[[], float] = time.monotonic,
        wall_clock: Callable[[], float] = time.time,
    ) -> None:
        self._config = config
        self._pairing_manager = pairing_manager
        self._device_store = device_store
        self._connection_manager = connection_manager
        self._lan_ip = lan_ip
        self._mdns_host = format_mdns_hostname(config.host_name)
        self._revoke_device = revoke_device
        self._on_shutdown = on_shutdown
        self._clock = clock
        self._wall_clock = wall_clock

        self._lock = threading.Lock()
        self._server_running = False
        self._shutdown_requested = False

    def set_server_running(self, running: bool) -> None:
        with self._lock:
            self._server_running = bool(running)

    def get_snapshot(self) -> TraySnapshot:
        with self._lock:
            running = self._server_running
        port = self._config.port
        return TraySnapshot(
            host_name=self._config.host_name,
            server_running=running,
            lan_ip=self._lan_ip,
            mdns_host=self._mdns_host,
            port=port,
            connected_count=self._connection_manager.active_count(),
            lan_url=f"http://{self._lan_ip}:{port}",
            mdns_url=f"http://{self._mdns_host}:{port}",
        )

    def format_tooltip(self) -> str:
        snap = self.get_snapshot()
        state = "Running" if snap.server_running else "Stopped"
        return (
            f"Universal Remote — {snap.host_name} "
            f"({state} • {snap.connected_count} connected)"
        )

    def format_status_line(self) -> str:
        snap = self.get_snapshot()
        state = "Running" if snap.server_running else "Stopped"
        noun = "device" if snap.connected_count == 1 else "devices"
        return f"Status: {state} • {snap.connected_count} {noun} connected"

    def format_address_line(self) -> str:
        snap = self.get_snapshot()
        return f"{snap.lan_url}  ({snap.mdns_host})"

    def should_auto_open_pairing(self) -> bool:
        """Return True on first launch when no active paired devices exist."""
        return len(self._device_store.list_active_devices()) == 0

    def _session_to_view(self, session: PairingSession) -> PairingViewState:
        snap = self.get_snapshot()
        remaining = max(0, math.ceil(session.expires_at - self._clock()))
        return PairingViewState(
            pin=session.pin,
            qr_code=session.qr_code,
            pair_url=f"{snap.lan_url}/?pair={session.qr_code}",
            lan_url=snap.lan_url,
            mdns_url=snap.mdns_url,
            remaining_seconds=remaining,
            expired=remaining <= 0,
        )

    def get_or_create_pairing_view(self, *, force_new: bool = False) -> PairingViewState:
        """Return active pairing session view, creating a new session if needed."""
        session = None if force_new else self._pairing_manager.get_active_session()
        if session is None:
            session = self._pairing_manager.create_session()
        return self._session_to_view(session)

    def get_pairing_countdown_view(self) -> PairingViewState | None:
        """Return live countdown for the current active session, or None if expired/claimed."""
        session = self._pairing_manager.get_active_session()
        if session is None:
            return None
        return self._session_to_view(session)

    def list_paired_device_rows(self) -> list[PairedDeviceRow]:
        """Return active paired devices annotated with live online status."""
        active_ids = self._connection_manager.active_device_ids()
        now = self._wall_clock()
        rows: list[PairedDeviceRow] = []
        for device in self._device_store.list_active_devices():
            rows.append(
                PairedDeviceRow(
                    id=device.id,
                    name=device.name,
                    created_at=device.created_at,
                    last_seen_at=device.last_seen_at,
                    last_seen_label=format_last_seen(device.last_seen_at, now=now),
                    is_online=device.id in active_ids,
                )
            )
        return rows

    def revoke_device(self, device_id: str) -> bool:
        """Revoke a device in SQLite and immediately terminate its active WS sockets."""
        return self._revoke_device(device_id)

    def request_shutdown(self) -> None:
        """Idempotently trigger host shutdown cleanup."""
        with self._lock:
            if self._shutdown_requested:
                return
            self._shutdown_requested = True
            self._server_running = False
        self._on_shutdown()


class DesktopTrayApp:
    """Main-thread tkinter + pystray desktop host UI keeping all Tk calls on main thread."""

    def __init__(
        self,
        controller: TrayController,
        connection_manager: ConnectionManager,
    ) -> None:
        self._controller = controller
        self._connection_manager = connection_manager
        self._commands: queue.Queue[str] = queue.Queue()
        self._root: Any | None = None
        self._icon: Any | None = None
        self._pair_window: Any | None = None
        self._pair_photo: Any | None = None
        self._pair_qr_label: Any | None = None
        self._pair_pin_var: Any | None = None
        self._pair_countdown_var: Any | None = None
        self._pair_url_var: Any | None = None
        self._pair_timer_id: str | None = None
        self._devices_window: Any | None = None
        self._devices_list_frame: Any | None = None
        self._quitting = False

    def _enqueue(self, command: str) -> None:
        self._commands.put(command)

    def _on_connection_count_change(self, _count: int) -> None:
        self._enqueue("refresh")

    def run(self) -> None:
        """Run the desktop tray icon and tkinter UI event loop on the main thread."""
        import tkinter as tk

        import pystray

        root = tk.Tk()
        root.withdraw()
        root.title("Universal PC Remote Controller")
        self._root = root

        snap = self._controller.get_snapshot()
        menu = pystray.Menu(
            pystray.MenuItem(
                lambda _item: self._controller.format_status_line(),
                None,
                enabled=False,
            ),
            pystray.MenuItem(
                lambda _item: self._controller.format_address_line(),
                None,
                enabled=False,
            ),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem(
                "Pair New Device",
                lambda _icon, _item: self._enqueue("open_pair"),
                default=True,
            ),
            pystray.MenuItem(
                "Paired Devices",
                lambda _icon, _item: self._enqueue("open_devices"),
            ),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Quit", lambda _icon, _item: self._enqueue("quit")),
        )

        icon = pystray.Icon(
            "universal-remote-host",
            build_tray_icon_image(
                running=snap.server_running,
                connected_count=snap.connected_count,
            ),
            self._controller.format_tooltip(),
            menu=menu,
        )
        self._icon = icon
        self._connection_manager.add_observer(self._on_connection_count_change)

        prev_sigint: Any = None
        if threading.current_thread() is threading.main_thread():
            prev_sigint = signal.getsignal(signal.SIGINT)
            signal.signal(signal.SIGINT, lambda _signum, _frame: self._enqueue("quit"))

        icon.run_detached()
        if self._controller.should_auto_open_pairing():
            self._enqueue("open_pair")

        root.after(100, self._drain_commands)
        try:
            root.mainloop()
        finally:
            if prev_sigint is not None and threading.current_thread() is threading.main_thread():
                signal.signal(signal.SIGINT, prev_sigint)
            self._connection_manager.remove_observer(self._on_connection_count_change)
            self._teardown_gui()
            self._controller.request_shutdown()

    def _drain_commands(self) -> None:
        if self._quitting or self._root is None:
            return

        while True:
            try:
                cmd = self._commands.get_nowait()
            except queue.Empty:
                break

            if cmd == "open_pair":
                self._show_pair_window()
            elif cmd == "open_devices":
                self._show_devices_window()
            elif cmd == "refresh":
                self._refresh_tray_and_dialogs()
            elif cmd == "quit":
                self._begin_quit()
                return

        if not self._quitting and self._root is not None:
            self._root.after(100, self._drain_commands)

    def _refresh_tray_and_dialogs(self) -> None:
        if self._icon is not None:
            snap = self._controller.get_snapshot()
            try:
                self._icon.title = self._controller.format_tooltip()
                self._icon.icon = build_tray_icon_image(
                    running=snap.server_running,
                    connected_count=snap.connected_count,
                )
                self._icon.update_menu()
            except Exception as exc:
                logger.debug("Ignoring tray refresh error: %s", exc)

        if self._devices_window is not None:
            self._render_devices_rows()

    def _show_pair_window(self) -> None:
        import tkinter as tk
        from tkinter import ttk

        if self._root is None:
            return

        if self._pair_window is not None and self._pair_window.winfo_exists():
            self._pair_window.deiconify()
            self._pair_window.lift()
            self._pair_window.focus_force()
            self._render_pairing_session(force_new=False)
            return

        win = tk.Toplevel(self._root)
        win.title("Pair New Device — Universal Remote")
        win.resizable(False, False)
        win.configure(padx=20, pady=16)

        self._pair_window = win
        self._pair_pin_var = tk.StringVar()
        self._pair_countdown_var = tk.StringVar()
        self._pair_url_var = tk.StringVar()

        ttk.Label(
            win,
            text="Scan with your iPhone Camera or enter the 6-digit PIN",
            font=("Segoe UI", 11, "bold"),
        ).pack(pady=(0, 10))

        self._pair_qr_label = ttk.Label(win)
        self._pair_qr_label.pack(pady=(0, 12))

        ttk.Label(
            win,
            textvariable=self._pair_pin_var,
            font=("Consolas", 24, "bold"),
        ).pack()

        ttk.Label(
            win,
            textvariable=self._pair_countdown_var,
            font=("Segoe UI", 10),
        ).pack(pady=(2, 10))

        ttk.Label(
            win,
            textvariable=self._pair_url_var,
            font=("Consolas", 9),
            justify="center",
        ).pack(pady=(0, 12))

        btn_row = ttk.Frame(win)
        btn_row.pack(fill="x")
        ttk.Button(
            btn_row,
            text="Regenerate Code",
            command=lambda: self._render_pairing_session(force_new=True),
        ).pack(side="left", expand=True, fill="x", padx=(0, 6))
        ttk.Button(btn_row, text="Close", command=self._close_pair_window).pack(
            side="right", expand=True, fill="x", padx=(6, 0)
        )

        win.protocol("WM_DELETE_WINDOW", self._close_pair_window)
        self._render_pairing_session(force_new=False)
        self._schedule_pair_countdown_tick()

    def _render_pairing_session(self, *, force_new: bool) -> None:
        from PIL import ImageTk

        if self._pair_window is None or not self._pair_window.winfo_exists():
            return

        view = self._controller.get_or_create_pairing_view(force_new=force_new)
        qr_img = build_qr_image(view.pair_url, box_size=7, border=2)
        photo = ImageTk.PhotoImage(qr_img)
        self._pair_photo = photo
        if self._pair_qr_label is not None:
            self._pair_qr_label.configure(image=photo)
        if self._pair_pin_var is not None:
            self._pair_pin_var.set(format_pin_display(view.pin))
        if self._pair_countdown_var is not None:
            self._pair_countdown_var.set(f"Expires in {view.remaining_seconds}s")
        if self._pair_url_var is not None:
            self._pair_url_var.set(f"LAN: {view.lan_url}\nmDNS: {view.mdns_url}")

    def _schedule_pair_countdown_tick(self) -> None:
        if self._pair_window is None or not self._pair_window.winfo_exists():
            self._pair_timer_id = None
            return

        view = self._controller.get_pairing_countdown_view()
        if self._pair_countdown_var is not None:
            if view is None or view.expired:
                self._pair_countdown_var.set("Code expired or claimed — click Regenerate")
            else:
                self._pair_countdown_var.set(f"Expires in {view.remaining_seconds}s")

        self._pair_timer_id = self._pair_window.after(1000, self._schedule_pair_countdown_tick)

    def _close_pair_window(self) -> None:
        if self._pair_window is not None:
            if self._pair_timer_id is not None:
                try:
                    self._pair_window.after_cancel(self._pair_timer_id)
                except Exception:
                    pass
                self._pair_timer_id = None
            try:
                self._pair_window.destroy()
            except Exception:
                pass
        self._pair_window = None
        self._pair_photo = None

    def _show_devices_window(self) -> None:
        import tkinter as tk
        from tkinter import ttk

        if self._root is None:
            return

        if self._devices_window is not None and self._devices_window.winfo_exists():
            self._devices_window.deiconify()
            self._devices_window.lift()
            self._devices_window.focus_force()
            self._render_devices_rows()
            return

        win = tk.Toplevel(self._root)
        win.title("Paired Devices — Universal Remote")
        win.minsize(420, 220)
        win.configure(padx=16, pady=14)
        self._devices_window = win

        ttk.Label(
            win,
            text="Authorized Controller Devices",
            font=("Segoe UI", 11, "bold"),
        ).pack(anchor="w", pady=(0, 10))

        self._devices_list_frame = ttk.Frame(win)
        self._devices_list_frame.pack(fill="both", expand=True)

        footer = ttk.Frame(win)
        footer.pack(fill="x", pady=(12, 0))
        ttk.Button(footer, text="Refresh", command=self._render_devices_rows).pack(side="left")
        ttk.Button(footer, text="Close", command=self._close_devices_window).pack(side="right")

        win.protocol("WM_DELETE_WINDOW", self._close_devices_window)
        self._render_devices_rows()

    def _render_devices_rows(self) -> None:
        from tkinter import ttk

        if (
            self._devices_window is None
            or not self._devices_window.winfo_exists()
            or self._devices_list_frame is None
        ):
            return

        for child in self._devices_list_frame.winfo_children():
            child.destroy()

        rows = self._controller.list_paired_device_rows()
        if not rows:
            ttk.Label(
                self._devices_list_frame,
                text="No paired devices yet. Click 'Pair New Device' in the tray menu.",
            ).pack(anchor="w", pady=12)
            return

        for row in rows:
            item = ttk.Frame(self._devices_list_frame)
            item.pack(fill="x", pady=4)
            status = "Online" if row.is_online else "Offline"
            ttk.Label(
                item,
                text=f"{row.name}  [{status}]  •  Last seen: {row.last_seen_label}",
            ).pack(side="left", padx=(0, 12))
            ttk.Button(
                item,
                text="Revoke",
                command=lambda device_id=row.id: self._handle_revoke(device_id),
            ).pack(side="right")

    def _handle_revoke(self, device_id: str) -> None:
        try:
            self._controller.revoke_device(device_id)
        except Exception as exc:
            logger.error("Failed to revoke device %s: %s", device_id, exc)
        self._refresh_tray_and_dialogs()

    def _close_devices_window(self) -> None:
        if self._devices_window is not None:
            try:
                self._devices_window.destroy()
            except Exception:
                pass
        self._devices_window = None
        self._devices_list_frame = None

    def _begin_quit(self) -> None:
        if self._quitting:
            return
        self._quitting = True
        self._close_pair_window()
        self._close_devices_window()
        if self._root is not None:
            try:
                self._root.quit()
            except Exception:
                pass

    def _teardown_gui(self) -> None:
        self._close_pair_window()
        self._close_devices_window()
        if self._icon is not None:
            try:
                self._icon.stop()
            except Exception as exc:
                logger.debug("Ignoring tray icon stop error: %s", exc)
            self._icon = None
        if self._root is not None:
            try:
                self._root.destroy()
            except Exception:
                pass
            self._root = None
