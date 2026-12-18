"""Experimental Linux drivers using lazy pynput imports and pactl/amixer/systemctl CLI.

Status: Experimental in v1 (not hardware-verified on physical Linux desktops).
Wayland Caveats:
- ``LinuxInputDriver`` uses optional ``pynput`` (X11/XTest). Native Wayland compositors
  restrict synthetic global pointer/keyboard injection; use an X11 session (or a future
  ``uinput`` / xdg-desktop-portal backend) for reliable input control on Linux.
- ``LinuxAudioDriver`` prefers ``pactl`` (PulseAudio / PipeWire) and falls back to
  ``amixer`` (ALSA).
- ``LinuxPowerDriver`` uses ``loginctl`` and ``systemctl``.
"""

from __future__ import annotations

import logging
import os
import re
import shutil
import subprocess
import threading
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any, Literal

from universal_remote.drivers.base import AudioDriver, InputDriver, PowerDriver
from universal_remote.protocol import ALLOWED_KEY_NAMES

logger = logging.getLogger(__name__)

MediaSeekMode = Literal["arrows", "jl"]
RunCommandFn = Callable[..., Any]
WhichFn = Callable[[str], str | None]
PynputBackendFactory = Callable[[], Any]

_VALID_BUTTONS = frozenset({"left", "right", "middle"})
_VALID_ACTIONS = frozenset({"click", "down", "up"})
_SEEK_KEY_MAP: dict[MediaSeekMode, dict[str, str]] = {
    "arrows": {"seek_fwd": "right", "seek_back": "left"},
    "jl": {"seek_fwd": "l", "seek_back": "j"},
}
_SPECIAL_KEY_ATTRS: dict[str, str] = {
    "backspace": "backspace",
    "tab": "tab",
    "enter": "enter",
    "escape": "esc",
    "space": "space",
    "page_up": "page_up",
    "page_down": "page_down",
    "end": "end",
    "home": "home",
    "left": "left",
    "up": "up",
    "right": "right",
    "down": "down",
    "insert": "insert",
    "delete": "delete",
    **{f"f{n}": f"f{n}" for n in range(1, 13)},
}
_MOD_ATTRS: dict[str, str] = {
    "ctrl": "ctrl",
    "alt": "alt",
    "shift": "shift",
    "win": "cmd",
}
_MEDIA_KEY_ATTRS: dict[str, str] = {
    "play_pause": "media_play_pause",
    "next": "media_next",
    "prev": "media_previous",
}

_PACTL_PERCENT_RE = re.compile(r"(\d+)%")
_PACTL_MUTE_RE = re.compile(r"Mute:\s*(yes|no)", re.IGNORECASE)
_AMIXER_PERCENT_RE = re.compile(r"\[(\d+)%\]")
_AMIXER_STATE_RE = re.compile(r"\[(on|off)\]", re.IGNORECASE)


def _clamp_percent(level: int) -> int:
    return max(0, min(100, int(level)))


def _default_linux_pynput_backend() -> Any:
    """Lazily import pynput controllers with explicit X11 / Wayland caveats."""
    if os.environ.get("XDG_SESSION_TYPE", "").lower() == "wayland":
        logger.warning(
            "Detected Wayland session: pynput relies on X11/XTest and synthetic global input "
            "may be blocked by the Wayland compositor."
        )

    try:
        from pynput import keyboard, mouse
    except ImportError as exc:
        raise RuntimeError(
            "LinuxInputDriver requires the optional 'pynput' package (pip install pynput) "
            "under an X11 session; native Wayland compositors restrict synthetic global input."
        ) from exc

    try:
        return SimpleNamespace(
            mouse=mouse.Controller(),
            keyboard=keyboard.Controller(),
            button_enum=mouse.Button,
            key_enum=keyboard.Key,
        )
    except Exception as exc:
        raise RuntimeError(
            "LinuxInputDriver failed to initialize pynput (requires an active X11 DISPLAY; "
            "native Wayland sessions restrict synthetic global input)."
        ) from exc


