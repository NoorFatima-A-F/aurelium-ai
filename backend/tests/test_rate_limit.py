"""Gemini request pacing: sliding window, max wait, 429 cooldown, routes."""

from __future__ import annotations

import asyncio
import json
import logging
from types import SimpleNamespace

import pytest
from google.genai import errors

from src.providers.ai_provider import ProviderRateLimitError
from src.providers.gemini_provider import GeminiProvider
from src.providers.rate_limit import (
    DEFAULT_COOLDOWN_S,
    DEFAULT_MAX_WAIT_S,
    DEFAULT_RPM,
    RateLimiter,
    parse_retry_delay,
)
from src.services import classify_content as classify_module
from src.services.summarize import DISCLAIMER

from .test_gemini import GOOD


class FakeClock:
    """Monotonic fake clock; sleep() advances it instantly."""

    def __init__(self, start: float = 1000.0) -> None:
        self.now = start
        self.sleeps: list[float] = []

    def __call__(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds
        await asyncio.sleep(0)


def make_limiter(limit=3, max_wait=10.0, clock=None) -> tuple[RateLimiter, FakeClock]:
    clock = clock or FakeClock()
    return RateLimiter(limit, max_wait, clock=clock, sleep=clock.sleep), clock


QUOTA_429 = errors.ClientError(429, {"error": {
    "code": 429,
    "message": "You exceeded your current quota. Please retry in 41.7s.",
    "status": "RESOURCE_EXHAUSTED",
    "details": [
        {"@type": "type.googleapis.com/google.rpc.QuotaFailure",
         "violations": [{"quotaId": "GenerateRequestsPerMinutePerProjectPerModel"}]},
        {"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "56s"},
    ],
}})


# ── Env ──────────────────────────────────────────────────────────────────────

def test_env_defaults_and_invalid_values(monkeypatch):
    monkeypatch.delenv("GEMINI_RPM", raising=False)
    monkeypatch.delenv("GEMINI_MAX_WAIT_S", raising=False)
    lim = RateLimiter()
    assert (lim.limit, lim.max_wait_s) == (DEFAULT_RPM, DEFAULT_MAX_WAIT_S) == (14, 10.0)

    monkeypatch.setenv("GEMINI_RPM", "8")
    monkeypatch.setenv("GEMINI_MAX_WAIT_S", "2.5")
    lim = RateLimiter()
    assert (lim.limit, lim.max_wait_s) == (8, 2.5)

    for bad_rpm, bad_wait in (("abc", "x"), ("0", "-1"), ("-5", "nan"), ("1.5", "inf")):
        monkeypatch.setenv("GEMINI_RPM", bad_rpm)
        monkeypatch.setenv("GEMINI_MAX_WAIT_S", bad_wait)
        lim = RateLimiter()
        assert (lim.limit, lim.max_wait_s) == (14, 10.0)


def test_parse_retry_delay():
    assert parse_retry_delay(str(QUOTA_429)) == 56.0  # retryDelay preferred
    assert parse_retry_delay('"retryDelay": "12.5s"') == 12.5
    assert parse_retry_delay("Please retry in 12.3s.") == 12.3
    assert parse_retry_delay("quota exceeded") is None
    assert parse_retry_delay("") is None


# ── Sliding window ───────────────────────────────────────────────────────────

def test_allows_n_then_waits_for_oldest_slot(caplog):
    lim, clock = make_limiter(limit=3, max_wait=10.0)

    async def run():
        for _ in range(3):
            assert await lim.acquire() == 0.0
            clock.now += 17.0  # calls at t=0, 17, 34; now t=51
        with caplog.at_level(logging.INFO):
            waited = await lim.acquire()  # oldest frees at t=60
        return waited

    waited = asyncio.run(run())
    assert waited == pytest.approx(9.0)
    assert clock.sleeps == [pytest.approx(9.0)]
    assert "[AUR] Gemini pacing: waited 9.0s" in caplog.text


def test_rejects_when_wait_exceeds_max(caplog):
    lim, clock = make_limiter(limit=3, max_wait=10.0)

    async def run():
        for _ in range(3):
            await lim.acquire()
        clock.now += 5.0  # oldest slot frees in 55 s > 10 s
        with caplog.at_level(logging.WARNING):
            with pytest.raises(ProviderRateLimitError) as ei:
                await lim.acquire()
        return ei.value

    err = asyncio.run(run())
    assert err.status_code == 429
    assert err.retry_after == pytest.approx(55.0)
    assert clock.sleeps == []
    assert "Gemini pacing" in caplog.text and "rejected" in caplog.text


def test_window_slides_and_recovers():
    lim, clock = make_limiter(limit=2, max_wait=0.0)

    async def run():
        await lim.acquire()
        await lim.acquire()
        with pytest.raises(ProviderRateLimitError):
            await lim.acquire()
        clock.now += 60.0
        assert await lim.acquire() == 0.0
        assert await lim.acquire() == 0.0

    asyncio.run(run())


def test_concurrent_acquires_limit_14():
    lim, clock = make_limiter(limit=14, max_wait=10.0)

    async def run():
        return await asyncio.gather(*(lim.acquire() for _ in range(20)), return_exceptions=True)

    results = asyncio.run(run())
    immediate = [r for r in results if r == 0.0]
    rejected = [r for r in results if isinstance(r, ProviderRateLimitError)]
    assert len(immediate) == 14
    assert len(rejected) == 6
    assert all(r.retry_after == pytest.approx(60.0) for r in rejected)


def test_concurrent_waiters_get_distinct_future_slots():
    lim, clock = make_limiter(limit=2, max_wait=120.0)

    t0 = clock.now

    async def run():
        await lim.acquire()
        clock.now += 1.0
        await lim.acquire()  # slots at t0, t0+1
        return await asyncio.gather(lim.acquire(), lim.acquire())

    asyncio.run(run())
    # Two waiters reserve the two slots that free next (not the same one).
    assert list(lim._slots)[-2:] == [pytest.approx(t0 + 60.0), pytest.approx(t0 + 61.0)]


def test_limiter_works_across_event_loops():
    lim = RateLimiter(5, 0.0)
    asyncio.run(lim.acquire())
    asyncio.run(lim.acquire())  # new loop: lock is recreated, no RuntimeError
    assert len(lim._slots) == 2


# ── Cooldown after a Gemini 429 ──────────────────────────────────────────────

def test_cooldown_after_429_blocks_then_recovers(caplog):
    lim, clock = make_limiter(limit=14, max_wait=10.0)

    with caplog.at_level(logging.WARNING):
        assert lim.note_rate_limited(str(QUOTA_429)) == 56.0
    assert "[AUR] Gemini quota cooldown 56s" in caplog.text

    async def run():
        clock.now += 15.0
        with pytest.raises(ProviderRateLimitError) as ei:
            await lim.acquire()
        assert ei.value.retry_after == pytest.approx(41.0)
        clock.now += 41.0
        return await lim.acquire()

    assert asyncio.run(run()) == 0.0
    assert clock.sleeps == []  # cooldown fails fast, never waits


def test_waiter_rejected_by_cooldown_releases_its_slot():
    lim, clock = make_limiter(limit=2, max_wait=10.0)

    async def sleep_then_429(seconds):
        await clock.sleep(seconds)
        lim.note_rate_limited("Please retry in 20s.")  # a 429 arrives meanwhile

    async def run():
        await lim.acquire()
        clock.now += 55.0
        await lim.acquire()  # slots at t0, t0+55; window full
        lim._sleep = sleep_then_429
        with pytest.raises(ProviderRateLimitError):
            await lim.acquire()  # reserves t0+60, waits 5 s, then rejected
        assert len(lim._slots) == 2  # the reserved slot was given back
        lim._sleep = clock.sleep
        clock.now += 20.0  # cooldown over; t = t0+80, first slot expired
        return await lim.acquire()

    assert asyncio.run(run()) == 0.0
    assert len(lim._slots) == 2


def test_acquire_max_wait_zero_never_waits():
    lim, clock = make_limiter(limit=1, max_wait=10.0)

    async def run():
        await lim.acquire()
        clock.now += 55.0  # next slot frees in 5 s: the default caller would wait
        with pytest.raises(ProviderRateLimitError):
            await lim.acquire(max_wait_s=0)
        assert len(lim._slots) == 1 and clock.sleeps == []
        return await lim.acquire()

    assert asyncio.run(run()) == pytest.approx(5.0)


def test_cooldown_default_when_no_delay_in_text():
    lim, clock = make_limiter()
    assert lim.note_rate_limited("Quota exceeded for model") == DEFAULT_COOLDOWN_S == 30.0
    assert lim.cooldown_remaining() == pytest.approx(30.0)


class FakeModels:
    def __init__(self, reply=None, exc=None):
        self.reply, self.exc, self.calls = reply, exc, 0

    async def generate_content(self, *, model, contents, config):
        self.calls += 1
        if self.exc:
            raise self.exc
        return SimpleNamespace(text=self.reply)


def make_provider(limiter, **kw) -> tuple[GeminiProvider, FakeModels]:
    models = FakeModels(**kw)
    client = SimpleNamespace(aio=SimpleNamespace(models=models))
    return GeminiProvider(client=client, model="gemini-3.1-flash-lite", limiter=limiter), models


def test_provider_429_sets_cooldown_and_skips_next_call():
    lim, clock = make_limiter(limit=14)
    provider, models = make_provider(lim, exc=QUOTA_429)
    from src.schemas.content_features import AnalyzeRequest

    req = AnalyzeRequest(text="some title", source="youtube_shorts")
    with pytest.raises(ProviderRateLimitError) as ei:
        asyncio.run(provider.analyze(req))
    assert ei.value.status_code == 429 and ei.value.retry_after == 56.0
    assert models.calls == 1

    with pytest.raises(ProviderRateLimitError):
        asyncio.run(provider.analyze(req))
    assert models.calls == 1  # blocked locally: Gemini not called during cooldown

    clock.now += 57.0
    models.exc, models.reply = None, json.dumps(GOOD)
    assert asyncio.run(provider.analyze(req)).categories.stress == 0.8
    assert models.calls == 2


# ── Routes ───────────────────────────────────────────────────────────────────

def test_analyze_route_429_with_retry_after_header(client, caplog):
    lim, clock = make_limiter(limit=1, max_wait=0.0)
    provider, models = make_provider(lim, reply=json.dumps(GOOD))
    classify_module.set_provider(provider)
    body = {"text": "PRIVATE_TITLE_7", "source": "youtube_shorts"}

    assert client.post("/api/analyze", json=body).status_code == 200
    clock.now += 12.4
    with caplog.at_level(logging.DEBUG):
        resp = client.post("/api/analyze", json=body)
    assert resp.status_code == 429
    assert resp.headers["Retry-After"] == "48"  # ceil(47.6)
    assert resp.json() == {"detail": "AI provider rate limit reached.", "retryAfter": 48}
    assert models.calls == 1
    assert "PRIVATE_TITLE_7" not in caplog.text


def test_analyze_route_429_from_gemini_uses_retry_delay(client):
    lim, _ = make_limiter()
    provider, _ = make_provider(lim, exc=QUOTA_429)
    classify_module.set_provider(provider)
    resp = client.post("/api/analyze", json={"text": "t", "source": "youtube_shorts"})
    assert resp.status_code == 429
    assert resp.headers["Retry-After"] == "56"
    assert resp.json()["retryAfter"] == 56


def test_analyze_route_retry_after_at_least_one(client):
    class Raising:
        name, model = "gemini", "m"

        async def analyze(self, request):
            raise ProviderRateLimitError("x", retry_after=0.2)

    classify_module.set_provider(Raising())  # type: ignore[arg-type]
    resp = client.post("/api/analyze", json={"text": "t", "source": "youtube_shorts"})
    assert resp.status_code == 429
    assert resp.headers["Retry-After"] == "1"
    assert resp.json()["retryAfter"] == 1


def test_summary_falls_back_to_template_on_rate_limit(client):
    lim, clock = make_limiter(limit=1, max_wait=10.0)
    provider, models = make_provider(lim, reply="Most of today's Shorts were about work.")
    classify_module.set_provider(provider)
    asyncio.run(lim.acquire())  # window full for the next 60 s (> max wait)

    from .test_summary import make_req

    resp = client.post("/api/summary", json=make_req())
    assert resp.status_code == 200
    data = resp.json()
    assert data["source"] == "template"
    assert data["summary"].endswith(DISCLAIMER)
    assert models.calls == 0
    assert clock.sleeps == []  # failed fast instead of waiting 60 s


def test_summary_never_waits_for_a_slot_analyze_does(client):
    lim, clock = make_limiter(limit=1, max_wait=10.0)
    provider, models = make_provider(lim, reply=json.dumps(GOOD))
    classify_module.set_provider(provider)
    asyncio.run(lim.acquire())
    clock.now += 57.0  # next slot frees in 3 s (< max wait)

    from .test_summary import make_req

    resp = client.post("/api/summary", json=make_req())
    assert resp.status_code == 200 and resp.json()["source"] == "template"
    assert models.calls == 0 and clock.sleeps == []  # summary did not queue

    resp = client.post("/api/analyze", json={"text": "t", "source": "youtube_shorts"})
    assert resp.status_code == 200
    assert models.calls == 1 and clock.sleeps == [pytest.approx(3.0)]  # analyze still waits


def test_summary_falls_back_during_cooldown(client):
    lim, _ = make_limiter()
    provider, models = make_provider(lim, exc=QUOTA_429)
    classify_module.set_provider(provider)
    from .test_summary import make_req

    for expected_calls in (1, 1):  # second request: cooldown, Gemini not called
        resp = client.post("/api/summary", json=make_req())
        assert resp.status_code == 200 and resp.json()["source"] == "template"
        assert models.calls == expected_calls
