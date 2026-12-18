"""Experimental macOS drivers using lazy pynput imports and osascript/pmset CLI.

Status: Experimental in v1 (not hardware-verified on physical macOS).
Caveats:
- Input injection requires installing the optional ``pynput`` package and granting
  Accessibility permissions (System Settings -> Privacy & Security -> Accessibility).
- Audio and power controls invoke macOS system utilities (``osascript``, ``pmset``).
"""

from __future__ import annotations

import logging
import re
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

_VOLUME_RE = re.compile(r"output volume:\s*(\d+)", re.IGNORECASE)
_MUTED_RE = re.compile(r"output muted:\s*(true|false)", re.IGNORECASE)


def _clamp_percent(level: int) -> int:
    return max(0, min(100, int(level)))


def _default_macos_pynput_backend() -> Any:
    """Lazily import pynput controllers with actionable macOS Accessibility guidance."""
    try:
        from pynput import keyboard, mouse
    except ImportError as exc:
        raise RuntimeError(
            "MacOSInputDriver requires the optional 'pynput' package "
            "(pip install pynput) and macOS Accessibility permissions."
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
            "MacOSInputDriver failed to initialize pynput. Ensure macOS Accessibility "
            "permissions are granted in System Settings -> Privacy & Security -> Accessibility."
        ) from exc


class MacOSInputDriver(InputDriver):
    """Experimental macOS InputDriver backed by lazily imported pynput controllers."""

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
            _default_macos_pynput_backend if backend_factory is None else backend_factory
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
                raise RuntimeError(f"Key {norm!r} is not supported by pynput on macOS")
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
                raise RuntimeError(f"Media key {norm_cmd!r} is unavailable in pynput on macOS")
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
                cmd_already_held = "win" in self._held_modifiers
                if not cmd_already_held:
                    self._held_modifiers.add("win")
            if not cmd_already_held:
                backend.keyboard.press(self._resolve_modifier(backend, "win"))
            tab_key = self._resolve_key(backend, "tab")
            backend.keyboard.press(tab_key)
            backend.keyboard.release(tab_key)
            return

        if norm_cmd == "alt_tab_commit":
            with self._lock:
                was_held = "win" in self._held_modifiers
                self._held_modifiers.discard("win")
            if was_held:
                backend = self._get_backend()
                backend.keyboard.release(self._resolve_modifier(backend, "win"))
            return

        if norm_cmd == "show_desktop":
            self.press_key("f11")
            return

        if norm_cmd == "close_window":
            self.press_key("w", ["win"])
            return

        if norm_cmd == "fullscreen":
            self.press_key("f", ["ctrl", "win"])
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


class MacOSAudioDriver(AudioDriver):
    """Experimental macOS AudioDriver backed by AppleScript (osascript)."""

    def __init__(self, *, run_command: RunCommandFn | None = None) -> None:
        self._run_command: RunCommandFn = subprocess.run if run_command is None else run_command
        self._last_state: tuple[int, bool] = (0, False)
        self._unavailable_logged = False

    def _run_osascript(self, script: str) -> str:
        try:
            proc = self._run_command(
                ["osascript", "-e", script],
                check=True,
                capture_output=True,
                text=True,
            )
        except FileNotFoundError as exc:
            raise RuntimeError(
                "MacOSAudioDriver requires the macOS 'osascript' utility, which was not found."
            ) from exc
        except subprocess.CalledProcessError as exc:
            raise RuntimeError(f"MacOSAudioDriver osascript command failed: {exc}") from exc
        return str(getattr(proc, "stdout", ""))

    def get_state(self) -> tuple[int, bool]:
        try:
            output = self._run_osascript("get volume settings")
        except Exception as exc:
            if not self._unavailable_logged:
                logger.warning("macOS audio state unavailable: %s", exc)
                self._unavailable_logged = True
            return self._last_state

        vol_match = _VOLUME_RE.search(output)
        mute_match = _MUTED_RE.search(output)
        level = _clamp_percent(int(vol_match.group(1))) if vol_match else self._last_state[0]
        muted = mute_match.group(1).lower() == "true" if mute_match else self._last_state[1]
        self._last_state = (level, muted)
        self._unavailable_logged = False
        return self._last_state

    def set_volume(self, level: int) -> None:
        clamped = _clamp_percent(level)
        self._run_osascript(f"set volume output volume {clamped}")
        self._last_state = (clamped, self._last_state[1])

    def set_mute(self, mute: bool) -> None:
        muted = bool(mute)
        flag = "true" if muted else "false"
        self._run_osascript(f"set volume output muted {flag}")
        self._last_state = (self._last_state[0], muted)

    def close(self) -> None:
        return None


class MacOSPowerDriver(PowerDriver):
    """Experimental macOS PowerDriver using fixed pmset and osascript commands."""

    def __init__(self, *, run_command: RunCommandFn | None = None) -> None:
        self._run_command: RunCommandFn = subprocess.run if run_command is None else run_command

    def _run_fixed(self, cmd: list[str], action_label: str) -> None:
        binary = cmd[0]
        try:
            self._run_command(cmd, check=True)
        except FileNotFoundError as exc:
            raise RuntimeError(
                f"MacOSPowerDriver cannot {action_label}: required tool '{binary}' was not found."
            ) from exc
        except subprocess.CalledProcessError as exc:
            raise RuntimeError(
                f"MacOSPowerDriver failed to {action_label} via '{binary}': {exc}"
            ) from exc

    def lock(self) -> None:
        self._run_fixed(["pmset", "displaysleepnow"], "lock display")

    def sleep(self) -> None:
        self._run_fixed(["pmset", "sleepnow"], "sleep")

    def shutdown(self) -> None:
        self._run_fixed(
            ["osascript", "-e", 'tell application "System Events" to shut down'],
            "shut down",
        )
