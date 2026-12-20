/**
 * metrics.ts — the ONE place where numbers shown to users are computed.
 * Popup, dashboard, service worker and heads-up card all use these functions,
 * so the same data always gets the same label.
 *
 * Principle: we count, we do not weigh. A category is "clearly present" in a
 * Short when its score is >= CLEAR_THRESHOLD; a Short is "heavy" when any of
 * the five heavy categories is clearly present.
 */

import {
  CATEGORY_KEYS,
  CLEAR_THRESHOLD,
  HEAVY_KEYS,
  THEME_KEYS,
  type CategoryKey,
  type CategoryScores,
  type DailyLogEntry,
  type FeedMix,
  type HeadsUpInfo,
  type SessionComparison,
  type ThemeKey,
} from "../types";

/** Percentages are shown only from this many analyzed Shorts. */
export const MIN_ITEMS_FOR_PERCENT = 20;
/** The Feed mix label needs at least this many analyzed Shorts (same as percentages). */
export const MIN_ITEMS_FOR_MIX = 20;
/** Session comparison needs at least this many analyzed Shorts. */
export const MIN_ITEMS_FOR_COMPARISON = 10;
/** Heads-up card: look at the last N analyzed Shorts... */
export const HEADS_UP_WINDOW = 10;
/** ...and show it when at least this many of them are heavy. */
export const HEADS_UP_MIN_HEAVY = 6;
/** Past-days comparisons need at least this many of the previous 7 days with data. */
export const MIN_PAST_DAYS = 3;
/** Insight line 2: a difference below this many WHOLE percentage points is "about the same". */
export const SAME_MARGIN_POINTS = 5;
/** Insight line 4: a category is a "notable change" from this many WHOLE percentage points. */
export const NOTABLE_CHANGE_POINTS = 10;
/** Days of daily logs kept on the device. */
export const RETENTION_DAYS = 30;

export function emptyCounts(): Record<CategoryKey, number> {
  return Object.fromEntries(CATEGORY_KEYS.map((k) => [k, 0])) as Record<CategoryKey, number>;
}

export function isClear(score: number | undefined): boolean {
  return typeof score === "number" && score >= CLEAR_THRESHOLD;
}

export function isHeavy(categories: CategoryScores): boolean {
  return HEAVY_KEYS.some((k) => isClear(categories[k]));
}

/**
 * Test mode: the backend runs without a Gemini key and returns placeholder
 * scores with model "mock". Such entries are never part of any report number
 * (the service worker does not log them; this is defence in depth for old data).
 */
export function isTestEntry(e: DailyLogEntry): boolean {
  return e.model === "mock";
}

/** Entries that count toward shares: analyzed, not ads, enough context, not test mode. */
export function countable(entries: DailyLogEntry[]): DailyLogEntry[] {
  return entries.filter((e) => !e.isAd && !e.insufficientContext && !isTestEntry(e));
}

export interface Shares {
  analyzed: number;
  adsSkipped: number;
  notAnalyzed: number;
  counts: Record<CategoryKey, number>;
  shares: Record<CategoryKey, number>; // 0..1
  heavyCount: number;
  heavyShare: number; // 0..1
  neutralCount: number; // no category clearly present
}

export function computeShares(entries: DailyLogEntry[]): Shares {
  const items = countable(entries);
  const counts = emptyCounts();
  let heavyCount = 0;
  let neutralCount = 0;
  for (const e of items) {
    let any = false;
    for (const k of CATEGORY_KEYS) {
      if (isClear(e.categories[k])) {
        counts[k]++;
        any = true;
      }
    }
    if (isHeavy(e.categories)) heavyCount++;
    if (!any) neutralCount++;
  }
  const n = items.length;
  const shares = Object.fromEntries(CATEGORY_KEYS.map((k) => [k, n ? counts[k] / n : 0])) as Record<
    CategoryKey,
    number
  >;
  return {
    analyzed: n,
    adsSkipped: entries.filter((e) => e.isAd && !isTestEntry(e)).length,
    notAnalyzed: entries.filter((e) => !e.isAd && e.insufficientContext && !isTestEntry(e)).length,
    counts,
    shares,
    heavyCount,
    heavyShare: n ? heavyCount / n : 0,
    neutralCount,
  };
}

