# AI consistency study — Aurelium AI ✦

A small, one-time check of how consistent Gemini's content classifications are when compared with an independent LLM.

This is **an AI consistency study, not an accuracy study.** It compares two models with each other. Neither model is treated as correct, and Claude is **not ground truth**.

---

## 1. The question

> Are Gemini's content classifications reasonably consistent with an independent LLM (Claude) given exactly the same text and the same category definitions?

"Consistent" means: when both models read the same Short with the same rubric, do they make the same decisions about which categories are clearly present?

## 2. Why compare two LLMs

- **An independent second rater.** Claude is built by a different company and trained separately. If it reads the same text with the same definitions and reaches the same decisions, the rubric is being applied in a stable, plausible way rather than by one model's quirks.
- **Identical input.** Both models get exactly the same text and exactly the same instructions. Any difference comes from the models, not from different information.
- **Cheap and fast.** About 40 Shorts (in the end, 46 collected and 44 compared) can be rated in one working day with no annotation platform and no paid raters.
- **Repeatable.** Anyone can rerun the same prompt on the same text and recompute the same numbers.

## 3. What it shows, and what it does not

**It shows:**
- how often two independent LLMs make the same "clearly present / not present" decision for each category;
- where the category definitions are clear (high agreement) and where they leave room for different readings (low agreement);
- whether the 0.5 "clearly present" cut-off is a stable choice (sensitivity check).

**It does not show:**
- that Gemini is correct. This is not an accuracy study.
- that Claude is correct. Claude is not ground truth.
- what a human would say about these Shorts.
- anything about the effect of Shorts on the people whose feeds show them, or about their mood or mental health.
- that the results hold for other feeds, countries or languages.

**Shared-bias limitation.** Both models learned from large amounts of similar web text. They may share the same blind spots, for example with sarcasm, local slang or cultural references. High agreement can partly reflect shared bias, not only a clear rubric.

## 4. Procedure

The tooling lives in `backend/evaluation/` (how to run it: `backend/evaluation/README.md`).

1. **Collect the texts → `inputs.json`.** On 19 Dec 2026, 46 Shorts were collected in feed order (no hand-picking, sponsored Shorts skipped) from a Pakistan YouTube Shorts feed. They came from a **non-signed-in browser on the developer's computer**, so this is a generic local feed, not a pilot user's personal feed. For each Short, a small browser script that reproduces the extension's reader (title, description, audio-track name; same cleaning and joining rules) wrote the text into `inputs.json`. In two Shorts the audio-track line was a stale leftover from the previous Short (an artifact the extension's own reader guards against), so it was removed before either model rated them. Both models then received exactly the same text. This was **title-level text only**: no comments panel was open, and a few Shorts had an audio-track name. `inputs.json` holds the exact texts and is kept out of git.
2. **Gemini run → `run_gemini.py` → `gemini_outputs.json`.** The script calls the backend's own classification service, the same code path as `/api/analyze`: `gemini-3.1-flash-lite`, prompt version 2026-12-19.2, the production rubric and response schema, temperature 0, **one call per Short**.
3. **Claude packet → `claude_rater_prompt.py` → `claude_rater_packet.md`.** The packet is built from the backend's own `SYSTEM_PROMPT` (imported, not copied), so the category definitions, scale and examples are identical. Each Short's text is wrapped with the same `build_user_message` the backend uses. The only change is the output format (one JSON list instead of one object per call). The packet contains **no Gemini output**.
4. **Claude run → `claude_outputs.json`.** Claude Opus 5.5 (`claude-opus-5-5`) acted as a blind rater session that saw only the rating instructions and the same 46 texts. Its JSON answer was saved unchanged. **Procedural difference:** Claude rated all 46 Shorts in one session, while Gemini rated each Short in a separate call.
5. **Blind.** Claude never saw Gemini's scores, themes or evidence. Gemini never saw Claude's.
6. **One run each.** Each model rated each Short once. Nothing was re-run to get better numbers.
7. **Compare → `compare.py` → `consistency_report.md` and `consistency_summary.json`.** The script applies the same 0.5 rule to both outputs, excludes Shorts that either model flags as promotional or insufficient context, computes the metrics below, and writes a neutral "Reading" line for each example disagreement that never says which model is right. The report contains no input text by default; short text previews are opt-in (`--text`) and only for a private copy.
8. **Tests.** `evaluation/test_compare.py` (26 tests, synthetic data, no network) checks the comparison logic.

