"""
mock_provider.py

Offline provider for tests and local development (no API key, no network).

Output is deterministic per input (seeded from a SHA-256 of the text) but
VARIED across inputs, so a feed of different titles produces a realistic mix:
roughly a third of items clearly "heavy", the rest uplifting / learning /
neutral, and items mentioning sales, prices or "order now" marked promotional.
A few obvious keywords (e.g. "breakup", "earthquake", "how to") steer the
category so demos look plausible. model="mock".

Enabled when GEMINI_API_KEY is not set.
"""

from __future__ import annotations

import hashlib
import random
import re
from typing import Optional

from ..schemas.content_features import (
    CATEGORY_KEYS,
    CLEAR_THRESHOLD,
    HEAVY_KEYS,
    AnalyzeRequest,
    ContentFeatures,
    LLMContentFeatures,
)
from .ai_provider import AIProvider
from .prompt import PROMPT_VERSION

_PROMO_RE = re.compile(
    r"\b(sale|order|orders|price|prices|discount|shop now|buy now|rs\.?)(?=\W|\d|$)",
    re.IGNORECASE,
)

# Keyword hints → category (first match wins).
_HINTS: list[tuple[str, re.Pattern[str]]] = [
    ("sadness", re.compile(r"breakup|heartbreak|grief|alone|akela|miss you|passed away|💔|😢|lonely", re.I)),
    ("fear", re.compile(r"earthquake|flood|crash|accident|murder|virus|war\b|attack|danger|cctv", re.I)),
    ("anger", re.compile(r"insult|fight|exposed|destroyed|roast|badtameez|😡|rage|argument", re.I)),
    ("comparison", re.compile(r"millionaire|billionaire|luxury|lambo|rich|glow ?up|mansion|rolex", re.I)),
    ("stress", re.compile(r"broke|behind|99%|hustle|deadline|exam|job nahi|unemployed|fail", re.I)),
    ("learning", re.compile(r"how to|explained|tutorial|learn|trick|tips|why does|facts?\b", re.I)),
    ("uplifting", re.compile(r"😂|🤣|funny|comedy|prank|cute|wholesome|love letter|kind", re.I)),
]

_THEMES_FOR: dict[str, list[str]] = {
    "stress": ["work_hustle", "money_investing", "education", "motivation"],
    "comparison": ["wealth_luxury", "appearance_fitness", "relationships_dating"],
    "anger": ["news_politics", "relationships_dating", "sport", "gaming"],
    "sadness": ["relationships_dating", "family", "music_dance"],
    "fear": ["crime_accidents", "news_politics", "health_scares"],
    "uplifting": ["comedy_pranks", "animals", "family", "food", "music_dance", "sport"],
    "learning": ["education", "tech", "money_investing", "food", "religion"],
    "neutral": ["gaming", "sport", "food", "music_dance", "tech", "other"],
    "promo": ["food", "tech", "appearance_fitness", "other"],
}

_EVIDENCE: dict[str, str] = {
    "stress": "pressure about career, money or time",
    "comparison": "lifestyle or looks shown as a standard",
    "anger": "argument or hostile reaction",
    "sadness": "loss, heartbreak or loneliness",
    "fear": "alarming event or threat to others",
    "uplifting": "warm or funny moment",
    "learning": "explains a fact or skill",
}

_ROMAN_URDU_RE = re.compile(
    r"\b(hai|hain|nahi|nahin|kya|yeh|ye|ka|ki|ke|bhai|papa|mera|meri|kar|karo|dekho|log|wala|wali)\b",
    re.I,
)
_URDU_SCRIPT_RE = re.compile(r"[\u0600-\u06FF]")
_DEVANAGARI_RE = re.compile(r"[\u0900-\u097F]")


def _meaningful_chars(text: str) -> int:
    return sum(1 for ch in text if ch.isalnum())


def is_insufficient(text: str) -> bool:
    stripped = text.strip().lower()
    if stripped in {"youtube", "youtube shorts", "shorts", "#shorts"}:
        return True
    return _meaningful_chars(text) < 4


def _language(text: str) -> str:
    if _URDU_SCRIPT_RE.search(text):
        return "ur"
    if _DEVANAGARI_RE.search(text):
        return "hi"
    return "mixed" if _ROMAN_URDU_RE.search(text) else "en"


def _hint(text: str) -> Optional[str]:
    for category, pattern in _HINTS:
        if pattern.search(text):
            return category
    return None


class MockProvider(AIProvider):
    """Deterministic, varied, offline classifier. Pass `features` to force a result."""

    name = "mock"
    model = "mock"

    def __init__(self, features: Optional[LLMContentFeatures] = None) -> None:
        self._fixed = features

    async def analyze(self, request: AnalyzeRequest) -> ContentFeatures:
        llm = self._fixed or self.classify(request.text)
        return ContentFeatures.from_llm(llm, model=self.model, prompt_version=PROMPT_VERSION)

    @staticmethod
    def classify(text: str) -> LLMContentFeatures:
        if is_insufficient(text):
            return LLMContentFeatures(insufficientContext=True, language="unknown")

        seed = int.from_bytes(hashlib.sha256(text.encode("utf-8")).digest()[:8], "big")
        rng = random.Random(seed)
        scores = {k: round(rng.uniform(0.0, 0.25), 2) for k in CATEGORY_KEYS}

        if _PROMO_RE.search(text):
            scores = {k: round(rng.uniform(0.0, 0.2), 2) for k in CATEGORY_KEYS}
            return LLMContentFeatures(
                categories=scores,
                intensity=round(rng.uniform(0.3, 0.7), 2),
                sentiment=round(rng.uniform(0.1, 0.5), 2),
                themes=[rng.choice(_THEMES_FOR["promo"])],
                evidence={},
                isPromotional=True,
                language=_language(text),
            )

        primary = _hint(text)
        if primary is None:
            roll = rng.random()
            if roll < 0.36:
                primary = rng.choice(HEAVY_KEYS)
            elif roll < 0.62:
                primary = "uplifting"
            elif roll < 0.82:
                primary = "learning"
            else:
                primary = "neutral"

        if primary != "neutral":
            scores[primary] = round(rng.uniform(0.55, 0.92), 2)
            # Occasionally a second clear category (multi-label).
            if rng.random() < 0.2:
                pool = HEAVY_KEYS if primary in HEAVY_KEYS else ("uplifting", "learning")
                second = rng.choice([k for k in pool if k != primary] or [primary])
                scores[second] = max(scores[second], round(rng.uniform(0.5, 0.7), 2))

        if primary in HEAVY_KEYS:
            sentiment = -rng.uniform(0.2, 0.8)
            intensity = rng.uniform(0.5, 0.95)
        elif primary == "uplifting":
            sentiment = rng.uniform(0.3, 0.9)
            intensity = rng.uniform(0.3, 0.9)
        elif primary == "learning":
            sentiment = rng.uniform(0.0, 0.4)
            intensity = rng.uniform(0.1, 0.4)
        else:
            sentiment = rng.uniform(-0.1, 0.2)
            intensity = rng.uniform(0.1, 0.5)

        candidates = _THEMES_FOR[primary]
        themes = rng.sample(candidates, k=min(len(candidates), rng.choice([1, 2])))
        evidence = {k: _EVIDENCE[k] for k, v in scores.items() if v >= CLEAR_THRESHOLD}

        return LLMContentFeatures(
            categories=scores,
            intensity=round(intensity, 2),
            sentiment=round(sentiment, 2),
            themes=themes,
            evidence=evidence,
            isPromotional=False,
            language=_language(text),
        )