/** under 25% heavy = mostly light; 25-50% = mixed; over 50% = mostly heavy. */
export function feedMix(heavyShare: number, analyzed: number): FeedMix | null {
  if (analyzed < MIN_ITEMS_FOR_MIX) return null;
  if (heavyShare < 0.25) return "mostly_light";
  if (heavyShare <= 0.5) return "mixed";
  return "mostly_heavy";
}

/** "31 of 82 · 38%" — or just "3 of 9" below MIN_ITEMS_FOR_PERCENT. */
export function formatCount(count: number, total: number): string {
  if (total < MIN_ITEMS_FOR_PERCENT) return `${count} of ${total}`;
  return `${count} of ${total} · ${Math.round((count / total) * 100)}%`;
}

/**
 * First-vs-last comparison for one sitting (scores in viewing order, ads and
 * insufficient-context items already removed).
 *   < 10 items: null · 10-19: halves (window 5) · 20+: first 10 vs last 10.
 * Picks the heavy category whose count changed most; falls back to "heavy".
 */
export function sessionComparison(items: CategoryScores[]): SessionComparison | null {
  const n = items.length;
  if (n < MIN_ITEMS_FOR_COMPARISON) return null;
  const windowSize = n >= 20 ? 10 : 5;
  const first = items.slice(0, windowSize);
  const last = items.slice(-windowSize);
  const countIn = (arr: CategoryScores[], key: CategoryKey | "heavy") =>
    arr.filter((c) => (key === "heavy" ? isHeavy(c) : isClear(c[key]))).length;

  let best: SessionComparison = {
    key: "heavy",
    windowSize,
    firstCount: countIn(first, "heavy"),
    lastCount: countIn(last, "heavy"),
  };
  let bestDelta = Math.abs(best.lastCount - best.firstCount);
  for (const k of HEAVY_KEYS) {
    const f = countIn(first, k);
    const l = countIn(last, k);
    const d = Math.abs(l - f);
    // A specific category wins ties with the overall heavy count: it is more informative.
    if (d >= bestDelta && d > 0 && (best.key === "heavy" || d > bestDelta)) {
      best = { key: k, windowSize, firstCount: f, lastCount: l };
      bestDelta = d;
    }
  }
  return best;
}

/**
 * Heads-up rule: at least HEADS_UP_MIN_HEAVY of the last HEADS_UP_WINDOW
 * analyzed Shorts are heavy. Names the most frequent heavy category in that
 * window (or "heavy" when no single category reaches the minimum).
 * Returns null when the card should not show.
 */
export function headsUpCheck(items: CategoryScores[]): HeadsUpInfo | null {
  if (items.length < HEADS_UP_WINDOW) return null;
  const recent = items.slice(-HEADS_UP_WINDOW);
  const heavy = recent.filter(isHeavy).length;
  if (heavy < HEADS_UP_MIN_HEAVY) return null;

  let key: CategoryKey | "heavy" = "heavy";
  let count = heavy;
  let bestCat = 0;
  for (const k of HEAVY_KEYS) {
    const c = recent.filter((s) => isClear(s[k])).length;
    if (c > bestCat) {
      bestCat = c;
      if (c >= HEADS_UP_MIN_HEAVY) {
        key = k;
        count = c;
      }
    }
  }
  const info: HeadsUpInfo = { key, count, window: HEADS_UP_WINDOW };
  const firstFive = items.slice(0, 5);
  if (items.length >= 15) {
    const firstCount = firstFive.filter((s) => (key === "heavy" ? isHeavy(s) : isClear(s[key]))).length;
    if (firstCount < Math.round((count / HEADS_UP_WINDOW) * 5)) info.firstCount = firstCount;
  }
  return info;
}

