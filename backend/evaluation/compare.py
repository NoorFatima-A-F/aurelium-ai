"""
compare.py — step 3 of the AI consistency study.

Question: are Gemini's content classifications reasonably consistent with an
independent LLM (Claude) given exactly the same text and the same category
definitions? This measures CONSISTENCY between two models. It does not
measure correctness: neither model is treated as the right answer.

Reads   evaluation/inputs.json, gemini_outputs.json, claude_outputs.json
Writes  evaluation/consistency_report.md   (readable report)
        evaluation/consistency_summary.json (headline numbers for the docs)

A category is "clearly present" at score >= 0.5 (CLEAR_THRESHOLD, imported
from the backend). Shorts that either model flagged as promotional or as
insufficient context are excluded from the category metrics and listed.

Usage (from backend/):
  python evaluation/compare.py --claude-model "claude-opus-4-1"   [--text] [--date 2026-12-20]

The report contains no input text by default. --text adds an 80-character
preview of each example Short's text (only for a private copy: the text comes
from real titles and comments).
"""

from __future__ import annotations

import argparse
import datetime as dt
import sys
from collections import Counter
from pathlib import Path
from typing import Any, Optional

from common import (
    CATEGORY_KEYS,
    CATEGORY_LABELS,
    CLAUDE_PATH,
    CLEAR_THRESHOLD,
    GEMINI_PATH,
    HEAVY_KEYS,
    INPUTS_PATH,
    REPORT_PATH,
    SUMMARY_PATH,
    load_inputs,
    load_outputs,
    write_json,
)

SENSITIVITY_THRESHOLDS = (0.3, 0.5, 0.7)
MAX_EXAMPLES = 6
TEXT_PREVIEW_CHARS = 80
LEVELS = ("Full", "Partial", "Different")

# Neutral readings for known category pairs. They describe what the two
# ratings emphasise; they never say which model is right.
PAIR_READINGS: dict[frozenset[str], str] = {
    frozenset({"stress", "fear"}):
        "the models differ on whether the worry is about the world (fear) or the viewer's own life (stress).",
    frozenset({"comparison", "uplifting"}):
        "the models differ on whether the lifestyle shown is aspirational, a standard to measure against "
        "(comparison), or simply warm and inspiring (uplifting).",
    frozenset({"anger", "uplifting"}):
        "conflict played for laughs: one model weighs the conflict (anger), the other the humour (uplifting).",
    frozenset({"sadness", "uplifting"}):
        "emotional but warm content: one model weighs the sadness, the other the warmth (uplifting).",
    frozenset({"learning", "stress"}):
        "advice framed as pressure: one model reads it as teaching (learning), the other as urgency about "
        "the viewer's own life (stress).",
    frozenset({"comparison", "stress"}):
        "success content: one model reads a standard to measure yourself against (comparison), the other "
        "pressure about the viewer's own life (stress).",
}
DEFAULT_READING = "the models weigh the same cues differently."

LIMITATIONS = [
    "About 40 Shorts from one YouTube feed (Pakistan): a small, convenience sample, not representative of all Shorts.",
    "Title-level text only (title, description, audio track name, top comments): neither model saw the video, so "
    "both may miss what the Short actually shows.",
    "Claude is not ground truth. Agreement shows consistency between two models, not correctness of either.",
    "Both raters are large language models and may share the same biases or blind spots; high agreement can "
    "partly reflect shared training rather than a sound rubric.",
    "One run each. Gemini rated each Short in a separate call (temperature 0); Claude rated all Shorts in one "
    "conversation. Repeated runs could differ somewhat.",
    "The study says nothing about the effects of Shorts on viewers, their mood or their wellbeing.",
]

FUTURE_WORK = [
    "Compare both models with a small number of human raters using the same definitions (not built).",
    "Repeat with a larger and more varied sample of Shorts (not built).",
    "Rate from the video itself (Gemini's native video input) instead of title-level text (not built).",
]


# ── Per-Short helpers ────────────────────────────────────────────────────────

