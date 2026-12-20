# Architecture — Aurelium AI ✦ (v0.2.1)

Aurelium AI measures the emotional characteristics of the YouTube Shorts that appear in a person's feed (content exposure). It has two parts:

- a **Chrome extension** (Manifest V3, TypeScript), and
- a **FastAPI backend** (Python) that runs on the user's own computer and calls Google Gemini.

There is no Aurelium server, no database and no user account. Each pilot user runs their own backend with their own Gemini key.

---

## Data flow

```
 Browser (youtube.com/shorts)                               User's computer                Google
┌──────────────────────────────────────────────┐        ┌───────────────────────┐      ┌──────────────┐
│ Content script                               │        │ FastAPI backend       │      │ Gemini API   │
│  - detects a new Short                       │        │ 127.0.0.1:8787        │      │ gemini-3.1-  │
│  - reads title, description, audio-track     │        │                       │      │ flash-lite   │
│    name, visible top comments (text only)    │        │ POST /api/analyze     │      │              │
│  - spots "Sponsored" label (ad → not counted)│        │  validate, pace       │─────▶│ rubric +     │
│        │ CONTENT_DETECTED                    │        │  (14/min), call       │      │ JSON schema  │
│        ▼                                     │  text  │  Gemini, validate     │◀─────│ temperature 0│
│ Service worker                               │ ≤2,000 │  JSON                 │      └──────────────┘
│  - dedup (hashed keys), request cap          │ chars  │                       │
│  - POST text ────────────────────────────────┼───────▶│                       │
│  - receive ContentFeatures ◀─────────────────┼────────│  ContentFeatures      │
│  - 429 → in-memory retry queue               │        │                       │
│  - append numbers to dailyLog_YYYY-MM-DD     │        │ POST /api/summary     │
│  - heads-up rule → SHOW_HEADS_UP             │        │  build_facts → Gemini │
│        │                                     │        │  rewords → post-check,│
│        ▼                                     │        │  or template          │
│ Popup · Feed report · Heads-up card          │◀───────│                       │
│  (read chrome.storage, compute with          │        └───────────────────────┘
│   metrics.ts)                                │
└──────────────────────────────────────────────┘
```

Step by step:

