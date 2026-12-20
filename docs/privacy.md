# Privacy — Aurelium AI ✦ (v0.2.1)

Aurelium AI describes the emotional mix of the YouTube Shorts that appear in your feed. This page explains, in plain words, what it reads, where that text goes, and what it keeps.

*This describes your feed, not your mental health.*

---

## What the extension reads

Only on `youtube.com/shorts`, and only text that is visible on the page:

- the Short's **title**,
- its **description**,
- the **audio-track name** (for example "original sound" or a song title),
- up to 5 **visible top comments** (text only, without usernames),
- whether YouTube marks the Short as **"Sponsored"**.

It does **not** read:

- video frames, images, audio or speech,
- your YouTube account, name, subscriptions or YouTube history,
- whether, or for how long, you look at a Short (it only knows that a Short appeared in your feed),
- private messages, cookies, passwords or any other website.

## Where the text goes

```
your browser  ──▶  backend on your own computer (127.0.0.1:8787)  ──▶  Google Gemini API
```

1. The extension sends the text of one Short (at most 2,000 characters) to the backend that runs **on your own computer**.
2. The backend sends that text to the **Google Gemini API** with your own API key, and gets back numbers and short labels. Gemini also returns a short evidence phrase in its own words for each clear category; the backend drops any phrase that copies 3 or more consecutive words of the Short's text, and the extension does not store these phrases.
3. The backend does not save the text. It is used for the one request and then dropped.

There is **no Aurelium server**. The project team never receives your data.

Only the Aurelium extension can use the backend from your browser. Requests from websites are refused before anything is sent to Gemini, so another page you have open cannot use your key.

**Google's terms apply to the text sent to Gemini.** The free tier of the Gemini API has different data terms from the paid tier. On the free tier, Google may use submitted content to improve its products. Please read Google's current [Gemini API terms](https://ai.google.dev/gemini-api/terms) and [privacy policy](https://policies.google.com/privacy) before you use Aurelium AI with a free key.

For the daily summary, the backend sends Gemini **only facts computed by the code from numbers** (counts, shares, top theme names). No title, description or comment is part of that request. Gemini only rewords those facts, and a check in the code rejects any reply that adds numbers or talks about you rather than your feed; then a template is used instead.

## What is stored, where, and for how long

Everything is stored **in your browser** (`chrome.storage`), on your computer.

| What | Where | How long |
|---|---|---|
| Per-Short numbers: 7 category scores, intensity, up to 2 themes, time, session id, ad and "Not enough information" flags, model and prompt version | `chrome.storage.local`, under one key per local day (`dailyLog_YYYY-MM-DD`) | 30 days, then deleted automatically |
| Daily summary text | `chrome.storage.local` (`aurSummary_YYYY-MM-DD`) | 30 days |
| Settings (on/off, heads-up setting, backend address) | `chrome.storage.local` (`aur_settings`) | Until you change or remove them |
| Current session (counts, including Waiting and Couldn't analyze), last-Short status, hashed duplicate-check keys (`aurSeen`), hashed keys of Shorts that couldn't be analyzed (`aurMissed`) | `chrome.storage.session` (memory) | Until the browser closes or the extension restarts |
| Shorts waiting to be retried after a rate limit | Service-worker memory only | At most 3 minutes |

**Version 0.2.1 adds no new stored data.** The "Couldn't analyze" count uses short one-way hashed keys kept in `chrome.storage.session`, exactly like the duplicate-check keys: memory only, not reversible to video IDs or text, and cleared on **Start new session**, **Delete my data** and browser close. The **Preview card** stores nothing. **Test mode** placeholder results are never saved to your report.

## What is never stored

- Titles, descriptions, captions or comments.
- Gemini's evidence phrases (used in memory only, then dropped).
- Video IDs or links. (Duplicate checks use short one-way hashes.)
- Your name, account or any identifier other than a random session id.
- Your mood, feelings or any judgement about you. The extension never estimates these.

## No accounts, no tracking

- No sign-up and no login.
- No analytics, telemetry or advertising code.
- No data is shared with the project team.

## Logging

The backend writes a short technical log in its window (for example "request OK", status codes). By default it **never logs titles, captions, comments or Gemini's replies**. Content is logged only if you set `AUR_DEBUG=1` in `backend/.env`, which is meant for local debugging only. Leave it at `0`.

Your Gemini key stays in `backend/.env` on your computer. It is never put in the extension and never logged.

## The AI consistency study

The one-time AI consistency study (see [consistency-study.md](consistency-study.md)) did **not** use any pilot user's data. Its 46 Short texts were collected on 19 Dec 2026 from a non-signed-in browser on the developer's own computer. Those texts are kept in `backend/evaluation/inputs.json`, which is kept out of git, and the published report contains no input text.

## Your controls

- **Monitoring on/off** in the popup stops all reading and sending.
- **Heads-up card:** Off, Rare or Normal in the popup. **Preview card** shows a sample card and records nothing.
- **Start new session** in the popup starts a new count for this session. It does not delete today's report; use Delete my data for that.
- **Delete my data** on the Feed report removes all daily logs, summaries and session data at once.
- **Uninstall** the extension to remove everything, including settings.
- **Stop the backend** by closing its window. Nothing is sent to Gemini while it is closed.

## Sponsored Shorts

When YouTube marks a Short as "Sponsored", the extension sends **no text** to the backend. It only adds one to "ads not counted". Shorts that Gemini flags as promotional are also counted as ads and left out of the category numbers.

## Not a medical device

Aurelium AI describes the content of Shorts. It does not measure your mood or emotional state, does not detect anxiety, depression or addiction, and does not diagnose or treat any condition. If you are worried about your wellbeing, please talk to someone you trust or a health professional.
