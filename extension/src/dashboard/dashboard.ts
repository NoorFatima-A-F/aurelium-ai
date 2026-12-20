/**
 * dashboard.ts — "Feed report" page.
 *
 * Reads the per-Short daily logs (chrome.storage.local `dailyLog_YYYY-MM-DD`),
 * the live session snapshot from the service worker, and an optional daily
 * summary from the local backend. Every number describes what the Shorts that
 * appeared in the feed contained; nothing here measures or judges the viewer.
 * Test-mode entries (model "mock") are dropped where the logs are loaded, so no
 * chart, table, theme or model line ever shows them.
 */

import {
  CATEGORY_KEYS,
  CATEGORY_LABELS,
  FEED_MIX_LABELS,
  HEAVY_KEYS,
  THEME_LABELS,
  type CategoryKey,
  type DailyLogEntry,
  type ExtensionMessage,
  type HealthResponse,
  type SessionSnapshot,
  type SummaryRequest,
  type SummaryResponse,
} from "../types";
import {
  INSIGHT_DISCLAIMER,
  MIN_ITEMS_FOR_MIX,
  MIN_ITEMS_FOR_PERCENT,
  computeShares,
  countable,
  feedMix,
  formatCount,
  insightFacts,
  isClear,
  isTestEntry,
  lastNDayKeys,
  localDateString,
  pastShares,
  sensitivity,
  topThemes,
  type Direction,
  type InsightFacts,
  type Shares,
} from "../session/metrics";
import { loadSettings } from "../storage/settings";
import {
  SUMMARY_REFRESH_DELTA,
  SUMMARY_WORDING,
  isCurrentCachedSummary,
  shouldRequestSummary,
  type CachedSummary,
  type SummarySource,
} from "./summary-policy";

const SNAPSHOT_POLL_MS = 5000;
const STORAGE_DEBOUNCE_MS = 1000;
/** The backend answers fast or falls back to its own template, so 12 s is generous. */
const SUMMARY_TIMEOUT_MS = 12_000;
/** Test-mode check (GET /health) gives up after this; failure = no banner. */
const HEALTH_TIMEOUT_MS = 3000;
const DELETE_CONFIRM_MS = 5000;
const DISCLAIMER = INSIGHT_DISCLAIMER;
/** B2: always shown next to today's count, so missing Shorts are never a surprise. */
const NOT_ANALYZED_NOTE =
  "Only analyzed Shorts are counted. Shorts that appeared while the backend was offline or the AI limit was reached are not included.";

/**
 * The one name for the comparison period of "Today at a glance": the 7 local
 * days before today (today excluded). The "Last 7 days" panel is a different
 * window (it includes today), so this period is never called "past 7 days" or
 * "last week". The backend summary (services/summarize.py PAST_PERIOD) uses the
 * same phrase.
 */
export const PAST_PERIOD = "the 7 days before today";

/** Lower-case phrases used in sentences ("contained stress or pressure content"). */
const CATEGORY_PHRASES: Record<CategoryKey, string> = {
  stress: "stress or pressure",
  comparison: "comparison or envy",
  anger: "anger or conflict",
  sadness: "sadness or loneliness",
  fear: "fear or doom",
  uplifting: "uplifting or funny",
  learning: "learning",
};

// ── DOM helpers ─────────────────────────────────────────────────────────────

function $(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

const SVG_NS = "http://www.w3.org/2000/svg";
function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
  text?: string,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  if (text !== undefined) node.textContent = text;
  return node;
}

function pct(share: number): string {
  return `${Math.round(share * 100)}%`;
}

function dateFromKey(key: string): Date {
  const [y, m, d] = key.replace("dailyLog_", "").split("-").map(Number);
  return new Date(y, m - 1, d);
}

// ── Data access ─────────────────────────────────────────────────────────────

/** Well-formed entries only; test-mode (placeholder) entries never reach the report. */
function validEntries(raw: unknown): DailyLogEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (e): e is DailyLogEntry =>
      !!e &&
      typeof e === "object" &&
      typeof (e as DailyLogEntry).categories === "object" &&
      (e as DailyLogEntry).categories !== null &&
      !isTestEntry(e as DailyLogEntry),
  );
}

async function loadLogs(keys: string[]): Promise<Record<string, DailyLogEntry[]>> {
  const out: Record<string, DailyLogEntry[]> = {};
  try {
    const stored = await chrome.storage.local.get(keys);
    for (const k of keys) out[k] = validEntries(stored[k]);
  } catch {
    for (const k of keys) out[k] = [];
  }
  return out;
}

/** Guards against an older service worker that answers with a different shape. */
function isSnapshot(p: unknown): p is SessionSnapshot {
  const s = p as SessionSnapshot | null;
  return (
    !!s &&
    typeof s.analyzedCount === "number" &&
    typeof s.heavyCount === "number" &&
    !!s.categoryCounts &&
    typeof s.categoryCounts === "object" &&
    typeof s.adsSkipped === "number"
  );
}

async function requestSnapshot(): Promise<SessionSnapshot | null> {
  try {
    const msg: ExtensionMessage = { type: "SESSION_SNAPSHOT_REQUEST" };
    const res = (await chrome.runtime.sendMessage(msg)) as ExtensionMessage | undefined;
    if (res && res.type === "SESSION_SNAPSHOT" && isSnapshot(res.payload)) return res.payload;
  } catch {
    /* service worker unavailable */
  }
  return null;
}

