# Aurelium AI ✦ — Presentation & Defense Guide
### *See the emotional mix of your YouTube Shorts feed*
**Group 13 · Department of Software Engineering · University MVP (v0.2.1)**

---

## 1. Positioning (read this first)

### What Aurelium AI is
A Chrome extension plus a small backend on the user's own computer. It measures the **emotional characteristics of the YouTube Shorts that appear in a person's feed**:

- **Content exposure**: how many Shorts contained each category ("31 of 82 Shorts").
- **Recurring themes**: up to 2 themes per Short, from a fixed list of 20.
- **Content composition**: the share of heavier vs lighter content (Feed mix).
- **Session trends**: the first part of a session compared with the last.

### What it does not do
It does **not** measure or detect mood, emotional state, anxiety, depression, addiction or any other condition. It makes no diagnosis. It makes no claim about psychological effects, and it does not claim that Shorts cause anything. Every report ends with the fixed disclaimer:

> **"This describes your feed, not your mental health."**

### The positioning rule for the whole defense
Talk about the **content**, never about the **viewer's mind**.

| ✅ Say | ❌ Never say |
| :--- | :--- |
| "31 of your 82 Shorts **contained** comparison & envy content." | "These Shorts **made you feel** envious." |
| "Aurelium shows the emotional **mix of your feed**." | "Aurelium shows how Shorts affect your mind." |
| "A category is **clearly present** from 0.5." | "The Short has a 0.9 envy score, so it's harmful." |
| "Gemini and Claude chose the **same dominant category** for 84% of Shorts." | "Gemini is 84% (or 96%) correct." |
| "Video understanding is **future work, not built**." | "Aurelium analyses video and audio." |
| "82 Shorts **appeared in your feed and were analyzed**." | "You watched 82 videos." |
| "Here is the **Preview card**, a sample tagged 'not based on your feed'." | Presenting the Preview card as a real detection. |

**Alex**, the character in the deck, scrolls Shorts. Aurelium shows the emotional mix of **what appeared in Alex's feed**, never Alex's mind or mood.

---

## 2. Visual language

| Dimension | Specification |
| :--- | :--- |
| Canvas | Deep charcoal `#0B0F17` with a faint grid and two ambient glows |
| Panels | Frosted glass `rgba(245,247,250,0.035)` with 1 px borders |
| AI signal | Electric cyan `#00D9FF`: pipeline, lens, lighter content |
| Heavier content | Warm amber `#FFB547`: the five heavier categories, limitations |
| Privacy / disclaimer | Emerald `#10B981` |
| Typography | System display stack (SF Pro / Inter / Helvetica Neue); monospace labels |
| Visual anchor | **The Aurelium Lens**: a circular optical ring (title, rubric demo, closing) |
| Character | **Alex**: a student who scrolls Shorts between classes |

The deck is a single self-contained file (`index.html`): no external scripts or fonts.

---

## 3. Controls

| Key | Action |
| :--- | :--- |
| `→` / `Space` / `PageDown` | Next slide |
| `←` / `PageUp` | Previous slide |
| `F` | Toggle fullscreen |
| `S` | Speaker-notes drawer (script for the current slide) |
| `O` / `Esc` | Overview grid: jump to any slide during Q&A |
| `Ctrl + P` / `Cmd + P` | Print / export to a 16:9 PDF (one slide per page) |

Interactive buttons: **▶ Rate a sample Short** (slide 4; also plays automatically when the slide opens) and **▶ Next Short & Scan** (slide 7).

---

## 4. Slide list (11 slides, about 12 minutes)

| # | Slide | Time |
| :--- | :--- | :--- |
| 1 | Aurelium AI ✦: title | 0:45 |
| 2 | The problem & positioning | 1:00 |
| 3 | How it works (real pipeline) | 1:30 |
| 4 | The rubric (7 categories, 0.5 rule) | 1:45 |
| 5 | Built for mixed-language feeds | 1:00 |
| 6 | Architecture & measured performance | 1:15 |
| 7 | What the user sees (then the live demo, section 6) | 1:30 + 3:00 |
| 8 | Safety by design | 1:15 |
| 9 | AI consistency study | 1:15 |
| 10 | Limitations & future work | 1:00 |
| 11 | Closing | 0:30 |

---

