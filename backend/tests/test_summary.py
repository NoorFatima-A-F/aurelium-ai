"""POST /api/summary: facts, template wording, Gemini rewording + safety post-check."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from src.providers.ai_provider import ProviderError, ProviderRateLimitError
from src.providers.gemini_provider import GeminiProvider
from src.schemas.summary import SummaryRequest
from src.services import classify_content as classify_module
from src.services.summarize import (
    DISCLAIMER,
    SUMMARY_SYSTEM_PROMPT,
    SUMMARY_TIMEOUT_S,
    build_facts,
    build_facts_prompt,
    build_summary,
    postprocess_model_summary,
    template_summary,
)

ZERO = {k: 0 for k in ("stress", "comparison", "anger", "sadness", "fear", "uplifting", "learning")}


def make_req(**over) -> dict:
    base = {
        "date": "2026-12-19",
        "analyzed": 82,
        "adsSkipped": 4,
        "categoryCounts": {**ZERO, "stress": 34, "comparison": 12, "anger": 5,
                           "uplifting": 20, "learning": 9},
        "heavyCount": 45,
        "weeklyShares": {**{k: 0.05 for k in ZERO}, "stress": 0.28},
        "weeklyHeavyShare": 0.4,
        "topThemes": [{"theme": "work_hustle", "count": 21},
                      {"theme": "money_investing", "count": 12},
                      {"theme": "food", "count": 3}],
    }
    base.update(over)
    return base


def req(**over) -> SummaryRequest:
    return SummaryRequest(**make_req(**over))


def facts(**over) -> dict[str, str]:
    return build_facts(req(**over)).facts


# ── build_facts rules ────────────────────────────────────────────────────────

def test_facts_default_day():
    f = facts()
    assert f == {
        "largest_heavier_category": "41% of today's 82 Shorts contained stress or pressure content",
        "compared_with_past_7_days": "higher than the 7 days before today (28%)",
        "themes": "the most common themes were work & hustle and money & investing",
        "notable_change": "Uplifting & funny: 24% today, 5% in the 7 days before today",
        "lighter_content": "uplifting or funny 24%, learning 11%",
    }


def test_facts_nothing_analyzed():
    f = build_facts(req(analyzed=0, categoryCounts=ZERO, heavyCount=0))
    assert f.facts == {"nothing_analyzed": "No Shorts analyzed yet today."}
    assert template_summary(req(analyzed=0, categoryCounts=ZERO)) == (
        f"No Shorts analyzed yet today. {DISCLAIMER}"
    )


def test_facts_counts_below_20_no_percent_no_weekly():
    f = facts(analyzed=12, categoryCounts={**ZERO, "stress": 5, "anger": 2, "uplifting": 3,
                                           "learning": 1}, heavyCount=6)
    assert f["largest_heavier_category"] == "5 of today's 12 Shorts contained stress or pressure content"
    assert f["lighter_content"] == "uplifting or funny 3 of 12, learning 1 of 12"
    # weekly numbers are present in the request but ignored below 20 Shorts
    assert "compared_with_past_7_days" not in f and "notable_change" not in f
    assert not any("%" in v for v in f.values())


def test_facts_singular_short_and_20_boundary():
    one = facts(analyzed=1, categoryCounts={**ZERO, "fear": 1}, heavyCount=1)
    assert one["largest_heavier_category"] == "1 of today's 1 Short contained fear or doom content"
    nineteen = facts(analyzed=19, categoryCounts={**ZERO, "fear": 4}, heavyCount=4)
    assert nineteen["largest_heavier_category"].startswith("4 of today's 19 Shorts")
    twenty = facts(analyzed=20, categoryCounts={**ZERO, "fear": 4}, heavyCount=4)
    assert twenty["largest_heavier_category"].startswith("20% of today's 20 Shorts")


@pytest.mark.parametrize(
    "counts, expected",
    [
        ({"stress": 3, "comparison": 3}, "stress"),
        ({"comparison": 4, "anger": 4}, "comparison"),
        ({"sadness": 2, "fear": 2}, "sadness"),
        ({"anger": 2, "fear": 5, "uplifting": 9}, "fear"),  # lighter never "heavier"
    ],
)
def test_facts_largest_heavier_ties_follow_category_order(counts, expected):
    d = build_facts(req(analyzed=10, categoryCounts={**ZERO, **counts}, heavyCount=5))
    assert d.top_heavy == expected


# ── B5: ties name every tied heavier category ───────────────────────────────

def test_tie_two_way_counts_fact_and_template():
    # Given in a different order than HEAVY_KEYS: the wording follows HEAVY_KEYS.
    r = req(analyzed=9, categoryCounts={**ZERO, "fear": 3, "stress": 3, "anger": 1,
                                        "uplifting": 2}, heavyCount=5)
    d = build_facts(r)
    assert d.top_heavy == "stress"
    assert d.facts["largest_heavier_category"] == (
        "stress or pressure and fear or doom content were tied: "
        "each in 3 of today's 9 Shorts"
    )
    assert "compared_with_past_7_days" not in d.facts   # under 20: counts only
    assert template_summary(r).startswith(
        "Stress or pressure and fear or doom content were tied: "
        "each in 3 of today's 9 Shorts. "
    )


def test_tie_three_way_percent_fact_and_heavy_comparison():
    # 11 of 44 = 25% each; heavier overall 20 of 44 = 45% vs past 7 days 30%.
    # The per-category weekly shares (stress 60%) must NOT be used for a tie.
    r = req(analyzed=44,
            categoryCounts={**ZERO, "sadness": 11, "comparison": 11, "stress": 11,
                            "fear": 2, "uplifting": 10, "learning": 4},
            heavyCount=20,
            weeklyShares={**{k: 0.25 for k in ZERO}, "stress": 0.6},
            weeklyHeavyShare=0.3)
    d = build_facts(r)
    assert d.top_heavy == "stress"
    assert d.facts["largest_heavier_category"] == (
        "stress or pressure, comparison or envy and "
        "sadness or loneliness content were tied: each in 25% of today's 44 Shorts"
    )
    assert d.facts["compared_with_past_7_days"] == (
        "with heavier content overall higher than the 7 days before today (30%)"
    )
    assert template_summary(r).startswith(
        "Stress or pressure, comparison or envy and sadness or loneliness "
        "content were tied: each in 25% of today's 44 Shorts, with heavier content overall "
        "higher than the 7 days before today (30%). "
    )
    assert template_summary(r).endswith(DISCLAIMER)


def test_tie_heavy_share_is_capped_and_needs_weekly_heavy_share():
    base = dict(analyzed=20, categoryCounts={**ZERO, "anger": 5, "fear": 5}, heavyCount=99)
    capped = facts(weeklyHeavyShare=0.98, **base)     # min(99, 20) / 20 = 100% vs 98%
    assert capped["compared_with_past_7_days"] == (
        "with heavier content overall about the same as the 7 days before today (98%)"
    )
    assert "compared_with_past_7_days" not in facts(weeklyHeavyShare=None, **base)


def test_single_winner_unchanged():
    d = build_facts(req())
    assert d.top_heavy == "stress"
    assert d.facts["largest_heavier_category"] == (
        "41% of today's 82 Shorts contained stress or pressure content"
    )
    assert d.facts["compared_with_past_7_days"] == "higher than the 7 days before today (28%)"
    assert template_summary(req()).startswith(
        "41% of today's 82 Shorts contained stress or pressure content, "
        "higher than the 7 days before today (28%). "
    )
    # One more Short in a category is enough to break a tie.
    small = build_facts(req(analyzed=9, categoryCounts={**ZERO, "stress": 3, "fear": 4},
                            heavyCount=5))
    assert small.top_heavy == "fear"
    assert small.facts["largest_heavier_category"] == (
        "4 of today's 9 Shorts contained fear or doom content"
    )


@pytest.mark.parametrize(
    "rewording",
    [
        "Stress or pressure and fear or doom content were tied, each appearing in "
        "25% of today's 44 Shorts. Heavier content overall was higher than the 7 days before today "
        "(30%). Uplifting or funny content was in 23% and learning content in 9%.",
        "Today, stress or pressure content and fear or doom content each appeared in 25% of "
        "the 44 Shorts in your feed, a tie.",
    ],
)
def test_postcheck_accepts_tie_rewording(rewording):
    f = build_facts(req(analyzed=44,
                        categoryCounts={**ZERO, "stress": 11, "fear": 11, "uplifting": 10,
                                        "learning": 4},
                        heavyCount=20, weeklyShares={k: 0.25 for k in ZERO},
                        weeklyHeavyShare=0.3))
    assert "tied" in f.facts["largest_heavier_category"]
    assert postprocess_model_summary(rewording, f) == f"{rewording} {DISCLAIMER}"


def test_postcheck_tie_still_rejects_invented_numbers():
    f = build_facts(req(analyzed=9, categoryCounts={**ZERO, "stress": 3, "fear": 3},
                        heavyCount=5))
    assert postprocess_model_summary(
        "Stress or pressure and fear or doom content were tied at 33% each.", f
    ) is None


@pytest.mark.parametrize(
    "weekly, word",
    [
        (0.38, "about the same as the 7 days before today (38%)"),   # 41% vs 38%: < 5 points
        (0.30, "higher than the 7 days before today (30%)"),
        (0.60, "lower than the 7 days before today (60%)"),
        (0.45, "about the same as the 7 days before today (45%)"),   # 4.5 points
        (0.47, "lower than the 7 days before today (47%)"),          # 5.5 points
    ],
)
def test_facts_comparison_bands(weekly, word):
    f = facts(weeklyShares={**{k: 0.0 for k in ZERO}, "stress": weekly})
    assert f["compared_with_past_7_days"] == word


def test_facts_comparison_needs_weekly_shares():
    f = facts(weeklyShares=None, weeklyHeavyShare=0.2)
    assert "compared_with_past_7_days" not in f and "notable_change" not in f


def test_facts_no_heavier_uses_heavy_share():
    f = facts(analyzed=30, categoryCounts={**ZERO, "uplifting": 15}, heavyCount=0,
              weeklyHeavyShare=0.25)
    assert f["none_heavier"] == "None of today's 30 Shorts clearly contained heavier content."
    assert f["compared_with_past_7_days"] == "lower than the 7 days before today (25%)"
    assert "largest_heavier_category" not in f


def test_facts_themes_threshold_and_wording():
    two = facts(topThemes=[{"theme": "food", "count": 2}, {"theme": "animals", "count": 5},
                           {"theme": "sport", "count": 4}])
    assert two["themes"] == "the most common themes were animals and sport"
    single = facts(topThemes=[{"theme": "food", "count": 2}, {"theme": "animals", "count": 1}])
    assert single["themes"] == "the most common theme was food"
    assert "themes" not in facts(topThemes=[{"theme": "food", "count": 1}])
    assert "themes" not in facts(topThemes=[{"theme": "other", "count": 9}])
    assert "themes" not in facts(topThemes=[])
    for f in (two, single):
        assert "most of it" not in f["themes"]


def test_facts_notable_change_threshold():
    base_weekly = {"stress": 0.41, "comparison": 0.15, "anger": 0.06, "sadness": 0.0,
                   "fear": 0.0, "uplifting": 0.24, "learning": 0.11}
    # comparison 15% today vs 6% weekly = 9 points → no notable change
    small = facts(weeklyShares={**base_weekly, "comparison": 0.06})
    assert "notable_change" not in small
    # 10 points → notable
    exact = facts(analyzed=50, categoryCounts={**ZERO, "stress": 10, "comparison": 10},
                  heavyCount=15,
                  weeklyShares={**{k: 0.0 for k in ZERO}, "stress": 0.2, "comparison": 0.1})
    assert exact["notable_change"] == "Comparison & envy: 20% today, 10% in the 7 days before today"
    # the largest change wins (any of the 7 categories)
    big = facts(weeklyShares={**base_weekly, "comparison": 0.0, "learning": 0.5})
    assert big["notable_change"] == "Learning: 11% today, 50% in the 7 days before today"


def test_percent_rounds_halves_up_like_the_extension():
    # 5 of 40 = 12.5% → 13% (JS Math.round); Python's round() would give 12%.
    f = facts(analyzed=40, categoryCounts={**ZERO, "fear": 5, "uplifting": 5, "learning": 5},
              heavyCount=5, weeklyShares={**{k: 0.0 for k in ZERO}, "fear": 0.125,
                                         "uplifting": 0.125, "learning": 0.125})
    assert f["largest_heavier_category"] == "13% of today's 40 Shorts contained fear or doom content"
    assert f["compared_with_past_7_days"] == "about the same as the 7 days before today (13%)"
    assert f["lighter_content"] == "uplifting or funny 13%, learning 13%"
    assert "notable_change" not in f


def test_notable_change_ties_use_category_order():
    # stress 30% vs 20% and anger 20% vs 10%: both +10 points → Stress & pressure first.
    f = facts(analyzed=50, categoryCounts={**ZERO, "stress": 15, "anger": 10}, heavyCount=20,
              weeklyShares={**{k: 0.0 for k in ZERO}, "stress": 0.2, "anger": 0.1})
    assert f["notable_change"] == "Stress & pressure: 30% today, 20% in the 7 days before today"


def test_notable_change_uses_displayed_whole_points():
    # Raw changes 9.6 (stress) and 10.4 (anger) points; displayed 30-20 and 20-10 = 10 each.
    # The tie goes to stress (category order), exactly as the extension computes it.
    f = facts(analyzed=1000, categoryCounts={**ZERO, "stress": 296, "anger": 204}, heavyCount=400,
              weeklyShares={**{k: 0.0 for k in ZERO}, "stress": 0.2, "anger": 0.1})
    assert f["notable_change"] == "Stress & pressure: 30% today, 20% in the 7 days before today"
    # 9.5 points raw → 10 vs 0 displayed → notable (≥ 10 whole points).
    g = facts(analyzed=200, categoryCounts={**ZERO, "sadness": 19}, heavyCount=19,
              weeklyShares={k: 0.0 for k in ZERO})
    assert g["notable_change"] == "Sadness & loneliness: 10% today, 0% in the 7 days before today"
    # 9.4 points raw → 9 displayed → not notable.
    h = facts(analyzed=500, categoryCounts={**ZERO, "sadness": 47}, heavyCount=47,
              weeklyShares={k: 0.0 for k in ZERO})
    assert "notable_change" not in h


def test_about_the_same_uses_displayed_whole_points():
    # 0.445 today (45%) vs 0.40 (40%): 5 displayed points → "higher than", although raw is 4.5.
    f = facts(analyzed=200, categoryCounts={**ZERO, "stress": 89}, heavyCount=89,
              weeklyShares={**{k: 0.0 for k in ZERO}, "stress": 0.40})
    assert f["compared_with_past_7_days"] == "higher than the 7 days before today (40%)"
    # 0.444 today (44%) vs 0.40: 4 points → "about the same as".
    g = facts(analyzed=500, categoryCounts={**ZERO, "stress": 222}, heavyCount=222,
              weeklyShares={**{k: 0.0 for k in ZERO}, "stress": 0.40})
    assert g["compared_with_past_7_days"] == "about the same as the 7 days before today (40%)"


def test_facts_lighter_content_percent():
    assert facts()["lighter_content"] == "uplifting or funny 24%, learning 11%"


# ── Template days ────────────────────────────────────────────────────────────

def test_template_default_day():
    assert template_summary(req()) == (
        "41% of today's 82 Shorts contained stress or pressure content, "
        "higher than the 7 days before today (28%). "
        "The most common themes were work & hustle and money & investing. "
        "Uplifting & funny: 24% today, 5% in the 7 days before today. " + DISCLAIMER
    )


def test_template_educational_day():
    s = template_summary(req(
        analyzed=40, categoryCounts={**ZERO, "learning": 24, "uplifting": 10}, heavyCount=0,
        weeklyShares={**{k: 0.05 for k in ZERO}, "stress": 0.1, "uplifting": 0.25,
                      "learning": 0.3},
        weeklyHeavyShare=0.2,
        topThemes=[{"theme": "education", "count": 18}, {"theme": "tech", "count": 9}]))
    assert s == (
        "None of today's 40 Shorts clearly contained heavier content, "
        "lower than the 7 days before today (20%). "
        "Lighter content: uplifting or funny 25%, learning 60%. "
        "The most common themes were education and tech. " + DISCLAIMER
    )


def test_template_comparison_heavy_day():
    s = template_summary(req(
        analyzed=50,
        categoryCounts={**ZERO, "comparison": 21, "stress": 8, "uplifting": 9, "learning": 2},
        heavyCount=26,
        weeklyShares={**{k: 0.05 for k in ZERO}, "comparison": 0.3, "stress": 0.15,
                      "uplifting": 0.1},
        topThemes=[{"theme": "wealth_luxury", "count": 15},
                   {"theme": "appearance_fitness", "count": 7}]))
    # The notable change is comparison itself, so it is not repeated.
    assert s == (
        "42% of today's 50 Shorts contained comparison or envy content, "
        "higher than the 7 days before today (30%). "
        "The most common themes were wealth & luxury and appearance & fitness. "
        "Lighter content: uplifting or funny 18%, learning 4%. " + DISCLAIMER
    )


def test_template_fear_heavy_day_counts():
    s = template_summary(req(
        analyzed=12,
        categoryCounts={**ZERO, "fear": 5, "anger": 3, "sadness": 1, "uplifting": 2},
        heavyCount=7,
        topThemes=[{"theme": "news_politics", "count": 4},
                   {"theme": "crime_accidents", "count": 1}]))
    assert s == (
        "5 of today's 12 Shorts contained fear or doom content. "
        "The most common theme was news & politics. "
        "Lighter content: uplifting or funny 2 of 12, learning 0 of 12. " + DISCLAIMER
    )


def test_template_mixed_day():
    s = template_summary(req(
        analyzed=30,
        categoryCounts={**ZERO, "stress": 6, "comparison": 6, "anger": 3, "fear": 2,
                        "uplifting": 9, "learning": 6},
        heavyCount=14,
        weeklyShares={"stress": 0.21, "comparison": 0.1, "anger": 0.1, "sadness": 0.05,
                      "fear": 0.05, "uplifting": 0.3, "learning": 0.2},
        topThemes=[{"theme": "comedy_pranks", "count": 3}, {"theme": "food", "count": 1}]))
    # stress and comparison are tied at 6 (B5): both named, and the comparison
    # uses heavier content overall (14 of 30 = 47% vs 40%), not stress alone.
    assert s == (
        "Stress or pressure and comparison or envy content were tied: "
        "each in 20% of today's 30 Shorts, "
        "with heavier content overall higher than the 7 days before today (40%). "
        "The most common theme was comedy & pranks. "
        "Comparison & envy: 20% today, 10% in the 7 days before today. " + DISCLAIMER
    )


def test_template_always_ends_with_one_disclaimer_and_max_3_sentences():
    for analyzed in (1, 5, 19, 20, 100):
        s = template_summary(req(analyzed=analyzed))
        assert s.endswith(DISCLAIMER) and s.count(DISCLAIMER) == 1
        body = s[: -len(DISCLAIMER)].strip()
        assert 1 <= body.count(". ") + 1 <= 3
        assert "most of" not in s.lower()


# ── Route (mock provider → template) ─────────────────────────────────────────

def test_summary_route_template(client):
    resp = client.post("/api/summary", json=make_req())
    assert resp.status_code == 200
    data = resp.json()
    assert data["source"] == "template"
    assert "model" not in data
    assert data["summary"] == template_summary(req())


def test_summary_route_rejects_titles(client):
    resp = client.post("/api/summary", json={**make_req(), "titles": ["some video"]})
    assert resp.status_code == 422


def test_summary_route_rejects_unknown_theme(client):
    bad = make_req(topThemes=[{"theme": "not_a_theme", "count": 1}])
    assert client.post("/api/summary", json=bad).status_code == 422


# ── Post-check filter ────────────────────────────────────────────────────────

GOOD = ("41% of today's 82 Shorts contained stress or pressure content, higher than "
        "the 7 days before today (28%). The most common themes were work & hustle and money & investing.")


@pytest.mark.parametrize(
    "bad",
    [
        "Your feed is making you anxious.",
        "You seem stressed today.",
        "This much comparison content can hurt your self-esteem.",
        "Try watching more educational Shorts tomorrow.",
        "Your feed was mostly negative.",
        "About 40% of your Shorts were stressful.",
        "About 40% of today's 82 Shorts contained stress or pressure content.",  # 40 not a fact
        "Great job keeping your feed positive!",
        "Well done on a lighter feed today.",
        "Most of today's Shorts contained stress or pressure content.",
        "41.5% of today's 82 Shorts contained stress or pressure content.",
        "This content is harmful and toxic for you.",
        "Watching this many Shorts looks like an addiction.",
        "Stress or pressure content affected your mood today.",
        "This could change how you see your career.",
        "You should consider taking a break.",
        "The feed had a big impact on you.",
        "Your mind was full of work & hustle content.",
        "The news content was alarming and worrying.",
        "TEMPLATE",
        "41% of today's 82 Shorts contained stress or pressure content. TEMPLATE",
        # about the person / inferences (allowed phrases are removed before the check)
        "You seem lonely and sad today.",
        "Your feed suggests you are lonely.",
        "You watched sad content because you are lonely.",
        "Your feed reflects a busy week at work.",
        "Today's Shorts were heavier due to the news, which you're following closely.",
        "The feed appears to be heavier than usual.",
        "Stress or pressure content indicates a busy day.",
        "41% of your Shorts contained stress or pressure content, which is yours to judge.",
    ],
)
def test_postcheck_rejects(bad):
    assert postprocess_model_summary(bad, build_facts(req())) is None


def test_postcheck_rejects_length_and_sentences():
    f = build_facts(req())
    assert postprocess_model_summary("", f) is None
    assert postprocess_model_summary(None, f) is None
    assert postprocess_model_summary("Shorts " * 61, f) is None
    assert postprocess_model_summary("One. Two. Three. Four.", f) is None


def test_postcheck_accepts_faithful_rewrite():
    assert postprocess_model_summary(GOOD, build_facts(req())) == f"{GOOD} {DISCLAIMER}"
    for plain in (
        "Your feed contained stress or pressure content today.",
        "Your Shorts today included stress or pressure content and learning content.",
        "Uplifting & funny: 24% today, 5% in the 7 days before today.",
    ):
        assert postprocess_model_summary(plain, build_facts(req())) == f"{plain} {DISCLAIMER}"


def test_template_passes_its_own_postcheck():
    """Every template body is acceptable to the post-check (same rules for both paths)."""
    for over in ({}, {"analyzed": 12, "categoryCounts": {**ZERO, "fear": 5}, "heavyCount": 5},
                 {"analyzed": 40, "categoryCounts": {**ZERO, "learning": 24}, "heavyCount": 0}):
        r = req(**over)
        body = template_summary(r)[: -len(DISCLAIMER)].strip()
        assert postprocess_model_summary(body, build_facts(r)) is not None, body


def test_postcheck_strips_markdown_quotes_and_disclaimer():
    raw = f'**41%** of today\'s 82 Shorts contained "stress or pressure content" {DISCLAIMER}'
    out = postprocess_model_summary(raw, build_facts(req()))
    assert out == (
        "41% of today's 82 Shorts contained stress or pressure content. " + DISCLAIMER
    )


# ── Gemini path (mocked client) ──────────────────────────────────────────────

class FakeModels:
    def __init__(self, reply=None, exc=None):
        self.reply, self.exc, self.calls = reply, exc, []

    async def generate_content(self, *, model, contents, config):
        self.calls.append({"contents": contents, "config": config})
        if self.exc:
            raise self.exc
        return SimpleNamespace(text=self.reply)


def use_gemini(reply=None, exc=None) -> FakeModels:
    models = FakeModels(reply, exc)
    client = SimpleNamespace(aio=SimpleNamespace(models=models))
    classify_module.set_provider(GeminiProvider(client=client, model="gemini-3.1-flash-lite"))
    return models


def test_gemini_summary_accepted_and_disclaimer_appended():
    models = use_gemini(GOOD)
    out = asyncio.run(build_summary(req()))
    assert out.source == "gemini" and out.model == "gemini-3.1-flash-lite"
    assert out.summary == f"{GOOD} {DISCLAIMER}"

    call = models.calls[0]
    assert call["config"].temperature == 0
    assert call["config"].system_instruction == SUMMARY_SYSTEM_PROMPT
    assert call["config"].response_mime_type is None
    assert call["contents"] == build_facts_prompt(build_facts(req()))


def test_gemini_facts_prompt_shape():
    prompt = build_facts_prompt(build_facts(req()))
    lines = prompt.splitlines()
    assert lines[0] == "FACTS (all verified; keep them as written):"
    assert lines[-1] == "Write the summary."
    assert "- largest_heavier_category: 41% of today's 82 Shorts contained stress or pressure content" in lines
    assert "- note: one Short can count in more than one category" in lines
    assert "{" not in prompt  # no raw JSON numbers, only verified facts
    # facts that do not apply are omitted
    small = build_facts_prompt(build_facts(req(analyzed=12, categoryCounts={**ZERO, "stress": 2},
                                               heavyCount=2, topThemes=[])))
    assert "compared_with_past_7_days" not in small and "themes" not in small


def test_gemini_system_prompt_rules():
    for needle in [
        "like a weather report describes weather",
        "Do not add, remove, round or recompute any number.",
        'Do not say "most" unless a fact says so.',
        "If you cannot follow every rule, reply with exactly: TEMPLATE",
        "At most 60 words.",
    ]:
        assert needle in SUMMARY_SYSTEM_PROMPT, needle


def test_gemini_summary_keeps_single_disclaimer():
    use_gemini(f"{GOOD} {DISCLAIMER}")
    out = asyncio.run(build_summary(req()))
    assert out.source == "gemini" and out.summary.count(DISCLAIMER) == 1


def test_gemini_unsafe_reply_falls_back_to_template():
    for bad in ["Your feed is making you anxious.", "TEMPLATE", "About 40% was heavy."]:
        use_gemini(bad)
        out = asyncio.run(build_summary(req()))
        assert out.source == "template", bad
        assert out.model is None
        assert out.summary == template_summary(req())


def test_gemini_summary_error_falls_back():
    use_gemini(exc=ProviderError("boom", status_code=500))
    out = asyncio.run(build_summary(req()))
    assert out.source == "template"


def test_gemini_rate_limit_falls_back_without_waiting():
    use_gemini(exc=ProviderRateLimitError("slow down", retry_after=30))
    out = asyncio.run(build_summary(req()))
    assert out.source == "template" and out.summary == template_summary(req())


class RecordingLimiter:
    """Fake limiter: records the max wait each call asks for; optionally refuses."""

    def __init__(self, refuse_when_waiting=False):
        self.calls, self.refuse = [], refuse_when_waiting

    async def acquire(self, max_wait_s=None):
        self.calls.append(max_wait_s)
        if self.refuse and max_wait_s == 0:
            raise ProviderRateLimitError("no free slot right now", retry_after=5)
        return 0.0


def use_gemini_with(limiter, models) -> GeminiProvider:
    client = SimpleNamespace(aio=SimpleNamespace(models=models))
    provider = GeminiProvider(client=client, model="gemini-3.1-flash-lite", limiter=limiter)
    classify_module.set_provider(provider)
    return provider


def test_summary_asks_for_no_wait_single_attempt_and_8s_timeout():
    seen = {}

    class FakeProvider:
        name, model = "gemini", "gemini-fake"

        async def generate_text(self, system, user, **kwargs):
            seen.update(kwargs)
            return GOOD

    classify_module.set_provider(FakeProvider())  # type: ignore[arg-type]
    out = asyncio.run(build_summary(req()))
    assert out.source == "gemini"
    assert seen["max_wait_s"] == 0 and seen["timeout_retries"] == 0
    assert seen["timeout_s"] == SUMMARY_TIMEOUT_S == 8.0


def test_summary_uses_template_when_no_slot_is_free_now():
    limiter = RecordingLimiter(refuse_when_waiting=True)
    models = FakeModels(GOOD)
    use_gemini_with(limiter, models)
    out = asyncio.run(build_summary(req()))
    assert out.source == "template" and out.summary == template_summary(req())
    assert limiter.calls == [0] and models.calls == []


def test_summary_timeout_is_not_retried():
    class Hanging(FakeModels):
        async def generate_content(self, *, model, contents, config):
            self.calls.append(contents)
            raise asyncio.TimeoutError

    limiter, models = RecordingLimiter(), Hanging()
    use_gemini_with(limiter, models)
    out = asyncio.run(build_summary(req()))
    assert out.source == "template"
    assert len(models.calls) == 1 and limiter.calls == [0]


def test_analyze_pacing_and_timeout_retry_unchanged():
    from src.schemas.content_features import AnalyzeRequest

    class HangOnce(FakeModels):
        async def generate_content(self, *, model, contents, config):
            self.calls.append(contents)
            if len(self.calls) == 1:
                raise asyncio.TimeoutError
            return SimpleNamespace(text='{"categories": {"learning": 0.9}}')

    limiter, models = RecordingLimiter(refuse_when_waiting=True), HangOnce()
    provider = use_gemini_with(limiter, models)
    out = asyncio.run(provider.analyze(AnalyzeRequest(text="t", source="youtube_shorts")))
    assert out.categories.learning == 0.9
    assert limiter.calls == [None, None]  # default max wait, retried once after a timeout


def test_gemini_not_called_when_nothing_analyzed():
    models = use_gemini("should not be used")
    out = asyncio.run(build_summary(req(analyzed=0)))
    assert out.source == "template" and not models.calls
    assert out.summary == f"No Shorts analyzed yet today. {DISCLAIMER}"


# ── One name for the comparison period; no "watched" ─────────────────────────

@pytest.mark.parametrize(
    "bad",
    [
        # Old or ambiguous names for the comparison period ("Last 7 days" on the
        # report includes today; this comparison does not).
        "41% of today's 82 Shorts contained stress or pressure content, higher than your past 7 days (28%).",
        "41% of today's 82 Shorts contained stress or pressure content, higher than the past 7 days (28%).",
        "41% of today's 82 Shorts contained stress or pressure content, higher than last week (28%).",
        "41% of today's 82 Shorts contained stress or pressure content, higher than this week (28%).",
        "41% of today's 82 Shorts contained stress or pressure content, higher than the previous seven days (28%).",
        # The extension knows a Short appeared, not that it was watched.
        "41% of the 82 Shorts watched today contained stress or pressure content.",
        "41% of the 82 Shorts viewed today contained stress or pressure content.",
        "Of the Shorts seen today, 41% contained stress or pressure content.",
    ],
)
def test_postcheck_rejects_other_period_names_and_watch_words(bad):
    assert postprocess_model_summary(bad, build_facts(req())) is None


def test_postcheck_accepts_the_period_name_used_by_the_report():
    ok = "41% of today's 82 Shorts contained stress or pressure content, higher than the 7 days before today (28%)."
    assert postprocess_model_summary(ok, build_facts(req())) == f"{ok} {DISCLAIMER}"


def test_facts_and_template_name_the_period_and_never_say_watched():
    f = build_facts(req())
    text = " ".join(f.facts.values()) + " " + template_summary(req())
    assert "the 7 days before today" in text
    for word in ("past 7 days", "last week", "watched", "viewed"):
        assert word not in text.lower()


def test_prompt_names_the_period_and_forbids_watched():
    assert '"the 7 days before today"' in SUMMARY_SYSTEM_PROMPT
    assert "watched today" not in SUMMARY_SYSTEM_PROMPT