// ── Summary ─────────────────────────────────────────────────────────────────

function buildSummaryRequest(
  date: string,
  today: Shares,
  todayEntries: DailyLogEntry[],
  previousDays: DailyLogEntry[][],
): SummaryRequest {
  const past = pastShares(previousDays); // pooled over the previous 7 days; null with < 3 days
  return {
    date,
    analyzed: today.analyzed,
    adsSkipped: today.adsSkipped,
    categoryCounts: { ...today.counts },
    heavyCount: today.heavyCount,
    weeklyShares: past ? { ...past.shares } : null,
    weeklyHeavyShare: past ? past.heavyShare : null,
    topThemes: topThemes(todayEntries, 5),
  };
}

// ── Insight wording (shared by the insight panel and the local summary) ────

function shortsWord(n: number): string {
  return n === 1 ? "Short" : "Shorts";
}

/** "a", "a and b", "a, b and c". */
function joinAnd(parts: string[]): string {
  return parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** Line 1 sentence ("Most common heavier category"); ties name every tied category. */
export function largestText(f: InsightFacts): string {
  if (!f.largest) return `None of today's ${f.n} ${shortsWord(f.n)} clearly contained heavier content.`;
  const amount = f.usePct ? pct(f.largest.share) : String(f.largest.count);
  const tied = f.largest.tied;
  if (tied.length > 1) {
    const names = joinAnd(tied.map((k) => CATEGORY_PHRASES[k]));
    return `${names.charAt(0).toUpperCase()}${names.slice(1)} content were tied: each in ${amount} of today's ${f.n} ${shortsWord(f.n)}.`;
  }
  return `${amount} of today's ${f.n} ${shortsWord(f.n)} contained ${CATEGORY_PHRASES[f.largest.key]} content.`;
}

const DIRECTION_WORDS: Record<Direction, string> = {
  higher: "higher than",
  lower: "lower than",
  about_same: "about the same as",
};

/** Line 2 sentence (null when not available). */
export function comparisonText(f: InsightFacts, inSummary = false): string | null {
  const c = f.comparison;
  if (!c) return null;
  const tail = `${DIRECTION_WORDS[c.direction]} ${PAST_PERIOD} (${pct(c.past)}).`;
  if (c.subject === "heavy") return `Heavier content overall: ${tail}`;
  if (inSummary) return `That is ${tail}`;
  return tail.charAt(0).toUpperCase() + tail.slice(1);
}

/** Line 3: "Work & hustle (21 Shorts) · Money & investing (14)". */
function themesText(f: InsightFacts): string | null {
  if (f.themes.length === 0) return null;
  return f.themes
    .map((t, i) => `${THEME_LABELS[t.theme]} (${t.count}${i === 0 ? ` ${shortsWord(t.count)}` : ""})`)
    .join(" · ");
}

function themesSentence(f: InsightFacts): string | null {
  if (f.themes.length === 0) return null;
  const parts = f.themes.map((t) => `${THEME_LABELS[t.theme].toLowerCase()} (${t.count} ${shortsWord(t.count)})`);
  return f.themes.length === 1 ? `Main theme: ${parts[0]}.` : `Main themes: ${parts.join(" and ")}.`;
}

/** Line 4. */
export function notableText(f: InsightFacts): string | null {
  const c = f.notableChange;
  if (!c) return null;
  return `${CATEGORY_LABELS[c.key]}: ${pct(c.today)} today, ${pct(c.past)} in ${PAST_PERIOD}.`;
}

/** Line 5. */
function lighterText(f: InsightFacts): string {
  const l = f.lighter;
  if (l.upliftingShare !== null && l.learningShare !== null) {
    return `${pct(l.upliftingShare)} uplifting or funny, ${pct(l.learningShare)} learning.`;
  }
  return `${l.upliftingCount} uplifting or funny, ${l.learningCount} learning (of ${f.n} ${shortsWord(f.n)}).`;
}

/** Offline summary: insight lines 1-3, then the disclaimer (same rules as the backend template). */
export function localSummary(f: InsightFacts): string {
  const parts = [largestText(f)];
  const cmp = comparisonText(f, true);
  if (cmp) parts.push(cmp);
  const th = themesSentence(f);
  if (th) parts.push(th);
  parts.push(DISCLAIMER);
  return parts.join(" ");
}

async function readCachedSummary(date: string): Promise<CachedSummary | null> {
  try {
    const key = `aurSummary_${date}`;
    const out = await chrome.storage.local.get(key);
    const v: unknown = out[key];
    // Older wording counts as no cache: it is replaced by a fresh summary.
    return isCurrentCachedSummary(v) ? v : null;
  } catch {
    return null;
  }
}

async function requestBackendSummary(req: SummaryRequest): Promise<SummaryResponse | null> {
  const { backendUrl } = await loadSettings();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SUMMARY_TIMEOUT_MS);
  try {
    const res = await fetch(`${backendUrl.replace(/\/+$/, "")}/api/summary`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as SummaryResponse;
    if (!data || typeof data.summary !== "string" || !data.summary.trim()) return null;
    return data;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

let summaryInFlight = false;
let currentSummaryDate = "";
let currentSummaryAnalyzed = -1;
/** Bumped when "Delete my data" runs; a summary started before it is never cached. */
let deleteEpoch = 0;

async function writeCachedSummary(date: string, entry: CachedSummary, epoch: number): Promise<void> {
  if (epoch !== deleteEpoch) return; // data was deleted after this request started
  try {
    await chrome.storage.local.set({ [`aurSummary_${date}`]: entry });
  } catch {
    /* cache only */
  }
}

function showSummary(text: string, source: SummarySource): void {
  const box = document.getElementById("summary-box");
  if (!box) return;
  // The disclaimer must always be visible: append it if a cached/backend text lacks it.
  const body = text.includes(DISCLAIMER) ? text : `${text.trim()} ${DISCLAIMER}`;
  box.replaceChildren(
    el("span", "summary-label", source === "gemini" ? "AI summary" : "Today's summary"),
    el("p", "summary-text", body),
  );
}

async function updateSummary(req: SummaryRequest, localText: string): Promise<void> {
  const epoch = deleteEpoch;
  currentSummaryDate = req.date;
  currentSummaryAnalyzed = req.analyzed;
  const cached = await readCachedSummary(req.date);
  if (cached && Math.abs(req.analyzed - cached.analyzed) < SUMMARY_REFRESH_DELTA) {
    showSummary(cached.text, cached.source);
    return;
  }
  // Show the local text right away; replace it if the backend answers.
  showSummary(localText, "local");
  if (summaryInFlight || !shouldRequestSummary(cached, req.analyzed, Date.now())) return;
  summaryInFlight = true;
  try {
    const res = await requestBackendSummary(req);
    // Backend failed: cache the local text as a template so it is not re-requested
    // until the count moves by 10 again (and not within 10 minutes).
    const entry: CachedSummary = res
      ? {
          analyzed: req.analyzed,
          text: res.summary.trim(),
          source: res.source,
          at: Date.now(),
          wording: SUMMARY_WORDING,
        }
      : { analyzed: req.analyzed, text: localText, source: "template", at: Date.now(), wording: SUMMARY_WORDING };
    await writeCachedSummary(req.date, entry, epoch);
    if (
      epoch === deleteEpoch &&
      currentSummaryDate === req.date &&
      Math.abs(currentSummaryAnalyzed - req.analyzed) < SUMMARY_REFRESH_DELTA
    ) {
      showSummary(entry.text, entry.source);
    }
  } finally {
    summaryInFlight = false;
  }
}

// ── Panel 1: today ──────────────────────────────────────────────────────────

function kindOf(k: CategoryKey): "heavy" | "light" {
  return HEAVY_KEYS.includes(k) ? "heavy" : "light";
}

function catRow(
  name: Node | string,
  kind: string,
  count: number,
  s: Shares,
  bars: boolean,
  extraClass = "",
): HTMLLIElement {
  const li = el("li", `cat-row ${extraClass}`.trim(), el("span", "cat-name", el("span", `swatch ${kind}`), name));
  if (bars) {
    const share = s.analyzed ? count / s.analyzed : 0;
    const fill = el("span", `fill ${kind}`);
    fill.style.width = `${Math.max(0, Math.min(100, share * 100))}%`;
    const track = el("div", "track", fill);
    track.setAttribute("aria-hidden", "true");
    li.append(track);
  }
  li.append(el("span", "cat-count", formatCount(count, s.analyzed)));
  return li;
}

/** One category group: a real heading followed by its rows, sorted by count. */
function catGroup(id: string, title: string, keys: readonly CategoryKey[], s: Shares, bars: boolean): HTMLElement {
  const h = el("h3", "group-h", title);
  h.id = id;
  const list = el("ul", `cat-rows${bars ? "" : " no-bars"}`);
  list.setAttribute("aria-labelledby", id);
  const order = [...keys].sort((a, b) => s.counts[b] - s.counts[a]);
  for (const k of order) list.append(catRow(CATEGORY_LABELS[k], kindOf(k), s.counts[k], s, bars));
  return el("div", "cat-group", h, list);
}

function insightLine(label: string, text: string, quiet?: string): HTMLDivElement {
  const dd = el("dd", "", text);
  if (quiet) dd.append(" ", el("span", "quiet", quiet));
  return el("div", "insight-line", el("dt", "", label), dd);
}

/** "Today at a glance": what happened today, what changed, then context. */
function renderInsight(f: InsightFacts): HTMLElement {
  const dl = el("dl", "insight-lines");
  const each = f.largest && f.largest.tied.length > 1 ? "each " : "";
  dl.append(
    insightLine(
      "Most common heavier category",
      largestText(f),
      f.usePct && f.largest ? `${each}${f.largest.count} of ${f.n} Shorts` : undefined,
    ),
  );
  if (f.usePct) {
    const cmp = comparisonText(f);
    if (cmp) dl.append(insightLine(`Compared with ${PAST_PERIOD}`, cmp));
    const nc = notableText(f);
    if (nc) dl.append(insightLine("What changed most", nc));
  }
  const th = themesText(f);
  if (th) dl.append(insightLine("Main themes", th));
  if (f.usePct) dl.append(insightLine("Lighter content", lighterText(f)));

  const box = el("section", "insight", el("h3", "insight-h", "Today at a glance"), dl);
  box.setAttribute("aria-labelledby", "insight-h");
  (box.firstChild as HTMLElement).id = "insight-h";
  if (!f.usePct) box.append(el("p", "few-note", `More insight after ${MIN_ITEMS_FOR_PERCENT} Shorts.`));
  return box;
}

function renderToday(s: Shares, facts: InsightFacts | null, req: SummaryRequest | null): void {
  const body = $("today-body");
  const mixPill = $("today-mix");
  body.replaceChildren();

  if (s.analyzed === 0 || !facts) {
    mixPill.hidden = true;
    const empty = el(
      "div",
      "empty",
      el("p", "", "No Shorts analyzed yet today."),
      el("p", "", "Open YouTube Shorts with the backend running."),
    );
    if (s.adsSkipped > 0 || s.notAnalyzed > 0) {
      const bits: string[] = [];
      if (s.adsSkipped > 0) bits.push(`${s.adsSkipped} ${s.adsSkipped === 1 ? "ad" : "ads"} not counted`);
      if (s.notAnalyzed > 0) bits.push(`${s.notAnalyzed} without enough information`);
      empty.append(el("p", "", `So far: ${bits.join(" · ")}.`));
    }
    empty.append(el("p", "quiet", NOT_ANALYZED_NOTE), el("p", "quiet", DISCLAIMER));
    body.append(empty);
    return;
  }

  const meta = el("p", "today-meta", el("strong", "", String(s.analyzed)), ` ${shortsWord(s.analyzed)} analyzed today`);
  if (s.adsSkipped > 0) meta.append(` · ${s.adsSkipped} ${s.adsSkipped === 1 ? "ad" : "ads"} not counted`);
  if (s.notAnalyzed > 0) meta.append(` · ${s.notAnalyzed} without enough information`);
  meta.append(el("span", "quiet", NOT_ANALYZED_NOTE));
  body.append(meta);

  const mix = feedMix(s.heavyShare, s.analyzed);
  mixPill.hidden = false;
  mixPill.className = `pill${mix ? ` mix-${mix}` : ""}`;
  mixPill.textContent = `Feed mix: ${mix ? FEED_MIX_LABELS[mix] : `needs ${MIN_ITEMS_FOR_MIX} Shorts`}`;

  const summaryBox = el("div", "summary-box");
  summaryBox.id = "summary-box";
  summaryBox.setAttribute("aria-live", "polite");
  body.append(summaryBox);
  if (req) void updateSummary(req, localSummary(facts));

  body.append(renderInsight(facts));

  const bars = s.analyzed >= MIN_ITEMS_FOR_PERCENT;
  const lightKeys = CATEGORY_KEYS.filter((k) => !HEAVY_KEYS.includes(k));
  const neutralName = el(
    "span",
    "cat-name-text",
    "Neutral / everyday",
    el("span", "cat-sub", "Shorts where no category was clearly present"),
  );
  const neutralList = el("ul", `cat-rows${bars ? "" : " no-bars"}`);
  neutralList.setAttribute("aria-label", "Neutral or everyday Shorts");
  neutralList.append(catRow(neutralName, "neutral", s.neutralCount, s, bars, "is-neutral"));
  body.append(
    el(
      "div",
      "cat-groups",
      catGroup("grp-heavier", "Heavier content", HEAVY_KEYS, s, bars),
      catGroup("grp-lighter", "Lighter content", lightKeys, s, bars),
      neutralList,
    ),
  );
  if (!bars) body.append(el("p", "few-note", `Percentages appear after ${MIN_ITEMS_FOR_PERCENT} Shorts.`));

  body.append(
    el(
      "p",
      "legend",
      el("span", "", el("span", "swatch heavy"), "Orange: heavier content"),
      el("span", "", el("span", "swatch light"), "Blue: lighter content"),
      el("span", "", el("span", "swatch neutral"), "Gray: neither"),
      // The summary box ends with the disclaimer; without a summary it goes here.
      ...(req ? [] : [el("span", "", DISCLAIMER)]),
    ),
  );

  body.append(
    el(
      "div",
      "howto",
      el("h3", "", "How to read this"),
      el(
        "ul",
        "",
        el("li", "", "One Short can count in more than one category, so the rows don't add up to 100%."),
        el(
          "li",
          "",
          "\u201cClearly present\u201d means the AI judged the category to be a clear part of the Short, not just a hint.",
        ),
        el("li", "", "These numbers describe the Shorts in your feed, not you."),
      ),
    ),
  );
}

/** Folded details: how much today's order of heavier categories depends on the 0.5 cut-off. */
function renderSensitivity(todayEntries: DailyLogEntry[]): void {
  const line = $("sensitivity-line");
  const rows = sensitivity(todayEntries, [0.3, 0.5, 0.7]);
  const looser = rows.find((r) => r.threshold === 0.3);
  const stricter = rows.find((r) => r.threshold === 0.7);
  const base = rows.find((r) => r.threshold === 0.5);
  if (
    !looser ||
    !stricter ||
    !base ||
    countable(todayEntries).length === 0 ||
    rows.every((r) => r.ranking.length === 0)
  ) {
    line.hidden = true;
    return;
  }
  line.hidden = false;
  const word = (same: boolean) => (same ? "is the same" : "changes");
  line.textContent =
    stricter.sameAsDefault === looser.sameAsDefault
      ? `At a stricter (0.7) or looser (0.3) cut-off, the order of heavier categories today ${word(stricter.sameAsDefault)}.`
      : `At a stricter cut-off (0.7), the order of heavier categories today ${word(stricter.sameAsDefault)}; ` +
        `at a looser one (0.3), it ${word(looser.sameAsDefault)}.`;
}

// ── Panel 2: session ────────────────────────────────────────────────────────

const SESSION_END_NOTE = "A session ends after 10 minutes without a new Short.";
const STATUS_NOTE =
  "Only analyzed Shorts are counted. Waiting = AI limit reached, retrying automatically. " +
  "Couldn't analyze = backend offline, AI limit or slow reply. Not enough information = too little text to judge.";

/** B2 rows, only for statuses above 0 (older service workers may omit the new counts). */
export function sessionStatusRows(snap: SessionSnapshot): [string, string][] {
  const rows: [string, string][] = [];
  const waiting = snap.waitingCount ?? 0;
  const missed = snap.missedCount ?? 0;
  const notEnough = snap.notAnalyzedCount ?? 0;
  if (waiting > 0) rows.push(["Waiting", String(waiting)]);
  if (missed > 0) rows.push(["Couldn't analyze", String(missed)]);
  if (notEnough > 0) rows.push(["Not enough information", String(notEnough)]);
  return rows;
}

/** Second line of the empty-session state: what happened to Shorts that were not analyzed. */
export function emptySessionLine(snap: SessionSnapshot): string {
  const parts: string[] = [];
  if (snap.adsSkipped > 0) parts.push(`${snap.adsSkipped} ${snap.adsSkipped === 1 ? "ad" : "ads"} not counted.`);
  const waiting = snap.waitingCount ?? 0;
  const missed = snap.missedCount ?? 0;
  const notEnough = snap.notAnalyzedCount ?? 0;
  if (waiting > 0) parts.push(`Waiting: ${waiting} (AI limit reached, retrying automatically).`);
  if (missed > 0) parts.push(`Couldn't analyze: ${missed} (backend offline or AI limit).`);
  if (notEnough > 0) parts.push(`Not enough information: ${notEnough}.`);
  parts.push(SESSION_END_NOTE);
  return parts.join(" ");
}

function renderSession(snap: SessionSnapshot | null): void {
  const body = $("session-body");
  body.replaceChildren();
  if (!snap) {
    body.append(
      el("p", "", "Session data unavailable"),
      el(
        "p",
        "session-sub",
        "The extension's background service is not answering. It usually recovers on its own; reopening YouTube Shorts helps.",
      ),
    );
    return;
  }

  if (snap.analyzedCount === 0) {
    body.append(el("p", "", "No Shorts analyzed in this session yet."), el("p", "session-sub", emptySessionLine(snap)));
    if (snap.interventionState === "PAUSED") body.append(el("p", "session-sub", "Monitoring is paused."));
    return;
  }

  const analyzed =
    String(snap.analyzedCount) +
    (snap.adsSkipped > 0 ? ` · ${snap.adsSkipped} ${snap.adsSkipped === 1 ? "ad" : "ads"} not counted` : "");
  const statusRows = sessionStatusRows(snap);
  const mix = snap.feedMix ? FEED_MIX_LABELS[snap.feedMix] : `needs ${MIN_ITEMS_FOR_MIX} Shorts`;
  const heavy = snap.analyzedCount ? formatCount(snap.heavyCount, snap.analyzedCount) : "–";
  const mins = Math.round((snap.durationMs || 0) / 60000);
  const started = new Date(snap.sessionStartMs).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const length = snap.lastItemAt ? `${mins < 1 ? "under 1" : mins} min · since ${started}` : "–";
  const dl = el("dl", "kv");
  const rows: [string, string][] = [
    ["Length", length],
    ["Shorts analyzed", analyzed],
    ...statusRows,
    ["Feed mix", mix],
    ["Heavier content", heavy],
  ];
  for (const [k, v] of rows) dl.append(el("div", "", el("dt", "", k), el("dd", "", v)));
  body.append(dl);
  if (statusRows.length > 0) body.append(el("p", "session-sub", STATUS_NOTE));

  const c = snap.comparison;
  if (c) {
    const label = c.key === "heavy" ? "Heavier content" : CATEGORY_LABELS[c.key];
    body.append(
      el(
        "p",
        "compare-sent",
        el("strong", "", `${label}: `),
        `${c.firstCount} of the first ${c.windowSize}, ${c.lastCount} of the last ${c.windowSize}`,
      ),
      el("p", "compare-note", "Compares the start and the end of this session."),
    );
  } else {
    body.append(el("p", "compare-note", "Start-vs-end comparison: shown after 10 Shorts in one session"));
  }

  if (snap.interventionState === "PAUSED") body.append(el("p", "session-sub", "Monitoring is paused."));
}

// ── Panel 3: last 7 days ────────────────────────────────────────────────────

function renderWeekChart(keys: string[], logs: Record<string, DailyLogEntry[]>): void {
  const host = $("week-chart");
  host.replaceChildren();
  if (keys.every((k) => (logs[k] ?? []).length === 0)) {
    host.append(el("p", "needs", "No Shorts analyzed in the last 7 days yet."));
    return;
  }
  const W = 640,
    H = 330;
  const m = { l: 46, r: 8, t: 22, b: 52 };
  const pw = W - m.l - m.r,
    ph = H - m.t - m.b;
  const slot = pw / keys.length;
  const bw = Math.min(46, slot * 0.56);
  const todayKey = keys[keys.length - 1];

  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-labelledby": "wk-title wk-desc" });
  root.append(
    svg("title", { id: "wk-title" }, "Heavier content share per day, last 7 days"),
    svg(
      "desc",
      { id: "wk-desc" },
      "Bar height is the share of analyzed Shorts that day with heavier content. A full table follows.",
    ),
  );

  for (const v of [0, 0.5, 1]) {
    const y = m.t + ph * (1 - v);
    root.append(
      svg("line", {
        x1: m.l,
        x2: W - m.r,
        y1: y,
        y2: y,
        stroke: "rgba(255,255,255,0.12)",
        "stroke-dasharray": v === 0 ? "" : "3 4",
      }),
      svg("text", { x: m.l - 8, y: y + 4, "text-anchor": "end", fill: "#c6baa9", "font-size": 11 }, `${v * 100}%`),
    );
  }

  const rows: [string, string, string][] = [];
  keys.forEach((key, i) => {
    const s = computeShares(logs[key] ?? []);
    const cx = m.l + slot * i + slot / 2;
    const d = dateFromKey(key);
    const wd = key === todayKey ? "Today" : d.toLocaleDateString(undefined, { weekday: "short" });
    const longDay = d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" });
    const g = svg("g");
    if (s.analyzed === 0) {
      g.append(
        svg("rect", {
          x: cx - bw / 2,
          y: m.t,
          width: bw,
          height: ph,
          rx: 6,
          fill: "none",
          stroke: "rgba(255,255,255,0.16)",
          "stroke-dasharray": "4 4",
        }),
      );
      rows.push([longDay, "0", "–"]);
    } else {
      const h = Math.max(s.heavyShare > 0 ? 3 : 0, ph * s.heavyShare);
      g.append(svg("rect", { x: cx - bw / 2, y: m.t, width: bw, height: ph, rx: 6, fill: "rgba(255,255,255,0.05)" }));
      if (h > 0)
        g.append(svg("rect", { x: cx - bw / 2, y: m.t + ph - h, width: bw, height: h, rx: 6, fill: "#f2954a" }));
      const label = s.analyzed >= MIN_ITEMS_FOR_PERCENT ? pct(s.heavyShare) : `${s.heavyCount}/${s.analyzed}`;
      const ly = Math.max(m.t + 13, m.t + ph - h - 6);
      const inside = m.t + ph - h - 6 < m.t + 13;
      g.append(
        svg(
          "text",
          {
            x: cx,
            y: inside ? m.t + 15 : ly,
            "text-anchor": "middle",
            fill: inside ? "#1b0f06" : "#f7f2ea",
            "font-size": 11.5,
            "font-weight": 700,
          },
          label,
        ),
      );
      rows.push([longDay, String(s.analyzed), formatCount(s.heavyCount, s.analyzed)]);
    }
    g.append(
      svg(
        "text",
        {
          x: cx,
          y: H - m.b + 20,
          "text-anchor": "middle",
          fill: "#f7f2ea",
          "font-size": 12,
          "font-weight": key === todayKey ? 700 : 600,
        },
        wd,
      ),
      svg(
        "text",
        { x: cx, y: H - m.b + 37, "text-anchor": "middle", fill: "#c6baa9", "font-size": 11 },
        s.analyzed === 0 ? "–" : `${s.analyzed} ${s.analyzed === 1 ? "Short" : "Shorts"}`,
      ),
    );
    root.append(g);
  });
  host.append(root);

  const table = el("table", "sr-only");
  table.append(el("caption", "", "Heavier content per day, last 7 days"));
  const thead = el(
    "thead",
    "",
    el("tr", "", el("th", "", "Day"), el("th", "", "Shorts analyzed"), el("th", "", "Heavier content")),
  );
  const tbody = el("tbody");
  for (const r of rows) tbody.append(el("tr", "", el("th", "", r[0]), el("td", "", r[1]), el("td", "", r[2])));
  thead.querySelectorAll("th").forEach((th) => th.setAttribute("scope", "col"));
  tbody.querySelectorAll("th").forEach((th) => th.setAttribute("scope", "row"));
  table.append(thead, tbody);
  host.append(table);
}

/** "14 Dec – 20 Dec" (local format) for consecutive dailyLog keys, first to last. */
export function dayRange(keys: string[]): string {
  const fmt = (k: string) => dateFromKey(k).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return `${fmt(keys[0])} – ${fmt(keys[keys.length - 1])}`;
}

function renderWeekTable(keys14: string[], logs: Record<string, DailyLogEntry[]>): void {
  const host = $("week-table");
  host.replaceChildren();
  const lastWeekKeys = keys14.slice(0, 7);
  const thisWeekKeys = keys14.slice(7);
  const daysWithData = thisWeekKeys.filter((k) => countable(logs[k] ?? []).length > 0).length;
  if (daysWithData < 3) {
    host.append(el("p", "needs", "Needs 3 or more days of data"));
    return;
  }
  const thisWeek = computeShares(thisWeekKeys.flatMap((k) => logs[k] ?? []));
  const lastWeek = computeShares(lastWeekKeys.flatMap((k) => logs[k] ?? []));
  const cell = (count: number, s: Shares) => (s.analyzed ? formatCount(count, s.analyzed) : "–");

  const table = el("table", "cmp");
  table.append(
    el(
      "caption",
      "sr-only",
      "Share of analyzed Shorts per category: the last 7 days, including today, compared with the previous 7 days",
    ),
  );
  // Each column names its own dates, so neither window can be mistaken for the
  // insight's "the 7 days before today".
  const headCell = (label: string, keys: string[]) => el("th", "", label, el("span", "th-dates", dayRange(keys)));
  const thead = el(
    "thead",
    "",
    el(
      "tr",
      "",
      el("th", "", "Category"),
      headCell("Last 7 days", thisWeekKeys),
      headCell("Previous 7 days", lastWeekKeys),
    ),
  );
  thead.querySelectorAll("th").forEach((th) => th.setAttribute("scope", "col"));
  const tbody = el("tbody");
  const row = (label: string, a: string, b: string, cls = "") => {
    const th = el("th", "", label);
    th.setAttribute("scope", "row");
    th.style.fontWeight = cls ? "700" : "500";
    tbody.append(el("tr", cls, th, el("td", "", a), el("td", "", b)));
  };
  row("Heavier content", cell(thisWeek.heavyCount, thisWeek), cell(lastWeek.heavyCount, lastWeek), "heavy-row");
  for (const k of CATEGORY_KEYS)
    row(CATEGORY_LABELS[k], cell(thisWeek.counts[k], thisWeek), cell(lastWeek.counts[k], lastWeek));
  table.append(thead, tbody);
  host.append(table);
  host.append(
    el(
      "p",
      "table-note",
      `${thisWeek.analyzed} Shorts analyzed in the last 7 days (including today)` +
        (lastWeek.analyzed ? `, ${lastWeek.analyzed} in the previous 7 days.` : "; no data for the previous 7 days."),
    ),
  );
}

// ── Panel 4: details ────────────────────────────────────────────────────────

function renderThemes(todayEntries: DailyLogEntry[], weekEntries: DailyLogEntry[]): void {
  const useToday = countable(todayEntries).length > 0;
  const entries = useToday ? todayEntries : weekEntries;
  $("themes-scope").textContent = useToday ? "· today" : "· last 7 days";
  const host = $("themes-body");
  host.replaceChildren();
  const themes = topThemes(entries, 5);
  if (themes.length === 0) {
    host.append(el("p", "muted", "No themes yet."));
    return;
  }
  const items = countable(entries);
  const list = el("ul", "themes");
  for (const { theme, count } of themes) {
    const withTheme = items.filter((e) => (e.themes ?? []).includes(theme));
    let best: CategoryKey | null = null;
    let bestCount = 0;
    for (const k of HEAVY_KEYS) {
      const c = withTheme.filter((e) => isClear(e.categories[k])).length;
      if (c > bestCount) {
        best = k;
        bestCount = c;
      }
    }
    const li = el(
      "li",
      "",
      el("span", "t-name", THEME_LABELS[theme] ?? theme),
      el("span", "t-count", `${count} ${count === 1 ? "Short" : "Shorts"}`),
    );
    li.append(
      el(
        "span",
        "t-with",
        best ? `Most often with ${CATEGORY_LABELS[best]} (${bestCount} of ${count})` : "Rarely with heavier content",
      ),
    );
    list.append(li);
  }
  host.append(list);
}

function renderHours(todayEntries: DailyLogEntry[]): void {
  const host = $("hours-body");
  host.replaceChildren();
  if (todayEntries.length === 0) {
    host.append(el("p", "muted", "No Shorts logged today yet."));
    return;
  }
  const counts = new Array<number>(24).fill(0);
  for (const e of todayEntries) counts[new Date(e.timestamp).getHours()]++;
  const max = Math.max(...counts, 1);
  const busiest = counts.indexOf(Math.max(...counts));
  const W = 520,
    H = 150,
    m = { l: 28, r: 6, t: 10, b: 24 };
  const pw = W - m.l - m.r,
    ph = H - m.t - m.b;
  const slot = pw / 24;
  const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;

  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-labelledby": "hr-title" });
  root.append(
    svg(
      "title",
      { id: "hr-title" },
      `Shorts logged per hour today (including ads and Shorts with not enough information). Busiest hour: ${hh(busiest)} with ${counts[busiest]}.`,
    ),
  );
  root.append(
    svg("line", { x1: m.l, x2: W - m.r, y1: m.t + ph, y2: m.t + ph, stroke: "rgba(255,255,255,0.14)" }),
    svg("text", { x: m.l - 6, y: m.t + 8, "text-anchor": "end", fill: "#c6baa9", "font-size": 10 }, String(max)),
    svg("text", { x: m.l - 6, y: m.t + ph, "text-anchor": "end", fill: "#c6baa9", "font-size": 10 }, "0"),
  );
  counts.forEach((c, h) => {
    const x = m.l + slot * h + slot * 0.18;
    const bh = (c / max) * ph;
    if (c > 0) {
      const r = svg("rect", {
        x,
        y: m.t + ph - bh,
        width: slot * 0.64,
        height: Math.max(bh, 2),
        rx: 2,
        fill: "#8f9bff",
      });
      r.append(svg("title", {}, `${hh(h)}: ${c} ${c === 1 ? "Short" : "Shorts"}`));
      root.append(r);
    }
    if (h % 3 === 0) {
      root.append(
        svg(
          "text",
          { x: m.l + slot * h + slot / 2, y: H - 6, "text-anchor": "middle", fill: "#c6baa9", "font-size": 10 },
          String(h).padStart(2, "0"),
        ),
      );
    }
  });
  host.append(
    el("div", "hours", root),
    el(
      "p",
      "hours-note",
      `Shorts logged per hour, local time (including ads and Shorts with not enough information). Busiest: ${hh(busiest)}, ${counts[busiest]} ${counts[busiest] === 1 ? "Short" : "Shorts"}.`,
    ),
  );
}

function renderModelLine(all: DailyLogEntry[]): void {
  const line = $("model-line");
  let latest: DailyLogEntry | null = null;
  for (const e of all) if (!e.isAd && (!latest || e.timestamp > latest.timestamp)) latest = e;
  if (!latest || !latest.model) {
    line.hidden = true;
    return;
  }
  line.hidden = false;
  line.textContent = `Scored by ${latest.model} · prompt version ${latest.promptVersion || "unknown"}`;
}

// ── Test-mode banner (B4) ───────────────────────────────────────────────────

/** True only when /health answers in time with provider "mock". Any failure = false (no banner). */
async function backendInTestMode(): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), HEALTH_TIMEOUT_MS);
  try {
    const { backendUrl } = await loadSettings();
    const res = await fetch(`${backendUrl.replace(/\/+$/, "")}/health`, { signal: ctrl.signal });
    if (!res.ok) return false;
    const data = (await res.json()) as HealthResponse | null;
    return !!data && data.provider === "mock";
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

let healthEpoch = 0;
async function updateTestBanner(): Promise<void> {
  const mine = ++healthEpoch;
  const on = await backendInTestMode();
  if (mine !== healthEpoch) return; // a newer check started; let it decide
  const banner = document.getElementById("test-banner");
  if (banner) banner.hidden = !on;
}

// ── Orchestration ───────────────────────────────────────────────────────────

let renderedDate = "";
let rendering = false;
let renderAgain = false;

async function renderAll(): Promise<void> {
  if (rendering) {
    renderAgain = true;
    return;
  }
  rendering = true;
  try {
    const now = new Date();
    renderedDate = localDateString(now);
    $("today-date").textContent = now.toLocaleDateString(undefined, {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });

    void updateTestBanner();
    const keys14 = lastNDayKeys(14, now);
    const logs = await loadLogs(keys14);
    const todayKey = keys14[keys14.length - 1];
    const todayEntries = logs[todayKey];
    const last7 = keys14.slice(7);
    const previous7 = keys14.slice(6, 13); // the 7 days before today

    const today = computeShares(todayEntries);
    const pastDays = previous7.map((k) => logs[k]);
    const facts = insightFacts(todayEntries, pastDays);
    const req = today.analyzed > 0 ? buildSummaryRequest(renderedDate, today, todayEntries, pastDays) : null;
    renderToday(today, facts, req);
    renderSensitivity(todayEntries);
    renderWeekChart(last7, logs);
    renderWeekTable(keys14, logs);
    const weekEntries = last7.flatMap((k) => logs[k]);
    renderThemes(todayEntries, weekEntries);
    renderHours(todayEntries);
    renderModelLine(keys14.flatMap((k) => logs[k]));
  } finally {
    rendering = false;
    if (renderAgain) {
      renderAgain = false;
      void renderAll();
    }
  }
}

async function pollSnapshot(): Promise<void> {
  renderSession(await requestSnapshot());
  if (localDateString() !== renderedDate) void renderAll();
}

// ── Delete my data (two-step inline confirm) ────────────────────────────────

function wireDelete(): void {
  const btn = $("delete-btn") as HTMLButtonElement;
  const status = $("delete-status");
  let armedTimer: ReturnType<typeof setTimeout> | null = null;

  const disarm = () => {
    if (armedTimer) clearTimeout(armedTimer);
    armedTimer = null;
    btn.textContent = "Delete my data";
    btn.classList.remove("confirm");
  };

  btn.addEventListener("click", async () => {
    if (!armedTimer) {
      btn.textContent = "Click again to delete all Aurelium data";
      btn.classList.add("confirm");
      status.textContent = "Press the button again within 5 seconds to delete all Aurelium data.";
      armedTimer = setTimeout(() => {
        disarm();
        status.textContent = "Delete cancelled.";
      }, DELETE_CONFIRM_MS);
      return;
    }
    disarm();
    btn.disabled = true;
    deleteEpoch++; // before any await: in-flight summary requests must not re-cache
    let swOk = true;
    try {
      await chrome.runtime.sendMessage({ type: "DELETE_ALL_DATA" } satisfies ExtensionMessage);
    } catch {
      swOk = false;
    }
    try {
      // Remove this page's own cache, and the logs too if the service worker could not.
      const all = await chrome.storage.local.get(null);
      const mine = Object.keys(all).filter((k) => k.startsWith("aurSummary_") || (!swOk && k.startsWith("dailyLog_")));
      if (mine.length) await chrome.storage.local.remove(mine);
      if (!swOk) await chrome.storage.session.remove("aurLastResult");
    } catch {
      /* ignore */
    }
    btn.disabled = false;
    status.textContent = "All Aurelium data deleted.";
    await renderAll();
    await pollSnapshot();
  });
}

// ── Boot ────────────────────────────────────────────────────────────────────

// Guarded so the pure wording helpers above can be imported by unit tests (no DOM there).
if (typeof document !== "undefined")
  document.addEventListener("DOMContentLoaded", () => {
    wireDelete();
    void renderAll();
    void pollSnapshot();
    setInterval(() => void pollSnapshot(), SNAPSHOT_POLL_MS);

    let debounce: ReturnType<typeof setTimeout> | null = null;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (!Object.keys(changes).some((k) => k.startsWith("dailyLog_"))) return;
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => void renderAll(), STORAGE_DEBOUNCE_MS);
    });
  });