## 5. Slide-by-slide script

### Slide 1 — Aurelium AI ✦
- **Objective:** Introduce the project and set the boundary in the first minute.
- **Visual:** Title and tagline, Alex with a phone under the Aurelium Lens, three floating count cards (Comparison & envy 31 of 82, Uplifting & funny 24 of 82, Learning 18 of 82; labelled "illustrative counts").
- **Spoken script:**
  > "Respected professors and colleagues, we are Group 13 from the Department of Software Engineering. Our project is **Aurelium AI**: a Chrome extension that shows the emotional mix of your YouTube Shorts feed.
  > Meet Alex. Alex scrolls Shorts between classes. Aurelium reads the text of each Short that appears in Alex's feed and rates it against seven content categories. At the end of the day Alex can see, for example, that 31 of 82 Shorts contained comparison and envy content.
  > One boundary from the start: Aurelium describes the *content* in Alex's feed. It does not measure Alex's mood, it makes no diagnosis, and it does not claim that Shorts cause anything."
- **Talking points:** It is a university MVP, not a commercial product. The numbers on this slide are illustrative.

### Slide 2 — The problem
- **Objective:** Show why a content-level summary is useful, and state the positioning clearly.
- **Visual:** Phone "x-ray": five titles on the left; on the right, the category that is clearly present for each. Positioning panel: *Measures / Does not measure*.
- **Spoken script:**
  > "A Shorts feed is a mix: luxury tours, hustle advice, alarming news, explainers, funny clips. Each Short arrives on its own, so people rarely see the whole mix or notice what keeps coming back.
  > On the left is what Alex sees: five titles. On the right is what Aurelium counts: for each Short, the category that is clearly present. Three of these five are heavier content.
  > Our positioning: Aurelium measures content exposure, recurring themes, content composition and session trends. It does not measure mood, emotional state, any condition, or psychological effects. Every report ends with 'This describes your feed, not your mental health.'"
- **Talking points:** The penthouse title is a real Gemini output; the other four titles are illustrative examples.

### Slide 3 — How it works
- **Objective:** Describe the real pipeline exactly, with no extra modalities.
- **Visual:** Four text inputs (title, description, audio-track name, visible comments) flow into Gemini; structured JSON comes out; a five-step strip runs underneath.
- **Spoken script:**
  > "This is the real pipeline. A content script on youtube.com/shorts reads four pieces of text YouTube already shows: the title, the description, the name of the audio track, and the visible top comments. It detects YouTube's 'Sponsored' label and does not analyze ads.
  > The service worker sends up to 2,000 characters of that text to a FastAPI backend on the user's own computer. The backend calls Google Gemini, model gemini-3.1-flash-lite, at temperature 0, with our written rubric. A response schema forces Gemini to return JSON: seven category scores from 0 to 1, intensity and sentiment, up to two themes from a fixed list of 20, a short evidence phrase, a promotional flag, the language, an insufficient-context flag, and the model and prompt version.
  > Only the numbers are stored, on the user's device. This is text only: no video frames and no audio analysis."
- **Talking points:** "Audio-track name" is the *name* of the sound (for example a song title), not the audio itself. Sponsored Shorts are counted separately and are not rated.

### Slide 4 — The rubric
- **Objective:** Explain the seven categories, the scale, and the single counting rule.
- **Visual:** Category list (5 heavier in amber, 2 lighter in cyan); scale bar with anchors and the dashed 0.5 line; **▶ Rate a sample Short** animates a real Gemini output.
- **Spoken script:**
  > "The core of the system is a written rubric with seven categories. Five are heavier content: stress and pressure, comparison and envy, anger and conflict, sadness and loneliness, fear and doom. Two are lighter: uplifting and funny, and learning. One tie-break rule: stress is about your own life, fear is about the world.
  > Gemini scores each category against fixed anchors: 0 absent, 0.3 a hint, 0.6 clearly present, 0.9 the main point. Our code then applies one rule: from 0.5 a category counts as clearly present, which is the midpoint between 'hint' and 'clearly present'. A Short is heavier content when any of the five heavier categories is clearly present.
  > *[Click ▶ Rate a sample Short.]* This is a real Gemini output. 'Billionaire's 80 million dollar penthouse tour, you will never afford this' gets comparison and envy 0.9, the main point, with the evidence 'expensive property shown as unattainable for the viewer'. It adds one to today's count. We count, we do not weigh: there are no weights and no composite score."
