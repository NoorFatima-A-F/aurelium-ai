"""
summarize.py

Daily feed summary for POST /api/summary.

Input is ONLY aggregate numbers (counts, shares, top themes). No titles,
captions or comments are ever accepted or sent to a model.

The code decides what is true; Gemini only rewords.

  build_facts(req)        the verified facts (wording + numbers) for one day
  template_summary(req)   deterministic 1-3 sentence summary built from the facts
  build_summary(req)      Gemini rewords the facts when the provider is Gemini;
                          a strict post-check falls back to the template.
                          Fails fast so it never takes quota from /api/analyze:
                          only a rate-limit slot that is free right now, one
                          attempt, SUMMARY_TIMEOUT_S, else the template.

Percentages round halves up (floor(x * 100 + 0.5)), like the extension's
Math.round, so the summary and the dashboard show the same numbers.

Every summary describes content EXPOSURE and ends with DISCLAIMER, which the
code appends (never the model).
"""

from __future__ import annotations

import logging
import math
import re
from dataclasses import dataclass, field
from typing import Optional

from ..debug import debug_log
from ..providers.ai_provider import ProviderError, ProviderRateLimitError
from ..schemas.content_features import CATEGORY_KEYS, HEAVY_KEYS
from ..schemas.summary import SummaryRequest, SummaryResponse
from .classify_content import get_provider

logger = logging.getLogger(__name__)

DISCLAIMER = "This describes your feed, not your mental health."
NOTHING_YET = "No Shorts analyzed yet today."
MAX_SUMMARY_WORDS = 60
MAX_CONTENT_SENTENCES = 3
PERCENT_FROM = 20          # percentages only from 20 analyzed Shorts
SAME_MARGIN_PTS = 5        # < 5 whole percentage points apart = "about the same as"
NOTABLE_CHANGE_PTS = 10    # a category moved by at least 10 whole percentage points
SUMMARY_TIMEOUT_S = 8.0    # single Gemini attempt; then the template
MIN_THEME_COUNT = 2
TEMPLATE_SIGNAL = "TEMPLATE"

CATEGORY_PHRASES: dict[str, str] = {
    "stress": "stress or pressure content",
    "comparison": "comparison or envy content",
    "anger": "anger or conflict content",
    "sadness": "sadness or loneliness content",
    "fear": "fear or doom content",
    "uplifting": "uplifting or funny content",
    "learning": "learning content",
}

CATEGORY_LABELS: dict[str, str] = {
    "stress": "Stress & pressure",
    "comparison": "Comparison & envy",
    "anger": "Anger & conflict",
    "sadness": "Sadness & loneliness",
    "fear": "Fear & doom",
    "uplifting": "Uplifting & funny",
    "learning": "Learning",
}

THEME_LABELS: dict[str, str] = {
    "wealth_luxury": "wealth & luxury",
    "appearance_fitness": "appearance & fitness",
    "relationships_dating": "relationships & dating",
    "family": "family",
    "work_hustle": "work & hustle",
    "money_investing": "money & investing",
    "news_politics": "news & politics",
    "crime_accidents": "crime & accidents",
    "health_scares": "health scares",
    "comedy_pranks": "comedy & pranks",
    "food": "food",
    "animals": "animals",
    "sport": "sport",
    "gaming": "gaming",
    "music_dance": "music & dance",
    "tech": "tech",
    "religion": "religion",
    "motivation": "motivation",
    "education": "education",
    "other": "other topics",
}

# ── Post-check patterns (any match → template) ──────────────────────────────

BANNED_PATTERNS = re.compile(
    r"anxiety disorder|depress|diagnos|harmful|addict|toxic|disorder|mental illness"
    r"|therapy|therapist|unhealthy|damag|trauma|symptom"
    r"|anxious|anxiety|stressed|alarming|worrying|concerning"
    r"|\bhurt|self[- ]esteem"
    r"|\bgreat job\b|\bwell done\b",
    re.IGNORECASE,
)

# The comparison period has exactly one name, the same as on the Feed report:
# the 7 local days before today (today is not included). The report's "Last 7
# days" panel is a different window (it includes today), so "past 7 days",
# "last week" and similar names are never used for this one.
PAST_PERIOD = "the 7 days before today"
# Any other mention of a 7-day span or a week is rejected by the post-check.
_PERIOD_RE = re.compile(r"\b(7|seven)\s+days?\b|\bweek(s|ly|end)?\b|\bfortnight\b", re.IGNORECASE)

# The extension only knows that a Short appeared in the feed, never that it was watched.
_WATCH_RE = re.compile(r"\b(watch(es|ed|ing)?|view(s|ed|ing|er|ers)?|seen)\b", re.IGNORECASE)

