"""Shared pytest fixtures preventing unintended real network multicast during tests."""

from __future__ import annotations

import pytest

from universal_remote.config import HostConfig
from universal_remote.discovery import NoopMdnsAdvertiser


@pytest.fixture(autouse=True)
def _disable_real_mdns_in_tests(monkeypatch: pytest.MonkeyPatch) -> None:
    """Replace default Zeroconf factory in server.py with a no-op advertiser during tests."""

    def _noop_factory(
        config: HostConfig,
        ip: str,
        version: int = 1,
    ) -> NoopMdnsAdvertiser:
        return NoopMdnsAdvertiser(host_name=config.host_name)

    monkeypatch.setattr("universal_remote.server.create_mdns_advertiser", _noop_factory)
