"""Platform detection and lazy OS-specific driver instantiation."""

from __future__ import annotations

import sys
from typing import Literal

from universal_remote.drivers.base import (
    AudioDriver,
    InputDriver,
    NoopAudioDriver,
    NoopInputDriver,
    NoopPowerDriver,
    PowerDriver,
)

MediaSeekMode = Literal["arrows", "jl"]


def _resolve_platform(platform: str | None) -> str:
    return (sys.platform if platform is None else platform).strip().lower()


def create_input_driver(
    seek_mode: MediaSeekMode = "arrows",
    *,
    platform: str | None = None,
) -> InputDriver:
    """Instantiate the appropriate InputDriver for the detected or overridden OS."""
    target = _resolve_platform(platform)
    if target == "win32":
        from universal_remote.drivers.windows import WindowsInputDriver

        return WindowsInputDriver(seek_mode=seek_mode)
    if target == "darwin":
        from universal_remote.drivers.macos import MacOSInputDriver

        return MacOSInputDriver(seek_mode=seek_mode)
    if target.startswith("linux"):
        from universal_remote.drivers.linux import LinuxInputDriver

        return LinuxInputDriver(seek_mode=seek_mode)
    return NoopInputDriver()


def create_audio_driver(*, platform: str | None = None) -> AudioDriver:
    """Instantiate the appropriate AudioDriver for the detected or overridden OS."""
    target = _resolve_platform(platform)
    if target == "win32":
        from universal_remote.drivers.windows_audio import WindowsAudioDriver

        return WindowsAudioDriver()
    if target == "darwin":
        from universal_remote.drivers.macos import MacOSAudioDriver

        return MacOSAudioDriver()
    if target.startswith("linux"):
        from universal_remote.drivers.linux import LinuxAudioDriver

        return LinuxAudioDriver()
    return NoopAudioDriver()


def create_power_driver(*, platform: str | None = None) -> PowerDriver:
    """Instantiate the appropriate PowerDriver for the detected or overridden OS."""
    target = _resolve_platform(platform)
    if target == "win32":
        from universal_remote.drivers.windows_power import WindowsPowerDriver

        return WindowsPowerDriver()
    if target == "darwin":
        from universal_remote.drivers.macos import MacOSPowerDriver

        return MacOSPowerDriver()
    if target.startswith("linux"):
        from universal_remote.drivers.linux import LinuxPowerDriver

        return LinuxPowerDriver()
    return NoopPowerDriver()
