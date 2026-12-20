# AI consistency study (development only)

**Question:** Are Gemini's content classifications reasonably consistent with an independent LLM (Claude) given exactly the same text and the same category definitions?

This is an **AI consistency study**. It compares two models with each other. It does **not** measure accuracy, and it has no answer key. Claude is not ground truth, and neither model is treated as correct. High agreement shows that the rubric is applied consistently. It does not show that either model is correct, and it says nothing about effects on viewers.

## What is compared

For each of about 40 real Shorts, both models rate the same seven categories (Stress & pressure, Comparison & envy, Anger & conflict, Sadness & loneliness, Fear & doom, Uplifting & funny, Learning) on a 0–1 scale. They also give themes, evidence phrases and the promotional / insufficient-context flags. A category counts as "clearly present" at score >= 0.5, the same threshold the product uses.

**Identical-input rule.** Both models get the same input string per Short: the title, description, audio track name and top comments, exactly as the extension sends them. The string is wrapped in the same header (`build_user_message`). Neither model gets video frames, a transcript or screenshots. Claude's instructions are built from the backend's own `SYSTEM_PROMPT`, which is imported and never copied, so the definitions, scale and examples are the same. The only change is the output format, which asks for one JSON list instead of one object per call. Claude rates blind: the packet contains no Gemini output.

## How to run (from `backend/`)

0. **Collect inputs.** Set `AUR_DEBUG=1` in `backend/.env`, start the backend and scroll about 40 Shorts with the extension. Skip sponsored ones. Each request appears in the backend log as `[AUR_DEBUG] gemini request: '...'`. Copy the text that follows the header line into `evaluation/inputs.json`, using the format of `inputs.example.json`: `[{"id": "S01", "text": "...", "language_note": "en|ur|hi|mixed"}]`. Turn `AUR_DEBUG` back to `0` when you are done.
1. **Gemini:** `python evaluation/run_gemini.py`. This calls the backend's own `classify_content` service, which is the same code path as `/api/analyze`: same provider, prompt, schema, temperature 0 and pacing. On a rate limit it sleeps `retry_after + 1` s and retries, up to 5 times. Progress is saved after each Short, so re-running only redoes the missing ones, plus any rated with a different model or prompt version than the current provider (`--fresh` starts over). Input text is printed only with `--verbose`. Use `--allow-mock` only for a dry run.
2. **Claude:** `python evaluation/claude_rater_prompt.py` writes `claude_rater_packet.md`. Paste it into a **new** Claude conversation with no other context. Save the JSON list it returns, unchanged, as `evaluation/claude_outputs.json`, and note the exact Claude model name. If the reply is cut off, ask Claude to continue and merge the pieces into one list. `compare.py` reports any ids that are missing.
3. **Compare:** `python evaluation/compare.py --claude-model "<exact Claude model>"`. The report contains no input text by default. Add `--text` only for a private copy that shows an 80-character text preview of each example Short (the text comes from real titles and comments, so do not publish that copy).
4. **Docs:** copy the headline numbers from `consistency_summary.json` (and the caveats from `consistency_report.md`) into the README, `docs/consistency-study.md` and the slides. This was done for the 19 Dec 2026 run (44 Shorts compared); if you re-run the study, update those numbers by hand.

Tests (synthetic data, no network): `python -m pytest -q evaluation/test_compare.py`

## Files

| File | Made by | Contains |
|---|---|---|
| `inputs.json` | you | id, exact input text, language note (kept out of git by `.gitignore`) |
| `gemini_outputs.json` | `run_gemini.py` | per Short: 7 scores, themes, evidence, flags, language, model, promptVersion |
| `claude_rater_packet.md` | `claude_rater_prompt.py` | rater instructions plus id and text of each Short, with no Gemini output (git-ignored) |
| `claude_outputs.json` | you (Claude's answer) | same shape: id, 7 scores, themes, evidence, flags |
| `consistency_report.md` | `compare.py` | readable report: results, per-category table, agreement levels, examples, limitations |
| `consistency_summary.json` | `compare.py` | headline numbers and doc placeholders |

## Metrics (computed in `compare.py`)

Shorts that either model flags as promotional or insufficient context are excluded and listed with the reason.
- **Per-category agreement:** both say clearly present, or both say not. Shown as "37 of 40".
- **Overall category agreement:** the mean of the 7 per-category agreements.
- **Dominant category:** the highest-scoring category if it is >= 0.5, otherwise "none". Ties go to the fixed order stress, comparison, anger, sadness, fear, uplifting, learning.
- **Heavier content:** whether both models say heavy or both say not. A Short counts as heavy when any of the 5 heavier categories is clearly present.
- **Theme overlap:** at least one shared theme, computed over Shorts where at least one model gave a theme. Shorts where neither model gave a theme are left out, and the report states how many (n=…).
- **Agreement level per Short:** *Full* means the same set of clear categories. *Partial* means at least one clear category in common, but the sets differ. *Different* means no clear category in common.
- Also reported: the most common agreements and disagreement pairs, flag agreement, and a sensitivity check (overall agreement at thresholds 0.3 and 0.7).

Disagreement examples carry a neutral "Reading" line that says what each rating emphasises. It never says which model is right.

## What users never see

This is a one-time development and validation activity. It adds no API, storage or UI. The extension and the report page show **no** evaluation statistics. The results appear only in the project documentation (README, report and presentation), and always under the name "AI consistency study".