def scores_of(features: Any) -> dict[str, float]:
    return {k: float(getattr(features.categories, k)) for k in CATEGORY_KEYS}


def clear_set(scores: dict[str, float], threshold: float = CLEAR_THRESHOLD) -> frozenset[str]:
    return frozenset(k for k in CATEGORY_KEYS if scores[k] >= threshold)


def dominant(scores: dict[str, float], threshold: float = CLEAR_THRESHOLD) -> str:
    """Highest-scoring category if >= threshold, else "none". Ties go to the
    category that comes first in the fixed order (stress … learning)."""
    best = None
    for k in CATEGORY_KEYS:  # strict ">" keeps the earlier key on ties
        if best is None or scores[k] > scores[best]:
            best = k
    return best if best is not None and scores[best] >= threshold else "none"


def is_heavy(scores: dict[str, float], threshold: float = CLEAR_THRESHOLD) -> bool:
    return any(scores[k] >= threshold for k in HEAVY_KEYS)


def agreement_level(g: frozenset[str], c: frozenset[str]) -> str:
    """Full: same set of clearly present categories (also when both have none).
    Partial: at least one clear category in common, but the sets differ.
    Different: no clear category in common, and at least one model has some."""
    if g == c:
        return "Full"
    if g & c:
        return "Partial"
    return "Different"


def disagreement_pairs(g: frozenset[str], c: frozenset[str]) -> list[tuple[Optional[str], Optional[str]]]:
    """(Gemini-only category, Claude-only category) pairs for one Short.
    None on one side = that model has no extra clear category to pair with."""
    g_only = [k for k in CATEGORY_KEYS if k in g - c]
    c_only = [k for k in CATEGORY_KEYS if k in c - g]
    if g_only and c_only:
        return [(a, b) for a in g_only for b in c_only]
    return [(a, None) for a in g_only] + [(None, b) for b in c_only]


def reading_for(g: frozenset[str], c: frozenset[str]) -> str:
    if g == c:
        return "the models agree on the clearly present categories."
    if not g or not c:
        side, cats = ("Claude", c) if not g else ("Gemini", g)
        other = "Gemini" if side == "Claude" else "Claude"
        names = ", ".join(CATEGORY_LABELS[k].lower() for k in CATEGORY_KEYS if k in cats)
        return (f"{side} saw a clear cue for {names}; {other} rated every category below the "
                "\"clearly present\" level, so the text may be ambiguous or thin.")
    g_only, c_only = g - c, c - g
    candidates = [(a, b) for a in g_only for b in c_only] \
        + [(a, b) for a in g_only for b in c] + [(a, b) for a in g for b in c_only]
    for a, b in sorted(candidates, key=lambda p: (CATEGORY_KEYS.index(p[0]), CATEGORY_KEYS.index(p[1]))):
        reading = PAIR_READINGS.get(frozenset({a, b}))
        if reading:
            return reading
    return DEFAULT_READING


def pair_label(pair: tuple[Optional[str], Optional[str]]) -> str:
    a, b = pair
    if a and b:
        return f"Gemini {CATEGORY_LABELS[a]} vs Claude {CATEGORY_LABELS[b]}"
    if a:
        return f"{CATEGORY_LABELS[a]} clear for Gemini only"
    return f"{CATEGORY_LABELS[b]} clear for Claude only"


def pct(num: int, den: int) -> Optional[float]:
    return None if den == 0 else 100.0 * num / den


def fmt_pct(value: Optional[float]) -> str:
    return "n/a" if value is None else f"{value:.0f}%"


def fmt_count(num: int, den: int) -> str:
    return f"{num} of {den}"


def n_shorts(count: int) -> str:
    return f"{count} Short" if count == 1 else f"{count} Shorts"


def fmt_score(value: float) -> str:
    return f"{round(value, 2):g}"


def join_labels(keys: list[str]) -> str:
    names = [CATEGORY_LABELS[k] for k in keys]
    return names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]


# ── Core computation ─────────────────────────────────────────────────────────

