"""
gemini_provider.py

Google Gemini provider using the google-genai SDK
(`from google import genai`). Set GEMINI_API_KEY in .env
(get one at https://aistudio.google.com/apikey).

Model: env GEMINI_MODEL, default "gemini-3.1-flash-lite".
Output: structured JSON constrained by LLMContentFeatures (response_schema),
validated with the same lenient validator as every other provider.

Pacing: every call goes through a RateLimiter (GEMINI_RPM per 60 s, waits at
most GEMINI_MAX_WAIT_S, cools down after a Gemini 429); see rate_limit.py.

Privacy: the API key is never logged. Titles/captions/comments and the
model's replies are only logged when AUR_DEBUG=1.
"""

from __future__ import annotations

import asyncio
import logging
import os
from typing import Any, Optional

from google import genai
from google.genai import types

from ..debug import debug_log
from ..schemas.content_features import AnalyzeRequest, ContentFeatures, LLMContentFeatures
from .ai_provider import AIProvider, ProviderError, ProviderRateLimitError, ProviderTimeoutError
from .prompt import PROMPT_VERSION, SYSTEM_PROMPT, build_user_message, parse_with_repair
from .rate_limit import RateLimiter

logger = logging.getLogger(__name__)

DEFAULT_MODEL = "gemini-3.1-flash-lite"
# Most calls answer in ~1 s; a few hang. Give each attempt 9 s and retry a hung
# call once, so the worst case (~18 s plus pacing) stays inside the extension's 30 s.
REQUEST_TIMEOUT_S = 9.0
TIMEOUT_RETRIES = 1
MAX_TEXT_CHARS = 2000
MAX_OUTPUT_TOKENS = 800


def _is_rate_limit(exc: BaseException) -> bool:
    code = getattr(exc, "code", None) or getattr(exc, "status_code", None)
    if code == 429:
        return True
    msg = str(exc).lower()
    return "429" in msg or "resource_exhausted" in msg or "quota" in msg


class GeminiProvider(AIProvider):
    """Classifies Shorts with Gemini via google-genai (async client)."""

    name = "gemini"

    def __init__(
        self,
        client: Any = None,
        model: Optional[str] = None,
        limiter: Optional[RateLimiter] = None,
    ) -> None:
        if client is None:
            api_key = os.environ.get("GEMINI_API_KEY", "")
            if not api_key:
                raise RuntimeError(
                    "GEMINI_API_KEY is not set. Get a key at "
                    "https://aistudio.google.com/apikey and add it to backend/.env"
                )
            self._api_key: Optional[str] = api_key
            client = genai.Client(api_key=api_key)
        else:
            self._api_key = None  # injected client (tests): always reuse it
        self._client = client
        self._client_loop: Optional[asyncio.AbstractEventLoop] = None
        self.model = model or os.environ.get("GEMINI_MODEL", "").strip() or DEFAULT_MODEL
        # Shared by analyze() and generate_text(): one limiter per provider instance.
        self.limiter = limiter if limiter is not None else RateLimiter()

    # ── Classification ──────────────────────────────────────────────────────

    async def analyze(self, request: AnalyzeRequest) -> ContentFeatures:
        user_message = build_user_message(request.text[:MAX_TEXT_CHARS])
        debug_log("gemini request", user_message)

        config = types.GenerateContentConfig(
            system_instruction=SYSTEM_PROMPT,
            temperature=0,
            response_mime_type="application/json",
            response_schema=LLMContentFeatures,
            max_output_tokens=MAX_OUTPUT_TOKENS,
        )
        raw = await self._generate(user_message, config)
        debug_log("gemini reply", raw)

        features = parse_with_repair(raw)
        if features is None:
            raise ProviderError("Gemini returned malformed JSON after repair attempt.")

        return ContentFeatures.from_llm(
            features, model=self.model, prompt_version=PROMPT_VERSION
        )

    # ── Free text (used by /api/summary) ────────────────────────────────────

    async def generate_text(
        self,
        system_instruction: str,
        user_message: str,
        *,
        temperature: float = 0.2,
        max_output_tokens: int = 300,
        max_wait_s: Optional[float] = None,
        timeout_s: Optional[float] = None,
        timeout_retries: Optional[int] = None,
    ) -> str:
        """Pacing/timeout overrides default to the analyze() behaviour; the
        summary passes max_wait_s=0, timeout_s=8, timeout_retries=0 to fail fast."""
        config = types.GenerateContentConfig(
            system_instruction=system_instruction,
            temperature=temperature,
            max_output_tokens=max_output_tokens,
        )
        raw = await self._generate(
            user_message, config,
            max_wait_s=max_wait_s, timeout_s=timeout_s, timeout_retries=timeout_retries,
        )
        return raw or ""

    # ── Transport ───────────────────────────────────────────────────────────

    def _client_for_running_loop(self) -> Any:
        """The google-genai async client keeps an HTTP session bound to the event
        loop it first ran on; reusing it from another loop fails with "Event loop
        is closed". Create one client per event loop."""
        loop = asyncio.get_running_loop()
        if self._api_key is not None and self._client_loop is not loop:
            if self._client_loop is not None:
                self._client = genai.Client(api_key=self._api_key)
            self._client_loop = loop
        return self._client

    async def _generate(
        self,
        contents: str,
        config: types.GenerateContentConfig,
        *,
        max_wait_s: Optional[float] = None,
        timeout_s: Optional[float] = None,
        timeout_retries: Optional[int] = None,
    ) -> Optional[str]:
        timeout = REQUEST_TIMEOUT_S if timeout_s is None else timeout_s
        retries = TIMEOUT_RETRIES if timeout_retries is None else timeout_retries
        attempt = 0
        while True:
            # raises ProviderRateLimitError (fail fast)
            await self.limiter.acquire(max_wait_s=max_wait_s)
            client = self._client_for_running_loop()
            try:
                response = await asyncio.wait_for(
                    client.aio.models.generate_content(
                        model=self.model, contents=contents, config=config
                    ),
                    timeout=timeout,
                )
                break
            except asyncio.TimeoutError:
                if attempt < retries:
                    attempt += 1
                    logger.warning("[AUR] Gemini call hung for %.0fs, retrying once", timeout)
                    continue
                raise ProviderTimeoutError("Gemini request timed out.")
            except ProviderError:
                raise
            except Exception as exc:
                if _is_rate_limit(exc):
                    # The error text stays in-process: only the parsed delay is used/logged.
                    retry_after = self.limiter.note_rate_limited(str(exc))
                    raise ProviderRateLimitError(
                        "Gemini rate limit / quota exceeded.", retry_after=retry_after
                    )
                code = getattr(exc, "code", None)
                # Only the class name and status code: SDK messages can echo the request.
                raise ProviderError(
                    f"Gemini API error ({type(exc).__name__}).",
                    status_code=code if isinstance(code, int) else None,
                )

        try:
            return response.text
        except Exception:
            return None
