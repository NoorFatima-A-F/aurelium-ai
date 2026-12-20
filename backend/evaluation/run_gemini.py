"""
run_gemini.py — step 1 of the AI consistency study.

Sends every Short in evaluation/inputs.json through the backend's own
classification service (src.services.classify_content.classify_content, the
same code path as POST /api/analyze: same provider, SYSTEM_PROMPT, schema,
temperature 0, pacing). No new API, no server needed.

Writes evaluation/gemini_outputs.json:
  [{id, categories{7}, themes, evidence, isPromotional, insufficientContext,
    language, model, promptVersion}]

Progress is saved after each Short; re-running skips Shorts already done with
the SAME model and promptVersion as the current provider (rows from another
model or prompt version are redone, so one file never mixes versions; use
--fresh to start over). Input text is never printed unless --verbose.

Usage (from backend/):
  python evaluation/run_gemini.py              # needs GEMINI_API_KEY in backend/.env
  python evaluation/run_gemini.py --allow-mock # dry run with the offline mock provider
"""

from __future__ import annotations

import argparse
import asyncio
import sys
import time
from pathlib import Path

from common import BACKEND_DIR, GEMINI_PATH, INPUTS_PATH, load_inputs, read_json, write_json

from dotenv import load_dotenv

load_dotenv(BACKEND_DIR / ".env")  # before the provider reads env vars

from src.providers.ai_provider import (  # noqa: E402
    ProviderError,
    ProviderRateLimitError,
    ProviderTimeoutError,
)
from src.providers.prompt import PROMPT_VERSION  # noqa: E402
from src.schemas.content_features import AnalyzeRequest  # noqa: E402
from src.services.classify_content import classify_content, get_provider  # noqa: E402

MAX_RETRIES = 5
FIELDS = ("categories", "themes", "evidence", "isPromotional", "insufficientContext",
          "language", "model", "promptVersion")


async def classify_with_retry(text: str, sid: str) -> dict:
    request = AnalyzeRequest(text=text, source="youtube_shorts")
    for attempt in range(MAX_RETRIES + 1):
        try:
            features = await classify_content(request)
            dumped = features.model_dump()
            return {"id": sid, **{k: dumped[k] for k in FIELDS}}
        except ProviderRateLimitError as exc:
            if attempt == MAX_RETRIES:
                raise
            wait = (exc.retry_after or 30.0) + 1
            print(f"  {sid}: rate limited, sleeping {wait:.0f}s (retry {attempt + 1}/{MAX_RETRIES})")
            await asyncio.sleep(wait)
        except ProviderTimeoutError:
            if attempt == MAX_RETRIES:
                raise
            print(f"  {sid}: timed out, retrying ({attempt + 1}/{MAX_RETRIES})")
    raise RuntimeError("unreachable")


async def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--inputs", type=Path, default=INPUTS_PATH)
    ap.add_argument("--out", type=Path, default=GEMINI_PATH)
    ap.add_argument("--fresh", action="store_true", help="ignore existing outputs and redo every Short")
    ap.add_argument("--allow-mock", action="store_true",
                    help="allow the offline mock provider (for a dry run only; results are not a study)")
    ap.add_argument("--verbose", action="store_true", help="also print each input text")
    args = ap.parse_args(argv)

    inputs = load_inputs(args.inputs)
    provider = get_provider()
    if provider.name == "mock" and not args.allow_mock:
        print("No GEMINI_API_KEY in backend/.env: the backend would use the mock provider.\n"
              "Set the key for the real study, or pass --allow-mock for a dry run.", file=sys.stderr)
        return 2
    print(f"Provider: {provider.name}  model: {provider.model}  Shorts: {len(inputs)}")

    done: dict[str, dict] = {}
    if args.out.exists() and not args.fresh:
        rows = read_json(args.out)
        done = {row["id"]: row for row in rows
                if row.get("model") == provider.model and row.get("promptVersion") == PROMPT_VERSION}
        stale = len(rows) - len(done)
        if done:
            print(f"Resuming: {len(done)} Shorts already in {args.out.name}")
        if stale:
            print(f"Redoing {stale} Shorts rated with another model or prompt version "
                  f"(current: {provider.model}, prompt {PROMPT_VERSION})")

    failed: list[str] = []
    for item in inputs:
        sid = item["id"]
        if sid in done:
            continue
        if args.verbose:
            print(f"  {sid} text: {item['text']!r}")
        t0 = time.monotonic()
        try:
            done[sid] = await classify_with_retry(item["text"], sid)
        except ProviderError as exc:
            # Status / class only: never content.
            print(f"  {sid}: FAILED ({type(exc).__name__}, status={exc.status_code})")
            failed.append(sid)
            continue
        print(f"  {sid}: ok ({time.monotonic() - t0:.1f}s)")
        order = [i["id"] for i in inputs if i["id"] in done]
        write_json(args.out, [done[i] for i in order])

    print(f"Wrote {len(done)} of {len(inputs)} Shorts to {args.out}")
    if failed:
        print(f"Failed: {', '.join(failed)} — run again to retry only these.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
