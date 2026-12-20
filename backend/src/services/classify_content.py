"""
classify_content.py

Service layer: selects the AI provider and exposes its identity.

Selection (first match wins):
  1. GEMINI_API_KEY set    → GeminiProvider
  2. otherwise              → MockProvider (offline, placeholder scores)
"""

from __future__ import annotations

import logging
import os
from typing import Optional

from ..providers.ai_provider import AIProvider, ProviderError, ProviderTimeoutError
from ..providers.mock_provider import MockProvider
from ..providers.prompt import PROMPT_VERSION
from ..schemas.content_features import AnalyzeRequest, ContentFeatures

logger = logging.getLogger(__name__)

_provider: Optional[AIProvider] = None


def select_provider_name() -> str:
    gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if gemini_key and gemini_key.lower() != "mock":
        return "gemini"
    return "mock"


def get_provider() -> AIProvider:
    """Return the singleton provider (lazy init)."""
    global _provider
    if _provider is None:
        name = select_provider_name()
        if name == "gemini":
            from ..providers.gemini_provider import GeminiProvider

            _provider = GeminiProvider()
        else:
            _provider = MockProvider()
        logger.info(
            "[AUR] Provider=%s model=%s promptVersion=%s",
            _provider.name, _provider.model, PROMPT_VERSION,
        )
        if name == "mock":
            logger.warning(
                "[AUR] No API key set: using the offline mock provider. "
                "Set GEMINI_API_KEY in backend/.env for real analysis."
            )
    return _provider


def set_provider(provider: Optional[AIProvider]) -> None:
    """Override (or reset with None) the active provider. Used by tests."""
    global _provider
    _provider = provider


def provider_info() -> dict[str, str]:
    p = get_provider()
    return {"provider": p.name, "model": p.model, "promptVersion": PROMPT_VERSION}


async def classify_content(request: AnalyzeRequest) -> ContentFeatures:
    """Classify with the active provider. Raises ProviderError / ProviderTimeoutError."""
    provider = get_provider()
    try:
        return await provider.analyze(request)
    except ProviderTimeoutError:
        logger.warning("[AUR] Provider %s timed out.", provider.name)
        raise
    except ProviderError as exc:
        # Status code only: never content, never key material.
        logger.warning("[AUR] Provider %s error (status=%s)", provider.name, exc.status_code)
        raise
