"""WebSocket connection registry tracking authenticated devices and broadcasts."""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from typing import Any

from fastapi import WebSocket

logger = logging.getLogger(__name__)

CountObserver = Callable[[int], None]


class ConnectionManager:
    """Tracks authenticated WebSocket connections per device_id with resilient broadcast."""

    def __init__(self, *, on_count_change: CountObserver | None = None) -> None:
        self._lock = threading.Lock()
        self._connections: dict[str, set[WebSocket]] = {}
        self._observers: list[CountObserver] = []
        if on_count_change is not None:
            self._observers.append(on_count_change)

    def add_observer(self, callback: CountObserver) -> None:
        """Subscribe to active connection count changes."""
        with self._lock:
            if callback not in self._observers:
                self._observers.append(callback)

    def remove_observer(self, callback: CountObserver) -> None:
        """Unsubscribe a previously registered connection count observer."""
        with self._lock:
            if callback in self._observers:
                self._observers.remove(callback)

    def _notify_observers(self, count: int) -> None:
        with self._lock:
            observers = list(self._observers)
        for observer in observers:
            try:
                observer(count)
            except Exception as exc:
                logger.warning("Connection count observer failed: %s", exc)

    def _unlocked_count(self) -> int:
        return sum(len(sockets) for sockets in self._connections.values())

    def register(self, device_id: str, websocket: WebSocket) -> None:
        """Register an authenticated WebSocket for the given device_id."""
        new_count: int | None = None
        with self._lock:
            sockets = self._connections.setdefault(device_id, set())
            if websocket not in sockets:
                sockets.add(websocket)
                new_count = self._unlocked_count()
        if new_count is not None:
            self._notify_observers(new_count)

    def unregister(self, device_id: str, websocket: WebSocket) -> None:
        """Remove a WebSocket registration, pruning empty device buckets."""
        new_count: int | None = None
        with self._lock:
            sockets = self._connections.get(device_id)
            if not sockets or websocket not in sockets:
                return
            sockets.discard(websocket)
            if not sockets:
                self._connections.pop(device_id, None)
            new_count = self._unlocked_count()
        self._notify_observers(new_count)

    def active_count(self) -> int:
        """Return the total number of active authenticated WebSocket connections."""
        with self._lock:
            return self._unlocked_count()

    def active_device_ids(self) -> set[str]:
        """Return the set of device IDs with at least one active connection."""
        with self._lock:
            return set(self._connections.keys())

    async def close_device(
        self,
        device_id: str,
        *,
        code: int = 4003,
        reason: str = "revoked",
    ) -> int:
        """Immediately unregister and close all active WebSockets for device_id."""
        new_count: int | None = None
        with self._lock:
            sockets = list(self._connections.pop(device_id, ()))
            if sockets:
                new_count = self._unlocked_count()

        if new_count is not None:
            self._notify_observers(new_count)

        for ws in sockets:
            try:
                await ws.close(code=code, reason=reason)
            except Exception as exc:
                logger.debug(
                    "Closing WebSocket for revoked device %s raised: %s",
                    device_id,
                    exc,
                )

        return len(sockets)

    async def broadcast_json(self, payload: dict[str, Any]) -> None:
        """Send a JSON payload to all authenticated sockets, pruning dead connections."""
        with self._lock:
            snapshot: list[tuple[str, WebSocket]] = [
                (device_id, ws)
                for device_id, sockets in self._connections.items()
                for ws in sockets
            ]
        for device_id, ws in snapshot:
            try:
                await ws.send_json(payload)
            except Exception as exc:
                logger.debug(
                    "Dropping unreachable WebSocket for device %s during broadcast: %s",
                    device_id,
                    exc,
                )
                self.unregister(device_id, ws)
