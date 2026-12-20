"""
Tests for the AI consistency study scripts (synthetic data only, no network).

Run from backend/:
  python -m pytest -q evaluation/test_compare.py
"""

from __future__ import annotations

import asyncio
import json

import pytest

import compare
from common import load_outputs, normalize

CATS = ("stress", "comparison", "anger", "sadness", "fear", "uplifting", "learning")


def row(sid, themes=(), promo=False, insufficient=False, evidence=None, **scores):
    return {
        "id": sid,
        "categories": {k: scores.get(k, 0.0) for k in CATS},
        "themes": list(themes),
        "evidence": evidence or {},
        "isPromotional": promo,
        "insufficientContext": insufficient,
    }


def as_outputs(rows):
    return {r["id"]: {"features": normalize(r), "model": r.get("model"), "promptVersion": r.get("promptVersion")}
            for r in rows}


INPUTS = [{"id": f"S0{i}", "text": f"synthetic short number {i} " + "x" * 100, "language_note": lang}
          for i, lang in zip(range(1, 8), ("en", "en", "mixed", "mixed", "en", "ur", "hi"))]

GEMINI = [
    row("S01", themes=["work_hustle"], stress=0.9, evidence={"stress": "pressure about money"}),
    row("S02", themes=["news_politics"], fear=0.9, stress=0.6,
        evidence={"fear": "alarming economic news", "stress": "job worries"}),
    row("S03", themes=["comedy_pranks"], uplifting=0.7, evidence={"uplifting": "prank played for laughs"}),
    row("S04", themes=["education"], learning=0.4),
    row("S05", promo=True, comparison=0.8),
    row("S06", sadness=0.7),
    row("S07", learning=0.9),
]
CLAUDE = [
    row("S01", themes=["work_hustle", "money_investing"], stress=0.8),
    row("S02", themes=["work_hustle"], stress=0.9, evidence={"stress": "worry about own career"}),
    row("S03", themes=["relationships_dating"], anger=0.6, uplifting=0.4, evidence={"anger": "heated argument"}),
    row("S04", themes=["tech"], learning=0.6),
    row("S05", comparison=0.8),
    row("S06", insufficient=True),
    # S07 missing on purpose
]


@pytest.fixture
def results():
    return compare.compute(INPUTS, as_outputs(GEMINI), as_outputs(CLAUDE))


# ── Per-Short helpers ────────────────────────────────────────────────────────

def scores(**kw):
    return {k: kw.get(k, 0.0) for k in CATS}


def test_clear_threshold_is_inclusive():
    assert compare.clear_set(scores(stress=0.5, fear=0.49)) == {"stress"}


def test_dominant_highest_and_none():
    assert compare.dominant(scores(stress=0.6, fear=0.9)) == "fear"
    assert compare.dominant(scores(learning=0.49)) == "none"
    assert compare.dominant(scores()) == "none"


def test_dominant_tie_uses_fixed_order():
    assert compare.dominant(scores(fear=0.8, stress=0.8)) == "stress"
    assert compare.dominant(scores(learning=0.7, uplifting=0.7)) == "uplifting"
    assert compare.dominant(scores(sadness=0.6, anger=0.6, learning=0.6)) == "anger"


def test_heavy():
    assert compare.is_heavy(scores(comparison=0.5))
    assert not compare.is_heavy(scores(uplifting=0.9, learning=0.9))


def test_agreement_levels():
    fs = frozenset
    assert compare.agreement_level(fs({"stress"}), fs({"stress"})) == "Full"
    assert compare.agreement_level(fs(), fs()) == "Full"
    assert compare.agreement_level(fs({"fear", "stress"}), fs({"stress"})) == "Partial"
    assert compare.agreement_level(fs({"uplifting"}), fs({"anger"})) == "Different"
    assert compare.agreement_level(fs(), fs({"learning"})) == "Different"


def test_disagreement_pairs():
    fs = frozenset
    assert compare.disagreement_pairs(fs({"fear"}), fs({"stress"})) == [("fear", "stress")]
    assert compare.disagreement_pairs(fs({"fear", "stress"}), fs({"stress"})) == [("fear", None)]
    assert compare.disagreement_pairs(fs(), fs({"learning"})) == [(None, "learning")]
    assert compare.disagreement_pairs(fs({"stress"}), fs({"stress"})) == []


