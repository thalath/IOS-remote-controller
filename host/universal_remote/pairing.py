"""Single-use PIN/QR pairing sessions and per-IP brute-force rate limiting."""

from __future__ import annotations

import logging
import math
import secrets
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

logger = logging.getLogger(__name__)

DEFAULT_PAIRING_TTL_SECONDS = 120
DEFAULT_MAX_FAILED_ATTEMPTS = 5
DEFAULT_RATE_LIMIT_WINDOW_SECONDS = 60
QR_TOKEN_BYTES = 16  # 128-bit random URL-safe code

PairingMode = Literal["pin", "qr"]
PairingClaimStatus = Literal["ok", "invalid", "expired", "rate_limited"]


@dataclass(frozen=True)
class PairingSession:
    """Short-lived, single-use pairing session credentials."""

    pin: str
    qr_code: str
    created_at: float
    expires_at: float


@dataclass(frozen=True)
class PairingClaimResult:
    """Result of attempting to claim a pairing session."""

    status: PairingClaimStatus
    retry_after: int | None = None


class PairingManager:
    """Manages active single-use pairing sessions and per-IP failure rate limits."""

    def __init__(
        self,
        *,
        ttl_seconds: int = DEFAULT_PAIRING_TTL_SECONDS,
        max_failed_attempts: int = DEFAULT_MAX_FAILED_ATTEMPTS,
        rate_limit_window_seconds: int = DEFAULT_RATE_LIMIT_WINDOW_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if ttl_seconds <= 0:
            raise ValueError("ttl_seconds must be positive")
        if max_failed_attempts <= 0:
            raise ValueError("max_failed_attempts must be positive")
        if rate_limit_window_seconds <= 0:
            raise ValueError("rate_limit_window_seconds must be positive")

        self._ttl_seconds = ttl_seconds
        self._max_failed_attempts = max_failed_attempts
        self._rate_limit_window_seconds = rate_limit_window_seconds
        self._clock = clock
        self._active_session: PairingSession | None = None
        self._failed_attempts: dict[str, deque[float]] = {}

    def create_session(self) -> PairingSession:
        """Create and store a fresh single-use PIN + QR pairing session."""
        now = self._clock()
        session = PairingSession(
            pin=f"{secrets.randbelow(1_000_000):06d}",
            qr_code=secrets.token_urlsafe(QR_TOKEN_BYTES),
            created_at=now,
            expires_at=now + self._ttl_seconds,
        )
        self._active_session = session
        return session

    def get_active_session(self) -> PairingSession | None:
        """Return the current pairing session if present and unexpired."""
        session = self._active_session
        if session is None or self._clock() >= session.expires_at:
            return None
        return session

    def _prune_failures(self, client_ip: str, now: float) -> deque[float]:
        cutoff = now - self._rate_limit_window_seconds
        history = self._failed_attempts.get(client_ip)
        if history is None:
            return deque()
        while history and history[0] <= cutoff:
            history.popleft()
        if not history:
            self._failed_attempts.pop(client_ip, None)
            return deque()
        return history

    def _record_failure(self, client_ip: str, now: float) -> None:
        history = self._failed_attempts.setdefault(client_ip, deque())
        history.append(now)

    def claim(
        self,
        *,
        credential: str,
        mode: PairingMode,
        client_ip: str,
    ) -> PairingClaimResult:
        """Validate a pairing PIN or QR code with single-use consumption and rate limiting."""
        now = self._clock()
        failures = self._prune_failures(client_ip, now)

        if len(failures) >= self._max_failed_attempts:
            oldest = failures[0]
            remaining = (oldest + self._rate_limit_window_seconds) - now
            retry_after = max(1, math.ceil(remaining))
            logger.warning("Rate-limited pairing attempt from %s", client_ip)
            return PairingClaimResult(status="rate_limited", retry_after=retry_after)

        session = self._active_session
        if session is None:
            self._record_failure(client_ip, now)
            return PairingClaimResult(status="invalid")

        if now >= session.expires_at:
            self._active_session = None
            self._record_failure(client_ip, now)
            return PairingClaimResult(status="expired")

        expected = session.pin if mode == "pin" else session.qr_code
        provided = credential.strip()

        if not provided or not secrets.compare_digest(provided, expected):
            self._record_failure(client_ip, now)
            return PairingClaimResult(status="invalid")

        # Single-use: immediately consume the active session on successful match
        self._active_session = None
        self._failed_attempts.pop(client_ip, None)
        return PairingClaimResult(status="ok")