# Second-person words are allowed ONLY inside these fixed phrases; they are
# removed from a lowercase copy before the checks below.
ALLOWED_YOU_PHRASES: tuple[str, ...] = ("your feed", "your shorts")
_YOU_RE = re.compile(r"\b(you|your|yours|yourself|you['’]re)\b", re.IGNORECASE)
_INFERENCE_RE = re.compile(
    r"\b(because|due to|seem(s|ed)?|suggests?|appears? to|reflects?|indicates?)\b",
    re.IGNORECASE,
)

FORBIDDEN_PATTERNS: tuple[re.Pattern[str], ...] = tuple(
    re.compile(p, re.IGNORECASE)
    for p in (
        # about the person, not the content
        r"\byou(r)?\b.{0,25}\b(feel|felt|mood|mind|brain|wellbeing|mental|emotion)",
        # causal claims
        r"\b(makes?|making|made|causes?|caused|leads? to|affect(s|ed|ing)?)\b",
        r"\bimpact(s|ed)?\s+(on\s+)?you",
        # predictions
        r"\b(will|likely to|could|might|can|may)\b.{0,20}\b(you|your)\b",
        # advice
        r"\b(you should|try|consider|take a break)\b",
    )
)

# "most" / "mostly" / "majority" is a claim the code never makes, except in the
# fixed theme phrase "the most common theme(s)".
_MOST_RE = re.compile(r"\b(most|mostly|majority)\b", re.IGNORECASE)
_MOST_COMMON_RE = re.compile(r"\bmost common\b", re.IGNORECASE)
_NUMBER_RE = re.compile(r"\d+(?:[.,]\d+)*")
_STRIP_CHARS_RE = re.compile(r"[*_#`\"“”‘’«»]")  # markdown and quotation marks
_BULLET_RE = re.compile(r"(^|\n)\s*(?:[-•]|\d+[.)])\s+")

SUMMARY_SYSTEM_PROMPT = """\
You rewrite a list of FACTS about the YouTube Shorts that appeared in a
person's feed today into 2 or 3 short, plain sentences for a daily report.
The extension knows a Short appeared and was analyzed, not whether anyone
watched it: never say "watched", "viewed" or "views".

You are describing CONTENT, like a weather report describes weather.

Rules:
1. Use only the facts given. Do not add, remove, round or recompute any number.
2. Keep each fact's meaning exactly. Do not say "most" unless a fact says so.
3. The subject is always the Shorts or the feed. Never write about the person's
   feelings, mood, mind, health, behaviour or wellbeing. Use "you"/"your" only in
   "your feed" or "your Shorts". Never explain why
   (no "because", "due to", "seems", "suggests", "reflects", "indicates").
   Call the earlier period exactly "the 7 days before today"; never "last week",
   "this week", "the past 7 days" or "your past 7 days".
4. Never say or imply that the content caused, affected or will affect anything.
5. Never predict, warn, advise, praise or judge. No "should", "try", "consider".
6. Never use: anxious, anxiety, depressed, depression, addicted, addiction, toxic,
   harmful, unhealthy, trauma, diagnosis, symptom, disorder, alarming, worrying.
7. Use the category names exactly as given (e.g. "stress or pressure content").
8. At most 60 words. Plain text: no lists, markdown, emoji or quotation marks.
9. Do not write a disclaimer; one is added automatically.
If you cannot follow every rule, reply with exactly: TEMPLATE
"""


# ── Facts ───────────────────────────────────────────────────────────────────

@dataclass
class DailyFacts:
    """Verified facts for one day, in display order (key -> wording)."""

    n: int
    facts: dict[str, str] = field(default_factory=dict)
    top_heavy: Optional[str] = None   # most common heavier category key (first if tied), if any
    notable: Optional[str] = None     # category key of the notable change, if any


def _pct(x: float) -> int:
    """Share (0-1) as whole percent, halves rounded up like JS Math.round."""
    return math.floor(x * 100 + 0.5)


def _share(count: int, n: int, use_pct: bool) -> str:
    if use_pct:
        return f"{_pct(count / n)}% of today's {n} Shorts"
    return f"{count} of today's {n} {'Short' if n == 1 else 'Shorts'}"


def _change_pts(today: float, weekly: float) -> int:
    """Change in whole percentage points, computed on the displayed numbers."""
    return _pct(today) - _pct(weekly)