def test_readings_never_pick_a_winner():
    fs = frozenset
    assert "world (fear)" in compare.reading_for(fs({"fear", "stress"}), fs({"stress"}))
    assert "played for laughs" in compare.reading_for(fs({"uplifting"}), fs({"anger"}))
    assert "advice framed as pressure" in compare.reading_for(fs({"learning"}), fs({"stress"}))
    assert compare.reading_for(fs({"anger"}), fs({"learning"})) == compare.DEFAULT_READING
    assert "ambiguous" in compare.reading_for(fs(), fs({"learning"}))
    for text in [*compare.PAIR_READINGS.values(), compare.DEFAULT_READING]:
        assert "correct" not in text and "right" not in text


# ── Dataset metrics ──────────────────────────────────────────────────────────

def test_exclusions_and_reasons(results):
    assert results["n_total"] == 7
    assert results["n_compared"] == 4
    reasons = {e["id"]: e["reason"] for e in results["excluded"]}
    assert reasons == {
        "S05": "promotional (Gemini only)",
        "S06": "insufficient context (Claude only)",
        "S07": "missing Claude output",
    }


def test_flag_agreement(results):
    promo, insuff = results["flags"]["promotional"], results["flags"]["insufficient"]
    assert (promo["agree"], promo["disagree"], promo["gemini_only"]) == (5, 1, 1)
    assert (insuff["agree"], insuff["disagree"], insuff["claude_only"]) == (5, 1, 1)


def test_flag_both_models():
    g = as_outputs([row("S01", promo=True, insufficient=True)])
    c = as_outputs([row("S01", promo=True)])
    r = compare.compute(INPUTS[:1], g, c)
    assert r["n_compared"] == 0
    assert r["excluded"][0]["reason"] == "promotional (both models); insufficient context (Gemini only)"
    assert r["overall"] is None


def test_per_category_agreement(results):
    pc = results["per_category"]
    assert pc["stress"] == {"agree": 4, "both_clear": 2, "gemini_only": 0, "claude_only": 0}
    assert pc["fear"]["agree"] == 3 and pc["fear"]["gemini_only"] == 1
    assert pc["anger"]["agree"] == 3 and pc["anger"]["claude_only"] == 1
    assert pc["uplifting"]["agree"] == 3
    assert pc["learning"]["agree"] == 3
    assert pc["comparison"]["agree"] == 4 and pc["sadness"]["agree"] == 4


def test_overall_is_mean_of_categories(results):
    assert results["overall"] == pytest.approx(100 * 24 / 28)


def test_dominant_heavy_theme(results):
    assert results["dominant"] == 1   # only S01 (stress = stress)
    assert results["heavy"] == 3      # S03 differs (uplifting vs anger)
    assert results["theme"] == 1      # only S01 shares a theme
    assert results["theme_n"] == 4 and results["theme_none"] == 0


def test_theme_overlap_leaves_out_shorts_without_any_theme():
    inputs = [{"id": f"T{i}", "text": "t", "language_note": ""} for i in range(4)]
    g = [row("T0", themes=["food"]), row("T1", themes=["tech"]), row("T2"), row("T3")]
    c = [row("T0", themes=["food"]), row("T1"), row("T2"), row("T3")]
    r = compare.compute(inputs, as_outputs(g), as_outputs(c))
    assert (r["theme"], r["theme_n"], r["theme_none"]) == (1, 2, 2)
    s = compare.build_summary(r, META)
    assert s["theme"] == {"count": 1, "of": 2, "pct": 50.0, "left_out_no_theme": 2}
    assert s["placeholders"]["EVAL_THEME"] == "50%"
    report = compare.render_report(r, META)
    assert "| 50% | 1 of 2 |" in report
    assert "Shorts where neither model gave a theme are left out (n=2)" in report


def test_levels(results):
    assert results["levels"] == {"Full": 1, "Partial": 1, "Different": 2}
    assert results["full"] == 1


def test_top_agreements_and_pairs(results):
    assert results["top_agreements"] == [("stress", 2)]
    assert dict(results["top_pairs"]) == {("fear", None): 1, ("uplifting", "anger"): 1, (None, "learning"): 1}


def test_sensitivity(results):
    s = results["sensitivity"]
    assert s[0.5] == pytest.approx(results["overall"])
    assert s[0.3] == pytest.approx(100 * 26 / 28)
    assert s[0.7] == pytest.approx(100 * 25 / 28)


