"""/health, /api/analyze and the mock provider."""

from __future__ import annotations

import asyncio
import json

from src.providers.mock_provider import MockProvider
from src.providers.prompt import PROMPT_VERSION
from src.schemas.content_features import (
    CATEGORY_KEYS,
    CLEAR_THRESHOLD,
    HEAVY_KEYS,
    THEME_KEYS,
    AnalyzeRequest,
)

RESPONSE_KEYS = {
    "categories", "intensity", "sentiment", "themes", "evidence",
    "isPromotional", "language", "insufficientContext", "model", "promptVersion",
}


def _post(client, body):
    return client.post(
        "/api/analyze", content=json.dumps(body), headers={"Content-Type": "application/json"}
    )


# ── /health ──────────────────────────────────────────────────────────────────

def test_health_fields(client):
    resp = client.get("/health")
    assert resp.status_code == 200
    assert resp.json() == {
        "status": "ok",
        "provider": "mock",
        "model": "mock",
        "promptVersion": PROMPT_VERSION,
        "version": "0.2.1",
    }


def test_health_does_not_expose_secrets(client, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "")
    body = client.get("/health").text
    assert "API_KEY" not in body


def test_transcribe_route_removed(client):
    assert client.post("/api/transcribe", json={}).status_code == 404


# ── /api/analyze ─────────────────────────────────────────────────────────────

def test_analyze_returns_full_schema(client):
    resp = _post(client, {"text": "Papa ka love letter 😂", "source": "youtube_shorts"})
    assert resp.status_code == 200
    data = resp.json()
    assert set(data) == RESPONSE_KEYS
    assert set(data["categories"]) == set(CATEGORY_KEYS)
    assert all(0.0 <= v <= 1.0 for v in data["categories"].values())
    assert 0.0 <= data["intensity"] <= 1.0
    assert -1.0 <= data["sentiment"] <= 1.0
    assert len(data["themes"]) <= 2 and all(t in THEME_KEYS for t in data["themes"])
    assert set(data["evidence"]) <= set(CATEGORY_KEYS)
    assert isinstance(data["isPromotional"], bool)
    assert isinstance(data["language"], str) and data["language"]
    assert data["insufficientContext"] is False
    assert data["model"] == "mock"
    assert data["promptVersion"] == PROMPT_VERSION


def test_analyze_is_deterministic(client):
    body = {"text": "Day in the life of a software engineer", "source": "youtube_shorts"}
    assert _post(client, body).json() == _post(client, body).json()


def test_analyze_rejects_instagram(client):
    resp = _post(client, {"text": "some reel", "source": "instagram_reels"})
    assert resp.status_code == 422


def test_analyze_rejects_empty_text(client):
    assert _post(client, {"text": "", "source": "youtube_shorts"}).status_code == 422


def test_analyze_rejects_missing_source(client):
    assert _post(client, {"text": "some text"}).status_code == 422


def test_analyze_rejects_too_long_text(client):
    resp = _post(client, {"text": "x" * 2001, "source": "youtube_shorts"})
    assert resp.status_code == 422


def test_analyze_rejects_oversized_body(client):
    resp = _post(client, {"text": "x" * 20000, "source": "youtube_shorts"})
    assert resp.status_code == 413


def test_analyze_accepts_2000_chars_of_urdu(client):
    resp = _post(client, {"text": "ک" * 2000, "source": "youtube_shorts"})
    assert resp.status_code == 200


def test_analyze_never_echoes_input(client):
    resp = _post(client, {"text": "SECRET_CANARY_12345", "source": "youtube_shorts"})
    assert resp.status_code == 200
    assert "SECRET_CANARY_12345" not in resp.text


def test_validation_error_does_not_echo_input(client):
    resp = _post(client, {"text": "SECRET_CANARY_999", "source": "instagram_reels"})
    assert resp.status_code == 422
    assert "SECRET_CANARY_999" not in resp.text


