# Aurelium AI — AI consistency study report

## Overview

**Question.** Are Gemini's content classifications reasonably consistent with an independent LLM (Claude) given exactly the same text and the same category definitions?

This is an AI consistency study. It compares two models with each other; it does not measure whether either model is correct, and it says nothing about viewers.

- Date: 2026-12-19
- Gemini: gemini-3.1-flash-lite (prompt version 2026-12-19.2)
- Claude: Claude Opus 5.5 (claude-opus-5-5), blind rater session (independent rater, blind to Gemini's output, same rating instructions)
- Shorts collected: 46 · compared: 44 · excluded: 2
- Both models read exactly the same text per Short (title, description, audio track name, top comments, as sent by the extension) and the same seven category definitions.
- "Clearly present" = score >= 0.5 on the 0–1 scale.

Excluded Shorts (either model flagged them, or an output was missing):

- insufficient context (both models): 2 (S41, S46)

## Results

| Metric | Result | Count |
|---|---|---|
| Overall category agreement (mean of the 7 categories) | 96% | 44 Shorts × 7 categories |
| All 7 categories agree (Full agreement) | 77% | 34 of 44 |
| Dominant-category agreement | 84% | 37 of 44 |
| Heavier-content agreement | 98% | 43 of 44 |
| Theme overlap (at least one shared theme)¹ | 77% | 34 of 44 |
| Shorts with any category disagreement | 23% | 10 of 44 |
| Sensitivity: overall agreement at 0.3 / 0.5 / 0.7 | 91% / 96% / 95% | — |

¹ Computed over Shorts where at least one model gave a theme. Shorts where neither model gave a theme are left out (n=0).

Flag agreement (all Shorts with both outputs, before exclusion):

| Flag | Agreement | Flagged by |
|---|---|---|
| Promotional flag | 46 of 46 agree | both 0 · Gemini only 0 · Claude only 0 |
| Insufficient-context flag | 46 of 46 agree | both 2 · Gemini only 0 · Claude only 0 |

How to read: *dominant* = the highest-scoring category if it is clearly present, otherwise "none"; *heavier content* = any of stress, comparison, anger, sadness or fear clearly present.

## Per-category agreement

Agreement = both models say clearly present, or both say not.

| Category | Agreement | Both clear | Gemini only | Claude only |
|---|---|---|---|---|
| Stress & pressure | 43 of 44 (98%) | 0 | 1 | 0 |
| Comparison & envy | 44 of 44 (100%) | 0 | 0 | 0 |
| Anger & conflict | 44 of 44 (100%) | 1 | 0 | 0 |
| Sadness & loneliness | 42 of 44 (95%) | 0 | 2 | 0 |
| Fear & doom | 44 of 44 (100%) | 2 | 0 | 0 |
| Uplifting & funny | 40 of 44 (91%) | 23 | 3 | 1 |
| Learning | 39 of 44 (89%) | 8 | 4 | 1 |

## Agreement levels

| Level | Meaning | Shorts |
|---|---|---|
| Full | same set of clearly present categories | 34 of 44 |
| Partial | at least one clear category in common, but the sets differ | 4 of 44 |
| Different | no clear category in common | 6 of 44 |

## Most common agreements

- Uplifting & funny: clearly present for both models in 23 Shorts
- Learning: clearly present for both models in 8 Shorts
- Fear & doom: clearly present for both models in 2 Shorts
- Anger & conflict: clearly present for both models in 1 Short

## Most common disagreements

- Learning clear for Gemini only: 3 Shorts
- Uplifting & funny clear for Gemini only: 3 Shorts
- Sadness & loneliness clear for Gemini only: 2 Shorts
- Gemini Learning vs Claude Uplifting & funny: 1 Short
- Learning clear for Claude only: 1 Short

## Representative disagreements

Each reading describes what the two ratings emphasise. It does not say which model is right.

```
Short S18 — Agreement: Different
Gemini: no category clearly present (highest: Stress & pressure 0)
Claude: Learning (0.6)
Gemini evidence: — · Claude evidence: "explains an unusual historical fact"
Reading: Claude saw a clear cue for learning; Gemini rated every category below the "clearly present" level, so the text may be ambiguous or thin.
```

```
Short S22 — Agreement: Different
Gemini: Learning (0.6)
Claude: Uplifting & funny (0.5)
Gemini evidence: "explanation of a specific creative process" · Claude evidence: "playful creator stunt with pizza"
Reading: the models weigh the same cues differently.
```

```
Short S04 — Agreement: Different
Gemini: Learning (0.6)
Claude: no category clearly present (highest: Uplifting & funny 0.3)
Gemini evidence: "testing the strength of adhesive products" · Claude evidence: —
Reading: Gemini saw a clear cue for learning; Claude rated every category below the "clearly present" level, so the text may be ambiguous or thin.
```

```
Short S14 — Agreement: Different
Gemini: Uplifting & funny (0.6)
Claude: no category clearly present (highest: Uplifting & funny 0.3)
Gemini evidence: "humorous take on cricket fandom" · Claude evidence: —
Reading: Gemini saw a clear cue for uplifting & funny; Claude rated every category below the "clearly present" level, so the text may be ambiguous or thin.
```

```
Short S12 — Agreement: Partial
Gemini: Fear & doom (0.7), Stress & pressure (0.6)
Claude: Fear & doom (0.5)
Gemini evidence: "hypothetical dangerous situation presented to viewer" · Claude evidence: "dangerous close encounter with a wild lioness"
Reading: the models differ on whether the worry is about the world (fear) or the viewer's own life (stress).
```

```
Short S19 — Agreement: Partial
Gemini: Anger & conflict (0.6), Sadness & loneliness (0.5)
Claude: Anger & conflict (0.5)
Gemini evidence: "disrespect shown toward elderly person" · Claude evidence: "man disrespects an elderly food vendor"
Reading: the models weigh the same cues differently.
```

## Observations

- Across 44 compared Shorts, the two models made the same yes/no decision on 96% of the category decisions (7 per Short); 34 of 44 Shorts (77%) had exactly the same set of clearly present categories.
- Agreement was highest for Comparison & envy, Anger & conflict and Fear & doom (44 of 44) and lowest for Learning (39 of 44).
- Disagreements were spread over several categories; the most frequent was Learning clear for Gemini only (3 Shorts).
- Heavier content was uncommon in this sample: 4 of 44 Shorts had a heavier category clearly present for either model. Much of the per-category and heavier-content agreement therefore comes from both models saying "not present"; the dominant-category (84%) and full-agreement (77%) figures are the more informative ones.
- Gemini marked 44 category ratings as clearly present and Claude 36; Gemini used the "clearly present" level more often.
- With the cut-off moved to 0.3 or 0.7, overall category agreement was 91% and 95% (vs 96% at 0.5), a spread of 5 percentage points, so the headline number does not depend strongly on the cut-off.
- Full agreement by language note: en 28 of 35, hi 2 of 2, mixed 3 of 6, ur 1 of 1 (groups are small; read as descriptive only).

## Limitations

- About 40 Shorts from one YouTube feed (Pakistan): a small, convenience sample, not representative of all Shorts.
- Title-level text only (title, description, audio track name, top comments): neither model saw the video, so both may miss what the Short actually shows.
- Claude is not ground truth. Agreement shows consistency between two models, not correctness of either.
- Both raters are large language models and may share the same biases or blind spots; high agreement can partly reflect shared training rather than a sound rubric.
- One run each. Gemini rated each Short in a separate call (temperature 0); Claude rated all Shorts in one conversation. Repeated runs could differ somewhat.
- The study says nothing about the effects of Shorts on viewers, their mood or their wellbeing.

## Future work

- Compare both models with a small number of human raters using the same definitions (not built).
- Repeat with a larger and more varied sample of Shorts (not built).
- Rate from the video itself (Gemini's native video input) instead of title-level text (not built).
