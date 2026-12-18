"""Unit tests for AudioDriver abstraction and COM-safe WindowsAudioDriver worker."""

from __future__ import annotations

import sys
import threading
from typing import Any

import pytest

from universal_remote.drivers import AudioDriver, NoopAudioDriver, create_audio_driver
from universal_remote.drivers.linux import LinuxAudioDriver
from universal_remote.drivers.macos import MacOSAudioDriver
from universal_remote.drivers.windows_audio import WindowsAudioDriver


class FakeAudioEndpoint:
    """Mock pycaw IAudioEndpointVolume endpoint recording thread IDs and calls."""

    def __init__(
        self,
        *,
        scalar: float = 0.5,
        mute: int = 0,
        thread_log: list[tuple[str, int]] | None = None,
        fail_on_call: bool = False,
    ) -> None:
        self.scalar = scalar
        self.mute = mute
        self.thread_log = thread_log if thread_log is not None else []
        self.fail_on_call = fail_on_call
        self.volume_calls: list[tuple[float, Any]] = []
        self.mute_calls: list[tuple[int, Any]] = []

    def _record(self, op: str) -> None:
        self.thread_log.append((op, threading.get_ident()))
        if self.fail_on_call:
            raise OSError(f"Simulated COM error during {op}")

    def GetMasterVolumeLevelScalar(self) -> float:
        self._record("get_volume")
        return self.scalar

    def SetMasterVolumeLevelScalar(self, level: float, event_context: Any) -> None:
        self._record("set_volume")
        self.volume_calls.append((level, event_context))
        self.scalar = float(level)

    def GetMute(self) -> int:
        self._record("get_mute")
        return self.mute

    def SetMute(self, mute: int, event_context: Any) -> None:
        self._record("set_mute")
        self.mute_calls.append((mute, event_context))
        self.mute = int(mute)


def test_windows_audio_driver_runs_com_lifecycle_and_calls_on_single_worker_thread() -> None:
    events: list[tuple[str, int]] = []
    endpoint = FakeAudioEndpoint(scalar=0.4, mute=0, thread_log=events)
    caller_tid = threading.get_ident()

    def fake_co_init() -> None:
        events.append(("co_init", threading.get_ident()))

    def fake_co_uninit() -> None:
        events.append(("co_uninit", threading.get_ident()))

    def fake_factory() -> FakeAudioEndpoint:
        events.append(("factory", threading.get_ident()))
        return endpoint

    driver = WindowsAudioDriver(
        endpoint_factory=fake_factory,
        co_initialize=fake_co_init,
        co_uninitialize=fake_co_uninit,
    )

    assert driver.get_state() == (40, False)
    driver.set_volume(75)
    driver.set_mute(True)
    assert driver.get_state() == (75, True)

    driver.close()
    # Second close must be a safe no-op (no duplicate CoUninitialize)
    driver.close()

    op_names = [op for op, _ in events]
    assert op_names[0] == "co_init"
    assert op_names[-1] == "co_uninit"
    assert op_names.count("co_init") == 1
    assert op_names.count("co_uninit") == 1
    assert op_names.count("factory") == 1

    worker_tids = {tid for _, tid in events}
    assert len(worker_tids) == 1
    assert next(iter(worker_tids)) != caller_tid

    with pytest.raises(RuntimeError):
        driver.get_state()
    with pytest.raises(RuntimeError):
        driver.set_volume(10)
    with pytest.raises(RuntimeError):
        driver.set_mute(False)


def test_windows_audio_driver_clamps_volume_and_converts_scalar() -> None:
    endpoint = FakeAudioEndpoint(scalar=0.354, mute=0)
    driver = WindowsAudioDriver(
        endpoint_factory=lambda: endpoint,
        co_initialize=lambda: None,
        co_uninitialize=lambda: None,
    )
    try:
        assert driver.get_state() == (35, False)

        driver.set_volume(-25)
        assert endpoint.volume_calls[-1] == (0.0, None)
        assert driver.get_state() == (0, False)

        driver.set_volume(140)
        assert endpoint.volume_calls[-1] == (1.0, None)
        assert driver.get_state() == (100, False)

        driver.set_volume(67)
        scalar, ctx = endpoint.volume_calls[-1]
        assert scalar == pytest.approx(0.67)
        assert ctx is None
        assert driver.get_state() == (67, False)

        # Out-of-bounds scalar returned by endpoint is clamped cleanly
        endpoint.scalar = 1.25
        assert driver.get_state() == (100, False)
        endpoint.scalar = -0.1
        assert driver.get_state() == (0, False)
    finally:
        driver.close()


