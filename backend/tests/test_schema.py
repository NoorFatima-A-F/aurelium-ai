"""ContentFeatures / LLMContentFeatures validation: clamping and filtering."""

from __future__ import annotations

from src.providers.prompt import (
    PROMPT_VERSION,
    SYSTEM_PROMPT,
    category_definitions,
    parse_with_repair,
    strip_code_fences,
)
from src.schemas.content_features import ContentFeatures, LLMContentFeatures


def test_clamps_out_of_range_numbers():
    f = LLMContentFeatures.model_validate({
        "categories": {"stress": 3, "fear": -1, "anger": "bad", "learning": None},
        "intensity": 7,
        "sentiment": -5,
    })
    assert f.categories.stress == 1.0
    assert f.categories.fear == 0.0
    assert f.categories.anger == 0.0
    assert f.categories.learning == 0.0
    assert f.intensity == 1.0
    assert f.sentiment == -1.0


def test_missing_fields_default():
    f = LLMContentFeatures.model_validate({"categories": {"stress": 0.4}})
    assert f.categories.model_dump() == {
        "stress": 0.4, "comparison": 0.0, "anger": 0.0, "sadness": 0.0,
        "fear": 0.0, "uplifting": 0.0, "learning": 0.0,
    }
    assert f.themes == [] and f.evidence.model_dump() == {}
    assert f.language == "unknown"
    assert f.isPromotional is False and f.insufficientContext is False

    assert LLMContentFeatures.model_validate({"categories": None}).categories.stress == 0.0


def test_theme_filtering():
    f = LLMContentFeatures.model_validate(
        {"themes": ["Tech", "made_up", "tech", "food", "gaming"]}
    )
    assert f.themes == ["tech", "food"]
    assert LLMContentFeatures.model_validate({"themes": "food"}).themes == ["food"]
    assert LLMContentFeatures.model_validate({"themes": 5}).themes == []


def test_evidence_filtering():
    f = LLMContentFeatures.model_validate({
        "categories": {"stress": 0.7, "fear": 0.3, "uplifting": 0.5},
        "evidence": {
            "stress": "x" * 120,
            "fear": "should be dropped (score < 0.5)",
            "uplifting": "  warm   moment ",
            "not_a_category": "dropped",
            "learning": "dropped, score 0",
        },
    })
    ev = f.evidence.model_dump()
    assert set(ev) == {"stress", "uplifting"}
    assert len(ev["stress"]) == 80
    assert ev["uplifting"] == "warm moment"


def test_response_model_adds_model_and_prompt_version():
    llm = LLMContentFeatures.model_validate({"isPromotional": "true", "language": "MIXED"})
    out = ContentFeatures.from_llm(llm, model="m1", prompt_version=PROMPT_VERSION).model_dump()
    assert out["model"] == "m1" and out["promptVersion"] == PROMPT_VERSION
    assert out["isPromotional"] is True and out["language"] == "mixed"
    assert "model" not in LLMContentFeatures.model_fields


def test_strip_code_fences_and_repair():
    raw = '```json\n{"categories": {"learning": 0.8}, "themes": ["education"]}\n```'
    assert strip_code_fences(raw).startswith("{")
    f = parse_with_repair(raw)
    assert f is not None and f.categories.learning == 0.8
    assert parse_with_repair("not json at all") is None
    assert parse_with_repair("[1, 2]") is None


def test_prompt_contents():
    assert PROMPT_VERSION == "2026-12-19.2"
    for needle in [
        "YouTube Short", "Never infer", "VIEWER'S OWN life", "WORLD or society",
        "Papa ka love letter", "0.3 = a hint", "0.9 = the main point",
        "isPromotional", "insufficientContext", "luxury car shown as a goal",
        "wealth_luxury", "valence",
    ]:
        assert needle in SYSTEM_PROMPT, needle


def test_prompt_scale_threshold_sentence():
    assert (
        "SCALE: 0 = absent, 0.3 = a hint, 0.6 = clearly present, 0.9 = the main point.\n"
        "A score of 0.5 or more means the category is clearly present; below 0.5 it is at most a hint."
    ) in SYSTEM_PROMPT


def test_category_definitions_block_is_reused_verbatim():
    block = category_definitions()
    assert block in SYSTEM_PROMPT
    assert block.startswith("CATEGORIES (score each 0..1")
    for line in [
        "- stress: Stress & pressure = worry or urgency about the VIEWER'S OWN life "
        "(career, money, time, \"99% fail\", FOMO, hustle pressure).",
        "- comparison: Comparison & envy = wealth, looks, lifestyle or achievement "
        "shown as a standard to measure yourself against.",
        "- anger: Anger & conflict = outrage, arguments, insults, hostility, rage bait, drama.",
        "- sadness: Sadness & loneliness = loss, grief, heartbreak, rejection, isolation.",
        "- fear: Fear & doom = threats to the WORLD or society: disasters, crime, "
        "alarming news, hopelessness.",
        "- uplifting: Uplifting & funny = warm, funny, kind or inspiring.",
        "- learning: Learning = teaches a fact, skill or explanation.",
        "Stress vs fear:",
        "0.5 or more means the category is clearly present",
    ]:
        assert line in block, line
    assert "OTHER FIELDS" not in block and "Return ONLY" not in block
