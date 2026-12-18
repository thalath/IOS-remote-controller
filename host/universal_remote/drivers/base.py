"""Abstract OS driver interfaces for platform-isolated host control."""

from __future__ import annotations

from abc import ABC, abstractmethod


class InputDriver(ABC):
    """OS-abstracted pointer, keyboard, and media input injection interface."""

    @abstractmethod
    def move_rel(self, dx: int, dy: int) -> None:
        """Move the pointer relatively by (dx, dy) pixels."""

    @abstractmethod
    def mouse_button(self, btn: str, act: str) -> None:
        """Execute a mouse button action (left/right/middle: click/down/up)."""

    @abstractmethod
    def scroll(self, dx: int, dy: int) -> None:
        """Emit smooth horizontal (dx) and/or vertical (dy) scroll wheel deltas."""

    @abstractmethod
    def type_text(self, text: str) -> None:
        """Inject arbitrary Unicode text into the focused window."""

    @abstractmethod
    def press_key(self, key: str, mods: list[str] | None = None) -> None:
        """Press and release an allowlisted key with optional modifier chord."""

    @abstractmethod
    def media_key(self, cmd: str) -> None:
        """Execute a media playback command (play_pause/next/prev/seek_fwd/seek_back)."""

    @abstractmethod
    def window_action(self, cmd: str) -> None:
        """Execute a window shortcut (alt_tab_*, show_desktop, close_window, fullscreen)."""

    @abstractmethod
    def release_held_keys(self) -> None:
        """Release any held mouse buttons or modifier keys (e.g. on WS disconnect)."""


class NoopInputDriver(InputDriver):
    """Safe no-op InputDriver fallback for unsupported OSes and headless tests."""

    def move_rel(self, dx: int, dy: int) -> None:
        return None

    def mouse_button(self, btn: str, act: str) -> None:
        return None

    def scroll(self, dx: int, dy: int) -> None:
        return None

    def type_text(self, text: str) -> None:
        return None

    def press_key(self, key: str, mods: list[str] | None = None) -> None:
        return None

    def media_key(self, cmd: str) -> None:
        return None

    def window_action(self, cmd: str) -> None:
        return None

    def release_held_keys(self) -> None:
        return None


class AudioDriver(ABC):
    """OS-abstracted system volume and mute control interface."""

    @abstractmethod
    def get_state(self) -> tuple[int, bool]:
        """Return the current (volume 0..100, muted) system audio state."""

    @abstractmethod
    def set_volume(self, level: int) -> None:
        """Set the master system volume percentage (clamped to 0..100)."""

    @abstractmethod
    def set_mute(self, mute: bool) -> None:
        """Set the master system mute state."""

    @abstractmethod
    def close(self) -> None:
        """Release any underlying OS audio resources or worker threads."""


class NoopAudioDriver(AudioDriver):
    """Safe in-memory no-op AudioDriver fallback for non-Windows OSes and headless tests."""

    def __init__(self, initial_volume: int = 0, initial_mute: bool = False) -> None:
        self._volume = max(0, min(100, int(initial_volume)))
        self._mute = bool(initial_mute)

    def get_state(self) -> tuple[int, bool]:
        return (self._volume, self._mute)

    def set_volume(self, level: int) -> None:
        self._volume = max(0, min(100, int(level)))

    def set_mute(self, mute: bool) -> None:
        self._mute = bool(mute)

    def close(self) -> None:
        return None


class PowerDriver(ABC):
    """OS-abstracted host power management interface."""

    @abstractmethod
    def lock(self) -> None:
        """Lock the active desktop workstation session."""

    @abstractmethod
    def sleep(self) -> None:
        """Suspend the host computer to sleep mode."""

    @abstractmethod
    def shutdown(self) -> None:
        """Shut down the host computer cleanly."""


class NoopPowerDriver(PowerDriver):
    """Safe no-op PowerDriver fallback for unsupported OSes and headless tests."""

    def lock(self) -> None:
        return None

    def sleep(self) -> None:
        return None

    def shutdown(self) -> None:
        return None