Both models worked under identical input conditions: the same text, the same definitions, no video frames, no audio, no screenshots, no transcript, no extra context.

## 5. Metrics

All decisions use the product rule: a category is **clearly present** when its score is **0.5 or more**.

| Metric | How it is computed | Why it is useful |
|---|---|---|
| **Per-category agreement** | For each of the 7 categories: the share of Shorts where both models say "clearly present" or both say "not present". | Shows which definitions are applied the same way and which ones are read differently. |
| **Overall category agreement** | All agreeing decisions divided by all decisions (Shorts × 7). | One simple number for how often the two models make the same call. |
| **Dominant-category agreement** | The dominant category is the highest-scoring clearly present category, or "none". The share of Shorts where both models name the same one (a tie for top counts as a match). | Checks agreement on what a Short is mainly about, which is what users mostly notice. |
| **Heavier-content agreement** | The share of Shorts where both models agree on whether any of the 5 heavier categories is clearly present. | This decision drives the heavier share, the Feed mix label and the heads-up card. |
| **Theme overlap** | Among Shorts where both models gave at least one theme, the share where they share at least one theme from the fixed list of 20. | Checks whether the topic labels behind "main themes" are stable. |
| **Agreement level per Short** | **Full:** the same decision on all 7 categories. **Partial:** not Full, but at least one clearly present category in common. **Different:** no clearly present category in common. | Gives a plain-language picture of the Shorts and a disagreement count (Partial + Different). |
| **Sensitivity at 0.3 and 0.7** | Overall category agreement recomputed with the cut-off at 0.3 and at 0.7. | Shows whether the conclusions depend on the exact 0.5 cut-off. |

Evidence phrases (returned by the backend for this study; the extension does not store them) are not scored. They are read side by side in the disagreement examples to understand why the models differed.

We use simple percentages and counts. With 44 compared Shorts, more complex statistics would suggest more certainty than the data can support.

## 6. Disagreement format

Every Short that is not a Full agreement can be written up in the same format. Titles are paraphrased, not quoted, and no usernames appear.

The example below shows the **format only**. It is not a result. Real examples, written by `compare.py` in a shorter version of this format, are in section 7.

```
Short #17 · language: mixed · agreement: Partial
  Paraphrase:  a clip about rising prices and "saving before it is too late"
  Gemini:      Fear & doom (0.9), Stress & pressure (0.6)
               themes: news_politics, money_investing
               evidence: "economic collapse presented as imminent"
  Claude:      Stress & pressure (0.6)
               themes: money_investing
               evidence: "urgency about personal savings"
  In common:   Stress & pressure
  Differs on:  Fear & doom
  Likely reason: the text mixes a national threat (world → fear) with the
               viewer's own savings (own life → stress); the rubric allows both.
```

### How to read a disagreement

A disagreement is **never** settled by saying which model is right. It tells us one of these things:

- **A boundary between two categories.** For example stress (own life) vs fear (the world), or comparison vs stress. Both readings follow the rubric.
- **A threshold effect.** One model scored "a hint" (0.3), the other "clearly present" (0.6). They saw the same cue but weighed its strength differently.
- **Thin text.** The title and comments say little; the meaning is in the video, which neither model sees.
- **Language and tone.** Roman Urdu slang, sarcasm or religious phrases that can be read more than one way.

If the same kind of disagreement repeats, the definition wording may need to be clearer. Any change to the rubric gets a new prompt version, and the study would have to be run again. The rubric is not changed after the fact to raise the agreement numbers.

## 7. Results

Run on **19 Dec 2026**. AI consistency study, not an accuracy study: these numbers describe how often the two models made the same decision, not whether either was correct.

