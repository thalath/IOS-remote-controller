"""SQLite persistence for paired devices."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

DB_FILENAME = "devices.db"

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
