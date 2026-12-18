"""Windows 10/11 AudioDriver using pycaw on a dedicated COM-initialized worker thread."""

from __future__ import annotations

import logging
import queue
import sys
import threading
from collections.abc import Callable
from concurrent.futures import Future
from typing import Any, Protocol, TypeVar

from universal_remote.drivers.base import AudioDriver

logger = logging.getLogger(__name__)

_T = TypeVar("_T")
_SHUTDOWN = object()


class AudioEndpointProtocol(Protocol):
    """Minimal COM IAudioEndpointVolume interface used by WindowsAudioDriver."""

    def GetMasterVolumeLevelScalar(self) -> float: ...

    def SetMasterVolumeLevelScalar(self, level: float, event_context: Any) -> None: ...

    def GetMute(self) -> int: ...

    def SetMute(self, mute: int, event_context: Any) -> None: ...


EndpointFactory = Callable[[], AudioEndpointProtocol | None]
ComHook = Callable[[], None]


def _clamp_percent(level: int) -> int:
    return max(0, min(100, int(level)))


def _scalar_to_percent(scalar: float) -> int:
    return max(0, min(100, round(float(scalar) * 100)))


def _default_co_initialize() -> None:
    if sys.platform != "win32":
        raise RuntimeError("WindowsAudioDriver requires Windows (win32)")
    import comtypes

    comtypes.CoInitialize()


def _default_co_uninitialize() -> None:
    if sys.platform != "win32":
        return
    import comtypes

    comtypes.CoUninitialize()


def _default_endpoint_factory() -> AudioEndpointProtocol | None:
    if sys.platform != "win32":
        raise RuntimeError("WindowsAudioDriver requires Windows (win32)")

    import ctypes

    from comtypes import CLSCTX_ALL
    from pycaw.pycaw import AudioUtilities, IAudioEndpointVolume

    speakers = AudioUtilities.GetSpeakers()
    if speakers is None:
        return None

    endpoint = getattr(speakers, "EndpointVolume", None)
    if endpoint is not None:
        return endpoint  # type: ignore[no-any-return]

    interface = speakers.Activate(IAudioEndpointVolume._iid_, CLSCTX_ALL, None)
    return ctypes.cast(interface, ctypes.POINTER(IAudioEndpointVolume))  # type: ignore[return-value]