| | |
|---|---|
| Date | 19 Dec 2026 |
| Shorts compared | 44 Shorts compared (46 collected from a Pakistan YouTube Shorts feed on 19 Dec 2026; 2 excluded because both models marked them as having insufficient context) |
| Input | Title-level text only, from a non-signed-in browser on the developer's computer (a generic local feed, not a pilot user's feed) |
| Gemini | `gemini-3.1-flash-lite`, prompt version 2026-12-19.2, one call per Short, temperature 0 |
| Claude | Claude Opus 5.5 (`claude-opus-5-5`), blind rater session, all 46 texts in one session |
| **Dominant-category agreement** | **84%** (37 of 44) |
| **Full agreement** (same set of clearly present categories) | **77%** (34 of 44) |
| Overall category agreement | 96% (mean of the 7 per-category agreements) |
| Heavier-content agreement | 98% (43 of 44) |
| Theme overlap (at least one shared theme) | 77% (34 of 44) |
| Agreement levels | Full 34 · Partial 4 · Different 6 |
| Sensitivity: overall agreement at 0.3 / 0.5 / 0.7 | 91% / 96% / 95% |
| Most common agreements | Uplifting & funny (23 Shorts), Learning (8) |
| Most common disagreements | Learning or Uplifting & funny clearly present for Gemini only (3 Shorts each) |
| "Clearly present" ratings | Gemini 44, Claude 36: Gemini used "clearly present" more often |
| Promotional and insufficient-context flags | Agreed on all 46 Shorts |

> **Read with care.** Heavier content was uncommon in this sample: only 4 of 44 Shorts had a heavier category clearly present for either model, so much of the per-category and heavier-content agreement comes from both models saying "not present". The dominant-category (84%) and full-agreement (77%) figures are the more informative ones.

**Per-category agreement** (both "clearly present" or both "not present"):

| Category | Agreement | Both clear | Gemini only | Claude only |
|---|---|---|---|---|
| Stress & pressure | 43 of 44 (98%) | 0 | 1 | 0 |
| Comparison & envy | 44 of 44 (100%) | 0 | 0 | 0 |
| Anger & conflict | 44 of 44 (100%) | 1 | 0 | 0 |
| Sadness & loneliness | 42 of 44 (95%) | 0 | 2 | 0 |
| Fear & doom | 44 of 44 (100%) | 2 | 0 | 0 |
| Uplifting & funny | 40 of 44 (91%) | 23 | 3 | 1 |
| Learning | 39 of 44 (89%) | 8 | 4 | 1 |

The 100% rows for Comparison & envy, Anger & conflict and Fear & doom rest on very few "clearly present" cases (0, 1 and 2), so they mostly show that both models agreed these categories were absent.

**What the disagreements look like.** 8 of the 10 non-Full Shorts involve a lighter category: one model rated Learning or Uplifting & funny as "clearly present" (0.5-0.6) and the other as "a hint" (0.3) or 0. The other 2 are a heavier category (Stress & pressure, Sadness & loneliness) at 0.5-0.6 for Gemini and 0 for Claude, next to a heavier category both agreed on. In 9 of the 10, Gemini had a clearly present category that Claude did not, which matches Gemini's more frequent use of "clearly present" (44 ratings vs 36). Two representative examples from the report (model-written evidence phrases, no titles):

```
Short S22 — Agreement: Different
Gemini: Learning (0.6)            evidence: "explanation of a specific creative process"
Claude: Uplifting & funny (0.5)   evidence: "playful creator stunt with pizza"
Reading: the models weigh the same cues differently.

Short S12 — Agreement: Partial
Gemini: Fear & doom (0.7), Stress & pressure (0.6)
Claude: Fear & doom (0.5)
Reading: the models differ on whether the worry is about the world (fear)
         or the viewer's own life (stress).
```

Neither reading is treated as correct. S12 is the stress-vs-fear boundary that the rubric's rule of thumb ("stress is about your own life; fear is about the world") is meant to settle, and it is the kind of case where the definition wording could be made clearer in a future prompt version.