def test_insufficient_context_for_meaningless_text(client):
    for text in ["YouTube", "ab", "#️⃣ !!"]:
        data = _post(client, {"text": text, "source": "youtube_shorts"}).json()
        assert data["insufficientContext"] is True, text
        assert all(v == 0 for v in data["categories"].values())


# ── Mock variety ─────────────────────────────────────────────────────────────

def _classify(text: str):
    return asyncio.run(MockProvider().analyze(AnalyzeRequest(text=text, source="youtube_shorts")))


def test_mock_variety_over_a_feed():
    titles = [f"Short #{i}: random vlog moment {i * 7}" for i in range(50)]
    clear: set[str] = set()
    heavy = 0
    for t in titles:
        f = _classify(t)
        cats = {k for k, v in f.categories.model_dump().items() if v >= CLEAR_THRESHOLD}
        clear |= cats
        heavy += bool(cats & set(HEAVY_KEYS))
    assert len(clear) >= 3
    assert 8 <= heavy <= 30  # roughly a third heavy, never all or nothing


def test_mock_marks_promotions():
    promo = [
        "Mega SALE on sneakers, shop now",
        "Order now, only Rs 999",
        "Best price on iPhone 16 with discount",
    ]
    for t in promo:
        assert _classify(t).isPromotional is True, t
    assert _classify("Cute cat learns to open the door").isPromotional is False


def test_mock_evidence_only_for_clear_categories():
    for i in range(30):
        f = _classify(f"Clip {i} with a twist ending")
        cats = f.categories.model_dump()
        for key in f.evidence.model_dump():
            assert cats[key] >= CLEAR_THRESHOLD


# ── Evidence privacy ─────────────────────────────────────────────────────────

def test_drop_copied_evidence_three_word_rule():
    from src.routes.analyze import drop_copied_evidence
    from src.schemas.content_features import ContentFeatures

    def features(**evidence):
        return ContentFeatures(
            categories={k: 0.9 for k in CATEGORY_KEYS}, evidence=evidence,
            model="m", promptVersion="v",
        )

    text = "My BOSS fired me today!!! Comments: 'so sad, stay strong bro' 😢"
    out = drop_copied_evidence(features(
        stress="boss fired me",                      # 3 words copied (case/punct ignored)
        sadness="So sad... stay strong",             # 3+ words copied across punctuation
        anger="fired, today",                        # 2 words, not a run in the input: kept
        fear="job loss framed as sudden",            # paraphrase: kept
        uplifting="supportive comment",              # kept
        learning="me today comments",                # run spans title and comments: dropped
    ), text)
    assert out.evidence.model_dump() == {
        "anger": "fired, today",
        "fear": "job loss framed as sudden",
        "uplifting": "supportive comment",
    }


def test_drop_copied_evidence_keeps_two_word_overlap_and_non_latin():
    from src.routes.analyze import drop_copied_evidence
    from src.schemas.content_features import ContentFeatures

    f = ContentFeatures(categories={"stress": 0.9, "sadness": 0.9},
                        evidence={"stress": "exam pressure ahead", "sadness": "दिल टूट गया"},
                        model="m", promptVersion="v")
    out = drop_copied_evidence(f, "Exam pressure is real | दिल टूट गया यार")
    assert out.evidence.model_dump() == {"stress": "exam pressure ahead"}


def test_analyze_route_drops_evidence_quoting_the_input(client):
    from src.services import classify_content as classify_module

    class Quoting(MockProvider):
        async def analyze(self, request):
            from src.schemas.content_features import ContentFeatures
            return ContentFeatures(
                categories={"stress": 0.9, "learning": 0.8},
                evidence={"stress": "Deadline tomorrow, no sleep", "learning": "study tips shown"},
                model="m", promptVersion="v",
            )

    classify_module.set_provider(Quoting())
    data = _post(client, {"text": "deadline tomorrow no sleep #study", "source": "youtube_shorts"}).json()
    assert data["evidence"] == {"learning": "study tips shown"}
