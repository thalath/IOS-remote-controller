"""Windows 10/11 PowerDriver using Win32 APIs and fixed shutdown command."""

from __future__ import annotations

import ctypes
import logging
import subprocess
import sys
from collections.abc import Callable
from typing import Any

from universal_remote.drivers.base import PowerDriver

logger = logging.getLogger(__name__)

LockWorkStationFn = Callable[[], int | bool]
SetSuspendStateFn = Callable[[int, int, int], int | bool]
RunCommandFn = Callable[..., Any]

_SHUTDOWN_CMD: tuple[str, ...] = ("shutdown", "/s", "/t", "0")


def _resolve_lock_workstation() -> LockWorkStationFn:
    """Lazily bind user32.LockWorkStation on Windows."""
    if sys.platform != "win32" or not hasattr(ctypes, "windll"):
        raise RuntimeError("WindowsPowerDriver requires Windows (win32)")

    lock_fn = ctypes.windll.user32.LockWorkStation
    lock_fn.argtypes = ()
    lock_fn.restype = ctypes.c_int
    return lock_fn


def _resolve_set_suspend_state() -> SetSuspendStateFn:
    """Lazily bind powrprof.SetSuspendState on Windows."""
    if sys.platform != "win32" or not hasattr(ctypes, "windll"):
        raise RuntimeError("WindowsPowerDriver requires Windows (win32)")

    suspend_fn = ctypes.windll.powrprof.SetSuspendState
    suspend_fn.argtypes = (ctypes.c_ubyte, ctypes.c_ubyte, ctypes.c_ubyte)
    suspend_fn.restype = ctypes.c_ubyte
    return suspend_fn


class WindowsPowerDriver(PowerDriver):
    """Windows power management driver with injectable OS callables for safe testing."""

    def __init__(
        self,
        *,
        lock_workstation: LockWorkStationFn | None = None,
        set_suspend_state: SetSuspendStateFn | None = None,
        run_command: RunCommandFn | None = None,
    ) -> None:
        self._lock_workstation = lock_workstation
        self._set_suspend_state = set_suspend_state
        self._run_command: RunCommandFn = (
            subprocess.run if run_command is None else run_command
        )

    def lock(self) -> None:
        lock_fn = (
            _resolve_lock_workstation()
            if self._lock_workstation is None
            else self._lock_workstation
        )
        if not lock_fn():
            logger.error("Win32 LockWorkStation returned failure")
            raise OSError("Win32 LockWorkStation failed")

    def sleep(self) -> None:
        suspend_fn = (
            _resolve_set_suspend_state()
            if self._set_suspend_state is None
            else self._set_suspend_state
        )
        if not suspend_fn(0, 1, 0):
            logger.error("Win32 SetSuspendState returned failure")
            raise OSError("Win32 SetSuspendState failed")

    def shutdown(self) -> None:
        self._run_command(list(_SHUTDOWN_CMD), check=True)
