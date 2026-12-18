"""OS-abstracted driver package and platform selector re-exports."""

from __future__ import annotations

from universal_remote.drivers.base import (
    AudioDriver,
    InputDriver,
    NoopAudioDriver,
    NoopInputDriver,
    NoopPowerDriver,
    PowerDriver,
)
from universal_remote.drivers.factory import (
    create_audio_driver,
    create_input_driver,
    create_power_driver,
)

__all__ = [
    "AudioDriver",
    "InputDriver",
    "NoopAudioDriver",
    "NoopInputDriver",
    "NoopPowerDriver",
    "PowerDriver",
    "create_audio_driver",
    "create_input_driver",
    "create_power_driver",
]
