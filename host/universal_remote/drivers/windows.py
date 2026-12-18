"""Windows 10/11 InputDriver using direct Win32 SendInput via ctypes."""

from __future__ import annotations

import ctypes
import logging
import sys
import threading
from collections.abc import Callable
from typing import Any, Literal

from universal_remote.drivers.base import InputDriver

logger = logging.getLogger(__name__)

INPUT_MOUSE = 0
INPUT_KEYBOARD = 1
INPUT_HARDWARE = 2

MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_MIDDLEDOWN = 0x0020
MOUSEEVENTF_MIDDLEUP = 0x0040
MOUSEEVENTF_WHEEL = 0x0800
MOUSEEVENTF_HWHEEL = 0x1000

KEYEVENTF_EXTENDEDKEY = 0x0001
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004

VK_BACK = 0x08
VK_TAB = 0x09
VK_RETURN = 0x0D
VK_SHIFT = 0x10
VK_CONTROL = 0x11
VK_MENU = 0x12
VK_ESCAPE = 0x1B
VK_SPACE = 0x20
VK_PRIOR = 0x21
VK_NEXT = 0x22
VK_END = 0x23
VK_HOME = 0x24
VK_LEFT = 0x25
VK_UP = 0x26
VK_RIGHT = 0x27
VK_DOWN = 0x28
VK_INSERT = 0x2D
VK_DELETE = 0x2E
VK_LWIN = 0x5B
VK_MEDIA_NEXT_TRACK = 0xB0
VK_MEDIA_PREV_TRACK = 0xB1
VK_MEDIA_PLAY_PAUSE = 0xB3

MediaSeekMode = Literal["arrows", "jl"]

