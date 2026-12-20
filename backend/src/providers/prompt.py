"""
prompt.py

The system prompt used by the LLM provider (Gemini), plus
the helpers that build the user message and parse/repair the model's JSON.

Bump PROMPT_VERSION whenever SYSTEM_PROMPT changes: it is returned with every
result so the extension can tell scores from different prompts apart.
"""

from __future__ import annotations

import json
import re
from typing import Optional

from ..schemas.content_features import LLMContentFeatures, THEME_KEYS

PROMPT_VERSION = "2026-12-19.2"

_THEMES = ", ".join(THEME_KEYS)

# The rubric (category definitions, stress-vs-fear rule, examples and scale),
# kept as one block so the AI consistency study can give another model exactly
# the same definitions. Do not reword it without bumping PROMPT_VERSION.
CATEGORY_DEFINITIONS = """\
CATEGORIES (score each 0..1, independently; one Short can score high on several):
- stress: Stress & pressure = worry or urgency about the VIEWER'S OWN life (career, money, time, "99% fail", FOMO, hustle pressure).
- comparison: Comparison & envy = wealth, looks, lifestyle or achievement shown as a standard to measure yourself against.
- anger: Anger & conflict = outrage, arguments, insults, hostility, rage bait, drama.
- sadness: Sadness & loneliness = loss, grief, heartbreak, rejection, isolation.
- fear: Fear & doom = threats to the WORLD or society: disasters, crime, alarming news, hopelessness.
- uplifting: Uplifting & funny = warm, funny, kind or inspiring.
- learning: Learning = teaches a fact, skill or explanation.

Stress vs fear: if the worry is about the viewer's own life (job, money, exams,
body, time running out) it is stress; if it is about the world or society
(disaster, crime, war, economy collapsing) it is fear.

EXAMPLES (users are in Pakistan; titles are often Roman Urdu/Hindi mixed with English):
- stress: "If you're 25 and broke, you're already behind" ; "Job nahi mili? 99% log yehi galti karte hain"
- comparison: "Day in my life as a 22 year old millionaire" ; "Her glow up in 30 days vs you"
- anger: "Customer insults waiter, gets destroyed" ; "Is bande ki badtameezi dekho 😡"
- sadness: "Last voice note from my mom" ; "Akela hoon, koi nahi samajhta 💔"
- fear: "Earthquake caught on CCTV" ; "This new virus is spreading fast"
- uplifting: "Papa ka love letter 😂" ; "Stranger pays for old man's groceries"
- learning: "How compound interest actually works" ; "Excel ka yeh trick 90% log nahi jaante"

SCALE: 0 = absent, 0.3 = a hint, 0.6 = clearly present, 0.9 = the main point.
A score of 0.5 or more means the category is clearly present; below 0.5 it is at most a hint."""


def category_definitions() -> str:
    """The exact category-definition block used inside SYSTEM_PROMPT."""
    return CATEGORY_DEFINITIONS


SYSTEM_PROMPT = f"""\
You rate what a YouTube Short CONTAINS, using only its title, description,
audio track name and top comments. Short or partial text is normal.

You describe the content, never the person watching it. Never infer the
viewer's mood, mental health, diagnosis or intent. Never quote or reproduce
the content in your answer.

{CATEGORY_DEFINITIONS}

OTHER FIELDS:
- intensity 0..1: how energetic or emotionally charged the content is, regardless
  of valence (energetic comedy can be intense; a calm tutorial is not).
- sentiment -1..1: overall tone of the content, negative to positive.
- themes: up to 2 keys from this fixed list only: {_THEMES}.
- evidence: for each category scored >= 0.5, a short neutral phrase (max 10 words)
  naming the cue, e.g. "luxury car shown as a goal". Do not quote the content.
  Leave other categories out (or null).
- isPromotional: true for ads, product promotions, shop/discount/"order now"/price content.
- language: short code of the text's language: "en", "ur", "hi", "mixed" (e.g. Roman
  Urdu with English), or another short code.
- insufficientContext: true ONLY when the input is meaningless (e.g. just "YouTube",
  hashtags only, random characters). Then score all categories 0.

Return ONLY one JSON object, no markdown, no extra keys:
{{"categories": {{"stress": 0, "comparison": 0, "anger": 0, "sadness": 0, "fear": 0, "uplifting": 0, "learning": 0}},
 "intensity": 0, "sentiment": 0, "themes": [], "evidence": {{}},
 "isPromotional": false, "language": "en", "insufficientContext": false}}
"""

REPAIR_PROMPT = """\
Your previous response was not valid JSON. Return ONLY the JSON object, with no
markdown fences, no text before or after, and no comments. Follow the exact
schema from the system instruction.
"""

_FENCE_RE = re.compile(r"^\s*```(?:json|JSON)?\s*(.*?)\s*```\s*$", re.DOTALL)


def build_user_message(text: str) -> str:
    """The only content-bearing string sent to an LLM."""
    return (
        "YouTube Short to rate (title / description / audio track / top comments):\n\n"
        f"{text}"
    )


def strip_code_fences(raw: str) -> str:
    """Remove ```json ... ``` fences and surrounding prose-free whitespace."""
    raw = (raw or "").strip()
    m = _FENCE_RE.match(raw)
    if m:
        return m.group(1).strip()
    # Fallback: take the outermost {...} block if there is leading/trailing junk.
    start, end = raw.find("{"), raw.rfind("}")
    if start != -1 and end > start:
        return raw[start : end + 1]
    return raw


def parse_features(raw: Optional[str]) -> Optional[LLMContentFeatures]:
    """Parse and validate model output. Returns None if it is not a JSON object."""
    if not raw:
        return None
    try:
        obj = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return None
    if not isinstance(obj, dict):
        return None
    try:
        return LLMContentFeatures.model_validate(obj)
    except Exception:
        return None


def parse_with_repair(raw: Optional[str]) -> Optional[LLMContentFeatures]:
    """Parse; on failure make one repair attempt by stripping code fences."""
    features = parse_features(raw)
    if features is None and raw:
        features = parse_features(strip_code_fences(raw))
    return features