def _compare(today: float, weekly: float) -> str:
    diff = _change_pts(today, weekly)
    if abs(diff) < SAME_MARGIN_PTS:
        word = "about the same as"
    elif diff > 0:
        word = "higher than"
    else:
        word = "lower than"
    return f"{word} {PAST_PERIOD} ({_pct(weekly)}%)"


def _themes_fact(req: SummaryRequest) -> Optional[str]:
    themes = sorted(
        (t for t in req.topThemes if t.count >= MIN_THEME_COUNT and t.theme != "other"),
        key=lambda t: -t.count,
    )[:2]
    labels = [THEME_LABELS[t.theme] for t in themes]
    if len(labels) == 2:
        return f"the most common themes were {labels[0]} and {labels[1]}"
    if len(labels) == 1:
        return f"the most common theme was {labels[0]}"
    return None


def build_facts(req: SummaryRequest) -> DailyFacts:
    """Compute every fact the summary may state. Pure and deterministic."""
    n = req.analyzed
    out = DailyFacts(n=n)
    if n <= 0:
        out.facts["nothing_analyzed"] = NOTHING_YET
        return out

    counts = req.categoryCounts.model_dump()
    use_pct = n >= PERCENT_FROM

    # Most common heavier category. Ties: every tied category is named, in
    # HEAVY_KEYS order; top_heavy = the first; the comparison then uses heavier
    # content overall (no single category to compare).
    top_count = max(counts[k] for k in HEAVY_KEYS)
    tied = [k for k in HEAVY_KEYS if counts[k] == top_count]
    top_key = tied[0]
    if top_count > 0 and len(tied) > 1:
        out.top_heavy = top_key
        # Same sentence as the extension: "content" only once, after the last phrase.
        phrases = [CATEGORY_PHRASES[k].removesuffix(" content") for k in tied]
        names = ", ".join(phrases[:-1]) + f" and {phrases[-1]} content"
        out.facts["largest_heavier_category"] = (
            f"{names} were tied: each in {_share(top_count, n, use_pct)}"
        )
        if use_pct and req.weeklyHeavyShare is not None:
            heavy_share = min(req.heavyCount, n) / n
            out.facts["compared_with_past_7_days"] = (
                f"with heavier content overall {_compare(heavy_share, req.weeklyHeavyShare)}"
            )
    elif top_count > 0:
        out.top_heavy = top_key
        out.facts["largest_heavier_category"] = (
            f"{_share(top_count, n, use_pct)} contained {CATEGORY_PHRASES[top_key]}"
        )
        if use_pct and req.weeklyShares is not None:
            out.facts["compared_with_past_7_days"] = _compare(
                top_count / n, getattr(req.weeklyShares, top_key)
            )
    else:
        out.facts["none_heavier"] = (
            f"None of today's {n} {'Short' if n == 1 else 'Shorts'} "
            f"clearly contained heavier content."
        )
        if use_pct and req.weeklyHeavyShare is not None:
            heavy_share = min(req.heavyCount, n) / n
            out.facts["compared_with_past_7_days"] = _compare(heavy_share, req.weeklyHeavyShare)

    themes = _themes_fact(req)
    if themes:
        out.facts["themes"] = themes

    # One notable change: the largest absolute change in whole (displayed)
    # percentage points, >= 10; ties → CATEGORY_KEYS order (same as the extension).
    if use_pct and req.weeklyShares is not None:
        weekly = req.weeklyShares.model_dump()
        best_key, best_diff = None, -1
        for k in CATEGORY_KEYS:
            diff = abs(_change_pts(counts[k] / n, weekly[k]))
            if diff > best_diff:  # strict: the earlier key keeps ties
                best_key, best_diff = k, diff
        if best_key is not None and best_diff >= NOTABLE_CHANGE_PTS:
            out.notable = best_key
            out.facts["notable_change"] = (
                f"{CATEGORY_LABELS[best_key]}: {_pct(counts[best_key] / n)}% today, "
                f"{_pct(weekly[best_key])}% in {PAST_PERIOD}"
            )

    if use_pct:
        out.facts["lighter_content"] = (
            f"uplifting or funny {_pct(counts['uplifting'] / n)}%, "
            f"learning {_pct(counts['learning'] / n)}%"
        )
    else:
        out.facts["lighter_content"] = (
            f"uplifting or funny {counts['uplifting']} of {n}, "
            f"learning {counts['learning']} of {n}"
        )
    return out


# ── Template ────────────────────────────────────────────────────────────────

def _sentence(text: str) -> str:
    text = text.strip()
    text = text[0].upper() + text[1:]
    return text if text[-1] in ".!?" else text + "."