_BUTTON_FLAGS: dict[str, tuple[int, int]] = {
    "left": (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
    "right": (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
    "middle": (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
}
_VALID_ACTIONS = frozenset({"click", "down", "up"})

_MOD_VKS: dict[str, int] = {
    "ctrl": VK_CONTROL,
    "alt": VK_MENU,
    "shift": VK_SHIFT,
    "win": VK_LWIN,
}

_KEY_VKS: dict[str, int] = {
    "backspace": VK_BACK,
    "tab": VK_TAB,
    "enter": VK_RETURN,
    "escape": VK_ESCAPE,
    "space": VK_SPACE,
    "page_up": VK_PRIOR,
    "page_down": VK_NEXT,
    "end": VK_END,
    "home": VK_HOME,
    "left": VK_LEFT,
    "up": VK_UP,
    "right": VK_RIGHT,
    "down": VK_DOWN,
    "insert": VK_INSERT,
    "delete": VK_DELETE,
    **{f"f{n}": 0x6F + n for n in range(1, 13)},
    **{chr(code): code for code in range(ord("0"), ord("9") + 1)},
    **{chr(code).lower(): code for code in range(ord("A"), ord("Z") + 1)},
}

_EXTENDED_VKS = frozenset(
    {
        VK_PRIOR,
        VK_NEXT,
        VK_END,
        VK_HOME,
        VK_LEFT,
        VK_UP,
        VK_RIGHT,
        VK_DOWN,
        VK_INSERT,
        VK_DELETE,
        VK_LWIN,
    }
)

_MEDIA_DIRECT_VKS: dict[str, int] = {
    "play_pause": VK_MEDIA_PLAY_PAUSE,
    "next": VK_MEDIA_NEXT_TRACK,
    "prev": VK_MEDIA_PREV_TRACK,
}

_SEEK_KEY_MAP: dict[MediaSeekMode, dict[str, str]] = {
    "arrows": {"seek_fwd": "right", "seek_back": "left"},
    "jl": {"seek_fwd": "l", "seek_back": "j"},
}


class MOUSEINPUT(ctypes.Structure):
    """Win32 MOUSEINPUT structure with fixed-width cross-platform fields."""

    _fields_ = [
        ("dx", ctypes.c_int32),
        ("dy", ctypes.c_int32),
        ("mouseData", ctypes.c_uint32),
        ("dwFlags", ctypes.c_uint32),
        ("time", ctypes.c_uint32),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class KEYBDINPUT(ctypes.Structure):
    """Win32 KEYBDINPUT structure included to preserve exact INPUT union size."""

    _fields_ = [
        ("wVk", ctypes.c_uint16),
        ("wScan", ctypes.c_uint16),
        ("dwFlags", ctypes.c_uint32),
        ("time", ctypes.c_uint32),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class HARDWAREINPUT(ctypes.Structure):
    """Win32 HARDWAREINPUT structure included to preserve exact INPUT union size."""

    _fields_ = [
        ("uMsg", ctypes.c_uint32),
        ("wParamL", ctypes.c_uint16),
        ("wParamH", ctypes.c_uint16),
    ]


class _INPUTUnion(ctypes.Union):
    _fields_ = [
        ("mi", MOUSEINPUT),
        ("ki", KEYBDINPUT),
        ("hi", HARDWAREINPUT),
    ]


class INPUT(ctypes.Structure):
    """Win32 INPUT structure (40 bytes on x64, 28 bytes on x86)."""

    _anonymous_ = ("_union",)
    _fields_ = [
        ("type", ctypes.c_uint32),
        ("_union", _INPUTUnion),
    ]


SendInputFn = Callable[[int, Any, int], int]


def _resolve_win32_send_input() -> SendInputFn:
    """Lazily bind user32.SendInput on Windows without importing Win32 APIs elsewhere."""
    if sys.platform != "win32" or not hasattr(ctypes, "windll"):
        raise RuntimeError("WindowsInputDriver requires Windows (win32)")

    send_input = ctypes.windll.user32.SendInput
    send_input.argtypes = (ctypes.c_uint32, ctypes.POINTER(INPUT), ctypes.c_int)
    send_input.restype = ctypes.c_uint32
    return send_input


def _make_mouse_input(
    *,
    dx: int = 0,
    dy: int = 0,
    mouse_data: int = 0,
    flags: int = 0,
) -> INPUT:
    event = INPUT()
    event.type = INPUT_MOUSE
    event.mi = MOUSEINPUT(
        dx=int(dx),
        dy=int(dy),
        mouseData=int(mouse_data) & 0xFFFFFFFF,
        dwFlags=int(flags),
        time=0,
        dwExtraInfo=0,
    )
    return event


def _make_key_input(
    *,
    vk: int = 0,
    scan: int = 0,
    flags: int = 0,
) -> INPUT:
    event = INPUT()
    event.type = INPUT_KEYBOARD
    event.ki = KEYBDINPUT(
        wVk=int(vk) & 0xFFFF,
        wScan=int(scan) & 0xFFFF,
        dwFlags=int(flags),
        time=0,
        dwExtraInfo=0,
    )
    return event


def _vk_down_up_flags(vk: int) -> tuple[int, int]:
    ext = KEYEVENTF_EXTENDEDKEY if vk in _EXTENDED_VKS else 0
    return ext, ext | KEYEVENTF_KEYUP


class WindowsInputDriver(InputDriver):
    """Low-latency Windows input driver backed directly by user32.SendInput."""

    def __init__(
        self,
        send_input: SendInputFn | None = None,
        seek_mode: MediaSeekMode = "arrows",
    ) -> None:
        if seek_mode not in _SEEK_KEY_MAP:
            raise ValueError(f"Unsupported media seek_mode: {seek_mode!r}")

        self._send_input: SendInputFn = (
            _resolve_win32_send_input() if send_input is None else send_input
        )
        self._seek_mode: MediaSeekMode = seek_mode
        self._lock = threading.Lock()
        self._held_buttons: set[str] = set()
        self._held_modifiers: set[str] = set()

    def _emit(self, events: list[INPUT]) -> None:
        count = len(events)
        if count == 0:
            return
        array = (INPUT * count)(*events)
        sent = int(self._send_input(count, array, ctypes.sizeof(INPUT)))
        if sent != count:
            logger.warning("Win32 SendInput injected %d/%d events", sent, count)

    def move_rel(self, dx: int, dy: int) -> None:
        ix = int(dx)
        iy = int(dy)
        if ix == 0 and iy == 0:
            return
        self._emit([_make_mouse_input(dx=ix, dy=iy, flags=MOUSEEVENTF_MOVE)])

    def mouse_button(self, btn: str, act: str) -> None:
        if btn not in _BUTTON_FLAGS:
            raise ValueError(f"Unsupported mouse button: {btn!r}")
        if act not in _VALID_ACTIONS:
            raise ValueError(f"Unsupported mouse button action: {act!r}")

        down_flag, up_flag = _BUTTON_FLAGS[btn]

        if act == "click":
            with self._lock:
                self._held_buttons.discard(btn)
            self._emit(
                [
                    _make_mouse_input(flags=down_flag),
                    _make_mouse_input(flags=up_flag),
                ]
            )
            return

        if act == "down":
            with self._lock:
                self._held_buttons.add(btn)
            self._emit([_make_mouse_input(flags=down_flag)])
            return

        with self._lock:
            self._held_buttons.discard(btn)
        self._emit([_make_mouse_input(flags=up_flag)])

    def scroll(self, dx: int, dy: int) -> None:
        ix = int(dx)
        iy = int(dy)
        events: list[INPUT] = []
        if iy != 0:
            events.append(_make_mouse_input(mouse_data=iy, flags=MOUSEEVENTF_WHEEL))
        if ix != 0:
            events.append(_make_mouse_input(mouse_data=ix, flags=MOUSEEVENTF_HWHEEL))
        self._emit(events)

    def type_text(self, text: str) -> None:
        if not text:
            return

        normalized = text.replace("\r\n", "\n")
        events: list[INPUT] = []
        for ch in normalized:
            if ch in ("\n", "\r"):
                events.append(_make_key_input(vk=VK_RETURN, flags=0))
                events.append(_make_key_input(vk=VK_RETURN, flags=KEYEVENTF_KEYUP))
                continue
            if ch == "\t":
                events.append(_make_key_input(vk=VK_TAB, flags=0))
                events.append(_make_key_input(vk=VK_TAB, flags=KEYEVENTF_KEYUP))
                continue

            encoded = ch.encode("utf-16-le")
            for offset in range(0, len(encoded), 2):
                code_unit = int.from_bytes(encoded[offset : offset + 2], "little")
                events.append(_make_key_input(scan=code_unit, flags=KEYEVENTF_UNICODE))
                events.append(
                    _make_key_input(
                        scan=code_unit,
                        flags=KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                    )
                )

        self._emit(events)

    def press_key(self, key: str, mods: list[str] | None = None) -> None:
        norm_key = key.strip().lower()
        if norm_key not in _KEY_VKS:
            raise ValueError(f"Unsupported key: {key!r}")

        deduped_mods: list[str] = []
        for raw_mod in mods or []:
            norm_mod = raw_mod.strip().lower()
            if norm_mod not in _MOD_VKS:
                raise ValueError(f"Unsupported modifier key: {raw_mod!r}")
            if norm_mod not in deduped_mods:
                deduped_mods.append(norm_mod)

        events: list[INPUT] = []
        for mod in deduped_mods:
            mod_vk = _MOD_VKS[mod]
            down_flag, _ = _vk_down_up_flags(mod_vk)
            events.append(_make_key_input(vk=mod_vk, flags=down_flag))

        key_vk = _KEY_VKS[norm_key]
        key_down, key_up = _vk_down_up_flags(key_vk)
        events.append(_make_key_input(vk=key_vk, flags=key_down))
        events.append(_make_key_input(vk=key_vk, flags=key_up))

        for mod in reversed(deduped_mods):
            mod_vk = _MOD_VKS[mod]
            _, up_flag = _vk_down_up_flags(mod_vk)
            events.append(_make_key_input(vk=mod_vk, flags=up_flag))

        if deduped_mods:
            with self._lock:
                self._held_modifiers.update(deduped_mods)

        self._emit(events)

        if deduped_mods:
            with self._lock:
                self._held_modifiers.difference_update(deduped_mods)

    def media_key(self, cmd: str) -> None:
        norm_cmd = cmd.strip().lower()
        if norm_cmd in _MEDIA_DIRECT_VKS:
            vk = _MEDIA_DIRECT_VKS[norm_cmd]
            self._emit(
                [
                    _make_key_input(vk=vk, flags=0),
                    _make_key_input(vk=vk, flags=KEYEVENTF_KEYUP),
                ]
            )
            return

        seek_map = _SEEK_KEY_MAP[self._seek_mode]
        if norm_cmd in seek_map:
            self.press_key(seek_map[norm_cmd])
            return

        raise ValueError(f"Unsupported media command: {cmd!r}")

    def window_action(self, cmd: str) -> None:
        norm_cmd = cmd.strip().lower()
        if norm_cmd in ("alt_tab_start", "alt_tab_next"):
            events: list[INPUT] = []
            with self._lock:
                alt_already_held = "alt" in self._held_modifiers
                if not alt_already_held:
                    self._held_modifiers.add("alt")
            if not alt_already_held:
                alt_down, _ = _vk_down_up_flags(VK_MENU)
                events.append(_make_key_input(vk=VK_MENU, flags=alt_down))
            tab_down, tab_up = _vk_down_up_flags(VK_TAB)
            events.append(_make_key_input(vk=VK_TAB, flags=tab_down))
            events.append(_make_key_input(vk=VK_TAB, flags=tab_up))
            self._emit(events)
            return

        if norm_cmd == "alt_tab_commit":
            with self._lock:
                was_held = "alt" in self._held_modifiers
                self._held_modifiers.discard("alt")
            if was_held:
                _, alt_up = _vk_down_up_flags(VK_MENU)
                self._emit([_make_key_input(vk=VK_MENU, flags=alt_up)])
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

        events: list[INPUT] = [
            _make_mouse_input(flags=_BUTTON_FLAGS[btn][1]) for btn in held_buttons
        ]
        for mod in held_mods:
            mod_vk = _MOD_VKS[mod]
            _, up_flag = _vk_down_up_flags(mod_vk)
            events.append(_make_key_input(vk=mod_vk, flags=up_flag))

        self._emit(events)