class LinuxInputDriver(InputDriver):
    """Experimental Linux InputDriver backed by lazily imported pynput (X11)."""

    def __init__(
        self,
        *,
        seek_mode: MediaSeekMode = "arrows",
        backend_factory: PynputBackendFactory | None = None,
    ) -> None:
        if seek_mode not in _SEEK_KEY_MAP:
            raise ValueError(f"Unsupported media seek_mode: {seek_mode!r}")

        self._seek_mode: MediaSeekMode = seek_mode
        self._backend_factory: PynputBackendFactory = (
            _default_linux_pynput_backend if backend_factory is None else backend_factory
        )
        self._lock = threading.Lock()
        self._backend: Any | None = None
        self._held_buttons: set[str] = set()
        self._held_modifiers: set[str] = set()

    def _get_backend(self) -> Any:
        with self._lock:
            if self._backend is None:
                self._backend = self._backend_factory()
            return self._backend

    def _resolve_button(self, backend: Any, btn: str) -> Any:
        if btn not in _VALID_BUTTONS:
            raise ValueError(f"Unsupported mouse button: {btn!r}")
        return getattr(backend.button_enum, btn)

    def _resolve_modifier(self, backend: Any, mod: str) -> Any:
        attr = _MOD_ATTRS.get(mod)
        if attr is None:
            raise ValueError(f"Unsupported modifier key: {mod!r}")
        return getattr(backend.key_enum, attr)

    def _resolve_key(self, backend: Any, key: str) -> Any:
        norm = key.strip().lower()
        if norm not in ALLOWED_KEY_NAMES:
            raise ValueError(f"Unsupported key: {key!r}")
        special_attr = _SPECIAL_KEY_ATTRS.get(norm)
        if special_attr is not None:
            resolved = getattr(backend.key_enum, special_attr, None)
            if resolved is None:
                raise RuntimeError(f"Key {norm!r} is not supported by pynput on Linux")
            return resolved
        return norm

    def move_rel(self, dx: int, dy: int) -> None:
        ix = int(dx)
        iy = int(dy)
        if ix == 0 and iy == 0:
            return
        backend = self._get_backend()
        backend.mouse.move(ix, iy)

    def mouse_button(self, btn: str, act: str) -> None:
        if btn not in _VALID_BUTTONS:
            raise ValueError(f"Unsupported mouse button: {btn!r}")
        if act not in _VALID_ACTIONS:
            raise ValueError(f"Unsupported mouse button action: {act!r}")

        backend = self._get_backend()
        button = self._resolve_button(backend, btn)

        if act == "click":
            with self._lock:
                self._held_buttons.discard(btn)
            backend.mouse.click(button, 1)
            return

        if act == "down":
            with self._lock:
                self._held_buttons.add(btn)
            backend.mouse.press(button)
            return

        with self._lock:
            self._held_buttons.discard(btn)
        backend.mouse.release(button)

    def scroll(self, dx: int, dy: int) -> None:
        ix = int(dx)
        iy = int(dy)
        if ix == 0 and iy == 0:
            return
        backend = self._get_backend()
        backend.mouse.scroll(ix / 120.0, iy / 120.0)

    def type_text(self, text: str) -> None:
        if not text:
            return
        backend = self._get_backend()
        backend.keyboard.type(text)

    def press_key(self, key: str, mods: list[str] | None = None) -> None:
        norm_key = key.strip().lower()
        if norm_key not in ALLOWED_KEY_NAMES:
            raise ValueError(f"Unsupported key: {key!r}")

        deduped_mods: list[str] = []
        for raw_mod in mods or []:
            norm_mod = raw_mod.strip().lower()
            if norm_mod not in _MOD_ATTRS:
                raise ValueError(f"Unsupported modifier key: {raw_mod!r}")
            if norm_mod not in deduped_mods:
                deduped_mods.append(norm_mod)

        backend = self._get_backend()
        resolved_key = self._resolve_key(backend, norm_key)
        resolved_mods = [(mod, self._resolve_modifier(backend, mod)) for mod in deduped_mods]

        pressed_mods: list[tuple[str, Any]] = []
        try:
            for mod_name, mod_key in resolved_mods:
                with self._lock:
                    self._held_modifiers.add(mod_name)
                backend.keyboard.press(mod_key)
                pressed_mods.append((mod_name, mod_key))

            backend.keyboard.press(resolved_key)
            backend.keyboard.release(resolved_key)
        finally:
            for mod_name, mod_key in reversed(pressed_mods):
                try:
                    backend.keyboard.release(mod_key)
                finally:
                    with self._lock:
                        self._held_modifiers.discard(mod_name)

    def media_key(self, cmd: str) -> None:
        norm_cmd = cmd.strip().lower()
        if norm_cmd in _MEDIA_KEY_ATTRS:
            backend = self._get_backend()
            media_obj = getattr(backend.key_enum, _MEDIA_KEY_ATTRS[norm_cmd], None)
            if media_obj is None:
                raise RuntimeError(f"Media key {norm_cmd!r} is unavailable in pynput on Linux")
            backend.keyboard.press(media_obj)
            backend.keyboard.release(media_obj)
            return

        seek_map = _SEEK_KEY_MAP[self._seek_mode]
        if norm_cmd in seek_map:
            self.press_key(seek_map[norm_cmd])
            return

        raise ValueError(f"Unsupported media command: {cmd!r}")

    def window_action(self, cmd: str) -> None:
        norm_cmd = cmd.strip().lower()
        if norm_cmd in ("alt_tab_start", "alt_tab_next"):
            backend = self._get_backend()
            with self._lock:
                alt_already_held = "alt" in self._held_modifiers
                if not alt_already_held:
                    self._held_modifiers.add("alt")
            if not alt_already_held:
                backend.keyboard.press(self._resolve_modifier(backend, "alt"))
            tab_key = self._resolve_key(backend, "tab")
            backend.keyboard.press(tab_key)
            backend.keyboard.release(tab_key)
            return

        if norm_cmd == "alt_tab_commit":
            with self._lock:
                was_held = "alt" in self._held_modifiers
                self._held_modifiers.discard("alt")
            if was_held:
                backend = self._get_backend()
                backend.keyboard.release(self._resolve_modifier(backend, "alt"))
            return

        if norm_cmd == "show_desktop":
            self.press_key("d", ["win"])
            return

        if norm_cmd == "close_window":
            self.press_key("f4", ["alt"])
            return

        if norm_cmd == "fullscreen":
            self.press_key("f11")
            return

        raise ValueError(f"Unsupported window action: {cmd!r}")

    def release_held_keys(self) -> None:
        with self._lock:
            held_buttons = sorted(self._held_buttons)
            self._held_buttons.clear()
            held_mods = sorted(self._held_modifiers)
            self._held_modifiers.clear()

        if not held_buttons and not held_mods:
            return

        backend = self._get_backend()
        for btn in held_buttons:
            backend.mouse.release(self._resolve_button(backend, btn))
        for mod in held_mods:
            backend.keyboard.release(self._resolve_modifier(backend, mod))