def template_summary(req: SummaryRequest) -> str:
    """Deterministic summary built only from build_facts(), ending with DISCLAIMER."""
    f = build_facts(req)
    facts = f.facts
    if f.n <= 0:
        return f"{NOTHING_YET} {DISCLAIMER}"

    compare = facts.get("compared_with_past_7_days")
    themes = facts.get("themes")
    lighter = f"Lighter content: {facts['lighter_content']}"
    sentences: list[str] = []

    if f.top_heavy is not None:
        first = facts["largest_heavier_category"]
        sentences.append(_sentence(f"{first}, {compare}" if compare else first))
        if themes:
            sentences.append(_sentence(themes))
        if f.notable is not None and f.notable != f.top_heavy:
            sentences.append(_sentence(facts["notable_change"]))
        sentences.append(_sentence(lighter))
    else:
        first = facts["none_heavier"].rstrip(".")
        sentences.append(_sentence(f"{first}, {compare}" if compare else first))
        sentences.append(_sentence(lighter))
        if themes:
            sentences.append(_sentence(themes))

    return " ".join(sentences[:MAX_CONTENT_SENTENCES] + [DISCLAIMER])


# ── Gemini ──────────────────────────────────────────────────────────────────

def build_facts_prompt(facts: DailyFacts) -> str:
    """The user message for the model: verified facts only."""
    lines = [f"- {k}: {v}" for k, v in facts.facts.items()]
    lines.append("- note: one Short can count in more than one category")
    return (
        "FACTS (all verified; keep them as written):\n"
        + "\n".join(lines)
        + "\nWrite the summary."
    )


def _numbers(text: str) -> set[str]:
    return {m.replace(",", "") for m in _NUMBER_RE.findall(text)}


def postprocess_model_summary(text: Optional[str], facts: DailyFacts) -> Optional[str]:
    """
    Validate a model-written summary against the facts. Returns the final text
    (with the disclaimer appended exactly once) or None → use the template.
    """
    if not text or TEMPLATE_SIGNAL in text:
        return None
    text = _BULLET_RE.sub(r"\1", text)
    text = _STRIP_CHARS_RE.sub("", text)
    text = " ".join(text.split())
    text = text.replace(DISCLAIMER, "").strip()
    if not text:
        return None

    if len(text.split()) > MAX_SUMMARY_WORDS:
        return None
    sentences = [s for s in re.split(r"(?<=[.!?])\s+", text) if s.strip()]
    if len(sentences) > MAX_CONTENT_SENTENCES:
        return None

    allowed = _numbers(" ".join(facts.facts.values()))
    if not _numbers(text) <= allowed:
        return None

    if BANNED_PATTERNS.search(text):
        return None
    if any(p.search(text) for p in FORBIDDEN_PATTERNS):
        return None
    # "you"/"your" only inside the allowed phrases; no inferences or explanations.
    rest = text.lower()
    for phrase in ALLOWED_YOU_PHRASES:
        rest = rest.replace(phrase, " ")
    if _YOU_RE.search(rest) or _INFERENCE_RE.search(rest):
        return None
    if _MOST_RE.search(_MOST_COMMON_RE.sub("", text)):
        return None
    if _WATCH_RE.search(text):
        return None
    # The comparison period keeps its one name (see PAST_PERIOD).
    if _PERIOD_RE.search(text.lower().replace(PAST_PERIOD, " ")):
        return None

    if text[-1] not in ".!?":
        text += "."
    return f"{text} {DISCLAIMER}"


async def build_summary(req: SummaryRequest) -> SummaryResponse:
    provider = get_provider()
    if provider.name == "gemini" and req.analyzed > 0:
        facts = build_facts(req)
        try:
            raw = await provider.generate_text(  # type: ignore[attr-defined]
                SUMMARY_SYSTEM_PROMPT,
                build_facts_prompt(facts),
                temperature=0,
                max_output_tokens=200,
                max_wait_s=0,                  # only a slot that is free right now
                timeout_s=SUMMARY_TIMEOUT_S,
                timeout_retries=0,             # single attempt
            )
            debug_log("summary reply", raw)
            final = postprocess_model_summary(raw, facts)
            if final is not None:
                return SummaryResponse(summary=final, source="gemini", model=provider.model)
            logger.info("[AUR] Gemini summary rejected by the post-check; using template.")
        except ProviderRateLimitError:
            # No free slot right now (or cooldown): never queue ahead of /api/analyze.
            logger.info("[AUR] Gemini summary skipped (rate limit); using template.")
        except ProviderError as exc:
            logger.warning("[AUR] Gemini summary failed (status=%s); using template.", exc.status_code)
    return SummaryResponse(summary=template_summary(req), source="template")
