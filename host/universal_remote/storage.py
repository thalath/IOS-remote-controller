"""SQLite persistence for paired devices and hashed per-device tokens."""

from __future__ import annotations

import hashlib
import hmac
import secrets
import sqlite3
import time
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

DB_FILENAME = "devices.db"
TOKEN_BYTES = 32

TokenStatus = Literal["valid", "revoked", "unknown"]

_CREATE_PAIRED_DEVICES_SQL = """
CREATE TABLE IF NOT EXISTS paired_devices (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    token_hash   TEXT NOT NULL UNIQUE,
    created_at   INTEGER NOT NULL,
    last_seen_at INTEGER,
    revoked_at   INTEGER
);
"""


def generate_device_token() -> str:
    """Return a cryptographically random 32-byte URL-safe per-device token."""
    return secrets.token_urlsafe(TOKEN_BYTES)


def hash_token(token: str) -> str:
    """Return the SHA-256 hex digest of a raw device token."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class PairedDevice:
    """Persisted paired controller device record."""

    id: str
    name: str
    token_hash: str
    created_at: int
    last_seen_at: int | None
    revoked_at: int | None

    @property
    def is_revoked(self) -> bool:
        return self.revoked_at is not None


@dataclass(frozen=True)
class TokenVerificationResult:
    """Outcome of verifying a raw device token against stored hashes."""

    status: TokenStatus
    device: PairedDevice | None


def _row_to_device(row: sqlite3.Row) -> PairedDevice:
    return PairedDevice(
        id=str(row["id"]),
        name=str(row["name"]),
        token_hash=str(row["token_hash"]),
        created_at=int(row["created_at"]),
        last_seen_at=None if row["last_seen_at"] is None else int(row["last_seen_at"]),
        revoked_at=None if row["revoked_at"] is None else int(row["revoked_at"]),
    )


class DeviceStore:
    """Manages SQLite storage for paired controller devices."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = Path(db_path)
        self.init_schema()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        try:
            yield conn
            conn.commit()
        finally:
            conn.close()

    def init_schema(self) -> None:
        """Create required tables if they do not already exist."""
        with self._connect() as conn:
            conn.execute(_CREATE_PAIRED_DEVICES_SQL)

    def create_device(
        self,
        name: str,
        token: str,
        *,
        now: int | None = None,
    ) -> PairedDevice:
        """Persist a newly paired device storing only the SHA-256 token hash."""
        clean_name = name.strip()
        if not clean_name:
            raise ValueError("Device name cannot be empty")
        if not token.strip():
            raise ValueError("Device token cannot be empty")

        device_id = str(uuid.uuid4())
        digest = hash_token(token)
        created_at = int(time.time()) if now is None else int(now)

        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO paired_devices (
                    id, name, token_hash, created_at, last_seen_at, revoked_at
                )
                VALUES (?, ?, ?, ?, NULL, NULL)
                """,
                (device_id, clean_name, digest, created_at),
            )

        return PairedDevice(
            id=device_id,
            name=clean_name,
            token_hash=digest,
            created_at=created_at,
            last_seen_at=None,
            revoked_at=None,
        )

    def verify_token(self, token: str) -> TokenVerificationResult:
        """Verify a raw device token and distinguish active, revoked, and unknown tokens."""
        if not token:
            return TokenVerificationResult(status="unknown", device=None)

        digest = hash_token(token)
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT id, name, token_hash, created_at, last_seen_at, revoked_at
                FROM paired_devices
                WHERE token_hash = ?
                """,
                (digest,),
            ).fetchone()

        if row is None:
            return TokenVerificationResult(status="unknown", device=None)

        device = _row_to_device(row)
        if not hmac.compare_digest(device.token_hash, digest):
            return TokenVerificationResult(status="unknown", device=None)

        if device.is_revoked:
            return TokenVerificationResult(status="revoked", device=device)

        return TokenVerificationResult(status="valid", device=device)

    def touch_last_seen(self, device_id: str, *, now: int | None = None) -> bool:
        """Update last_seen_at for a paired device; return True if a row was updated."""
        timestamp = int(time.time()) if now is None else int(now)
        with self._connect() as conn:
            cursor = conn.execute(
                "UPDATE paired_devices SET last_seen_at = ? WHERE id = ?",
                (timestamp, device_id),
            )
            return cursor.rowcount > 0

    def revoke_device(self, device_id: str, *, now: int | None = None) -> bool:
        """Mark an active device as revoked; return True if a row was updated."""
        timestamp = int(time.time()) if now is None else int(now)
        with self._connect() as conn:
            cursor = conn.execute(
                """
                UPDATE paired_devices
                SET revoked_at = ?
                WHERE id = ? AND revoked_at IS NULL
                """,
                (timestamp, device_id),
            )
            return cursor.rowcount > 0

    def list_active_devices(self) -> list[PairedDevice]:
        """Return non-revoked paired devices ordered by most recently seen/created."""
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, name, token_hash, created_at, last_seen_at, revoked_at
                FROM paired_devices
                WHERE revoked_at IS NULL
                ORDER BY COALESCE(last_seen_at, created_at) DESC, created_at DESC, id ASC
                """
            ).fetchall()
        return [_row_to_device(row) for row in rows]
