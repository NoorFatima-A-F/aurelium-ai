"""
debug.py

Privacy-safe logging helpers.

Titles, captions, comments and model replies are NEVER logged unless the
environment variable AUR_DEBUG=1 is set (local debugging only). Error logs
must only contain status codes and exception class names, never content.
"""

from __future__ import annotations

import logging
import os
from typing import Any

logger = logging.getLogger("aur.debug")


def debug_enabled() -> bool:
    return os.environ.get("AUR_DEBUG", "0").strip() == "1"


def debug_log(label: str, value: Any) -> None:
    """Log content only when AUR_DEBUG=1."""
    if debug_enabled():
        logger.info("[AUR_DEBUG] %s: %r", label, value)
