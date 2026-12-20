# Aurelium AI ✦ — Presentation

**Group 13 · Department of Software Engineering**

> See the emotional mix of your YouTube Shorts feed.

Aurelium AI is a Chrome extension with a small backend that runs on the user's own computer. While you scroll YouTube Shorts, it reads the visible text of each Short that appears in your feed (title, description, audio-track name, visible comments), asks Google Gemini to rate it against a written rubric of seven emotional categories, and shows counts: how many of the analyzed Shorts clearly contained stress, comparison, anger, sadness, fear, uplifting or learning content, the recurring themes, and how a session changed from start to end. It measures the content of the feed, not the person: it does not measure mood or mental health and does not diagnose anything. *This describes your feed, not your mental health.*

---

## What is in this folder

| Item | What it is |
|---|---|
| [index.html](index.html) | The presentation deck. Open it in Chrome. |
| [PRESENTATION_GUIDE.md](PRESENTATION_GUIDE.md) | Speaker script, slide-by-slide notes, the live demo script and answers to defense questions. |
| [aurelium-ai-deck.pptx](aurelium-ai-deck.pptx) | A longer PowerPoint version of the deck. |

The code, setup instructions and technical documentation are in the [main README](../README.md) and in [docs/](../docs/), including the [demo runbook](../docs/demo-runbook.md) for the live demo.

## Presentation slides

Speaker notes for every slide are in [PRESENTATION_GUIDE.md](PRESENTATION_GUIDE.md).

| # | Slide title |
|---|---|
| 1 | Aurelium AI ✦ (title) |
| 2 | The problem |
| 3 | How it works |
| 4 | The rubric |
| 5 | Mixed-language feeds |
| 6 | Architecture & measured performance |
| 7 | What the user sees |
| 8 | Safety by design |
| 9 | AI consistency study |
| 10 | Limitations & future work |
| 11 | Closing |

## Deck keyboard shortcuts

| Key | Action |
| :--- | :--- |
| `→` / `Space` / `PageDown` | Next slide |
| `←` / `PageUp` | Previous slide |
| `F` | Fullscreen |
| `S` | Speaker notes |
| `O` / `Esc` | Slide overview |
| `Ctrl + P` / `Cmd + P` | Export to PDF (16:9) |

## Project facts

- **Platform:** Chrome extension (Manifest V3), YouTube Shorts only.
- **AI:** Google Gemini (`gemini-3.1-flash-lite`) with a written rubric. No trained or fine-tuned model.
- **Privacy:** no accounts and no project server. Only derived numbers are stored, in the user's browser, for 30 days.
- **AI consistency study (19 Dec 2026, not an accuracy study):** Gemini vs Claude on the same text and the same definitions; 44 Shorts compared (46 collected from a Pakistan YouTube Shorts feed on 19 Dec 2026; 2 excluded because both models marked them as having insufficient context). Same dominant category for 84%, exactly the same clearly present categories for 77%. Heavier content was uncommon in this sample: only 4 of 44 Shorts had a heavier category clearly present for either model, so much of the per-category and heavier-content agreement comes from both models saying "not present". The dominant-category (84%) and full-agreement (77%) figures are the more informative ones. Claude is not ground truth. Details: [docs/consistency-study.md](../docs/consistency-study.md).
- **Tests:** about 360 automated tests (backend, evaluation scripts, extension).
- **Pilot:** about 5 users (friends and classmates). A university MVP, not a commercial product.
- **Not a medical device.** It describes content, not people.