Full report: `backend/evaluation/consistency_report.md` (all numbers, six representative disagreements, the flag table and the language breakdown). Machine-readable numbers: `backend/evaluation/consistency_summary.json`.

## 8. Limitations

- **Two LLMs, no humans.** Agreement between two models is not agreement with people.
- **Shared bias.** Both models may share the same blind spots, so agreement can be higher than it "should" be.
- **Small sample, few heavier Shorts.** 44 compared Shorts from one generic feed in Pakistan. Only 4 of 44 had a heavier category clearly present for either model, so the heavier-category and heavier-content numbers rest on very few positive cases and are rough.
- **Not a pilot user's feed.** The texts came from a non-signed-in browser on the developer's computer. A personal, signed-in feed could contain different content.
- **Title-level text.** No comments panel was open during collection, and only a few Shorts had an audio-track name, so both models often had little text to go on.
- **One run each, and a procedural difference.** We did not measure how much each model varies between runs. Gemini rated each Short in a separate call; Claude rated all 46 in one session, so its ratings of later Shorts could in principle be influenced by earlier ones (the instructions asked it to rate each Short independently).
- **Text only.** Both models see only the text. Shorts whose meaning is in the picture or sound are hard for both.
- **The rubric is ours.** Both models follow the same definitions, so the study tests how consistently the rubric is applied, not whether the categories themselves are the best ones.
- **No claim about users.** The study says nothing about mood, wellbeing or effects on viewers.

## 9. Future work (not built)

- **Human-rater comparison:** two or three people rate the same Shorts with the same definitions, and we compare people with people and people with each model.
- A larger and more varied set of Shorts (more feeds, more languages).
- Repeated runs to see how stable each model is over time.

## 10. Where this study appears

| Place | What is shown |
|---|---|
| Presentation | Slide 9, "AI consistency study": the question, the method in one line, the headline numbers (dominant 84%, full agreement 77%), the heavier-content caveat, one example disagreement, and the sentence "AI consistency study, not an accuracy study". |
| README | A short paragraph, the headline numbers, the caveat and a link here. |
| This document | The full method, metrics, results and limitations. |
| backend/evaluation/consistency_report.md | All numbers and the disagreement write-ups. |
| **Extension (popup, Feed report, heads-up card)** | **Nothing.** Users never see evaluation statistics. This is a development and validation activity only. |

## 11. Defense questions

**"Why compare with Claude?"**
Because it is an independent second rater that we can give exactly the same text and exactly the same definitions. It is built and trained separately from Gemini, it costs little, and anyone can repeat the comparison. It lets us check that our rubric is applied in a stable way, within the time and budget of a student project.

**"What does this evaluation prove?"**
It shows how often two independent LLMs make the same category decisions on the same text with the same rubric. On 44 Shorts they named the same dominant category for 84% and made exactly the same set of "clearly present" decisions for 77%. That suggests the definitions can be applied consistently and the classifications are plausible. The disagreements show where a definition is open to more than one reading, mainly how strongly a Short counts as Learning or Uplifting & funny. Heavier content was rare in the sample (4 of 44 Shorts), so the study says little about agreement on heavier categories.

**"What does it NOT prove?"**
It does not prove that Gemini is correct, and it does not treat Claude as ground truth. It is not an accuracy study. It says nothing about the mood, wellbeing or mental health of users, or about what Shorts do to people. And it does not show that the results hold beyond these Shorts.

**"Why not compare against humans?"**
A proper human study needs several trained raters, a consent and ethics process, and time to measure agreement between the raters themselves. That did not fit in our timeline. We list a human-rater comparison as future work. The LLM comparison is a first, honest step, and we say clearly that it is not a replacement for human judgement.

**"What are the limitations?"**
Two models may share the same biases. 44 Shorts from one generic, non-signed-in feed is small, and only 4 of them had heavier content clearly present, so the high per-category and heavier-content numbers mostly reflect both models saying "not present". Each model ran once, and Claude rated all Shorts in one session while Gemini rated each in a separate call. Both read title-level text only. And the categories are our own design. We report the numbers as they came out and do not change the rubric to improve them.