class WindowsAudioDriver(AudioDriver):
    """COM-safe Windows master audio driver backed by pycaw on a dedicated worker thread."""

    def __init__(
        self,
        *,
        endpoint_factory: EndpointFactory | None = None,
        co_initialize: ComHook | None = None,
        co_uninitialize: ComHook | None = None,
        shutdown_timeout_seconds: float = 5.0,
    ) -> None:
        self._endpoint_factory: EndpointFactory = (
            _default_endpoint_factory if endpoint_factory is None else endpoint_factory
        )
        self._co_initialize: ComHook = (
            _default_co_initialize if co_initialize is None else co_initialize
        )
        self._co_uninitialize: ComHook = (
            _default_co_uninitialize if co_uninitialize is None else co_uninitialize
        )
        self._shutdown_timeout_seconds = shutdown_timeout_seconds

        self._queue: queue.Queue[tuple[Callable[[], Any], Future[Any]] | object] = queue.Queue()
        self._state_lock = threading.Lock()
        self._closed = False

        # Worker-thread-only state
        self._endpoint: AudioEndpointProtocol | None = None
        self._last_state: tuple[int, bool] = (0, False)
        self._unavailable_logged = False

        startup_future: Future[None] = Future()
        self._thread = threading.Thread(
            target=self._worker_loop,
            args=(startup_future,),
            name="win-audio-com",
            daemon=True,
        )
        self._thread.start()
        try:
            startup_future.result(timeout=self._shutdown_timeout_seconds)
        except Exception:
            with self._state_lock:
                self._closed = True
            self._thread.join(timeout=self._shutdown_timeout_seconds)
            raise

    def __enter__(self) -> WindowsAudioDriver:
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()

    def _worker_loop(self, startup_future: Future[None]) -> None:
        try:
            self._co_initialize()
        except Exception as exc:
            startup_future.set_exception(exc)
            return

        startup_future.set_result(None)
        try:
            while True:
                item = self._queue.get()
                if item is _SHUTDOWN:
                    break
                fn, future = item  # type: ignore[misc]
                if future.set_running_or_notify_cancel():
                    try:
                        result = fn()
                    except Exception as exc:
                        future.set_exception(exc)
                    else:
                        future.set_result(result)
        finally:
            self._endpoint = None
            try:
                self._co_uninitialize()
            except Exception:
                logger.exception("Failed to uninitialize COM on audio worker thread")

    def _submit(self, fn: Callable[[], _T]) -> _T:
        future: Future[_T] = Future()
        with self._state_lock:
            if self._closed:
                raise RuntimeError("WindowsAudioDriver is closed")
            self._queue.put((fn, future))
        return future.result()

    def _log_unavailable(self, reason: str) -> None:
        if not self._unavailable_logged:
            logger.warning("Windows audio endpoint unavailable: %s", reason)
            self._unavailable_logged = True

    def _mark_available(self) -> None:
        if self._unavailable_logged:
            logger.info("Windows audio endpoint recovered")
            self._unavailable_logged = False

    def _acquire_endpoint(self) -> AudioEndpointProtocol | None:
        if self._endpoint is not None:
            return self._endpoint
        try:
            endpoint = self._endpoint_factory()
        except Exception as exc:
            self._log_unavailable(str(exc))
            return None
        if endpoint is None:
            self._log_unavailable("no active playback device")
            return None
        self._endpoint = endpoint
        return endpoint

    def _execute_on_endpoint(
        self,
        action: Callable[[AudioEndpointProtocol], _T],
        fallback: _T,
    ) -> _T:
        for attempt in range(2):
            endpoint = self._acquire_endpoint()
            if endpoint is None:
                return fallback
            try:
                result = action(endpoint)
            except Exception as exc:
                self._endpoint = None
                if attempt == 1:
                    self._log_unavailable(str(exc))
                    return fallback
                continue
            self._mark_available()
            return result
        return fallback

    def _get_state_worker(self) -> tuple[int, bool]:
        def _read(endpoint: AudioEndpointProtocol) -> tuple[int, bool]:
            level = _scalar_to_percent(endpoint.GetMasterVolumeLevelScalar())
            muted = bool(endpoint.GetMute())
            self._last_state = (level, muted)
            return self._last_state

        return self._execute_on_endpoint(_read, self._last_state)

    def _set_volume_worker(self, level: int) -> None:
        clamped = _clamp_percent(level)
        scalar = clamped / 100.0

        def _write(endpoint: AudioEndpointProtocol) -> None:
            endpoint.SetMasterVolumeLevelScalar(scalar, None)
            self._last_state = (clamped, self._last_state[1])

        self._execute_on_endpoint(_write, None)

    def _set_mute_worker(self, mute: bool) -> None:
        muted = bool(mute)

        def _write(endpoint: AudioEndpointProtocol) -> None:
            endpoint.SetMute(1 if muted else 0, None)
            self._last_state = (self._last_state[0], muted)

        self._execute_on_endpoint(_write, None)

    def get_state(self) -> tuple[int, bool]:
        return self._submit(self._get_state_worker)

    def set_volume(self, level: int) -> None:
        clamped = _clamp_percent(level)
        self._submit(lambda: self._set_volume_worker(clamped))

    def set_mute(self, mute: bool) -> None:
        muted = bool(mute)
        self._submit(lambda: self._set_mute_worker(muted))

    def close(self) -> None:
        with self._state_lock:
            if self._closed:
                return
            self._closed = True
            self._queue.put(_SHUTDOWN)

        if threading.current_thread() is not self._thread:
            self._thread.join(timeout=self._shutdown_timeout_seconds)