def split_items(inputs, gemini, claude):
    """Returns (compared, excluded, flags). compared = [(input, g_features, c_features)]."""
    compared, excluded = [], []
    flags = {key: Counter(agree=0, disagree=0, both=0, gemini_only=0, claude_only=0)
             for key in ("promotional", "insufficient")}
    for item in inputs:
        sid = item["id"]
        if sid not in gemini or sid not in claude:
            missing = [name for name, d in (("Gemini", gemini), ("Claude", claude)) if sid not in d]
            excluded.append({"id": sid, "reason": f"missing {' and '.join(missing)} output"})
            continue
        g, c = gemini[sid]["features"], claude[sid]["features"]
        reasons = []
        for key, attr, label in (("promotional", "isPromotional", "promotional"),
                                 ("insufficient", "insufficientContext", "insufficient context")):
            gv, cv = bool(getattr(g, attr)), bool(getattr(c, attr))
            flags[key]["agree" if gv == cv else "disagree"] += 1
            if gv and cv:
                flags[key]["both"] += 1
                reasons.append(f"{label} (both models)")
            elif gv or cv:
                flags[key]["gemini_only" if gv else "claude_only"] += 1
                reasons.append(f"{label} ({'Gemini' if gv else 'Claude'} only)")
        if reasons:
            excluded.append({"id": sid, "reason": "; ".join(reasons)})
        else:
            compared.append((item, g, c))
    return compared, excluded, flags


def overall_agreement(pairs: list[tuple[dict, dict]], threshold: float) -> Optional[float]:
    """Mean over the 7 categories of the % of Shorts where both models agree
    (both clearly present, or both not) at the given threshold."""
    if not pairs:
        return None
    per_cat = [
        sum((gs[k] >= threshold) == (cs[k] >= threshold) for gs, cs in pairs) / len(pairs)
        for k in CATEGORY_KEYS
    ]
    return 100.0 * sum(per_cat) / len(per_cat)


def compute(inputs, gemini, claude, threshold: float = CLEAR_THRESHOLD) -> dict[str, Any]:
    compared, excluded, flags = split_items(inputs, gemini, claude)
    n = len(compared)
    per_cat = {k: Counter(agree=0, both_clear=0, gemini_only=0, claude_only=0) for k in CATEGORY_KEYS}
    levels = Counter({lvl: 0 for lvl in LEVELS})
    pair_counts: Counter = Counter()
    dom_agree = heavy_agree = theme_agree = theme_n = 0
    clear_totals = Counter()
    shorts = []
    score_pairs = []

    for item, g, c in compared:
        gs, cs = scores_of(g), scores_of(c)
        score_pairs.append((gs, cs))
        gset, cset = clear_set(gs, threshold), clear_set(cs, threshold)
        clear_totals["gemini"] += len(gset)
        clear_totals["claude"] += len(cset)
        for k in CATEGORY_KEYS:
            gk, ck = k in gset, k in cset
            per_cat[k]["agree"] += gk == ck
            per_cat[k]["both_clear"] += gk and ck
            per_cat[k]["gemini_only"] += gk and not ck
            per_cat[k]["claude_only"] += ck and not gk
        gd, cd = dominant(gs, threshold), dominant(cs, threshold)
        dom_agree += gd == cd
        heavy_agree += is_heavy(gs, threshold) == is_heavy(cs, threshold)
        if g.themes or c.themes:  # Shorts where neither model gave a theme are left out
            theme_n += 1
            theme_agree += bool(set(g.themes) & set(c.themes))
        level = agreement_level(gset, cset)
        levels[level] += 1
        pairs = disagreement_pairs(gset, cset)
        pair_counts.update(set(pairs))
        shorts.append({
            "id": item["id"], "text": item["text"], "language_note": item["language_note"],
            "level": level, "gemini_clear": gset, "claude_clear": cset,
            "gemini_scores": gs, "claude_scores": cs,
            "gemini_dominant": gd, "claude_dominant": cd,
            "gemini_evidence": g.evidence.model_dump(), "claude_evidence": c.evidence.model_dump(),
            "gemini_themes": list(g.themes), "claude_themes": list(c.themes),
            "pairs": pairs,
        })

    top_agreements = sorted(
        ((k, per_cat[k]["both_clear"]) for k in CATEGORY_KEYS if per_cat[k]["both_clear"]),
        key=lambda kv: (-kv[1], CATEGORY_KEYS.index(kv[0])),
    )
    # Most frequent first; on ties, two-sided pairs (X vs Y) before one-sided ones.
    top_pairs = sorted(pair_counts.items(),
                       key=lambda kv: (-kv[1], None in kv[0], pair_label(kv[0])))

    return {
        "threshold": threshold,
        "n_total": len(inputs),
        "n_compared": n,
        "excluded": excluded,
        "flags": flags,
        "per_category": {k: dict(per_cat[k]) for k in CATEGORY_KEYS},
        "overall": overall_agreement(score_pairs, threshold),
        "full": levels["Full"],
        "dominant": dom_agree,
        "heavy": heavy_agree,
        "theme": theme_agree,
        "theme_n": theme_n,
        "theme_none": n - theme_n,
        "levels": dict(levels),
        "top_agreements": top_agreements,
        "top_pairs": top_pairs,
        "sensitivity": {t: overall_agreement(score_pairs, t) for t in SENSITIVITY_THRESHOLDS},
        "clear_totals": dict(clear_totals),
        "shorts": shorts,
    }


