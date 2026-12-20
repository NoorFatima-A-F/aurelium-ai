# Aurelium AI ✦

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Chrome extension](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-backend-009688?logo=fastapi&logoColor=white)

> See the emotional mix of your YouTube Shorts feed.

Aurelium AI is a Chrome extension with a small backend that runs on your own computer. While you scroll YouTube Shorts, it reads the visible text of each Short that appears in your feed, asks Google Gemini to rate what the Short contains, and shows you counts: how many of the analyzed Shorts contained stress, comparison, anger, sadness, fear, uplifting or learning content.

*This describes your feed, not your mental health.*

**Group 13 · Department of Software Engineering · University MVP (v0.2.1)**

![Feed report](docs/images/feed-report-today.png)

---

## Contents

- [Overview](#overview)
- [Objectives](#objectives)
- [Features](#features)
- [Technology stack](#technology-stack)
- [Architecture](#architecture)
- [The 7 categories](#the-7-categories)
- [Installation](#installation)
- [Running locally](#running-locally)
- [Usage](#usage)
- [Folder structure](#folder-structure)
- [Screenshots](#screenshots)
- [Testing](#testing)
- [AI consistency study](#ai-consistency-study)
- [Privacy](#privacy)
- [Known limitations](#known-limitations)
- [Future improvements](#future-improvements)
- [Contributing](#contributing) · [License](#license) · [Authors](#authors) · [Acknowledgements](#acknowledgements)

---

## Overview

Food packaging lists its ingredients so people know what they consume. A short-video feed has no such label. Aurelium AI is an attempt at that label for the YouTube Shorts feed: it describes the content that appeared, in plain counts, and leaves the interpretation to the user.

### What it measures

- **Content exposure:** how many of the Shorts analyzed from your feed clearly contained each of 7 emotional categories.
- **Recurring themes:** the topics that came up most often (from a fixed list of 20, such as wealth & luxury, news & politics, comedy & pranks).
- **Content composition:** the share of "heavier" and "lighter" content in a day or a session.
- **Session trends:** whether the end of a session had more or less heavier content than the start, in counts.

### What it does not measure

- Your mood or emotional state.
- Anxiety, depression, addiction or any other condition. It does not diagnose anything.
- Any psychological effect of a Short on you.
- Whether Shorts cause anything. It does not make that claim.
- Video frames, audio or speech. It reads text only.
- Whether you actually watched a Short. It only knows that a Short appeared in your feed (was opened in the player).

---

## Objectives

- Describe the content of a Shorts feed in counts that a non-technical user can check ("31 of 82 Shorts"), without scores, weights or diagnoses.
- Keep the user's data on their own computer: no accounts, no project server, only derived numbers stored, and only for 30 days.
- Apply one written rubric consistently, and check that consistency with a second, independent model.
- Practise software engineering on a small but complete system: a layered design, automated tests, documented decisions and a reproducible evaluation.

---

## Features

- **Live analysis while scrolling.** Each Short's visible text is rated against seven content categories within about a second or two. Sponsored Shorts are recognised and not counted.
- **Toolbar popup.** Session counts, the status of the last Short, the Feed mix label, and a first-vs-last comparison of the session.
- **Feed report.** Today's counts per category, an AI-written summary that is checked against the computed facts, "Today at a glance", and the last 7 days.
- **Heads-up card.** An optional, rare card on YouTube when 6 of the last 10 analyzed Shorts were heavier content, with a preview button for demos.
- **Free-tier friendly.** The backend paces Gemini calls; rate-limited Shorts are queued and retried.
- **Test mode.** Without a Gemini key the backend returns placeholder scores, so the extension can be developed and demonstrated offline. Test mode results are never saved to the report.
- **Mixed-language feeds.** English, Roman Urdu, Urdu-script and Hindi-script text.
- **Privacy controls.** Only derived numbers are stored; **Delete my data** removes everything.

---

## Technology stack

| Part | Technology |
|---|---|
| Browser extension | TypeScript 5, Chrome Extensions Manifest V3, webpack 5 |
| Local backend | Python 3.11+, FastAPI, Uvicorn, Pydantic 2, python-dotenv |
| AI model | Google Gemini (`gemini-3.1-flash-lite`) through the `google-genai` SDK, with a JSON response schema |
| Storage | `chrome.storage.local` (daily logs, 30 days) and `chrome.storage.session` |
| Tests | pytest and pytest-asyncio (backend and evaluation), Vitest (extension) |
| Code quality | ESLint, Prettier, EditorConfig |

---

## Architecture

```mermaid
flowchart LR
    subgraph Browser["Chrome extension (Manifest V3)"]
        CS["Content script<br/>reads Short text"] --> SW["Service worker<br/>queue, retries, daily log"]
        SW --> ST[("chrome.storage<br/>derived numbers only")]
        ST --> UI["Popup and Feed report"]
    end
    SW -- "POST /api/analyze" --> BE["Local FastAPI backend<br/>127.0.0.1:8787"]
    UI -- "POST /api/summary" --> BE
    BE -- "rubric prompt, temperature 0" --> G["Google Gemini API"]
```

Every user runs the backend on their own computer; there is no Aurelium server. The backend only accepts requests from the extension. The full design, including data flow, storage keys and the reasons behind each decision, is in [docs/architecture.md](docs/architecture.md).

### How it works

1. **Read.** A content script on `youtube.com/shorts` reads the Short's title, description, audio-track name and the visible top comments (text only). It spots YouTube's "Sponsored" label and sends no text for ads; they are shown as "ads not counted".
2. **Send.** The extension's service worker sends that text (at most 2,000 characters) to the backend on your own computer at `http://127.0.0.1:8787`.
3. **Rate.** The backend (FastAPI) calls Google Gemini (`gemini-3.1-flash-lite`, temperature 0) with a written rubric. A response schema forces Gemini to return JSON: 7 category scores from 0 to 1, intensity, sentiment, up to 2 themes, a short evidence phrase for each clear category (in Gemini's own words; the backend drops any phrase that copies 3 or more consecutive words of the input), a promotional flag, the language, an `insufficientContext` flag (shown to users as "Not enough information"), and the model and prompt version.
4. **Count.** The extension counts a category as "clearly present" when its score is 0.5 or more. A Short is "heavier content" when any of the 5 heavier categories is clearly present. Only analyzed Shorts are counted: ads, Shorts without enough information, Shorts the extension couldn't analyze and Test mode results are not in any number (see [Which Shorts are counted](#which-shorts-are-counted)).
5. **Store.** Only derived numbers are saved in your browser (scores, intensity, themes, time, session id, flags). Never titles, captions, comments, video IDs or Gemini's evidence phrases (the extension uses those in memory only and does not store them). Data older than 30 days is deleted.
6. **Show.** The popup, the Feed report and an optional heads-up card show counts and short, factual sentences.

---

## The 7 categories

| Category | Definition |
|---|---|
| **Stress & pressure** | Worry or urgency about the viewer's own life (career, money, time, "99% fail", FOMO, hustle pressure). |
| **Comparison & envy** | Wealth, looks, lifestyle or achievement shown as a standard to measure yourself against. |
| **Anger & conflict** | Outrage, arguments, insults, hostility, rage bait, drama. |
| **Sadness & loneliness** | Loss, grief, heartbreak, rejection, isolation. |
| **Fear & doom** | Threats to the world or society: disasters, crime, alarming news, hopelessness. |
| **Uplifting & funny** | Warm, funny, kind or inspiring. |
| **Learning** | Teaches a fact, skill or explanation. |

The first five are the **heavier** categories. Uplifting & funny and Learning are the **lighter** categories.

Rule of thumb: **stress is about your own life; fear is about the world.**

A Short can score high on several categories at once.

### The 0.5 "clearly present" rule

Gemini scores each category on a fixed rubric:

| Score | Meaning |
|---|---|
| 0 | absent |
| 0.3 | a hint |
| 0.6 | clearly present |
| 0.9 | the main point |

We count a category as **clearly present** when its score is **0.5 or more**, the midpoint between "a hint" and "clearly present". Users see counts of Shorts ("31 of 82 · 38%"), never raw scores.

**We count, we do not weigh.** There is no weighted formula, no composite score and no "impact score". A Short either clearly contains a category or it does not.

---

## Installation

### Prerequisites

- Google Chrome
- Python 3.11 or newer (the tested package versions require it)
- Node.js 20 or newer and npm (to build the extension)
- A free Google Gemini API key from <https://aistudio.google.com/apikey> (optional: without one the backend runs in Test mode)

### 1. Get the code

```
git clone https://github.com/<your-account>/aurelium-ai.git
cd aurelium-ai
```

### 2. Build the extension

```
cd extension
npm install
npm run build
```

This creates `extension/dist` (build output is not committed).

### 3. Configure the backend

Copy `backend/.env.example` to `backend/.env` and set your key:

```
GEMINI_API_KEY=your-key-here
```

The other settings (request pacing, debug logging, an optional extension ID, the port) are explained in `.env.example`. Never commit `.env`.

---

## Running locally

### Start the backend

**Windows:** double-click **`Start Aurelium AI.bat`**. The first run creates a Python environment and installs the packages, which takes a minute or two. Keep the window open while you use the extension.

**macOS / Linux:**

```
cd backend
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-local.txt
.venv/bin/python -m src.server
```

Check that the backend is running by opening <http://127.0.0.1:8787/health>. It shows the provider and model.

### Load the extension

1. Open `chrome://extensions` and switch on **Developer mode**.
2. Click **Load unpacked** and choose the `extension/dist` folder.
3. Reload any open YouTube tab and start scrolling Shorts.

After changing the extension code, run `npm run build` again and press **Reload** on `chrome://extensions`.

**Test mode.** If no key is set, the backend runs in Test mode (`"provider": "mock"` in `/health`): it returns placeholder scores without calling Gemini, for development and offline demos. The popup shows "Test mode: placeholder scores, not saved to your report" and the Feed report shows a Test mode banner. Test mode results update the popup and can trigger the heads-up card, but they are **never saved to the Feed report**. After you add or remove the Gemini key and restart the backend, press **Start new session** in the popup so the session does not mix both modes.

### One key per user, and the free-tier pace

Each pilot user should use **their own** free Gemini key. The free tier allows about **15 requests per minute** per key. The backend paces itself to 14 per minute. If you scroll faster than that, the popup shows "Waiting · will retry in Ns", keeps those Shorts in a short in-memory queue and retries them automatically. A Short is dropped only if the queue is full (8 Shorts) or it has waited more than 3 minutes; it is then shown as "Couldn't analyze" and is not counted.

### Live demo

For a presentation, follow the [demo runbook](docs/demo-runbook.md): setup the day before, checks 30 minutes before, the live flow, and what to do if something fails. The slides and speaker guide are in [presentation/](presentation/).

---

## Usage

- **Popup (toolbar icon):** monitoring on/off, backend status, the status of the last Short, and **This session**: "Shorts analyzed: N · ads not counted: M", followed (only when any of them is above 0) by "Waiting: W · Couldn't analyze: X · Not enough information: Y". Below that: heavier content, top categories, the **Feed mix** label (mostly light under 25% heavier content, mixed 25-50%, mostly heavy over 50%; shown from 20 Shorts), a first-vs-last comparison of the session, the **Heads-up cards** setting with a **Preview card** button, and **Start new session**.
- **Feed report (opened from the popup), top to bottom:**
  1. a Test mode banner, only when the backend is in Test mode;
  2. "N Shorts analyzed today" (plus ads and Shorts without enough information), the Feed mix, and the note "Only analyzed Shorts are counted. Shorts that appeared while the backend was offline or the AI limit was reached are not included.";
  3. the AI summary;
  4. **Today at a glance:** Most common heavier category · Compared with the 7 days before today · What changed most · Main themes · Lighter content;
  5. today's category rows (heavier content, lighter content, neutral / everyday) as counts ("31 of 82 · 38%"; percentages only from 20 Shorts). One Short can count in more than one category;
  6. This session, Last 7 days, and folded Details (themes, hourly activity, how the numbers are made).

  It also has the **Delete my data** button. The disclaimer "This describes your feed, not your mental health." is always on the page.
- **AI summary:** the code computes the facts (`build_facts`); Gemini only rewords them (temperature 0, strict system prompt). A post-check rejects any reply that adds a number, uses "you"/"your" outside "your feed" or "your Shorts", calls the comparison period anything but "the 7 days before today", says "watched" or "viewed", explains or claims a cause ("because", "due to", "seems", "suggests", "makes", "causes", "affects", ...), predicts, advises, says "most"/"mostly" (except "most common"), uses a banned clinical or judgement word, or is longer than 60 words or 3 sentences. A rejected reply falls back to a template written in code from the same facts. The summary call never waits for a rate-limit slot, so it never delays the rating of Shorts. The code, not the model, adds the disclaimer.
- **Heads-up card:** a small card in the corner of YouTube (it never blocks the Short) when 6 of the last 10 analyzed Shorts were heavier content, for example: "Heads-up: 7 of your last 10 analyzed Shorts were comparison or envy content". Settings: Off, Rare (at most once per session) or Normal (at most twice per session, at least 10 minutes apart). "Not this session" mutes it for the rest of the session. There is no break timer.
- **Preview card:** the **Preview card** button in the popup shows a sample heads-up card on the open YouTube Shorts tab, tagged "Preview — not based on your feed". It is not recorded: it does not change the session, the report or how many real cards are left. If the active tab is not a Shorts tab, the popup says "Open a YouTube Shorts tab to preview the card".

Every number describes the content of the Shorts, never the person scrolling them.

### Which Shorts are counted

Only analyzed Shorts are counted. Every Short that appears in your feed ends in one of these statuses:

| Status | Meaning | In the numbers? |
|---|---|---|
| **Analyzed** | Gemini rated it. | Yes |
| **Waiting** | The AI limit was reached; the extension retries automatically. | Not yet: counted once it is analyzed |
| **Couldn't analyze** | Backend offline, AI limit, or a slow reply after its one retry; also a waiting Short dropped because the queue was full (8) or it waited over 3 minutes, or because monitoring was paused. | No |
| **Not enough information** | Too little text to judge. | No (shown separately) |
| **Ad (not counted)** | YouTube ad or promotional Short. | No (shown separately) |

If a Short that ended as "Couldn't analyze" appears again and is then analyzed, it leaves the "Couldn't analyze" count.

### Start new session, and the counting rule

- **Start new session** (popup) starts a new count for this session. Today's Feed report keeps everything already counted.
- Within one browser session, each Short is counted **once** in the day's report, even if YouTube shows it again or you press Start new session.
- **Delete my data** removes all reports, so after it a Short can be analyzed and counted again.
- **Known limitation:** the duplicate check is kept in memory only (`chrome.storage.session`, hashed keys). After the browser or the extension restarts, a Short that YouTube shows again can be counted again. Fixing this would need new persistent storage, so it is documented rather than changed in this version.

### Most common heavier category

- For each of the 5 heavier categories, the code counts today's analyzed Shorts where that category's score is 0.5 or more (ads, Shorts without enough information and Test mode results are left out). One Short can count in several categories.
- The line names the heavier category with the highest count above 0, for example "3 of today's 9 Shorts contained fear or doom content."
- **Ties:** all tied categories are named, in a fixed order (stress, comparison, anger, sadness, fear): "Stress or pressure and fear or doom content were tied: each in 3 of today's 9 Shorts."
- If no heavier category is clearly present: "None of today's N Shorts clearly contained heavier content."
- Under 20 analyzed Shorts the line shows counts only, no percentages.
- "Compared with the 7 days before today" compares that category with the 7 local days before today (today is not included); when there is a tie it compares heavier content overall. "What changed most" names the category (any of the 7) whose share moved most compared with those same 7 days, if it moved by at least 10 percentage points; it needs 20 analyzed Shorts today and earlier days to compare with.
- The **Last 7 days** panel is a different window: it includes today. Its table compares it with the **previous 7 days**, and each column shows its dates.

---

## Folder structure

```
aurelium-ai/
├── Start Aurelium AI.bat        Windows launcher for the local backend
├── backend/                     FastAPI backend (Python)
│   ├── .env.example             settings template (GEMINI_API_KEY, GEMINI_RPM, AUR_DEBUG, PORT)
│   ├── requirements*.txt        pinned (tests), local and dev dependencies
│   ├── src/
│   │   ├── server.py            app, CORS + origin guard, /health
│   │   ├── debug.py             privacy-safe logging (content only with AUR_DEBUG=1)
│   │   ├── routes/              /api/analyze, /api/summary
│   │   ├── services/            provider selection, daily summary (build_facts, post-check, template)
│   │   ├── providers/           Gemini provider, Test mode (mock) provider, prompt (rubric), rate limiter
│   │   └── schemas/             request/response models (categories, themes, evidence)
│   ├── scripts/                 multilingual probe
│   ├── evaluation/              AI consistency study scripts, results and their tests
│   └── tests/                   pytest
├── extension/                   Chrome extension (Manifest V3, TypeScript)
│   ├── manifest.json
│   ├── src/
│   │   ├── content/             YouTube Shorts reader, heads-up card
│   │   ├── background/          service worker: backend calls, retry queue, daily log
│   │   ├── session/             metrics.ts (all counting rules), session manager
│   │   ├── popup/               toolbar popup
│   │   ├── dashboard/           Feed report page
│   │   ├── storage/             settings
│   │   └── types/               shared types and category list
│   ├── tests/                   vitest
│   └── dist/                    built extension, created by npm run build (load this in Chrome)
├── docs/                        architecture, privacy, consistency study, demo runbook, pilot consent and survey
│   └── images/                  screenshots used in this README
└── presentation/                slide deck (HTML and PowerPoint) and speaker guide
```

YouTube Shorts is the only supported site.

---

## Screenshots

**Feed report: today** (rendered from the built extension with sample data)

![Feed report, today](docs/images/feed-report-today.png)

**Feed report: last 7 days**

![Feed report, last 7 days](docs/images/feed-report-last-7-days.png)

**Presentation deck** ([presentation/index.html](presentation/index.html))

![Title slide of the presentation deck](docs/images/presentation-title-slide.png)

---

## Testing

About 360 automated tests: 181 backend tests and 26 evaluation tests (pytest), and 154 extension tests (vitest).

**Backend (pytest):**
```
cd backend
.venv\Scripts\python -m pip install -r requirements-dev.txt
.venv\Scripts\python -m pytest
```
The AI consistency study scripts have their own tests (synthetic data, no network): `.venv\Scripts\python -m pytest -q evaluation/test_compare.py`.

(On Mac/Linux use `.venv/bin/python`.) The tests use a fake Gemini client, so they need no API key and make no network calls.

**Extension (vitest):**
```
cd extension
npm install
npm test
```

**Lint and formatting (extension):**
```
cd extension
npm run lint
npm run format:check
```

---

## AI consistency study

We ran a small **AI consistency study** (19 Dec 2026): are Gemini's content classifications reasonably consistent with an independent LLM (Claude) given exactly the same text and the same category definitions? This is an AI consistency study, not an accuracy study: Claude is not ground truth, and neither model is treated as correct.

- **Sample:** 44 Shorts compared (46 collected from a Pakistan YouTube Shorts feed on 19 Dec 2026; 2 excluded because both models marked them as having insufficient context). The texts were collected from a non-signed-in browser on the developer's computer, so this is a generic local feed, not a pilot user's personal feed. Title-level text only: no comments panel was open; a few Shorts had an audio-track name.
- **Models:** Gemini `gemini-3.1-flash-lite` (prompt version 2026-12-19.2, one call per Short, temperature 0) and Claude Opus 5.5 (`claude-opus-5-5`) as a blind rater session that saw only the rating instructions and the same 46 texts. Claude rated all 46 in one session; Gemini rated each Short in a separate call.

| Metric | Result |
|---|---|
| Dominant-category agreement | 84% (37 of 44) |
| Full agreement (same clearly present categories) | 77% (34 of 44) |
| Overall category agreement (7 decisions per Short) | 96% |
| Heavier-content agreement | 98% (43 of 44) |
| Theme overlap (at least one shared theme) | 77% (34 of 44) |

Agreement levels: Full 34, Partial 4, Different 6. Overall agreement at a cut-off of 0.3 / 0.5 / 0.7: 91% / 96% / 95%. Gemini marked 44 ratings as "clearly present" and Claude 36, so Gemini used "clearly present" more often. The promotional and insufficient-context flags agreed on all 46 Shorts.

Heavier content was uncommon in this sample: only 4 of 44 Shorts had a heavier category clearly present for either model, so much of the per-category and heavier-content agreement comes from both models saying "not present". The dominant-category (84%) and full-agreement (77%) figures are the more informative ones.

Method, metrics and limitations: [docs/consistency-study.md](docs/consistency-study.md).

---

## Languages

Many Shorts in our pilot feeds are in Roman Urdu (Urdu written in Latin letters), often mixed with English. Gemini reads English, Roman Urdu, Urdu-script and Hindi-script titles, and the prompt includes Roman Urdu examples. This is one reason we use a multilingual LLM rather than a classifier trained on an English-only dataset such as GoEmotions. In a small probe of 12 hand-written titles (Roman Urdu, Urdu script, Hindi script), 11 got the expected category. The one exception was ambiguous and was rated Uplifting & funny with a religion theme. Twelve titles is a spot check, not an accuracy study.

---

## Privacy

- Text of each Short goes from your browser to the backend on **your own computer**, and from there to the **Google Gemini API**. There is no Aurelium server and no account.
- Only derived numbers are stored, in your browser, for 30 days. Titles, captions, comments and video IDs are never stored.
- The backend does not log titles, captions or comments unless you turn on debug mode (`AUR_DEBUG=1`).
- **Delete my data** on the Feed report removes everything at once.
- Free-tier Gemini data terms differ from paid terms. Please read Google's terms before you use it.

Full details: [docs/privacy.md](docs/privacy.md).

---

## Known limitations

- **Text only.** The extension reads the title, description, audio-track name and visible comments. It does not see or hear the Short itself. A Short whose meaning is only in the picture or speech can be rated wrongly or marked as "Not enough information".
- **One model's reading.** Scores are Gemini's reading of short text against our rubric. They are estimates of content, not facts about it.
- **Consistency, not correctness.** The AI consistency study compares two LLMs. It does not show that either is correct, and it does not compare against human raters.
- **Small pilot.** About 5 users (friends and classmates), mostly in Pakistan. Results do not generalise.
- **Free-tier limits.** About 15 requests per minute per key. Very fast scrolling queues Shorts, and some may end as "Couldn't analyze" (shown in the popup, not counted).
- **Appeared, not watched.** The extension knows that a Short was opened in the player, not whether or how long it was watched.
- **Counting after a restart.** After the browser or the extension restarts, a Short that YouTube shows again can be counted again (see [the counting rule](#start-new-session-and-the-counting-rule)).
- **YouTube changes its page often.** The reader may miss text after a YouTube update.
- **No effect on users is measured.** The project describes what appeared in the feed, not what it did.

---

## Future improvements

None of these exist in the current version:

- Video-frame and audio understanding, for example through Gemini's native video input.
- A comparison study with human raters.
- A longer pilot with more users.
- On-device models (for example in the browser with WebGPU), so no text leaves the computer.

---

*Aurelium AI is a university project. It is not a medical device and does not diagnose or treat any condition.*

---

## Contributing

This is a university project and is not actively looking for contributions, but issues and suggestions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the development setup, coding conventions and commit message format.

## License

Released under the [MIT License](LICENSE).

## Authors

Group 13, Department of Software Engineering.

## Acknowledgements

- [Google Gemini API](https://ai.google.dev/) and the `google-genai` SDK, used for the content ratings and the daily summary.
- [FastAPI](https://fastapi.tiangolo.com/), [Pydantic](https://docs.pydantic.dev/) and [Uvicorn](https://www.uvicorn.org/) for the backend.
- The [Chrome Extensions documentation](https://developer.chrome.com/docs/extensions) for Manifest V3.
- The pilot participants, who used the extension on their own feeds and answered the survey.

---

*Aurelium AI is a university project. It is not a medical device and does not diagnose or treat any condition.*
