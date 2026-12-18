"""Zeroconf (.local) mDNS service advertisement for LAN host discovery."""

from __future__ import annotations

import ipaddress
import logging
import re
import socket
import threading
from collections.abc import Callable
from typing import Any, Protocol

from universal_remote.config import HostConfig
from universal_remote.protocol import PROTOCOL_VERSION

logger = logging.getLogger(__name__)

MDNS_SERVICE_TYPE = "_http._tcp.local."


def format_mdns_slug(host_name: str) -> str:
    """Normalize a display host name into a DNS-SD / mDNS label slug."""
    slug = re.sub(r"[^a-z0-9]+", "-", host_name.lower()).strip("-")
    return slug or "pc"


def format_mdns_hostname(host_name: str) -> str:
    """Convert a display host name into a valid .local hostname (without trailing dot)."""
    return f"{format_mdns_slug(host_name)}.local"


class MdnsAdvertiserProtocol(Protocol):
    """Minimal mDNS advertiser interface injected into FastAPI lifespan."""

    @property
    def is_running(self) -> bool: ...

    @property
    def mdns_host(self) -> str: ...

    def start(self) -> bool: ...

    def stop(self) -> None: ...


class NoopMdnsAdvertiser:
    """Safe no-op advertiser for tests and environments with mDNS disabled."""

    def __init__(self, host_name: str = "pc") -> None:
        self._mdns_host = format_mdns_hostname(host_name)

    @property
    def is_running(self) -> bool:
        return False

    @property
    def mdns_host(self) -> str:
        return self._mdns_host

    def start(self) -> bool:
        return False

    def stop(self) -> None:
        return None


def _default_zeroconf_factory() -> Any:
    from zeroconf import Zeroconf

    return Zeroconf()


def _default_service_info_factory(**kwargs: Any) -> Any:
    from zeroconf import ServiceInfo

    return ServiceInfo(**kwargs)


def _pack_ipv4(ip: str) -> bytes:
    parsed = ipaddress.IPv4Address(ip)
    return socket.inet_aton(str(parsed))


class MdnsAdvertiser:
    """Advertises the PC host via Zeroconf (_http._tcp.local. / <slug>.local)."""

    def __init__(
        self,
        *,
        host_name: str,
        host_id: str,
        port: int,
        ip: str,
        version: int = PROTOCOL_VERSION,
        zeroconf_factory: Callable[[], Any] | None = None,
        service_info_factory: Callable[..., Any] | None = None,
    ) -> None:
        self._host_name = host_name
        self._host_id = host_id
        self._port = int(port)
        self._ip = ip
        self._version = int(version)
        self._slug = format_mdns_slug(host_name)
        self._mdns_host = f"{self._slug}.local"
        self._zeroconf_factory = (
            _default_zeroconf_factory if zeroconf_factory is None else zeroconf_factory
        )
        self._service_info_factory = (
            _default_service_info_factory
            if service_info_factory is None
            else service_info_factory
        )
        self._lock = threading.Lock()
        self._zeroconf: Any | None = None
        self._service_info: Any | None = None

    @property
    def is_running(self) -> bool:
        with self._lock:
            return self._zeroconf is not None and self._service_info is not None

    @property
    def mdns_host(self) -> str:
        return self._mdns_host

    @property
    def service_info(self) -> Any | None:
        with self._lock:
            return self._service_info

    def build_service_info(self) -> Any:
        """Construct the Zeroconf ServiceInfo describing this LAN host."""
        return self._service_info_factory(
            type_=MDNS_SERVICE_TYPE,
            name=f"{self._slug}.{MDNS_SERVICE_TYPE}",
            addresses=[_pack_ipv4(self._ip)],
            port=self._port,
            properties={
                "host_id": self._host_id,
                "version": str(self._version),
            },
            server=f"{self._mdns_host}.",
        )

    def start(self) -> bool:
        """Register the mDNS service idempotently, degrading gracefully on errors."""
        with self._lock:
            if self._zeroconf is not None and self._service_info is not None:
                return True

            zc: Any | None = None
            try:
                info = self.build_service_info()
                zc = self._zeroconf_factory()
                zc.register_service(info)
            except Exception as exc:
                logger.warning(
                    "mDNS advertisement unavailable for %s (%s:%d): %s",
                    self._mdns_host,
                    self._ip,
                    self._port,
                    exc,
                )
                if zc is not None:
                    try:
                        zc.close()
                    except Exception as close_exc:
                        logger.debug(
                            "Ignoring Zeroconf close error after failed start: %s",
                            close_exc,
                        )
                self._zeroconf = None
                self._service_info = None
                return False

            self._zeroconf = zc
            self._service_info = info
            logger.info(
                "Advertising mDNS service %s at %s:%d",
                self._mdns_host,
                self._ip,
                self._port,
            )
            return True

    def stop(self) -> None:
        """Unregister and close the Zeroconf advertiser idempotently."""
        with self._lock:
            zc = self._zeroconf
            info = self._service_info
            self._zeroconf = None
            self._service_info = None

        if zc is None:
            return

        if info is not None:
            try:
                zc.unregister_service(info)
            except Exception as exc:
                logger.warning("Failed to unregister mDNS service %s: %s", self._mdns_host, exc)

        try:
            zc.close()
        except Exception as exc:
            logger.warning("Failed to close Zeroconf cleanly: %s", exc)


def create_mdns_advertiser(
    config: HostConfig,
    ip: str,
    version: int = PROTOCOL_VERSION,
) -> MdnsAdvertiserProtocol:
    """Create the default Zeroconf advertiser for the given HostConfig."""
    return MdnsAdvertiser(
        host_name=config.host_name,
        host_id=config.host_id,
        port=config.port,
        ip=ip,
        version=version,
    )