def pick_examples(results: dict[str, Any], limit: int = MAX_EXAMPLES) -> list[dict]:
    """Up to `limit` disagreements: "Different" before "Partial", larger score
    gaps first, preferring Shorts whose main disagreement pair is not shown yet."""
    rank = {p: i for i, (p, _) in enumerate(results["top_pairs"])}

    def main_pair(s):
        return min(s["pairs"], key=lambda p: rank.get(p, 999)) if s["pairs"] else None

    def gap(s):
        return max(abs(s["gemini_scores"][k] - s["claude_scores"][k]) for k in CATEGORY_KEYS)

    cands = [s for s in results["shorts"] if s["level"] != "Full"]
    cands.sort(key=lambda s: (0 if s["level"] == "Different" else 1, -gap(s), s["id"]))
    chosen, seen_pairs = [], set()
    for s in cands:
        if main_pair(s) not in seen_pairs:
            chosen.append(s)
            seen_pairs.add(main_pair(s))
        if len(chosen) == limit:
            break
    for s in cands:
        if len(chosen) == limit:
            break
        if s not in chosen:
            chosen.append(s)
    return chosen


# ── Report ───────────────────────────────────────────────────────────────────

def describe_clear(scores: dict[str, float], clear: frozenset[str]) -> str:
    if not clear:
        top = max(CATEGORY_KEYS, key=lambda k: (scores[k], -CATEGORY_KEYS.index(k)))
        return f"no category clearly present (highest: {CATEGORY_LABELS[top]} {fmt_score(scores[top])})"
    ordered = sorted(clear, key=lambda k: (-scores[k], CATEGORY_KEYS.index(k)))
    return ", ".join(f"{CATEGORY_LABELS[k]} ({fmt_score(scores[k])})" for k in ordered)


def evidence_phrase(evidence: dict[str, str], own: frozenset[str], other: frozenset[str],
                    scores: dict[str, float]) -> str:
    """Evidence for this model's own disagreeing category if it has one, else its top clear category."""
    prefer = sorted(own - other, key=lambda k: -scores[k]) + sorted(own, key=lambda k: -scores[k])
    for k in prefer:
        if evidence.get(k):
            return f"\"{evidence[k]}\""
    return "—"


def preview(text: str) -> str:
    flat = " ".join(text.split()).replace("`", "'")
    return flat[:TEXT_PREVIEW_CHARS] + ("…" if len(flat) > TEXT_PREVIEW_CHARS else "")


