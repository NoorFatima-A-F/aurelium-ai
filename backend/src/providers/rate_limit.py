"""
rate_limit.py

In-process request pacing for the Gemini provider (shared by /api/analyze and
/api/summary, since both go through the same provider instance).

  - Sliding 60 s window, at most GEMINI_RPM calls (default 14; the free tier
    allows about 15 requests per minute per model).
  - When the window is full, a caller waits for the next free slot, but only if
    that wait is <= GEMINI_MAX_WAIT_S (default 10); otherwise it fails fast with
    ProviderRateLimitError(retry_after=...).
  - Cooldown: after Gemini itself answers 429, no new calls are made until its
    retry delay has passed (fail fast with the remaining seconds). A caller
    that was already waiting is rejected too, and its reserved slot is freed.
  - acquire(max_wait_s=0) only takes a slot that is free right now (used by
    /api/summary so it never queues ahead of /api/analyze).

Slots are reserved under an asyncio.Lock (created lazily per running event loop)
and the wait happens outside the lock, so concurrent requests are paced in
arrival order without blocking each other. Clock and sleep are injectable.
Logs never contain request content.
"""

from __future__ import annotations

import asyncio
import logging
import os
import re
import time
from collections import deque
from typing import Awaitable, Callable, Optional

from .ai_provider import ProviderRateLimitError

logger = logging.getLogger(__name__)

WINDOW_S = 60.0
DEFAULT_RPM = 14
DEFAULT_MAX_WAIT_S = 10.0
DEFAULT_COOLDOWN_S = 30.0
MAX_COOLDOWN_S = 3600.0

_RETRY_PATTERNS = (
    # 'retryDelay': '56s'  /  "retryDelay": "56.5s"  /  retryDelay=56s
    re.compile(r"retryDelay['\"]?\s*[:=]\s*['\"]?(\d+(?:\.\d+)?)\s*s", re.IGNORECASE),
    # "Please retry in 12.3s."
    re.compile(r"retry in\s+(\d+(?:\.\d+)?)\s*s", re.IGNORECASE),
)


def parse_retry_delay(text: str) -> Optional[float]:
    """Retry delay in seconds from a Gemini 429 error text, or None if absent."""
    for pattern in _RETRY_PATTERNS:
        m = pattern.search(text or "")
        if m:
            return float(m.group(1))
    return None


def _env_int(name: str, default: int) -> int:
    try:
        value = int(os.environ.get(name, "").strip())
    except ValueError:
        return default
    return value if value > 0 else default


def _env_float(name: str, default: float) -> float:
    try:
        value = float(os.environ.get(name, "").strip())
    except ValueError:
        return default
    return value if value >= 0 and value == value and value != float("inf") else default


class RateLimiter:
    """Sliding-window limiter with a server-imposed cooldown."""

    def __init__(
        self,
        limit: Optional[int] = None,
        max_wait_s: Optional[float] = None,
        *,
        window_s: float = WINDOW_S,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[object]] = asyncio.sleep,
    ) -> None:
        self.limit = limit if limit is not None else _env_int("GEMINI_RPM", DEFAULT_RPM)
        self.max_wait_s = (
            max_wait_s if max_wait_s is not None
            else _env_float("GEMINI_MAX_WAIT_S", DEFAULT_MAX_WAIT_S)
        )
        self.window_s = window_s
        self._clock = clock
        self._sleep = sleep
        # Start times of granted calls, non-decreasing; may include future
        # (reserved) slots of callers that are still waiting.
        self._slots: deque[float] = deque()
        self._cooldown_until = 0.0
        self._lock: Optional[asyncio.Lock] = None
        self._lock_loop: Optional[asyncio.AbstractEventLoop] = None

    # ── Public API ──────────────────────────────────────────────────────────

    async def acquire(self, max_wait_s: Optional[float] = None) -> float:
        """Wait for a slot (<= max_wait_s, default self.max_wait_s). Returns
        seconds waited. Raises ProviderRateLimitError when no slot is available
        in time. max_wait_s=0 means "only if a slot is free right now"."""
        max_wait = self.max_wait_s if max_wait_s is None else max_wait_s
        async with self._lock_for_running_loop():
            now = self._clock()
            self._check_cooldown(now)
            while self._slots and self._slots[0] <= now - self.window_s:
                self._slots.popleft()
            if len(self._slots) < self.limit:
                self._slots.append(now)
                return 0.0
            slot = max(now, self._slots[-self.limit] + self.window_s)
            wait = slot - now
            if wait > max_wait:
                logger.warning("[AUR] Gemini pacing: limit %d/min reached, rejected (retry in %.0fs)",
                               self.limit, wait)
                raise ProviderRateLimitError(
                    "Gemini request pacing: local rate limit reached.", retry_after=wait
                )
            self._slots.append(slot)

        logger.info("[AUR] Gemini pacing: waiting %.1fs", wait)
        try:
            await self._sleep(wait)
            # A 429 may have arrived while we were waiting.
            self._check_cooldown(self._clock())
        except BaseException:
            # Rejected (cooldown) or cancelled: the reserved slot was never used.
            self._release(slot)
            raise
        logger.info("[AUR] Gemini pacing: waited %.1fs", wait)
        return wait

    def note_rate_limited(self, error_text: str = "") -> float:
        """Record a 429 from Gemini. Returns the cooldown in seconds."""
        delay = parse_retry_delay(error_text)
        if delay is None:
            delay = DEFAULT_COOLDOWN_S
        delay = min(max(delay, 1.0), MAX_COOLDOWN_S)
        self._cooldown_until = max(self._cooldown_until, self._clock() + delay)
        logger.warning("[AUR] Gemini quota cooldown %.0fs", delay)
        return delay

    def cooldown_remaining(self) -> float:
        return max(0.0, self._cooldown_until - self._clock())

    # ── Internals ───────────────────────────────────────────────────────────

    def _release(self, slot: float) -> None:
        """Give back a reserved slot that was not used (no await: atomic in asyncio)."""
        try:
            self._slots.remove(slot)
        except ValueError:
            pass  # already slid out of the window

    def _check_cooldown(self, now: float) -> None:
        remaining = self._cooldown_until - now
        if remaining > 0:
            logger.warning("[AUR] Gemini quota cooldown: rejected, %.0fs left", remaining)
            raise ProviderRateLimitError(
                "Gemini quota cooldown in effect.", retry_after=remaining
            )

    def _lock_for_running_loop(self) -> asyncio.Lock:
        """asyncio.Lock binds to the loop it is first contended on; keep one per loop."""
        loop = asyncio.get_running_loop()
        if self._lock is None or self._lock_loop is not loop:
            self._lock = asyncio.Lock()
            self._lock_loop = loop
        return self._lock
