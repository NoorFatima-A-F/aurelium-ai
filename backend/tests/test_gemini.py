"""GeminiProvider with a mocked google-genai client (no network, no key)."""

from __future__ import annotations

import asyncio
import json
import logging
from types import SimpleNamespace

import pytest
from google.genai import errors, types

from src.providers.ai_provider import ProviderError, ProviderTimeoutError
from src.providers import gemini_provider as gp
from src.providers.gemini_provider import GeminiProvider
from src.providers.prompt import PROMPT_VERSION, SYSTEM_PROMPT
from src.schemas.content_features import AnalyzeRequest, LLMContentFeatures
from src.services import classify_content as classify_module

GOOD = {
    "categories": {"stress": 0.8, "comparison": 0.6, "anger": 0, "sadness": 0,
                   "fear": 0.1, "uplifting": 0, "learning": 0.2},
    "intensity": 0.7,
    "sentiment": -0.4,
    "themes": ["work_hustle", "wealth_luxury"],
    "evidence": {"stress": "career deadline framed as urgent",
                 "comparison": "luxury car shown as a goal",
                 "fear": "dropped: below threshold"},
    "isPromotional": False,
    "language": "mixed",
    "insufficientContext": False,
}


class FakeModels:
    def __init__(self, reply=None, exc=None, delay=0.0):
        self.reply, self.exc, self.delay = reply, exc, delay
        self.calls: list[dict] = []

    async def generate_content(self, *, model, contents, config):
        self.calls.append({"model": model, "contents": contents, "config": config})
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.exc:
            raise self.exc
        return SimpleNamespace(text=self.reply)


def make_provider(**kw) -> tuple[GeminiProvider, FakeModels]:
    models = FakeModels(**kw)
    client = SimpleNamespace(aio=SimpleNamespace(models=models))
    return GeminiProvider(client=client, model="gemini-3.1-flash-lite"), models


def _req(text="Job nahi mili? 99% log yehi galti karte hain"):
    return AnalyzeRequest(text=text, source="youtube_shorts")


def test_success_path_and_request_config():
    provider, models = make_provider(reply=json.dumps(GOOD))
    out = asyncio.run(provider.analyze(_req()))

    assert out.categories.stress == 0.8
    assert out.themes == ["work_hustle", "wealth_luxury"]
    assert set(out.evidence.model_dump()) == {"stress", "comparison"}
    assert out.model == "gemini-3.1-flash-lite"
    assert out.promptVersion == PROMPT_VERSION

    call = models.calls[0]
    assert call["model"] == "gemini-3.1-flash-lite"
    assert "99% log yehi galti" in call["contents"]
    cfg: types.GenerateContentConfig = call["config"]
    assert cfg.system_instruction == SYSTEM_PROMPT
    assert cfg.temperature == 0
    assert cfg.response_mime_type == "application/json"
    assert cfg.response_schema is LLMContentFeatures
    assert cfg.max_output_tokens == 800


def test_fenced_json_is_repaired():
    provider, _ = make_provider(reply="```json\n" + json.dumps(GOOD) + "\n```")
    out = asyncio.run(provider.analyze(_req()))
    assert out.categories.comparison == 0.6


def test_malformed_json_raises_provider_error():
    provider, _ = make_provider(reply="Sorry, I cannot help with that")
    with pytest.raises(ProviderError) as ei:
        asyncio.run(provider.analyze(_req()))
    assert ei.value.status_code is None


def test_empty_reply_raises_provider_error():
    provider, _ = make_provider(reply=None)
    with pytest.raises(ProviderError):
        asyncio.run(provider.analyze(_req()))


def test_429_maps_to_provider_error_429():
    exc = errors.ClientError(
        429, {"error": {"code": 429, "message": "quota exceeded", "status": "RESOURCE_EXHAUSTED"}}
    )
    provider, _ = make_provider(exc=exc)
    with pytest.raises(ProviderError) as ei:
        asyncio.run(provider.analyze(_req()))
    assert ei.value.status_code == 429