def format_example(s: dict, show_text: bool) -> str:
    lines = [f"Short {s['id']} — Agreement: {s['level']}"]
    if show_text:
        lines.append(f"Text (first {TEXT_PREVIEW_CHARS} chars): {preview(s['text'])}")
    lines += [
        f"Gemini: {describe_clear(s['gemini_scores'], s['gemini_clear'])}",
        f"Claude: {describe_clear(s['claude_scores'], s['claude_clear'])}",
        "Gemini evidence: "
        + evidence_phrase(s["gemini_evidence"], s["gemini_clear"], s["claude_clear"], s["gemini_scores"])
        + " · Claude evidence: "
        + evidence_phrase(s["claude_evidence"], s["claude_clear"], s["gemini_clear"], s["claude_scores"]),
        f"Reading: {reading_for(s['gemini_clear'], s['claude_clear'])}",
    ]
    return "```\n" + "\n".join(lines) + "\n```"


def observations(r: dict[str, Any]) -> list[str]:
    n = r["n_compared"]
    if n == 0:
        return ["No Shorts could be compared, so no observations are possible."]
    obs = [
        f"Across {n} compared Shorts, the two models made the same yes/no decision on "
        f"{fmt_pct(r['overall'])} of the category decisions (7 per Short); "
        f"{fmt_count(r['full'], n)} Shorts ({fmt_pct(pct(r['full'], n))}) had exactly the same set "
        "of clearly present categories."
    ]
    agree = {k: r["per_category"][k]["agree"] for k in CATEGORY_KEYS}
    lo, hi = min(agree.values()), max(agree.values())
    if lo != hi:
        obs.append(
            f"Agreement was highest for {join_labels([k for k in CATEGORY_KEYS if agree[k] == hi])} "
            f"({fmt_count(hi, n)}) and lowest for {join_labels([k for k in CATEGORY_KEYS if agree[k] == lo])} "
            f"({fmt_count(lo, n)})."
        )
    else:
        obs.append(f"Agreement was the same for every category ({fmt_count(lo, n)}).")

    disagreeing = n - r["full"]
    if disagreeing and r["top_pairs"]:
        (pair, count) = r["top_pairs"][0]
        a, b = pair
        if a and b and count / disagreeing >= 0.4:
            obs.append(f"Disagreements were concentrated in {CATEGORY_LABELS[b].lower()} vs "
                       f"{CATEGORY_LABELS[a].lower()}: {pair_label(pair)} in "
                       f"{fmt_count(count, disagreeing)} Shorts that had any disagreement.")
        else:
            obs.append(f"Disagreements were spread over several categories; the most frequent was "
                       f"{pair_label(pair)} ({n_shorts(count)}).")
    elif not disagreeing:
        obs.append("There were no disagreements on clearly present categories.")

    # Base rate: categories that are absent for almost every Short agree "for free".
    heavy_any = sum(
        1 for s in r["shorts"]
        if any(k in HEAVY_KEYS for k in set(s["gemini_clear"]) | set(s["claude_clear"]))
    )
    if heavy_any < n / 2:
        obs.append(
            f"Heavier content was uncommon in this sample: {fmt_count(heavy_any, n)} Shorts had a heavier "
            "category clearly present for either model. Much of the per-category and heavier-content "
            "agreement therefore comes from both models saying \"not present\"; the dominant-category "
            f"({fmt_pct(pct(r['dominant'], n))}) and full-agreement ({fmt_pct(pct(r['full'], n))}) figures "
            "are the more informative ones."
        )

    g, c = r["clear_totals"].get("gemini", 0), r["clear_totals"].get("claude", 0)
    line = f"Gemini marked {g} category ratings as clearly present and Claude {c}"
    if max(g, c) and abs(g - c) / max(g, c) >= 0.15:
        line += f"; {'Gemini' if g > c else 'Claude'} used the \"clearly present\" level more often"
    obs.append(line + ".")

    sens = r["sensitivity"]
    values = [v for v in sens.values() if v is not None]
    spread = max(values) - min(values) if values else 0
    obs.append(
        f"With the cut-off moved to 0.3 or 0.7, overall category agreement was {fmt_pct(sens[0.3])} and "
        f"{fmt_pct(sens[0.7])} (vs {fmt_pct(sens[0.5])} at 0.5), a spread of {spread:.0f} percentage points"
        + (", so the headline number depends noticeably on the cut-off." if spread >= 10
           else ", so the headline number does not depend strongly on the cut-off.")
    )

    by_lang: dict[str, Counter] = {}
    for s in r["shorts"]:
        note = s["language_note"] or "not noted"
        by_lang.setdefault(note, Counter())["n"] += 1
        by_lang[note]["full"] += s["level"] == "Full"
    if len(by_lang) > 1:
        parts = [f"{lang} {fmt_count(v['full'], v['n'])}" for lang, v in sorted(by_lang.items())]
        obs.append("Full agreement by language note: " + ", ".join(parts)
                   + " (groups are small; read as descriptive only).")
    return obs