- **The 7 categories (exact definitions):**
  - **Stress & pressure:** worry or urgency about the viewer's own life (career, money, time, "99% fail", FOMO, hustle pressure).
  - **Comparison & envy:** wealth, looks, lifestyle or achievement shown as a standard to measure yourself against.
  - **Anger & conflict:** outrage, arguments, insults, hostility, rage bait, drama.
  - **Sadness & loneliness:** loss, grief, heartbreak, rejection, isolation.
  - **Fear & doom:** threats to the world or society: disasters, crime, alarming news, hopelessness.
  - **Uplifting & funny:** warm, funny, kind or inspiring.
  - **Learning:** teaches a fact, skill or explanation.

### Slide 5 — Built for mixed-language feeds
- **Objective:** Show that the rubric works beyond English, and state the limits of that claim honestly.
- **Visual:** Three Roman Urdu probe titles with their categories; the ambiguous "Allah maaf Karen" card in amber; "11 of 12" with 12 tiles (one dashed).
- **Spoken script:**
  > "Feeds in Pakistan are rarely English-only. We wrote a probe of 12 titles in Roman Urdu, Urdu script and Hindi script, each with the category we expected.
  > 'Ye log apni Lamborghini dikha rahe hain aur hum rickshaw mein' was rated comparison and envy. 'Karachi mein zalzala aane wala hai, scientists ki warning' was rated fear and doom. 'Dil toot gaya yaar' was rated sadness and loneliness. 11 of 12 matched.
  > The twelfth is 'Allah maaf Karen', 'May God forgive'. Gemini rated it uplifting and funny, reading it as religious content. Three words with no context are ambiguous, so we report it as the one that did not match. This was a small sanity check written by us, not a language benchmark."
- **Never say:** that "Allah maaf Karen" was rated Fear & doom. It was not.

### Slide 6 — Architecture & measured performance
- **Objective:** Show engineering credibility with measured numbers only.
- **Visual:** Four layers (Chrome extension → local FastAPI → Gemini → chrome.storage.local) and five measured-fact tiles.
- **Spoken script:**
  > "The architecture has four parts. The Chrome extension, Manifest V3 in TypeScript, has a content script, a service worker, a popup and the Feed report page. The local backend is FastAPI on 127.0.0.1, port 8787, with three endpoints: /api/analyze, /api/summary and /health. It paces calls to 14 per minute because Gemini's free tier allows about 15. Gemini is the only external service. Storage is chrome.storage.local: derived numbers only, never titles, comments or video IDs, deleted after 30 days, with a 'Delete my data' button. There are no accounts and no server of ours.
  > What we measured on real YouTube: 7 to 24 milliseconds of extension overhead per Short before the AI call; a Gemini call usually takes about 1 to 1.7 seconds; and in a real scrolling test, 23 of 26 Shorts were logged. Rate-limited Shorts are queued and retried. The project has about 280 automated tests."
- **Talking points:** Each pilot user uses their own free Gemini key (quota is per key). The model name and prompt version are stored with every rating.

