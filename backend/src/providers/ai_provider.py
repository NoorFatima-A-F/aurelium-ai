"""
ai_provider.py

Abstract base class for AI content classifiers.
Keeps provider-specific code behind an interface so providers are
interchangeable (Gemini, mock).
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Optional

from ..schemas.content_features import AnalyzeRequest, ContentFeatures


class AIProvider(ABC):
    """Interface for content classification providers."""

    #: "gemini" | "mock"
    name: str = "base"
    #: Model identifier returned in every response.
    model: str = "unknown"

    @abstractmethod
    async def analyze(self, request: AnalyzeRequest) -> ContentFeatures:
        """
        Rate what a YouTube Short contains.

        Returns:
            ContentFeatures: validated, clamped scores incl. model + promptVersion.

        Raises:
            ProviderError: On upstream failures (status_code 429 on rate limit).
            ProviderTimeoutError: When the upstream times out.
        """
        ...


class ProviderError(Exception):
    """Raised when the AI provider returns an error. Message never contains content."""

    def __init__(self, message: str, status_code: Optional[int] = None) -> None:
        super().__init__(message)
        self.status_code = status_code


class ProviderTimeoutError(ProviderError):
    """Raised when the AI provider request times out."""


class ProviderRateLimitError(ProviderError):
    """Rate limit reached (local pacing or the provider's own 429).
    retry_after: seconds until a new request may succeed."""

    def __init__(self, message: str, retry_after: Optional[float] = None) -> None:
        super().__init__(message, status_code=429)
        self.retry_after = retry_after