def test_pick_examples_prefers_different_and_limits():
    rows_g, rows_c, inputs = [], [], []
    for i in range(10):
        sid = f"X{i:02d}"
        inputs.append({"id": sid, "text": "t", "language_note": ""})
        rows_g.append(row(sid, fear=0.9, stress=0.6 if i % 2 else 0.0))
        rows_c.append(row(sid, stress=0.9))
    r = compare.compute(inputs, as_outputs(rows_g), as_outputs(rows_c))
    ex = compare.pick_examples(r)
    assert len(ex) == compare.MAX_EXAMPLES
    assert ex[0]["level"] == "Different"
    assert compare.pick_examples(compare.compute(inputs[:1], as_outputs(rows_c[:1]), as_outputs(rows_c[:1]))) == []
    obs = " ".join(compare.observations(r))
    assert "Disagreements were concentrated in stress & pressure vs fear & doom" in obs
    assert "5 of 10" in obs


# ── Report and summary ───────────────────────────────────────────────────────

META = {"date": "2026-12-19", "gemini_model": "gemini-test", "gemini_prompt": "v-test",
        "claude_model": "claude-test", "warnings": []}


def test_report_sections_and_wording(results):
    report = compare.render_report(results, META, show_text=True)
    for heading in ("## Overview", "## Results", "## Per-category agreement", "## Agreement levels",
                    "## Most common agreements", "## Most common disagreements",
                    "## Representative disagreements", "## Observations", "## Limitations", "## Future work"):
        assert heading in report
    assert "AI consistency study" in report
    assert "accuracy" not in report.lower() and "benchmark" not in report.lower()
    assert "Claude is not ground truth" in report
    assert "4 of 4" in report and "3 of 4" in report
    assert "Short S02 — Agreement: Partial" in report
    assert "Gemini: Fear & doom (0.9), Stress & pressure (0.6)" in report
    assert "Claude: Stress & pressure (0.9)" in report
    assert 'Gemini evidence: "alarming economic news" · Claude evidence: "worry about own career"' in report
    assert "synthetic short number 2" in report


def test_report_has_no_text_by_default_and_preview_is_opt_in(results):
    default = compare.render_report(results, META)
    assert "synthetic short" not in default and "Text (first" not in default
    report = compare.render_report(results, META, show_text=True)
    preview_line = next(line for line in report.splitlines() if line.startswith("Text (first"))
    assert len(preview_line.split(": ", 1)[1]) <= compare.TEXT_PREVIEW_CHARS + 1  # + ellipsis


def test_summary_placeholders(results):
    s = compare.build_summary(results, META)
    assert s["n_total"] == 7 and s["n_compared"] == 4
    assert s["placeholders"]["EVAL_N"] == "4"
    assert s["placeholders"]["EVAL_OVERALL"] == "86%"
    assert s["placeholders"]["EVAL_DOMINANT"] == "25%"
    assert s["placeholders"]["EVAL_HEAVY"] == "75%"
    assert s["placeholders"]["EVAL_TOP_AGREE"] == "Stress & pressure"
    assert s["sensitivity"] == {"0.3": 92.9, "0.5": 85.7, "0.7": 89.3}
    json.dumps(s)  # serialisable


def test_main_end_to_end(tmp_path):
    paths = {name: tmp_path / f"{name}.json" for name in ("inputs", "gemini", "claude", "summary")}
    paths["inputs"].write_text(json.dumps(INPUTS), encoding="utf-8")
    gem = [dict(r, model="mock", promptVersion="old") for r in GEMINI]
    paths["gemini"].write_text(json.dumps(gem), encoding="utf-8")
    paths["claude"].write_text(json.dumps(CLAUDE), encoding="utf-8")
    report = tmp_path / "report.md"
    args = ["--inputs", str(paths["inputs"]), "--gemini", str(paths["gemini"]),
            "--claude", str(paths["claude"]), "--report", str(report),
            "--summary", str(paths["summary"]), "--claude-model", "claude-x", "--date", "2026-12-19"]
    assert compare.main(args) == 0
    text = report.read_text(encoding="utf-8")
    assert "MOCK provider" in text and "prompt version old" in text
    assert "synthetic short" not in text  # no input text by default
    summary = json.loads(paths["summary"].read_text(encoding="utf-8"))
    assert summary["models"]["claude"] == "claude-x"
    assert summary["placeholders"]["EVAL_DATE"] == "2026-12-19"

    assert compare.main(args + ["--text"]) == 0
    assert "synthetic short number 2" in report.read_text(encoding="utf-8")