### Slide 7 — What the user sees
- **Objective:** Show the real interface and that users only ever see counts.
- **Visual:** Chrome window with the popup and the heads-up card; **▶ Next Short & Scan** steps through four sample Shorts (session 18 → 21). Right: the Feed report (today's count, AI summary, Today at a glance, category rows). Labelled illustrative.
- **Spoken script:**
  > "This is an illustrative demo of the real screens. The popup shows this session: how many Shorts were analyzed, how many were heavier content, the Feed mix (mostly light, mixed or mostly heavy), the top categories as counts, and the last Short's status. *[Click ▶ Next Short & Scan.]* Notice that Feed mix only appears from 20 Shorts; below that we show counts only.
  > When 6 of the last 10 analyzed Shorts are heavier, a small, non-modal card appears in the corner: 'Heads-up: 7 of your last 10 analyzed Shorts were comparison or envy content.' It can be set to off, rare or normal, and it never blocks anything.
  > On the right is the Feed report: how many Shorts were analyzed today, the AI summary, which ends with 'This describes your feed, not your mental health', then 'Today at a glance' (the most common heavier category, the comparison with your past 7 days, what changed most), and the emotional mix as counts, '31 of 82, 38%', grouped into heavier and lighter content. Users never see raw scores."
- **Rules to mention if asked:** Feed mix = mostly light (< 25 % heavier), mixed (25–50 %), mostly heavy (> 50 %), shown from 20 Shorts. Percentages on the Feed report appear only from 20 Shorts. Today at a glance: Most common heavier category (all tied categories are named when there is a tie), Compared with your past 7 days, What changed most, Main themes, Lighter content. Only analyzed Shorts are counted. There is no break timer.
- **Then switch to the live demo** (section 6).

### Slide 8 — Safety by design
- **Objective:** Show how the AI summary is prevented from making claims about the user.
- **Visual:** Five-step summary pipeline; allowed vs blocked sentences; privacy grid. The filter is fully built and tested.
- **Spoken script:**
  > "An LLM writing about someone's day could easily overstep, so we constrained it. Our code computes the facts: counts, shares, and the comparison with the past seven days. Gemini only rewords those facts, at temperature 0, from aggregates; it never sees titles or comments. A filter then checks the reply. It falls back to a fixed template if the reply contains any number that is not in the facts, second-person feeling words, causal or explanatory words like 'because' or 'suggests', a prediction, advice, the word 'mostly', or a banned word such as 'anxiety' or 'toxic'. The template states the same facts. The disclaimer is added by code, not by the model.
  > For example, 'This content made you feel insecure' is blocked; '31 of today's 82 Shorts contained comparison and envy content' passes.
  > Privacy: everything stays in the browser, only derived numbers are kept, data is deleted after 30 days, and there are no accounts. The one thing that leaves the computer is a Short's text, which goes to Google Gemini under the user's own key."

### Slide 9 — AI consistency study
- **Objective:** Present the study with the exact wording rules.
- **Visual:** Method (4 steps, with both model names); one real disagreement (Short S12, Partial); six result tiles (dominant 84%, full agreement 77%, levels Full 34 · Partial 4 · Different 6, overall 96%, heavier 98%, theme overlap 77%); most common agreement/disagreement; the caveat box; and the line *"Consistency between two AI models — not accuracy, not ground truth."*
- **Source of every number:** `backend/evaluation/consistency_report.md` (run 19 Dec 2026).
- **Spoken script:**
  > "We asked one question: are Gemini's content classifications reasonably consistent with an independent LLM, Claude, given exactly the same text and the same category definitions?
  > On 19 December 2026 we collected 46 real Shorts from a Pakistan YouTube feed; both models flagged 2 as insufficient context, so 44 were compared. Gemini, gemini-3.1-flash-lite, and Claude Opus 5.5, as a blind rater, received identical text and identical definitions; Claude never saw Gemini's output. We compared, per category, whether both said 'clearly present' or both said 'not'.
  > The two models chose the same dominant category for 84% of Shorts, 37 of 44. In 34 of 44, 77%, they agreed on exactly the same set of categories: full agreement. 4 were partial and 6 were different. Overall category agreement was 96%, heavier-content agreement 98%, and theme overlap 77%. Most shared ratings were uplifting and funny (23) and learning (8). The most common disagreements were learning, or uplifting and funny, clear for Gemini only, 3 Shorts each.
  > One caveat, which is on the slide: heavier content was rare here, 4 of 44 Shorts, so most of the 96% is both models saying 'not present'. The dominant-category 84% and the full-agreement 77% are the informative numbers.
  > An example: Short S12. Gemini rated fear and doom plus stress and pressure; Claude rated fear and doom. That is a partial agreement: the ratings differ on whether the worry is about the world or the viewer's own life. We show both; we do not say which is right.
  > This is consistency between two AI models: not accuracy, and Claude is not ground truth. It suggests the rubric is read in a similar way by two independent models. It says nothing about effects on users."
- **Disagreement format:** `Short S12 · Gemini: Fear & doom + Stress & pressure · Claude: Fear & doom · Agreement: Partial · Reading: …`. Levels: Full (same set of clear categories), Partial (at least one in common), Different (none in common). Both ratings are shown side by side; neither is treated as correct.
- **Second example if asked:** Short S22: Gemini Learning ("explanation of a specific creative process") vs Claude Uplifting & funny ("playful creator stunt with pizza"), Different. The models weigh the same cues differently.
- **Never say:** "Gemini is 96% correct", "Claude confirmed Gemini", or that either model was right.
- **Users never see these statistics.** This is a development check only.

### Slide 10 — Limitations & future work
- **Objective:** State the limits before the panel does.
- **Spoken script:**
  > "We want to be clear about the limits. Aurelium reads title-level text only, not video frames and not speech, so a Short with a calm title and intense visuals is missed. Thin text gives thin ratings. The consistency study is small: 44 Shorts, one feed, one time, and heavier content was rare in it. LLM ratings can change when the model changes, which is why we store the model and prompt version with every rating. And our pilot was five people, friends and classmates: enough to test usability, not to make any claim about wellbeing or behaviour.
  > Future work, none of it built: video and audio understanding using Gemini's native video input; a human-rater comparison with the same rubric; a longer pilot with more users; and on-device models as a privacy option."

### Slide 11 — Closing
- **Objective:** End on the positioning, not on a claim.
- **Spoken script:**
  > "To summarise: Aurelium AI describes content, not people. It counts, it does not weigh. It keeps everything on the user's device. Aurelium AI shows what your feed contains, and leaves the meaning to you.
  > Thank you. We welcome your questions."

---

## 6. Live demo (after slide 7, about 3 minutes)

Full checklist, setup and recovery steps: [docs/demo-runbook.md](../docs/demo-runbook.md). Before going on stage: backend `/health` shows `"provider": "gemini"`, the extension was reloaded **and** the YouTube tab refreshed, Heads-up cards = **Normal**, **Preview card** tested once, **Start new session** pressed. Either the report was cleared with **Delete my data** the day before, or a pre-recorded day is kept.

**Fallback order: live → Preview card → screenshots / backup recording.** Spend at most 30 seconds on any fix.

1. **Scroll** at a normal pace (one Short every 5-10 seconds), then open the popup.
   > "Each Short that appears in the feed is sent as text to our local backend and rated by Gemini. 'Shorts analyzed' goes up, and the last Short shows its status."
   If a "Waiting" or "Couldn't analyze" line appears:
   > "Only analyzed Shorts are counted. Waiting means the free AI limit was reached; the extension retries by itself."
2. **Heads-up card: say it out loud, then use the Preview card.**
   > "The card appears only when 6 of the last 10 analyzed Shorts are heavier content. In a typical feed here that is rare: in our 19 December sample, heavier content was clearly present in only 4 of 44 Shorts. So I will show the card with the Preview button. It is tagged 'Preview — not based on your feed', and nothing is recorded."
   If a real card appears on its own, show it and say that it is a real one.
3. **Feed report:** today's count and the note under it, the AI summary, **Today at a glance**, the category rows.
   > "Everything here is a count of analyzed Shorts. And as always: this describes your feed, not your mental health."
4. **If offline:** the backend runs in **Test mode** (no Gemini key; steps in the runbook).
   > "This is Test mode: placeholder scores. The popup and heads-up card work, but nothing is saved to the report."

---

## 7. Faculty Q&A — honest answers

### What exactly does Aurelium measure?
> "The emotional characteristics of the content that appears in a person's feed: how many of the analyzed Shorts contained each of seven categories, the recurring themes, the share of heavier vs lighter content, and how a session changed from start to end. It measures the feed, not the person. It does not measure mood, emotional state or any condition, and it makes no claim about effects."

### Isn't this a mental-health tool?
> "No. There is no diagnosis and no assessment of the user. It is closer to a nutrition label for a feed: it describes what was in it. That is why every report ends with 'This describes your feed, not your mental health', and why the summary filter blocks any sentence about feelings or causes."

### Why Gemini?
> "Four practical reasons. It supports a response schema, so the output is always valid JSON in a fixed shape. It handles Roman Urdu, Urdu script and Hindi script, which our users' feeds contain. It is fast: about 1 to 1.7 seconds per call in our measurements. And it has a free tier that each pilot user can use with their own key. We run it at temperature 0 for repeatable ratings and store the model and prompt version with each rating."

### Why not train your own model?
> "There is no labelled dataset for these seven categories on mixed-language Shorts text, and building one would mean thousands of human labels, which was outside the scope of a semester MVP. A written rubric given to an LLM is transparent: anyone can read the definitions and anchors, and we can change them without retraining. The trade-off is dependence on an external model whose behaviour can change, which is why we version the prompt and model and ran the consistency study."

### Why does a category count from 0.5?
> "The rubric gives Gemini four anchors: 0 absent, 0.3 a hint, 0.6 clearly present, 0.9 the main point. 0.5 is the midpoint between 'hint' and 'clearly present', so a score counts only if it is closer to 'clearly present' than to 'hint'. In our live test calls Gemini answered on the anchors (0.6, 0.9), so any cut-off between about 0.31 and 0.6 gave the same counts. The rule is fixed and stated in the report. We do not combine categories with weights; we count, we do not weigh."

### What is "heavier content"?
> "A Short where any of the five heavier categories (stress and pressure, comparison and envy, anger and conflict, sadness and loneliness, fear and doom) is clearly present. It is a description of content, not a judgement that the content is bad or harmful."

### How do you stop the AI summary from saying something harmful?
> "The model never decides the facts. Code computes them from stored numbers. Gemini only rewords them, at temperature 0, and never sees titles or comments. The reply goes through a filter: any number that is not in the facts, second-person feeling words, causal or explanatory words such as 'because' or 'suggests', a prediction, advice, the word 'mostly', or a banned word such as 'anxiety' or 'toxic' sends it to a fixed template that states the same facts. The same happens if Gemini fails. The disclaimer is appended by code."

### How far does the multilingual claim go?
> "Only as far as our probe: 12 titles we wrote ourselves in Roman Urdu, Urdu script and Hindi script; 11 got the expected category. The twelfth, 'Allah maaf Karen', was rated uplifting and funny, read as religious content. It is ambiguous without context, so we count it as a miss. This is a sanity check, not a benchmark, and it does not show performance on every real feed."

### Why compare with Claude?
> "We needed an independent second reading of the same rubric that we could run honestly in the time we had. Claude Opus 5.5 is from a different company and was trained separately from Gemini. It received exactly the same text and the same seven definitions, and it never saw Gemini's output. If the rubric were vague, or Gemini's ratings arbitrary, two independent models would disagree often. Claude is a second reader, not a referee."

### What does the consistency study prove?
> "Only that two independent LLMs, given the same text and the same definitions, mostly read Shorts the same way. On 44 Shorts they chose the same dominant category for 84%, 37 of 44, and gave exactly the same set of categories for 77%, 34 of 44. That suggests the rubric is clear enough to be read consistently, and that Gemini's output is plausible rather than arbitrary. Overall category agreement was 96%, but heavier content was rare in this sample, 4 of 44 Shorts, so most of that 96% is both models saying 'not present'. The 84% and 77% are the informative numbers."

### What does it *not* prove?
> "It does not show that Gemini is correct; this is not accuracy. Claude is not ground truth; both are large language models and may share the same blind spots, so some agreement could come from similar training. It says nothing about users, their mood, or effects of Shorts. And it is small: 44 Shorts from one feed, rated once, with very little heavier content, so it says little about how consistently the heavier categories are rated."

### Why not compare against humans?
> "A proper human-rater study needs several raters, training on the definitions, a measure of agreement between the raters themselves, and more time than a semester MVP allowed. We list it as future work, not built. We do not present the Claude comparison as a substitute for human judgement."

### Why only text? Why no video or audio?
> "A browser extension can read the text YouTube shows, but YouTube does not expose a downloadable audio stream, and analysing video frames would add cost and privacy concerns. So we analyse the title, description, audio-track name and visible comments. The limitation is real: a calm title over intense visuals is missed. Gemini's native video input is our main future-work item, and it is not built."

### What about privacy?
> "Everything is stored locally in chrome.storage.local, under local-date keys, and deleted after 30 days. We store derived numbers only: scores, themes, timestamps and a session id. We never store titles, captions, comments, video IDs or Gemini's evidence phrases. There are no accounts, no database and no server of ours; the backend runs on the user's own computer. The one thing that leaves the machine is a Short's text, which goes to Google Gemini under the user's own key. There is a 'Delete my data' button."

### How fast is it, and does it miss Shorts?
> "We measured 7 to 24 milliseconds of extension overhead per Short before the AI call, and about 1 to 1.7 seconds for a typical Gemini call. The free tier allows about 15 requests per minute, so the backend paces at 14 and the extension queues and retries rate-limited Shorts. In a real scrolling test, 23 of 26 Shorts were logged. With very fast scrolling some Shorts end as 'Couldn't analyze': the popup shows how many, and they are not counted."

### Why are some Shorts not counted?
> "Only analyzed Shorts are counted. Every Short ends in one status: Analyzed; Waiting, when the free AI limit was reached and it is retried automatically; Couldn't analyze, when the backend was offline, the AI limit was reached or the reply was too slow after one retry; Not enough information, when there is too little text to judge; or an ad, which is not counted. The popup shows these as a separate line, and the Feed report says under today's number that only analyzed Shorts are counted. Guessing a category for a Short we could not analyze would make the numbers less honest. A Short shown twice is counted once within a browser session, also after 'Start new session'. One known limitation: after a browser or extension restart, a Short shown again can be counted again; fixing that would need new persistent storage."

### What if the heads-up card doesn't show?
> "On most feeds that is the expected result. The card appears only when 6 of the last 10 analyzed Shorts are heavier content, at most once per session on Rare and twice on Normal, 10 minutes apart. In our 19 December sample from a Pakistan feed, heavier content was clearly present in only 4 of 44 Shorts, so a live scroll rarely reaches 6 of 10. That is why we show it with the Preview card, which is tagged 'Preview — not based on your feed' and is not recorded. We did not lower the threshold for the demo: the card is meant to be rare."

### Does Test mode change the report?
> "No. Test mode is the backend without a Gemini key; it returns placeholder scores so we can show the extension offline. Those results update the popup and can show the heads-up card, but they are never saved to the Feed report, and the report also ignores any older test entries. The popup and the Feed report both show a Test mode label. After switching modes we press 'Start new session'."

### Does the extension block Shorts or change behaviour?
> "No. It never blocks a Short. The only prompt is a small, non-modal heads-up card when 6 of the last 10 analyzed Shorts are heavier, and it can be set to off, rare or normal. There is no break timer."

### What did the pilot show?
> "It was five people, friends and classmates, using the extension on their own feeds. It tested installation, usability and whether the counts made sense to them. It supports no claim about wellbeing, mood or behaviour."

### What are the main limitations?
> "Title-level text only; ambiguous short titles; LLM behaviour that can change across model versions (mitigated by storing model and prompt version); a five-person pilot; and free-tier rate limits. For the consistency study specifically: 44 Shorts from one Pakistan feed, a convenience sample; one run of each model, and Claude rated all Shorts in one conversation while Gemini rated each separately; neither model saw the video; both are LLMs that may share biases; and heavier content was rare, 4 of 44, so the high overall and heavier-content agreement mostly reflects both models saying 'not present'."

---

## 8. Consistency-study results used in the deck

All numbers come from `backend/evaluation/consistency_report.md` (run 19 Dec 2026). Do not round, add or reuse other numbers.

| Item | Value |
| :--- | :--- |
| Models | Gemini gemini-3.1-flash-lite (prompt 2026-12-19.2) vs Claude Opus 5.5, blind rater |
| Shorts | 44 compared (46 collected, 2 excluded: insufficient context, both models) |
| Dominant-category agreement | 84% (37 of 44) |
| Full agreement (same set of clear categories) | 77% (34 of 44) |
| Agreement levels | Full 34 · Partial 4 · Different 6 |
| Overall category agreement | 96% (7 categories × 44 Shorts) |
| Heavier-content agreement | 98% (43 of 44) |
| Theme overlap (at least one shared theme) | 77% (34 of 44) |
| Most common agreement | Uplifting & funny (23), Learning (8) |
| Most common disagreement | Learning / Uplifting & funny clear for Gemini only (3 each) |
| Cut-off sensitivity (overall, 0.3 / 0.5 / 0.7) | 91% / 96% / 95% |
| Caveat (on the slide) | Heavier content was rare here (4 of 44 Shorts), so most category agreement is both models saying 'not present'. Dominant-category (84%) and full agreement (77%) are the informative numbers. |

---

*Aurelium AI · Group 13 · Department of Software Engineering*
