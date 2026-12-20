"""
content_features.py

Pydantic schemas for POST /api/analyze.

All numeric scores are ESTIMATES of what a YouTube Short CONTAINS (exposure).
They are NOT clinical measurements, mood assessments or diagnoses of the viewer.

Two output models are kept separate on purpose:
  - LLMContentFeatures: exactly what the model must return. Passed to Gemini as
    `response_schema` and used to validate every provider's raw JSON.
  - ContentFeatures:    the API response = LLMContentFeatures + model + promptVersion.

Validation is lenient: out-of-range numbers are clamped, unknown themes and
evidence keys are dropped, missing categories become 0. Nothing is rejected
for being out of range.
"""

from __future__ import annotations

import math
from typing import Any, Literal, Optional, get_args

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_serializer,
    model_validator,
)

# ── Fixed vocabularies (mirror extension/src/types/index.ts) ─────────────────

CategoryKey = Literal[
    "stress", "comparison", "anger", "sadness", "fear", "uplifting", "learning"
]
CATEGORY_KEYS: tuple[str, ...] = get_args(CategoryKey)
HEAVY_KEYS: tuple[str, ...] = ("stress", "comparison", "anger", "sadness", "fear")

ThemeKey = Literal[
    "wealth_luxury",
    "appearance_fitness",
    "relationships_dating",
    "family",
    "work_hustle",
    "money_investing",
    "news_politics",
    "crime_accidents",
    "health_scares",
    "comedy_pranks",
    "food",
    "animals",
    "sport",
    "gaming",
    "music_dance",
    "tech",
    "religion",
    "motivation",
    "education",
    "other",
]
THEME_KEYS: tuple[str, ...] = get_args(ThemeKey)

CLEAR_THRESHOLD = 0.5      # a category is "clearly present" at >= 0.5
MAX_THEMES = 2
MAX_EVIDENCE_CHARS = 80
MAX_LANGUAGE_CHARS = 16


# ── Coercion helpers ─────────────────────────────────────────────────────────

def _clamp(v: Any, lo: float, hi: float) -> float:
    """Coerce to float and clamp; anything non-numeric (or NaN) becomes 0."""
    if isinstance(v, bool):
        v = float(v)
    try:
        f = float(v)
    except (TypeError, ValueError):
        return 0.0
    if math.isnan(f):
        return 0.0
    return max(lo, min(hi, f))


def _to_bool(v: Any) -> bool:
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float)):
        return v != 0
    if isinstance(v, str):
        return v.strip().lower() in {"true", "yes", "1"}
    return False


def _require_all(schema: dict[str, Any]) -> None:
    """Mark every property required in the JSON schema (so the LLM fills all of them)."""
    schema["required"] = list(schema.get("properties", {}).keys())


# ── Sub-models ───────────────────────────────────────────────────────────────

class CategoryScores(BaseModel):
    """Seven independent (multi-label) category scores, each 0..1."""

    model_config = ConfigDict(extra="ignore", json_schema_extra=_require_all)

    stress: float = 0.0
    comparison: float = 0.0
    anger: float = 0.0
    sadness: float = 0.0
    fear: float = 0.0
    uplifting: float = 0.0
    learning: float = 0.0

    @field_validator(*CATEGORY_KEYS, mode="before")
    @classmethod
    def _clamp01(cls, v: Any) -> float:
        return _clamp(v, 0.0, 1.0)


class Evidence(BaseModel):
    """
    Short neutral phrase per clearly-present category naming the cue.
    Serialises to a partial object: categories without evidence are omitted.
    """

    model_config = ConfigDict(extra="ignore")

    stress: Optional[str] = None
    comparison: Optional[str] = None
    anger: Optional[str] = None
    sadness: Optional[str] = None
    fear: Optional[str] = None
    uplifting: Optional[str] = None
    learning: Optional[str] = None

    @field_validator(*CATEGORY_KEYS, mode="before")
    @classmethod
    def _short_text(cls, v: Any) -> Optional[str]:
        if not isinstance(v, str):
            return None
        v = " ".join(v.split())
        return v[:MAX_EVIDENCE_CHARS] or None

    @model_serializer(mode="wrap")
    def _drop_empty(self, handler: Any) -> dict[str, str]:
        data = handler(self)
        return {k: v for k, v in data.items() if v}


# ── LLM output model (passed to Gemini as response_schema) ───────────────────

class LLMContentFeatures(BaseModel):
    """What the model must return. No model/promptVersion here."""

    model_config = ConfigDict(extra="ignore", json_schema_extra=_require_all)

    categories: CategoryScores = Field(default_factory=CategoryScores)
    intensity: float = 0.0
    sentiment: float = 0.0
    themes: list[ThemeKey] = Field(default_factory=list, max_length=MAX_THEMES)
    evidence: Evidence = Field(default_factory=Evidence)
    isPromotional: bool = False
    language: str = "unknown"
    insufficientContext: bool = False

    @field_validator("categories", "evidence", mode="before")
    @classmethod
    def _object_or_empty(cls, v: Any) -> Any:
        return v if isinstance(v, (dict, BaseModel)) else {}

    @field_validator("intensity", mode="before")
    @classmethod
    def _clamp_intensity(cls, v: Any) -> float:
        return _clamp(v, 0.0, 1.0)

    @field_validator("sentiment", mode="before")
    @classmethod
    def _clamp_sentiment(cls, v: Any) -> float:
        return _clamp(v, -1.0, 1.0)

    @field_validator("themes", mode="before")
    @classmethod
    def _filter_themes(cls, v: Any) -> list[str]:
        if isinstance(v, str):
            v = [v]
        if not isinstance(v, (list, tuple)):
            return []
        out: list[str] = []
        for item in v:
            if not isinstance(item, str):
                continue
            key = item.strip().lower()
            if key in THEME_KEYS and key not in out:
                out.append(key)
            if len(out) == MAX_THEMES:
                break
        return out

    @field_validator("isPromotional", "insufficientContext", mode="before")
    @classmethod
    def _bool(cls, v: Any) -> bool:
        return _to_bool(v)

    @field_validator("language", mode="before")
    @classmethod
    def _language(cls, v: Any) -> str:
        if not isinstance(v, str):
            return "unknown"
        v = v.strip().lower()[:MAX_LANGUAGE_CHARS]
        return v or "unknown"

    @model_validator(mode="after")
    def _evidence_only_for_clear_categories(self) -> "LLMContentFeatures":
        for key in CATEGORY_KEYS:
            if getattr(self.categories, key) < CLEAR_THRESHOLD:
                setattr(self.evidence, key, None)
        return self


# ── API response model ───────────────────────────────────────────────────────

class ContentFeatures(LLMContentFeatures):
    """Response of POST /api/analyze."""

    model: str
    promptVersion: str

    @classmethod
    def from_llm(
        cls, features: LLMContentFeatures, *, model: str, prompt_version: str
    ) -> "ContentFeatures":
        return cls(
            **features.model_dump(), model=model, promptVersion=prompt_version
        )


# ── Request ──────────────────────────────────────────────────────────────────

class AnalyzeRequest(BaseModel):
    """
    Request body for POST /api/analyze.
    `text` = title + description + audio track name + top comments (<= 2000 chars).
    """

    text: str = Field(..., min_length=1, max_length=2000)
    source: Literal["youtube_shorts"]
