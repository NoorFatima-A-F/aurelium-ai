"""
run_multilingual_probe.py

Sends the 12 hand-written titles in tests/data/multilingual_probe.json through
the same analyze service the extension uses (Gemini, same prompt) and prints,
per item, the expected category next to the categories Gemini rated as clearly
present (score >= 0.5), then the match count.

Needs GEMINI_API_KEY in backend/.env. Not part of pytest (it calls the API).
Free tier: respects 429 / Retry-After by sleeping, so a run can take a minute.

    cd backend
    python scripts/run_multilingual_probe.py
"""

from __future__ import annotations

import asyncio
import json
import sys
import time
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from src.providers.ai_provider import ProviderRateLimitError  # noqa: E402
from src.schemas.content_features import AnalyzeRequest  # noqa: E402
from src.services.classify_content import classify_content, get_provider  # noqa: E402

PROBE_FILE = BACKEND / "tests" / "data" / "multilingual_probe.json"
CLEAR = 0.5          # "clearly present" threshold used everywhere in Aurelium AI
MAX_ATTEMPTS = 6
DEFAULT_WAIT_S = 10.0


async def analyze_with_retry(text: str):
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            return await classify_content(AnalyzeRequest(text=text, source="youtube_shorts"))
        except ProviderRateLimitError as exc:
            wait = exc.retry_after if exc.retry_after else DEFAULT_WAIT_S
            if attempt == MAX_ATTEMPTS:
                raise
            print(f"   rate limited, sleeping {wait:.0f}s (attempt {attempt}/{MAX_ATTEMPTS})")
            time.sleep(wait)
    raise RuntimeError("unreachable")


def is_match(expected: str, features) -> bool:
    if expected == "ambiguous":
        return False  # no expected category: reported, never counted as a match
    if expected == "promotional":
        return bool(features.isPromotional)
    return getattr(features.categories, expected) >= CLEAR


async def main() -> int:
    provider = get_provider()
    if provider.name != "gemini":
        print("GEMINI_API_KEY is not set in backend/.env: the probe needs the real model.")
        return 1

    items = json.loads(PROBE_FILE.read_text(encoding="utf-8"))["items"]
    print(f"Multilingual probe: {len(items)} items, model={provider.model}\n")

    matches = 0
    for item in items:
        f = await analyze_with_retry(item["text"])
        scores = f.categories.model_dump()
        clear = [k for k, v in sorted(scores.items(), key=lambda kv: -kv[1]) if v >= CLEAR]
        ok = is_match(item["expected"], f)
        matches += ok
        flags = []
        if f.isPromotional:
            flags.append("promotional")
        if f.insufficientContext:
            flags.append("insufficientContext")
        print(
            f"{item['id']:>2}. [{item['language']}] expected={item['expected']:<11} "
            f"clear={','.join(clear) or '-':<25} lang={f.language:<5} "
            f"{' '.join(flags):<12} {'MATCH' if ok else '-'}"
        )

    print(f"\nMatched {matches} of {len(items)} "
          "(the 'ambiguous' item has no expected category and never counts as a match).")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