class LinuxAudioDriver(AudioDriver):
    """Experimental Linux AudioDriver supporting pactl (PulseAudio/PipeWire) and amixer (ALSA)."""

    def __init__(
        self,
        *,
        run_command: RunCommandFn | None = None,
        which: WhichFn | None = None,
    ) -> None:
        self._run_command: RunCommandFn = subprocess.run if run_command is None else run_command
        self._which: WhichFn = shutil.which if which is None else which
        self._last_state: tuple[int, bool] = (0, False)
        self._unavailable_logged = False

    def _select_backend(self) -> Literal["pactl", "amixer"] | None:
        if self._which("pactl") is not None:
            return "pactl"
        if self._which("amixer") is not None:
            return "amixer"
        return None

    def _run_cli(self, cmd: list[str]) -> str:
        try:
            proc = self._run_command(cmd, check=True, capture_output=True, text=True)
        except FileNotFoundError as exc:
            raise RuntimeError(
                f"LinuxAudioDriver tool '{cmd[0]}' was not found. "
                "Install 'pactl' (PulseAudio/PipeWire) or 'amixer' (alsa-utils)."
            ) from exc
        except subprocess.CalledProcessError as exc:
            raise RuntimeError(f"LinuxAudioDriver command '{cmd[0]}' failed: {exc}") from exc
        return str(getattr(proc, "stdout", ""))

    def _require_backend(self) -> Literal["pactl", "amixer"]:
        backend = self._select_backend()
        if backend is None:
            raise RuntimeError(
                "LinuxAudioDriver requires 'pactl' (PulseAudio/PipeWire) or 'amixer' (ALSA), "
                "neither of which was found on PATH."
            )
        return backend

    def get_state(self) -> tuple[int, bool]:
        backend = self._select_backend()
        if backend is None:
            if not self._unavailable_logged:
                logger.warning(
                    "Linux audio unavailable: neither 'pactl' nor 'amixer' found on PATH"
                )
                self._unavailable_logged = True
            return self._last_state

        try:
            if backend == "pactl":
                vol_out = self._run_cli(["pactl", "get-sink-volume", "@DEFAULT_SINK@"])
                mute_out = self._run_cli(["pactl", "get-sink-mute", "@DEFAULT_SINK@"])
                vol_match = _PACTL_PERCENT_RE.search(vol_out)
                mute_match = _PACTL_MUTE_RE.search(mute_out)
                level = (
                    _clamp_percent(int(vol_match.group(1))) if vol_match else self._last_state[0]
                )
                muted = mute_match.group(1).lower() == "yes" if mute_match else self._last_state[1]
            else:
                out = self._run_cli(["amixer", "get", "Master"])
                vol_match = _AMIXER_PERCENT_RE.search(out)
                state_match = _AMIXER_STATE_RE.search(out)
                level = (
                    _clamp_percent(int(vol_match.group(1))) if vol_match else self._last_state[0]
                )
                muted = (
                    state_match.group(1).lower() == "off" if state_match else self._last_state[1]
                )
        except Exception as exc:
            if not self._unavailable_logged:
                logger.warning("Linux audio state unavailable via %s: %s", backend, exc)
                self._unavailable_logged = True
            return self._last_state

        self._last_state = (level, muted)
        self._unavailable_logged = False
        return self._last_state

    def set_volume(self, level: int) -> None:
        clamped = _clamp_percent(level)
        backend = self._require_backend()
        if backend == "pactl":
            self._run_cli(["pactl", "set-sink-volume", "@DEFAULT_SINK@", f"{clamped}%"])
        else:
            self._run_cli(["amixer", "sset", "Master", f"{clamped}%"])
        self._last_state = (clamped, self._last_state[1])

    def set_mute(self, mute: bool) -> None:
        muted = bool(mute)
        backend = self._require_backend()
        if backend == "pactl":
            self._run_cli(["pactl", "set-sink-mute", "@DEFAULT_SINK@", "1" if muted else "0"])
        else:
            self._run_cli(["amixer", "sset", "Master", "mute" if muted else "unmute"])
        self._last_state = (self._last_state[0], muted)

    def close(self) -> None:
        return None


class LinuxPowerDriver(PowerDriver):
    """Experimental Linux PowerDriver backed by fixed loginctl/systemctl commands."""

    def __init__(self, *, run_command: RunCommandFn | None = None) -> None:
        self._run_command: RunCommandFn = subprocess.run if run_command is None else run_command

    def _run_fixed(self, cmd: list[str], action_label: str) -> None:
        binary = cmd[0]
        try:
            self._run_command(cmd, check=True)
        except FileNotFoundError as exc:
            raise RuntimeError(
                f"LinuxPowerDriver cannot {action_label}: required tool '{binary}' was not found."
            ) from exc
        except subprocess.CalledProcessError as exc:
            raise RuntimeError(
                f"LinuxPowerDriver failed to {action_label} via '{binary}': {exc}"
            ) from exc

    def lock(self) -> None:
        self._run_fixed(["loginctl", "lock-session"], "lock session")

    def sleep(self) -> None:
        self._run_fixed(["systemctl", "suspend"], "suspend")

    def shutdown(self) -> None:
        self._run_fixed(["systemctl", "poweroff"], "shut down")
