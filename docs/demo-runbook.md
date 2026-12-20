# Demo runbook — Aurelium AI ✦ (v0.2.1)

For the presenter of the live demo. Every live step has a fallback. Setup details: [README](../README.md).

## T-1 day

1. **Backend.** Double-click `Start Aurelium AI.bat`, then open <http://127.0.0.1:8787/health>. Expect `"status": "ok"`, `"provider": "gemini"`, `"model": "gemini-3.1-flash-lite"`. `"provider": "mock"` means no Gemini key (Test mode).
2. **Extension.** `chrome://extensions` → **Reload** Aurelium AI, then **refresh the YouTube tab** (a tab opened before the reload has no content script).
3. **Choose the report state** (decide once, tell the team):
   - **Clean report:** Feed report → **Delete my data** → "Click again to delete all Aurelium data". The report fills live during the demo.
   - **Pre-recorded day:** on the demo day, before the session, scroll at least 20 Shorts with Gemini on (percentages and Feed mix show from 20). Reports are per local day; earlier days appear only under Last 7 days. Do **not** press Delete my data afterwards.
4. **Popup:** monitoring on, **Heads-up cards: Normal**. Press **Preview card** once on a Shorts tab to rehearse it.
5. **Backup material** (saved locally, works offline): screenshots of the popup, the Feed report (Today at a glance) and the heads-up card, plus a 60-90 s screen recording of the whole flow.
6. **Quota.** Free tier: about 15 requests per minute per key. Do not use the demo key for other tests in the hour before.

## T-30 min

- [ ] Backend window open; `/health` shows `"provider": "gemini"`.
- [ ] Extension reloaded **and** YouTube Shorts tab refreshed.
- [ ] Popup: backend online, no Test mode badge, Heads-up cards: Normal.
- [ ] Scroll 2-3 Shorts: the last Short shows "Analyzed ✓".
- [ ] **Preview card** shows the card with the tag "Preview — not based on your feed". Close it.
- [ ] **Start new session**, so the live count starts at 0 (today's report keeps everything already counted).
- [ ] No extension reloads from now on (see Recovery). System notifications off; backup material open in another window.

## Live (about 3 minutes)

1. **Scroll** Shorts at a normal pace (one every 5-10 seconds). Open the popup: "Shorts analyzed" goes up; point at the top categories and the last Short's status.
2. **Gaps are expected.** If "Waiting" or "Couldn't analyze" appears, say: *"Only analyzed Shorts are counted. Waiting means the free AI limit was reached and the extension retries by itself."*
3. **Heads-up card, said out loud:** *"The card appears only when 6 of the last 10 analyzed Shorts are heavier content. In a typical feed here that is rare: in our 19 December sample, heavier content was clearly present in only 4 of 44 Shorts. So I will show the card with the Preview button."* Press **Preview card** and point at the tag "Preview — not based on your feed"; nothing is recorded. If a real card appears on its own, show it and say that it is a real one.
4. **Feed report:** "N Shorts analyzed today" and the note under it → AI summary → **Today at a glance** (Most common heavier category, Compared with the 7 days before today, What changed most) → category rows. Read the disclaimer: *"This describes your feed, not your mental health."*

## Recovery

**Fallback order: live → Preview card → screenshots / backup recording.** Spend at most 30 seconds on a fix, then move down one step.

| Symptom | Do this | Say |
|---|---|---|
| "Couldn't analyze · backend offline" | Check the backend window; restart the `.bat`; check `/health`. | "The local backend stopped; it is restarting." |
| "Shorts analyzed" does not go up | Monitoring on? Shorts tab refreshed after a reload? Waiting line shown → slow down, it retries. | "Only analyzed Shorts are counted." |
| Preview card does not show | Click into the Shorts tab, reopen the popup, press again ("Open a YouTube Shorts tab to preview the card" means the wrong tab was active). Still nothing: refresh the Shorts tab once, then use screenshots. | — |
| No internet / Gemini down | **Test mode:** close the backend, put `#` before `GEMINI_API_KEY` in `backend\.env`, start it again (`/health` shows `mock`), press **Start new session**. Remove the `#` afterwards. | "This is Test mode: placeholder scores. The popup and heads-up card work, but nothing is saved to the report." |
| Feed report empty | Test mode results are never saved; show the popup session instead, or the screenshots. | "The report only contains analyzed Shorts." |

The Preview card needs only the extension and a Shorts tab, not the backend or Gemini. Avoid reloading the extension: the duplicate check is emptied (a Short shown again can count again) and the tab must be refreshed.

## What never to say

- "accurate", "accuracy", "X% correct", "validated" → say "the two models agreed", "consistent".
- Diagnosis, mood, anxiety, depression, addiction, "made you feel", "harmful" → say "contained", "heavier content".
- "you watched", "your viewing" → say "appeared in your feed", "analyzed Shorts".
- Never present the Preview card as a real detection, and never claim video or audio analysis.