def render_report(r: dict[str, Any], meta: dict[str, Any], show_text: bool = False) -> str:
    n = r["n_compared"]
    out: list[str] = ["# Aurelium AI — AI consistency study report", ""]

    out += ["## Overview", "",
            "**Question.** Are Gemini's content classifications reasonably consistent with an independent "
            "LLM (Claude) given exactly the same text and the same category definitions?", "",
            "This is an AI consistency study. It compares two models with each other; it does not measure "
            "whether either model is correct, and it says nothing about viewers.", "",
            f"- Date: {meta['date']}",
            f"- Gemini: {meta['gemini_model']} (prompt version {meta['gemini_prompt']})",
            f"- Claude: {meta['claude_model']} (independent rater, blind to Gemini's output, same rating instructions)",
            f"- Shorts collected: {r['n_total']} · compared: {n} · excluded: {len(r['excluded'])}",
            "- Both models read exactly the same text per Short (title, description, audio track name, top "
            "comments, as sent by the extension) and the same seven category definitions.",
            f"- \"Clearly present\" = score >= {r['threshold']} on the 0–1 scale.", ""]
    for warning in meta.get("warnings", []):
        out += [f"> **Note:** {warning}", ""]
    if r["excluded"]:
        out += ["Excluded Shorts (either model flagged them, or an output was missing):", ""]
        for reason, count in sorted(Counter(e["reason"] for e in r["excluded"]).items()):
            ids = ", ".join(e["id"] for e in r["excluded"] if e["reason"] == reason)
            out.append(f"- {reason}: {count} ({ids})")
        out.append("")

    sens = r["sensitivity"]
    disagreeing = n - r["full"]
    out += ["## Results", "",
            "| Metric | Result | Count |", "|---|---|---|",
            f"| Overall category agreement (mean of the 7 categories) | {fmt_pct(r['overall'])} | {n} Shorts × 7 categories |",
            f"| All 7 categories agree (Full agreement) | {fmt_pct(pct(r['full'], n))} | {fmt_count(r['full'], n)} |",
            f"| Dominant-category agreement | {fmt_pct(pct(r['dominant'], n))} | {fmt_count(r['dominant'], n)} |",
            f"| Heavier-content agreement | {fmt_pct(pct(r['heavy'], n))} | {fmt_count(r['heavy'], n)} |",
            f"| Theme overlap (at least one shared theme)¹ | {fmt_pct(pct(r['theme'], r['theme_n']))} | "
            f"{fmt_count(r['theme'], r['theme_n'])} |",
            f"| Shorts with any category disagreement | {fmt_pct(pct(disagreeing, n))} | {fmt_count(disagreeing, n)} |",
            f"| Sensitivity: overall agreement at 0.3 / 0.5 / 0.7 | "
            f"{fmt_pct(sens[0.3])} / {fmt_pct(sens[0.5])} / {fmt_pct(sens[0.7])} | — |", "",
            f"¹ Computed over Shorts where at least one model gave a theme. Shorts where neither model "
            f"gave a theme are left out (n={r['theme_none']}).", ""]
    flag_rows = []
    for key, label in (("promotional", "Promotional flag"), ("insufficient", "Insufficient-context flag")):
        f = r["flags"][key]
        total = f["agree"] + f["disagree"]
        flag_rows.append(f"| {label} | {fmt_count(f['agree'], total)} agree | both {f['both']} · "
                         f"Gemini only {f['gemini_only']} · Claude only {f['claude_only']} |")
    out += ["Flag agreement (all Shorts with both outputs, before exclusion):", "",
            "| Flag | Agreement | Flagged by |", "|---|---|---|", *flag_rows, "",
            "How to read: *dominant* = the highest-scoring category if it is clearly present, otherwise "
            "\"none\"; *heavier content* = any of stress, comparison, anger, sadness or fear clearly present.", ""]

    out += ["## Per-category agreement", "",
            "Agreement = both models say clearly present, or both say not.", "",
            "| Category | Agreement | Both clear | Gemini only | Claude only |", "|---|---|---|---|---|"]
    for k in CATEGORY_KEYS:
        pc = r["per_category"][k]
        out.append(f"| {CATEGORY_LABELS[k]} | {fmt_count(pc.get('agree', 0), n)} "
                   f"({fmt_pct(pct(pc.get('agree', 0), n))}) | {pc.get('both_clear', 0)} | "
                   f"{pc.get('gemini_only', 0)} | {pc.get('claude_only', 0)} |")
    out.append("")

    lv = r["levels"]
    out += ["## Agreement levels", "",
            "| Level | Meaning | Shorts |", "|---|---|---|",
            f"| Full | same set of clearly present categories | {fmt_count(lv['Full'], n)} |",
            f"| Partial | at least one clear category in common, but the sets differ | {fmt_count(lv['Partial'], n)} |",
            f"| Different | no clear category in common | {fmt_count(lv['Different'], n)} |", ""]

    out += ["## Most common agreements", ""]
    if r["top_agreements"]:
        out += [f"- {CATEGORY_LABELS[k]}: clearly present for both models in {n_shorts(count)}"
                for k, count in r["top_agreements"][:5]]
    else:
        out.append("- No category was rated clearly present by both models.")
    out.append("")

    out += ["## Most common disagreements", ""]
    if r["top_pairs"]:
        out += [f"- {pair_label(p)}: {n_shorts(count)}" for p, count in r["top_pairs"][:5]]
    else:
        out.append("- None.")
    out.append("")

    examples = pick_examples(r)
    out += ["## Representative disagreements", "",
            "Each reading describes what the two ratings emphasise. It does not say which model is right.", ""]
    if examples:
        for s in examples:
            out += [format_example(s, show_text), ""]
    else:
        out += ["No disagreements to show.", ""]

    out += ["## Observations", ""]
    out += [f"- {o}" for o in observations(r)]
    out.append("")
    out += ["## Limitations", ""] + [f"- {x}" for x in LIMITATIONS] + [""]
    out += ["## Future work", ""] + [f"- {x}" for x in FUTURE_WORK] + [""]
    return "\n".join(out)


