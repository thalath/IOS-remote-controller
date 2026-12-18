"""Entrypoint for launching the Universal PC Remote Controller host server."""

from __future__ import annotations

import logging

import uvicorn

from universal_remote.config import load_config
from universal_remote.server import create_app


def main() -> None:
    """Configure logging, load host config, and start uvicorn on LAN."""
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    )
    config = load_config()
    app = create_app()
    uvicorn.run(app, host="0.0.0.0", port=config.port)


if __name__ == "__main__":
    main()
