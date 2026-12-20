"""
common.py — shared helpers for the AI consistency study scripts.

Category keys, the "clearly present" threshold and the output validator are
imported from the backend (src/), never copied, so the study uses exactly the
same definitions as the running product.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

EVAL_DIR = Path(__file__).resolve().parent
BACKEND_DIR = EVAL_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from src.schemas.content_features import (  # noqa: E402
    CATEGORY_KEYS,
    CLEAR_THRESHOLD,
    HEAVY_KEYS,
    LLMContentFeatures,
)

MAX_INPUT_CHARS = 2000  # same cap as AnalyzeRequest / the extension
LANGUAGE_NOTES = ("en", "ur", "hi", "mixed")

INPUTS_PATH = EVAL_DIR / "inputs.json"
GEMINI_PATH = EVAL_DIR / "gemini_outputs.json"
CLAUDE_PATH = EVAL_DIR / "claude_outputs.json"
PACKET_PATH = EVAL_DIR / "claude_rater_packet.md"
REPORT_PATH = EVAL_DIR / "consistency_report.md"
SUMMARY_PATH = EVAL_DIR / "consistency_summary.json"

CATEGORY_LABELS = {
    "stress": "Stress & pressure",
    "comparison": "Comparison & envy",
    "anger": "Anger & conflict",
    "sadness": "Sadness & loneliness",
    "fear": "Fear & doom",
    "uplifting": "Uplifting & funny",
    "learning": "Learning",
}

__all__ = [
    "CATEGORY_KEYS", "CATEGORY_LABELS", "CLEAR_THRESHOLD", "HEAVY_KEYS",
    "load_inputs", "load_outputs", "normalize", "read_json", "write_json",
]


def read_json(path: Path) -> Any:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def write_json(path: Path, data: Any) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")
    tmp.replace(path)


def load_inputs(path: Path = INPUTS_PATH) -> list[dict[str, str]]:
    """Read and check inputs.json: [{"id", "text", "language_note"}]."""
    items = read_json(path)
    if not isinstance(items, list) or not items:
        raise ValueError(f"{path.name}: expected a non-empty JSON list")
    seen: set[str] = set()
    out = []
    for i, item in enumerate(items):
        if not isinstance(item, dict):
            raise ValueError(f"{path.name}: item {i} is not an object")
        sid = str(item.get("id", "")).strip()
        text = item.get("text")
        if not sid:
            raise ValueError(f"{path.name}: item {i} has no id")
        if sid in seen:
            raise ValueError(f"{path.name}: duplicate id {sid}")
        if not isinstance(text, str) or not text.strip():
            raise ValueError(f"{path.name}: {sid} has empty text")
        if len(text) > MAX_INPUT_CHARS:
            raise ValueError(
                f"{path.name}: {sid} text is {len(text)} chars; the extension sends at most {MAX_INPUT_CHARS}"
            )
        seen.add(sid)
        out.append({"id": sid, "text": text, "language_note": str(item.get("language_note", "") or "")})
    return out


def normalize(raw: dict[str, Any]) -> LLMContentFeatures:
    """Validate one model output with the backend's own lenient validator
    (clamps scores, drops unknown themes, keeps evidence only for clear categories)."""
    return LLMContentFeatures.model_validate(raw)


def load_outputs(path: Path) -> dict[str, dict[str, Any]]:
    """Read a list of {id, categories, themes, evidence, isPromotional, insufficientContext, ...}
    and return {id: {"features": LLMContentFeatures, "model": str|None, "promptVersion": str|None}}."""
    items = read_json(path)
    if isinstance(items, dict) and isinstance(items.get("items"), list):
        items = items["items"]
    if not isinstance(items, list):
        raise ValueError(f"{path.name}: expected a JSON list")
    out: dict[str, dict[str, Any]] = {}
    for i, item in enumerate(items):
        if not isinstance(item, dict) or not str(item.get("id", "")).strip():
            raise ValueError(f"{path.name}: item {i} has no id")
        sid = str(item["id"]).strip()
        if sid in out:
            raise ValueError(f"{path.name}: duplicate id {sid}")
        out[sid] = {
            "features": normalize(item),
            "model": item.get("model"),
            "promptVersion": item.get("promptVersion"),
        }
    return out