/** Top themes by count (ads and insufficient-context items excluded). */
export function topThemes(entries: DailyLogEntry[], limit = 5): { theme: ThemeKey; count: number }[] {
  const tally = new Map<ThemeKey, number>();
  for (const e of countable(entries)) {
    for (const t of e.themes ?? []) tally.set(t, (tally.get(t) ?? 0) + 1);
  }
  return [...tally.entries()]
    .map(([theme, count]) => ({ theme, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

// ── Past 7 days (pooled) ────────────────────────────────────────────────────

export interface PastShares {
  /** Days among the given past days with at least one analyzed Short. */
  daysWithData: number;
  /** Analyzed Shorts over all given past days. */
  analyzed: number;
  /** Pooled share: sum of counts / sum of analyzed over the past days. */
  shares: Record<CategoryKey, number>;
  heavyShare: number;
}

/**
 * POOLED shares over the previous days (normally the 7 local days before
 * today): every analyzed Short counts once, so a busy day weighs more than a
 * quiet one. Null when fewer than MIN_PAST_DAYS of those days have data.
 */
export function pastShares(pastDays: DailyLogEntry[][]): PastShares | null {
  const perDay = pastDays.map(computeShares);
  const daysWithData = perDay.filter((s) => s.analyzed > 0).length;
  if (daysWithData < MIN_PAST_DAYS) return null;
  const analyzed = perDay.reduce((a, s) => a + s.analyzed, 0);
  const counts = emptyCounts();
  let heavy = 0;
  for (const s of perDay) {
    for (const k of CATEGORY_KEYS) counts[k] += s.counts[k];
    heavy += s.heavyCount;
  }
  const shares = Object.fromEntries(CATEGORY_KEYS.map((k) => [k, counts[k] / analyzed])) as Record<CategoryKey, number>;
  return { daysWithData, analyzed, shares, heavyShare: heavy / analyzed };
}

// ── Today at a glance (was "Today's insight") ─────────────────────────────

export type Direction = "higher" | "lower" | "about_same";

export const INSIGHT_DISCLAIMER = "This describes your feed, not your mental health.";

export interface InsightFacts {
  /** Analyzed Shorts today (ads and insufficient-context excluded). Always > 0. */
  n: number;
  /** Percentages are used from MIN_ITEMS_FOR_PERCENT analyzed Shorts. */
  usePct: boolean;
  heavyCount: number;
  heavyShare: number;
  /**
   * Line 1 ("Most common heavier category"): the heavier category clearly
   * present in most Shorts (null if none). `tied` lists every heavier category
   * sharing the top count, in HEAVY_KEYS order (length >= 1, `key` = tied[0]).
   */
  largest: { key: CategoryKey; count: number; share: number; tied: CategoryKey[] } | null;
  /** Line 2: today vs the pooled past 7 days (subject "heavy" when line 1 is tied). Null under 20 Shorts or < 3 past days. */
  comparison: { subject: CategoryKey | "heavy"; today: number; past: number; direction: Direction } | null;
  /** Line 3: up to 2 themes seen in at least 2 Shorts today ("other" left out). */
  themes: { theme: ThemeKey; count: number }[];
  /** Line 4: the category (any of 7) whose share moved most, if by >= 10 whole points (ties: CATEGORY_KEYS order). */
  notableChange: { key: CategoryKey; today: number; past: number } | null;
  /** Line 5: lighter content. Shares are null under 20 Shorts. */
  lighter: {
    upliftingCount: number;
    learningCount: number;
    upliftingShare: number | null;
    learningShare: number | null;
  };
  /** Line 6. */
  disclaimer: string;
}

/**
 * A share as whole percentage points, rounded like the displayed percentage
 * (Math.round). Comparisons use these integers so that what the user reads
 * (e.g. "30% vs 20%") is exactly what decides the wording, with no float noise.
 */
export function points(share: number): number {
  return Math.round(share * 100);
}

function direction(today: number, past: number): Direction {
  const diff = points(today) - points(past);
  if (Math.abs(diff) < SAME_MARGIN_POINTS) return "about_same";
  return diff > 0 ? "higher" : "lower";
}

/**
 * Facts for the Feed report's "Today at a glance" panel and the local summary.
 * The backend summary template follows the same rules. Returns null when no
 * Short was analyzed today (empty state).
 */
export function insightFacts(today: DailyLogEntry[], pastDays: DailyLogEntry[][]): InsightFacts | null {
  const s = computeShares(today);
  const n = s.analyzed;
  if (n === 0) return null;
  const usePct = n >= MIN_ITEMS_FOR_PERCENT;
  const past = pastShares(pastDays);

  let largest: InsightFacts["largest"] = null;
  const top = Math.max(...HEAVY_KEYS.map((k) => s.counts[k]));
  if (top > 0) {
    const tied = HEAVY_KEYS.filter((k) => s.counts[k] === top);
    largest = { key: tied[0], count: top, share: top / n, tied };
  }

  let comparison: InsightFacts["comparison"] = null;
  let notableChange: InsightFacts["notableChange"] = null;
  if (usePct && past) {
    // Tied winners: compare heavier content overall (no single subject to pick).
    if (largest && largest.tied.length === 1) {
      const p = past.shares[largest.key];
      comparison = { subject: largest.key, today: largest.share, past: p, direction: direction(largest.share, p) };
    } else {
      comparison = {
        subject: "heavy",
        today: s.heavyShare,
        past: past.heavyShare,
        direction: direction(s.heavyShare, past.heavyShare),
      };
    }
    // Whole points; the largest |change| wins, ties go to the first key in CATEGORY_KEYS order.
    let bestDiff = 0;
    for (const k of CATEGORY_KEYS) {
      const d = Math.abs(points(s.shares[k]) - points(past.shares[k]));
      if (d >= NOTABLE_CHANGE_POINTS && d > bestDiff) {
        bestDiff = d;
        notableChange = { key: k, today: s.shares[k], past: past.shares[k] };
      }
    }
  }

  const themes = topThemes(today, THEME_KEYS.length)
    .filter((t) => t.theme !== "other" && t.count >= 2)
    .slice(0, 2);

  return {
    n,
    usePct,
    heavyCount: s.heavyCount,
    heavyShare: s.heavyShare,
    largest,
    comparison,
    themes,
    notableChange,
    lighter: {
      upliftingCount: s.counts.uplifting,
      learningCount: s.counts.learning,
      upliftingShare: usePct ? s.shares.uplifting : null,
      learningShare: usePct ? s.shares.learning : null,
    },
    disclaimer: INSIGHT_DISCLAIMER,
  };
}

// ── Sensitivity of the 0.5 cut-off ──────────────────────────────────────────

export interface SensitivityRow {
  threshold: number;
  counts: Record<CategoryKey, number>;
  /** Heavier categories present in at least one Short, most frequent first (ties: fixed order). */
  ranking: CategoryKey[];
  /** True when `ranking` equals the ranking at the default 0.5 cut-off. */
  sameAsDefault: boolean;
}

function countsAt(entries: DailyLogEntry[], threshold: number): Record<CategoryKey, number> {
  const counts = emptyCounts();
  for (const e of countable(entries)) {
    for (const k of CATEGORY_KEYS) {
      const v = e.categories[k];
      if (typeof v === "number" && v >= threshold) counts[k]++;
    }
  }
  return counts;
}

function heavyRanking(counts: Record<CategoryKey, number>): CategoryKey[] {
  return HEAVY_KEYS.filter((k) => counts[k] > 0).sort((a, b) => counts[b] - counts[a]);
}

/**
 * How much the picture depends on the 0.5 cut-off: per-category counts and the
 * order of heavier categories at stricter/looser cut-offs.
 */
export function sensitivity(entries: DailyLogEntry[], thresholds: number[] = [0.3, 0.5, 0.7]): SensitivityRow[] {
  const base = heavyRanking(countsAt(entries, CLEAR_THRESHOLD));
  return thresholds.map((threshold) => {
    const counts = countsAt(entries, threshold);
    const ranking = heavyRanking(counts);
    const sameAsDefault = ranking.length === base.length && ranking.every((k, i) => k === base[i]);
    return { threshold, counts, ranking, sameAsDefault };
  });
}

/** Storage key for a LOCAL calendar day (not UTC). */
export function localDateKey(d: Date = new Date()): string {
  return `dailyLog_${localDateString(d)}`;
}

export function localDateString(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Keys for the `days` local days ending today (oldest first). */
export function lastNDayKeys(days: number, today: Date = new Date()): string[] {
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    out.push(localDateKey(d));
  }
  return out;
}

/** dailyLog_ and aurSummary_ keys older than RETENTION_DAYS (to delete). */
export function expiredKeys(allKeys: string[], today: Date = new Date()): string[] {
  const cutoff = new Date(today.getFullYear(), today.getMonth(), today.getDate() - RETENTION_DAYS);
  const cutoffDate = localDateString(cutoff);
  return allKeys.filter((k) => {
    const m = /^(dailyLog|aurSummary)_(\d{4}-\d{2}-\d{2})$/.exec(k);
    return m !== null && m[2] < cutoffDate;
  });
}