1. **Content script** (`content/content.ts`, `content/adapters/youtube-shorts.ts`) notices a new Short through URL checks and a MutationObserver with a short debounce. It reads the title, the description, the audio-track name and up to 5 visible top comments. If the Short carries YouTube's "Sponsored" label it sends no text, only a flag. It sends at most one message every 2 seconds.
2. **Service worker** (`background/service-worker.ts`) drops duplicates (it compares hashed keys, never raw IDs or text), joins the text into one string of at most 2,000 characters, and posts it to the backend.
3. **Backend** (`backend/src`) checks the request, waits for a free rate-limit slot, and calls Gemini with the rubric in `providers/prompt.py`. Gemini must answer in the JSON shape set by the response schema. The backend validates the JSON (out-of-range numbers are clamped, unknown themes dropped), drops any evidence phrase that shares 3 or more consecutive words with the input text, and returns it.
4. **Service worker** stores only the derived numbers for that Short (Gemini's evidence phrases are used in memory only and are not stored), updates the session, and checks the heads-up rule. A Test mode result (`model === "mock"`) updates the live session, so the popup and heads-up card still work offline, but it is **never written** to the daily log. A Short that cannot be analyzed is recorded only as a session count ("Couldn't analyze"), never in the log.
5. **Popup, Feed report and heads-up card** read the stored numbers and compute everything they show through the shared functions in `session/metrics.ts`.

---

## Extension components

| Component | Job | Can read | Cannot read |
|---|---|---|---|
| Content script | Detect Shorts, read visible text, show the heads-up card | Visible page text | Extension storage (only via messages) |
| Service worker | Message router, backend calls, duplicate check, retry queue, Short statuses (Waiting, Couldn't analyze), daily log, session, heads-up rule and Preview card | Extension storage, messages | The page |
| Popup | This session (incl. Waiting / Couldn't analyze / Not enough information), monitoring on/off, heads-up setting, Preview card, Start new session | Extension storage, messages, `/health` | The page |
| Feed report (`dashboard/`) | Today (Test mode banner, today's count and note, AI summary, Today at a glance, category rows), This session, Last 7 days, Details, Delete my data | Extension storage, `/api/summary`, `/health` (once per render, 3 s timeout; only to show the Test mode banner) | The page |
| Backend | Rate one Short; write the daily summary | Request body only | Browser, storage, page |
| Gemini API | Return JSON for the text it is given | Text sent by the backend | Everything else |

### Message types

Defined in `extension/src/types/index.ts`:

| Message | From → To | Purpose |
|---|---|---|
| `CONTENT_DETECTED` | content script → service worker | Text, fingerprint, sponsored flag, audio-track name, top comments of one Short. The text is never stored. |
| `SESSION_SNAPSHOT_REQUEST` / `SESSION_SNAPSHOT` | popup or Feed report ↔ service worker | Current session counts (including `waitingCount` = Shorts in the retry queue and `missedCount` = Couldn't analyze), Feed mix, comparison, heads-up state. |
| `SET_MONITORING` | popup → service worker → YouTube tabs | Turn monitoring on or off. |
| `CLEAR_SESSION` | popup → service worker | **Start new session** button: new session count; drops the retry queue and the Couldn't-analyze keys. Keeps the duplicate-check keys, so today's report never counts a Short twice. |
| `DELETE_ALL_DATA` | Feed report → service worker | Delete all daily logs, cached summaries and session data, including the duplicate-check keys (the logs are gone, so analyzing a Short again is correct). |
| `PREVIEW_HEADS_UP` | popup → service worker | **Preview card** button: show a sample card on the active YouTube Shorts tab. Nothing is recorded. |
| `SHOW_HEADS_UP` | service worker → content script | Show the heads-up card with a count. `preview: true` marks the Preview card (sample `heavy`, 6 of 10), which carries the tag "Preview — not based on your feed". |
| `HEADS_UP_RESPONSE` | content script → service worker | "See my feed summary", "OK" or "Not this session". Ignored for a Preview card. |
| `OPEN_REPORT` | popup → service worker | Open the Feed report. |

### Storage keys

**`chrome.storage.local`** (kept on disk in this browser):

| Key | Contents | Kept |
|---|---|---|
| `dailyLog_YYYY-MM-DD` | One entry per Short for that **local** calendar day: timestamp, session id, ad flag, `insufficientContext` flag, 7 category scores, intensity, themes, model, prompt version. No titles, captions, comments, video IDs or evidence phrases (older entries that still had an evidence field are stripped during cleanup). Test mode results are never written; startup cleanup removes any older Test mode entries (`model === "mock"`) and drops a day key left empty. | 30 days |
| `aurSummary_YYYY-MM-DD` | Cached daily summary text for that day and the count it was made from. | 30 days |
| `aur_settings` | `enabled`, `headsUp` (off / rare / normal), `backendUrl`. | Until changed |

**`chrome.storage.session`** (memory only, cleared when the browser closes or the extension is reloaded or updated):

| Key | Contents |
|---|---|
| `aurSession` | Current session state (counts including Couldn't analyze, scores in order, heads-up state), so a restarted service worker can continue. |
| `aurSeen` | Hashed dedup keys of finished Shorts (16 hex characters each; not reversible to IDs or text). Kept on Start new session; cleared by Delete my data. |
| `aurMissed` | Hashed keys (same format) of Shorts that ended as Couldn't analyze, so each is counted once and leaves that count if it is later analyzed. Cleared on Start new session and Delete my data. |
| `aurLastResult` | What happened to the last Short (analyzed, ad, duplicate, waiting, couldn't analyze, not enough information, ...). |
| `swLastPing` | Keep-alive timestamp. |

Shorts waiting in the retry queue live only in the service worker's memory, never in storage.

---

## Metrics

All counting rules live in one file, `extension/src/session/metrics.ts`, so the popup, Feed report and heads-up card always agree.

- **Clearly present:** a category's score is 0.5 or more. This is the midpoint between the rubric anchors "a hint" (0.3) and "clearly present" (0.6).
- **Heavier content:** a Short where any of Stress & pressure, Comparison & envy, Anger & conflict, Sadness & loneliness or Fear & doom is clearly present. **Lighter content:** Uplifting & funny and Learning.
- **Countable Shorts:** analyzed Shorts only. Ads and "Not enough information" Shorts are counted separately and left out of shares. Test mode entries (`model === "mock"`, `isTestEntry()`) are ignored by every count, share, theme, hourly and 7-day figure, even if one were in storage. Waiting and Couldn't analyze Shorts are never in the log.
- **Counting rule (duplicates):** within one browser session each Short is counted once in the day's report: the service worker keeps hashed keys of finished Shorts (`aurSeen`) and **Start new session** does not clear them. Known limitation: `chrome.storage.session` is empty after a browser or extension restart, so a Short that YouTube shows again can then be counted again. Fixing this would need new persistent storage, so it is documented, not changed.
- **Shares:** for each category, the number of countable Shorts where it is clearly present, divided by all countable Shorts. Shown as "31 of 82 · 38%". Below 20 Shorts only the count is shown ("3 of 9").
- **Heavier share:** heavier Shorts divided by countable Shorts.
- **Feed mix:** mostly light (heavier share under 25%), mixed (25-50%), mostly heavy (over 50%). Shown from 20 Shorts.
- **Session:** a session ends after 10 minutes without a new Short. **Session comparison** looks at the first and last part of a session (halves of 5 when there are 10-19 Shorts, first 10 vs last 10 from 20 Shorts) and reports the heavier category whose count changed most, in counts.
- **Today at a glance** (`insightFacts`): the code computes the lines Most common heavier category · Compared with the 7 days before today · What changed most · Main themes · Lighter content. The backend computes the same facts (`build_facts`) for the AI summary, with the same rules:
  - **Most common heavier category:** for each heavier category, the number of today's analyzed Shorts (no ads, no Not enough information, no Test mode entries) with a score of 0.5 or more; one Short can count in several categories. The winner is the heavier category with the highest count above 0. **Ties:** all tied categories are named in the fixed order stress, comparison, anger, sadness, fear (`largest.tied`; `key` = `tied[0]`; backend `top_heavy` = first tied key), e.g. "Stress or pressure and fear or doom content were tied: each in 3 of today's 9 Shorts." No heavier category above 0: "None of today's N Shorts clearly contained heavier content." Under 20 analyzed Shorts: counts only.
  - **Compared with the 7 days before today:** the winner's share today vs the pooled 7 local days before today (today excluded); when tied, heavier content overall. This period has one name everywhere (`PAST_PERIOD` in `dashboard.ts` and `summarize.py`); the **Last 7 days** panel is a different window that includes today, and its table labels both of its windows with dates.
  - **What changed most:** the category (any of 7) whose share moved most vs the 7 days before today, if by at least 10 whole percentage points (ties: fixed category order). Needs 20 analyzed Shorts today and past data.
- **Short statuses** (popup and Feed report): Analyzed · Waiting (in the retry queue) · Couldn't analyze (final backend error or offline, timeout after its one retry, request cap reached, dropped from the queue by age or overflow, or queue dropped by Pause monitoring) · Not enough information · ads not counted. Only analyzed Shorts are in any number. A Couldn't analyze Short that is later analyzed leaves that count (`resolveMissed`). Start new session and Delete my data reset these counts with the session.
- **Heads-up rule:** when at least 6 of the last 10 analyzed Shorts are heavier content, the card names the most frequent heavier category (or "heavier content" if no single category reaches 6), for example "Heads-up: 6 of your last 10 analyzed Shorts were fear or doom content". It respects the user's setting (Off, Rare = at most 1 per session, Normal = at most 2), keeps at least 10 minutes between cards, and closes by itself after about 12 seconds. "Not this session" mutes it for the session.
- **Heads-up delivery:** if `chrome.tabs.sendMessage` fails (for example, the content script is missing after an extension reload), the service worker injects `content/content.js` once with `chrome.scripting.executeScript` and retries once; if that also fails, the heads-up state is left unchanged.
- **Preview card:** `PREVIEW_HEADS_UP` makes the service worker send `SHOW_HEADS_UP` with `{ key: "heavy", count: 6, window: 10, preview: true }` to the active tab if it is a YouTube Shorts tab. Nothing is recorded: no change to the session, the card limits or the report, and responses to a preview card are ignored. Otherwise the popup says "Open a YouTube Shorts tab to preview the card".

There are no weights and no composite score: **we count, we do not weigh.**

---

## Backend endpoints

| Endpoint | Input | Output |
|---|---|---|
| `GET /health` | – | `status`, provider (`gemini` or `mock`), model, prompt version, app version. Never keys. |
| `POST /api/analyze` | `{ "text": "...", "source": "youtube_shorts" }`, text 1-2,000 characters, body at most 16 KB | `ContentFeatures`: 7 category scores (0-1), intensity, sentiment, up to 2 themes, evidence (dropped if it copies 3+ consecutive words of the input; not stored by the extension), isPromotional, language, insufficientContext, model, promptVersion. |
| `POST /api/summary` | Aggregate numbers for one day only (counts, heavier count, 7-day shares, top themes). Unknown fields are rejected, so no title or comment can be sent by mistake. | `summary` (at most 3 content sentences, then "This describes your feed, not your mental health."), `source` (`gemini` or `template`), `model`. |

**Who may call the API.** CORS answers only `chrome-extension://<32 letters a-p>` origins. Because CORS does not stop a web page from *sending* a simple request, `server.py` also refuses (403) any `POST /api/*` whose `Origin` is not the extension's, before any route or Gemini call runs, and accepts only `Content-Type: application/json` (415 otherwise). Requests with no `Origin` (curl, scripts, tests) are allowed. `AUR_EXTENSION_ID` in `.env` can pin one extension ID.

### The facts-only summary

The daily summary is designed so the model cannot invent claims about the user. The code decides what is true; Gemini only rewords (`backend/src/services/summarize.py`).

1. The **extension's code** sends only aggregate numbers (counts, heavier count, 7-day shares, top themes). No text from any Short is included, and unknown fields are rejected.
2. **`build_facts`** turns those numbers into a fixed list of verified facts (wording and numbers), for example the most common heavier category (all tied categories when there is a tie), the comparison with the 7 days before today and the most common themes. The post-check accepts the tie words "tied" and "each".
3. **Gemini rewords the facts** at temperature 0 with a strict system prompt: use only the given facts, describe content not the person, no explanations, no causes, no predictions, no advice, at most 60 words.
4. A **post-check** rejects the reply if it:
   - contains any number that is not in the facts;
   - uses second-person words ("you", "your", ...) outside "your feed" or "your Shorts";
   - names the comparison period other than "the 7 days before today" (for example "last week", "past 7 days");
   - says "watched", "viewed" or "seen" (the extension knows a Short appeared, not that it was watched);
   - explains or claims a cause ("because", "due to", "seems", "suggests", "reflects", "indicates", "makes", "causes", "leads to", "affects", ...);
   - predicts or advises ("will ... you", "might ... you", "you should", "try", "consider", "take a break");
   - says "most", "mostly" or "majority" (except "most common");
   - uses a banned clinical or judgement word (for example "depression", "anxiety", "addict", "toxic", "harmful", "trauma", "alarming", "worrying");
   - is longer than 60 words or 3 sentences.
5. A rejected reply, a rate limit, a timeout (8 s, one attempt) or an error falls back to a **template** written in code from the same facts. If the backend cannot be reached at all, the Feed report builds a local template.
6. The summary call **never waits for a rate-limit slot**: it uses a slot only if one is free right now, otherwise it uses the template. So it never delays the rating of Shorts.
7. The code, not the model, appends the fixed disclaimer.

### Providers

- `GEMINI_API_KEY` set → **Gemini** through the google-genai SDK. Classification uses temperature 0 and a response schema.
- No key → **Test mode** (mock provider, `/health` shows `provider: "mock"`): placeholder scores, for development and offline demos. The popup shows "Test mode: placeholder scores, not saved to your report" and the Feed report shows a banner. Results have `model === "mock"` and are never saved to the report. After adding or removing the key, restart the backend and press **Start new session**.

---

## Rate limiting and the retry queue

The free Gemini tier allows about 15 requests per minute per key.

**Backend** (`providers/rate_limit.py`):
- A sliding 60-second window allows at most `GEMINI_RPM` calls (default 14). `/api/analyze` and `/api/summary` share it, but the summary only takes a slot that is free right now and never waits.
- If the window is full, an `/api/analyze` request waits for a slot for up to `GEMINI_MAX_WAIT_S` (default 10 s). Otherwise it gets HTTP 429 with a `Retry-After` header.
- If Gemini itself answers 429, the backend reads Gemini's retry delay and makes no new calls until it has passed.
- A Gemini call that hangs is given 9 seconds and retried once.

**Extension** (service worker):
- On HTTP 429 the Short goes into an **in-memory retry queue** (at most 8 Shorts, each for at most 3 minutes) and is retried after the `Retry-After` time (1-120 s, default 20 s). The popup shows "Waiting · will retry in Ns" and the number of waiting Shorts. A Short dropped by age or overflow, or because monitoring was paused, becomes "Couldn't analyze".
- On a backend timeout (HTTP 504) the Short is re-queued once after 5 seconds.
- A keep-alive alarm every 30 seconds also drains the queue, because timers do not survive a suspended service worker.
- At most 200 backend requests are made per session; Shorts after that become "Couldn't analyze".

---

## Error handling

| Situation | What happens |
|---|---|
| Backend not running | The popup shows the backend as offline and the last Short as "Couldn't analyze · backend offline". It is added once to the Couldn't analyze count and is tried again if it appears again. |
| Body too large / invalid JSON / invalid fields | HTTP 413 or 422. The error never echoes the submitted text. |
| Gemini returns broken JSON | One repair attempt (strip code fences, take the JSON object). If that fails: HTTP 502. |
| Gemini error | HTTP 502. Logs contain only the status code and error class, never content or keys. |
| Gemini too slow | HTTP 504 after one retry; the extension re-queues once. |
| Rate limit | HTTP 429 with `Retry-After`; the extension queues and retries. |
| Text is meaningless (e.g. only "YouTube" or hashtags) | Gemini sets `insufficientContext`; the Short is shown as "Not enough information", not in shares. |
| Sponsored Short or promotional content | Counted as an ad, not analyzed for categories, not in shares. |
| Backend in Test mode (no Gemini key) | Placeholder scores; popup badge and Feed report banner; nothing saved to the report. |
| Summary fails or is rejected | Template summary. |
| Malformed backend response | The extension validates and clamps every field before storing. |

Debug logging of titles, captions, comments and model replies is **off** by default and only turns on with `AUR_DEBUG=1` in `backend/.env`.

---

## What was removed, and why

| Removed | Why |
|---|---|
| **Whisper speech-to-text (audio transcripts)** | YouTube exposes no downloadable audio for Shorts in the browser (0 of 8 real Shorts in our test), so it never ran. All "audio" claims were dropped. |
| **Instagram Reels support** | Removed to focus on one platform and keep the scope honest for a one-semester MVP. |
| **Second LLM provider (DeepSeek)** | Removed by team decision: one provider (Gemini) is simpler to explain, test and pace. |
| **Composite "impact score"** | It used arbitrary weights, mixed up categories, and could not be explained or checked. It was replaced by counts of Shorts per category, the heavier share and the Feed mix label. |
| **New Tab override, break timers, blocking buttons** | Out of scope for a tool that describes the feed; the heads-up card is the only prompt. |

No trained or fine-tuned model is part of the system. The only AI is the Gemini call with a written rubric.

## Future work (not built)

- Video-frame and audio understanding through Gemini's native video input.
- A comparison with human raters.
- A longer pilot.
- On-device models, so no text leaves the computer.
