"""
analyze.py

POST /api/analyze — rate what a YouTube Short contains.

Enforces a body-size limit, validates the request, calls the classification
service and returns only ContentFeatures. Request bodies and model replies
are NOT logged (unless AUR_DEBUG=1) and never echoed back.

Evidence privacy: an evidence phrase that shares 3 or more consecutive words
with the input text (case-insensitive, punctuation ignored) is dropped, so the
response (and the extension's local history) never stores quoted titles or
comments.
"""

from __future__ import annotations

import json
import logging
import math
import unicodedata
from typing import Optional

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from ..providers.ai_provider import ProviderError, ProviderTimeoutError
from ..providers.rate_limit import DEFAULT_COOLDOWN_S
from ..schemas.content_features import CATEGORY_KEYS, AnalyzeRequest, ContentFeatures
from ..services.classify_content import classify_content

logger = logging.getLogger(__name__)
router = APIRouter()

# 2000 chars of Urdu/emoji text can be ~8 KB of UTF-8 (more if \\u-escaped).
MAX_BODY_BYTES = 16384
COPIED_RUN_WORDS = 3  # evidence sharing this many consecutive words with the input is dropped


def _words(text: str) -> list[str]:
    """Lowercased words with punctuation and symbols (incl. emoji) removed."""
    out = []
    for token in text.casefold().split():
        word = "".join(ch for ch in token if unicodedata.category(ch)[0] not in "PS")
        if word:
            out.append(word)
    return out


def _ngrams(words: list[str], n: int = COPIED_RUN_WORDS) -> set[tuple[str, ...]]:
    return {tuple(words[i:i + n]) for i in range(len(words) - n + 1)}


def drop_copied_evidence(features: ContentFeatures, text: str) -> ContentFeatures:
    """Remove evidence phrases that copy 3+ consecutive words of the input text."""
    source = _ngrams(_words(text))
    if not source:
        return features
    for key in CATEGORY_KEYS:
        phrase = getattr(features.evidence, key)
        if phrase and _ngrams(_words(phrase)) & source:
            setattr(features.evidence, key, None)
    return features


def _validation_detail(exc: ValidationError) -> list[dict[str, object]]:
    """Validation errors without the submitted input (never echo content)."""
    return [
        {"loc": list(e.get("loc", ())), "msg": e.get("msg", ""), "type": e.get("type", "")}
        for e in exc.errors(include_input=False, include_url=False)
    ]


def _rate_limited_response(retry_after: Optional[float]) -> JSONResponse:
    """HTTP 429 with an integer Retry-After (>= 1 s) in the header and body."""
    seconds = retry_after if retry_after is not None else DEFAULT_COOLDOWN_S
    retry = max(1, math.ceil(seconds))
    return JSONResponse(
        status_code=429,
        content={"detail": "AI provider rate limit reached.", "retryAfter": retry},
        headers={"Retry-After": str(retry)},
    )


@router.post("/analyze", response_model=ContentFeatures)
async def analyze_content(request: Request) -> JSONResponse:
    body_bytes = await request.body()
    if len(body_bytes) > MAX_BODY_BYTES:
        raise HTTPException(status_code=413, detail="Request body too large.")

    try:
        raw = json.loads(body_bytes)
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise HTTPException(status_code=422, detail="Body must be valid JSON.")
    try:
        analyze_request = AnalyzeRequest.model_validate(raw)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=_validation_detail(exc))

    try:
        features = await classify_content(analyze_request)
    except ProviderTimeoutError:
        raise HTTPException(status_code=504, detail="AI provider timed out. Try again shortly.")
    except ProviderError as exc:
        if exc.status_code == 429:
            return _rate_limited_response(getattr(exc, "retry_after", None))
        raise HTTPException(status_code=502, detail="AI provider error. Check backend logs.")

    features = drop_copied_evidence(features, analyze_request.text)
    return JSONResponse(content=features.model_dump())