def build_summary(r: dict[str, Any], meta: dict[str, Any]) -> dict[str, Any]:
    n = r["n_compared"]

    def rnd(v):
        return None if v is None else round(v, 1)

    top_agree = [{"category": k, "label": CATEGORY_LABELS[k], "both_clear": c} for k, c in r["top_agreements"][:3]]
    top_dis = [{"gemini": p[0], "claude": p[1], "label": pair_label(p), "shorts": c} for p, c in r["top_pairs"][:3]]
    return {
        "study": "AI consistency study (Gemini vs Claude, same text, same definitions)",
        "date": meta["date"],
        "models": {"gemini": meta["gemini_model"], "gemini_prompt_version": meta["gemini_prompt"],
                   "claude": meta["claude_model"]},
        "threshold": r["threshold"],
        "n_total": r["n_total"],
        "n_compared": n,
        "n_excluded": len(r["excluded"]),
        "overall": rnd(r["overall"]),
        "full": {"count": r["full"], "pct": rnd(pct(r["full"], n))},
        "dominant": {"count": r["dominant"], "pct": rnd(pct(r["dominant"], n))},
        "heavy": {"count": r["heavy"], "pct": rnd(pct(r["heavy"], n))},
        "theme": {"count": r["theme"], "of": r["theme_n"], "pct": rnd(pct(r["theme"], r["theme_n"])),
                  "left_out_no_theme": r["theme_none"]},
        "levels": r["levels"],
        "per_category": {k: {"agree": v["agree"], "pct": rnd(pct(v["agree"], n))}
                         for k, v in r["per_category"].items()},
        "sensitivity": {str(t): rnd(v) for t, v in r["sensitivity"].items()},
        "top_agreements": top_agree,
        "top_disagreement_pairs": top_dis,
        "placeholders": {
            "EVAL_N": str(n),
            "EVAL_OVERALL": fmt_pct(r["overall"]),
            "EVAL_DOMINANT": fmt_pct(pct(r["dominant"], n)),
            "EVAL_HEAVY": fmt_pct(pct(r["heavy"], n)),
            "EVAL_THEME": fmt_pct(pct(r["theme"], r["theme_n"])),
            "EVAL_TOP_AGREE": ", ".join(a["label"] for a in top_agree) or "none",
            "EVAL_TOP_DISAGREE": top_dis[0]["label"] if top_dis else "none",
            "EVAL_DATE": meta["date"],
        },
    }