def test_windows_audio_driver_toggles_mute_state() -> None:
    endpoint = FakeAudioEndpoint(scalar=0.5, mute=0)
    driver = WindowsAudioDriver(
        endpoint_factory=lambda: endpoint,
        co_initialize=lambda: None,
        co_uninitialize=lambda: None,
    )
    try:
        driver.set_mute(True)
        assert endpoint.mute_calls[-1] == (1, None)
        assert driver.get_state() == (50, True)

        driver.set_mute(False)
        assert endpoint.mute_calls[-1] == (0, None)
        assert driver.get_state() == (50, False)
    finally:
        driver.close()


def test_windows_audio_driver_degrades_gracefully_without_active_device_and_recovers() -> None:
    current_endpoint: list[FakeAudioEndpoint | None] = [None]

    def factory() -> FakeAudioEndpoint | None:
        return current_endpoint[0]

    driver = WindowsAudioDriver(
        endpoint_factory=factory,
        co_initialize=lambda: None,
        co_uninitialize=lambda: None,
    )
    try:
        # No active audio device -> safe defaults, no crash
        assert driver.get_state() == (0, False)
        driver.set_volume(55)
        driver.set_mute(True)
        assert driver.get_state() == (0, False)

        # Device becomes available later -> driver recovers automatically
        recovered = FakeAudioEndpoint(scalar=0.82, mute=0)
        current_endpoint[0] = recovered
        assert driver.get_state() == (82, False)

        driver.set_volume(45)
        assert recovered.scalar == pytest.approx(0.45)
        assert driver.get_state() == (45, False)
    finally:
        driver.close()


def test_windows_audio_driver_reacquires_endpoint_after_com_error() -> None:
    stale = FakeAudioEndpoint(scalar=0.5, mute=0)
    fresh = FakeAudioEndpoint(scalar=0.75, mute=1)
    endpoints: list[FakeAudioEndpoint | None] = [stale, fresh, None]
    factory_calls = 0

    def factory() -> FakeAudioEndpoint | None:
        nonlocal factory_calls
        idx = min(factory_calls, len(endpoints) - 1)
        factory_calls += 1
        return endpoints[idx]

    driver = WindowsAudioDriver(
        endpoint_factory=factory,
        co_initialize=lambda: None,
        co_uninitialize=lambda: None,
    )
    try:
        assert driver.get_state() == (50, False)

        # Simulate unplugged default audio device; driver retries once and picks up fresh endpoint
        stale.fail_on_call = True
        assert driver.get_state() == (75, True)
        assert factory_calls == 2

        # If fresh endpoint also breaks and no replacement exists, fall back to last known state
        fresh.fail_on_call = True
        assert driver.get_state() == (75, True)
        driver.set_volume(10)
        driver.set_mute(False)
    finally:
        driver.close()


def test_windows_audio_driver_context_manager_uninitializes_com() -> None:
    uninit_count = 0

    def fake_uninit() -> None:
        nonlocal uninit_count
        uninit_count += 1

    endpoint = FakeAudioEndpoint(scalar=0.25, mute=0)
    with WindowsAudioDriver(
        endpoint_factory=lambda: endpoint,
        co_initialize=lambda: None,
        co_uninitialize=fake_uninit,
    ) as driver:
        assert driver.get_state() == (25, False)

    assert uninit_count == 1


def test_noop_audio_driver_and_non_windows_factory(monkeypatch: pytest.MonkeyPatch) -> None:
    noop = NoopAudioDriver()
    assert isinstance(noop, AudioDriver)
    assert noop.get_state() == (0, False)

    noop.set_volume(42)
    assert noop.get_state() == (42, False)

    noop.set_volume(-10)
    assert noop.get_state() == (0, False)

    noop.set_volume(200)
    assert noop.get_state() == (100, False)

    noop.set_mute(True)
    assert noop.get_state() == (100, True)

    noop.set_mute(False)
    assert noop.get_state() == (100, False)

    noop.close()
    noop.close()

    monkeypatch.setattr(sys, "platform", "linux")
    assert isinstance(create_audio_driver(), LinuxAudioDriver)

    monkeypatch.setattr(sys, "platform", "darwin")
    assert isinstance(create_audio_driver(), MacOSAudioDriver)

    monkeypatch.setattr(sys, "platform", "freebsd14")
    assert isinstance(create_audio_driver(), NoopAudioDriver)


def test_windows_audio_driver_handles_factory_exception_and_co_init_error() -> None:
    def failing_factory() -> FakeAudioEndpoint | None:
        raise OSError("Element not found (no default playback device)")

    with WindowsAudioDriver(
        endpoint_factory=failing_factory,
        co_initialize=lambda: None,
        co_uninitialize=lambda: None,
    ) as driver:
        assert driver.get_state() == (0, False)
        driver.set_volume(30)
        driver.set_mute(True)

    def failing_co_init() -> None:
        raise OSError("Simulated CoInitialize failure")

    with pytest.raises(OSError, match="Simulated CoInitialize failure"):
        WindowsAudioDriver(
            endpoint_factory=lambda: None,
            co_initialize=failing_co_init,
            co_uninitialize=lambda: None,
        )