def test_load_outputs_rejects_duplicates(tmp_path):
    p = tmp_path / "o.json"
    p.write_text(json.dumps([row("S01"), row("S01")]), encoding="utf-8")
    with pytest.raises(ValueError, match="duplicate"):
        load_outputs(p)


def test_normalize_drops_evidence_for_unclear_and_unknown_themes():
    f = normalize(row("S01", themes=["nonsense", "food"], stress=0.3, evidence={"stress": "x"}))
    assert f.themes == ["food"]
    assert f.evidence.model_dump() == {}


# ── Gemini runner: rate-limit retry (fake provider, no network) ─────────────

def test_run_gemini_retries_on_rate_limit(tmp_path, monkeypatch):
    import run_gemini
    from src.providers.ai_provider import AIProvider, ProviderRateLimitError
    from src.schemas.content_features import ContentFeatures
    from src.services import classify_content as cc

    class Flaky(AIProvider):
        name, model = "gemini", "gemini-fake"
        calls = 0

        async def analyze(self, request):
            Flaky.calls += 1
            if Flaky.calls <= 2:
                raise ProviderRateLimitError("limit", retry_after=3)
            return ContentFeatures.from_llm(normalize(row("x", learning=0.8)), model=self.model,
                                            prompt_version="v")

    slept = []

    async def fake_sleep(s):
        slept.append(s)

    monkeypatch.setattr(run_gemini.asyncio, "sleep", fake_sleep)
    cc.set_provider(Flaky())
    try:
        inp = tmp_path / "in.json"
        inp.write_text(json.dumps(INPUTS[:1]), encoding="utf-8")
        out = tmp_path / "out.json"
        rc = asyncio.run(run_gemini.main(["--inputs", str(inp), "--out", str(out)]))
    finally:
        cc.set_provider(None)
    assert rc == 0 and slept == [4, 4]
    data = json.loads(out.read_text(encoding="utf-8"))
    assert data[0]["id"] == "S01" and data[0]["categories"]["learning"] == 0.8
    assert set(data[0]) == {"id", *run_gemini.FIELDS}


def test_run_gemini_resume_redoes_rows_from_another_model_or_prompt(tmp_path):
    import run_gemini
    from src.providers.ai_provider import AIProvider
    from src.providers.prompt import PROMPT_VERSION
    from src.schemas.content_features import ContentFeatures
    from src.services import classify_content as cc

    class Counting(AIProvider):
        name, model = "gemini", "gemini-now"
        seen: list[str] = []

        async def analyze(self, request):
            Counting.seen.append(request.text)
            return ContentFeatures.from_llm(normalize(row("x", fear=0.9)), model=self.model,
                                            prompt_version=PROMPT_VERSION)

    inputs = INPUTS[:4]
    old = [
        dict(row("S01", learning=0.8), model="gemini-now", promptVersion=PROMPT_VERSION),  # kept
        dict(row("S02", learning=0.8), model="gemini-old", promptVersion=PROMPT_VERSION),  # other model
        dict(row("S03", learning=0.8), model="gemini-now", promptVersion="old-prompt"),    # other prompt
        dict(row("S04", learning=0.8)),                                                    # not recorded
    ]
    inp, out = tmp_path / "in.json", tmp_path / "out.json"
    inp.write_text(json.dumps(inputs), encoding="utf-8")
    out.write_text(json.dumps(old), encoding="utf-8")
    cc.set_provider(Counting())
    try:
        rc = asyncio.run(run_gemini.main(["--inputs", str(inp), "--out", str(out)]))
    finally:
        cc.set_provider(None)
    assert rc == 0
    assert Counting.seen == [i["text"] for i in inputs[1:]]  # S01 skipped, S02-S04 redone
    data = {r["id"]: r for r in json.loads(out.read_text(encoding="utf-8"))}
    assert data["S01"]["categories"]["learning"] == 0.8
    for sid in ("S02", "S03", "S04"):
        assert data[sid]["model"] == "gemini-now" and data[sid]["promptVersion"] == PROMPT_VERSION
        assert data[sid]["categories"]["fear"] == 0.9