def describe_versions(values: set) -> str:
    vals = sorted(str(v) for v in values if v)
    return ", ".join(vals) if vals else "not recorded"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--inputs", type=Path, default=INPUTS_PATH)
    ap.add_argument("--gemini", type=Path, default=GEMINI_PATH)
    ap.add_argument("--claude", type=Path, default=CLAUDE_PATH)
    ap.add_argument("--report", type=Path, default=REPORT_PATH)
    ap.add_argument("--summary", type=Path, default=SUMMARY_PATH)
    ap.add_argument("--claude-model", default="Claude (model version not recorded)",
                    help="Claude model name/version used as the rater, shown in the report")
    ap.add_argument("--date", default=dt.date.today().isoformat())
    ap.add_argument("--text", action="store_true",
                    help="include 80-character input text previews in the examples (default: no text)")
    args = ap.parse_args(argv)

    inputs = load_inputs(args.inputs)
    gemini, claude = load_outputs(args.gemini), load_outputs(args.claude)
    known = {i["id"] for i in inputs}
    unknown = sorted((set(gemini) | set(claude)) - known)

    from src.providers.prompt import PROMPT_VERSION

    g_models = {v["model"] for v in gemini.values()}
    g_prompts = {v["promptVersion"] for v in gemini.values()}
    warnings = []
    if "mock" in g_models:
        warnings.append("Gemini outputs come from the offline MOCK provider: this is a dry run, not a study result.")
    if len({p for p in g_prompts if p}) > 1:
        warnings.append("Gemini outputs mix several prompt versions; re-run run_gemini.py with --fresh.")
    elif g_prompts and PROMPT_VERSION not in g_prompts:
        warnings.append(f"Gemini outputs used prompt version {describe_versions(g_prompts)}, but the current "
                        f"rater instructions are version {PROMPT_VERSION}; regenerate both with the same version.")
    if unknown:
        warnings.append(f"Outputs for ids not in inputs.json were ignored: {', '.join(unknown)}.")

    meta = {"date": args.date, "gemini_model": describe_versions(g_models),
            "gemini_prompt": describe_versions(g_prompts), "claude_model": args.claude_model,
            "warnings": warnings}
    results = compute(inputs, gemini, claude)
    args.report.write_text(render_report(results, meta, show_text=args.text), encoding="utf-8")
    summary = build_summary(results, meta)
    write_json(args.summary, summary)

    p = summary["placeholders"]
    print(f"Compared {results['n_compared']} of {results['n_total']} Shorts "
          f"(excluded {len(results['excluded'])}). Overall {p['EVAL_OVERALL']}, dominant {p['EVAL_DOMINANT']}, "
          f"heavier {p['EVAL_HEAVY']}, theme overlap {p['EVAL_THEME']}.")
    for w in warnings:
        print(f"Note: {w}")
    print(f"Wrote {args.report} and {args.summary}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