def test_quota_message_maps_to_429():
    provider, _ = make_provider(exc=RuntimeError("Quota exceeded for model"))
    with pytest.raises(ProviderError) as ei:
        asyncio.run(provider.analyze(_req()))
    assert ei.value.status_code == 429


def test_other_api_error_has_no_content_in_message():
    exc = errors.ServerError(500, {"error": {"code": 500, "message": "echo: SECRET_TITLE"}})
    provider, _ = make_provider(exc=exc)
    with pytest.raises(ProviderError) as ei:
        asyncio.run(provider.analyze(_req("SECRET_TITLE")))
    assert ei.value.status_code == 500
    assert "SECRET_TITLE" not in str(ei.value)


def test_timeout(monkeypatch):
    monkeypatch.setattr(gp, "REQUEST_TIMEOUT_S", 0.01)
    provider, _ = make_provider(reply=json.dumps(GOOD), delay=0.5)
    with pytest.raises(ProviderTimeoutError):
        asyncio.run(provider.analyze(_req()))


def test_route_returns_429_and_logs_no_content(client, caplog):
    exc = errors.ClientError(429, {"error": {"code": 429, "status": "RESOURCE_EXHAUSTED"}})
    provider, _ = make_provider(exc=exc)
    classify_module.set_provider(provider)
    with caplog.at_level(logging.DEBUG):
        resp = client.post(
            "/api/analyze", json={"text": "PRIVATE_TITLE_42", "source": "youtube_shorts"}
        )
    assert resp.status_code == 429
    assert "PRIVATE_TITLE_42" not in caplog.text


def test_route_success_via_gemini_and_health(client):
    provider, _ = make_provider(reply=json.dumps(GOOD))
    classify_module.set_provider(provider)
    data = client.post(
        "/api/analyze", json={"text": "Some title", "source": "youtube_shorts"}
    ).json()
    assert data["model"] == "gemini-3.1-flash-lite"
    assert data["evidence"] == {
        "stress": "career deadline framed as urgent",
        "comparison": "luxury car shown as a goal",
    }
    health = client.get("/health").json()
    assert health["provider"] == "gemini" and health["model"] == "gemini-3.1-flash-lite"


def test_provider_selection(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "")
    assert classify_module.select_provider_name() == "mock"
    monkeypatch.setenv("GEMINI_API_KEY", "g-test")
    assert classify_module.select_provider_name() == "gemini"

    monkeypatch.setenv("GEMINI_MODEL", "")
    p = classify_module.get_provider()  # real genai.Client: no network on construction
    assert p.name == "gemini" and p.model == gp.DEFAULT_MODEL == "gemini-3.1-flash-lite"


def test_hung_call_is_retried_once_then_times_out(monkeypatch):
    """A Gemini call that hangs is retried once; a second hang becomes a timeout."""
    import asyncio
    from src.providers import gemini_provider as gp
    from src.providers.ai_provider import ProviderTimeoutError

    monkeypatch.setattr(gp, "REQUEST_TIMEOUT_S", 0.05)
    calls = {"n": 0}

    class Models:
        async def generate_content(self, **kwargs):
            calls["n"] += 1
            if calls["n"] == 1:
                await asyncio.sleep(1)  # hangs past the timeout
            class R:
                text = '{"categories": {"learning": 0.9}, "intensity": 0.2, "sentiment": 0.1, "themes": ["education"], "evidence": {}, "isPromotional": false, "language": "en", "insufficientContext": false}'
            return R()

    class Aio:
        models = Models()

    class Client:
        aio = Aio()

    prov = gp.GeminiProvider(client=Client(), model="test-model")
    out = asyncio.run(prov._generate("x", None))
    assert calls["n"] == 2 and out is not None

    calls["n"] = 0

    class SlowModels:
        async def generate_content(self, **kwargs):
            calls["n"] += 1
            await asyncio.sleep(1)

    Aio.models = SlowModels()
    import pytest
    with pytest.raises(ProviderTimeoutError):
        asyncio.run(prov._generate("x", None))
    assert calls["n"] == 2
