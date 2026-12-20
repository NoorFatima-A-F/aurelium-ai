import { describe, it, expect, afterEach } from "vitest";
import {
  computeShares,
  countable,
  emptyCounts,
  expiredKeys,
  feedMix,
  formatCount,
  headsUpCheck,
  isClear,
  isHeavy,
  isTestEntry,
  lastNDayKeys,
  localDateKey,
  localDateString,
  sessionComparison,
  topThemes,
  insightFacts,
  pastShares,
  sensitivity,
  INSIGHT_DISCLAIMER,
  MIN_ITEMS_FOR_MIX,
  MIN_ITEMS_FOR_PERCENT,
  RETENTION_DAYS,
} from "../src/session/metrics";
import { CATEGORY_KEYS, type CategoryScores, type DailyLogEntry, type ThemeKey } from "../src/types";
import { entry, rep, scores } from "./helpers";

describe("isClear / isHeavy / emptyCounts / countable", () => {
  it("threshold is inclusive at exactly 0.5", () => {
    expect(isClear(0.5)).toBe(true);
    expect(isClear(0.4999)).toBe(false);
    expect(isClear(1)).toBe(true);
    expect(isClear(undefined)).toBe(false);
  });

  it("heavy means any of the five heavy categories is clearly present", () => {
    for (const k of ["stress", "comparison", "anger", "sadness", "fear"] as const) {
      expect(isHeavy(scores({ [k]: 0.5 }))).toBe(true);
    }
    expect(isHeavy(scores({ uplifting: 0.9, learning: 0.9 }))).toBe(false);
    expect(isHeavy(scores({ stress: 0.49 }))).toBe(false);
  });

  it("emptyCounts has every category at 0", () => {
    const c = emptyCounts();
    expect(Object.keys(c).sort()).toEqual([...CATEGORY_KEYS].sort());
    expect(Object.values(c).every((v) => v === 0)).toBe(true);
  });

  it("countable drops ads and insufficient-context entries", () => {
    const list = [entry(), entry({ isAd: true }), entry({ insufficientContext: true })];
    expect(countable(list)).toHaveLength(1);
  });
});

describe("computeShares", () => {
  const list = [
    entry({ categories: scores({ stress: 0.5 }) }), // exactly at threshold → counts
    entry({ categories: scores({ stress: 0.49, uplifting: 0.8 }) }),
    entry({ categories: scores() }), // neutral
    entry({ isAd: true, categories: scores({ stress: 0.9 }) }),
    entry({ insufficientContext: true, categories: scores({ anger: 0.9 }) }),
    entry({ isAd: true, insufficientContext: true }),
  ];
  const s = computeShares(list);

  it("excludes ads and insufficient items from the analyzed count", () => {
    expect(s.analyzed).toBe(3);
    expect(s.adsSkipped).toBe(2);
    expect(s.notAnalyzed).toBe(1); // ads are never also counted as not analyzed
  });

  it("counts categories at >= 0.5 only", () => {
    expect(s.counts.stress).toBe(1);
    expect(s.counts.uplifting).toBe(1);
    expect(s.counts.anger).toBe(0);
    expect(s.shares.stress).toBeCloseTo(1 / 3);
  });

  it("computes heavy and neutral counts", () => {
    expect(s.heavyCount).toBe(1);
    expect(s.heavyShare).toBeCloseTo(1 / 3);
    expect(s.neutralCount).toBe(1);
  });

  it("a Short with several heavy categories is one heavy Short", () => {
    const r = computeShares([entry({ categories: scores({ stress: 0.7, fear: 0.6 }) })]);
    expect(r.heavyCount).toBe(1);
    expect(r.counts.stress).toBe(1);
    expect(r.counts.fear).toBe(1);
  });

  it("empty input gives zeros, not NaN", () => {
    const r = computeShares([]);
    expect(r.analyzed).toBe(0);
    expect(r.heavyShare).toBe(0);
    expect(Object.values(r.shares).every((v) => v === 0)).toBe(true);
  });
});

describe("test-mode entries (model 'mock') never count", () => {
  const mock = (partial: Partial<DailyLogEntry> = {}) => entry({ model: "mock", ...partial });

  it("isTestEntry is true only for model 'mock'", () => {
    expect(isTestEntry(mock())).toBe(true);
    expect(isTestEntry(entry())).toBe(false);
    expect(isTestEntry(entry({ model: "gemini-2.5-flash" }))).toBe(false);
  });

  it("countable and computeShares ignore them, including ad and not-enough-information counts", () => {
    const list = [
      entry({ categories: scores({ stress: 1 }) }),
      mock({ categories: scores({ stress: 1, fear: 1 }) }),
      mock({ isAd: true }),
      mock({ insufficientContext: true }),
      entry({ isAd: true }),
    ];
    expect(countable(list)).toHaveLength(1);
    const s = computeShares(list);
    expect(s.analyzed).toBe(1);
    expect(s.adsSkipped).toBe(1);
    expect(s.notAnalyzed).toBe(0);
    expect(s.counts.stress).toBe(1);
    expect(s.counts.fear).toBe(0);
    expect(s.heavyShare).toBe(1);
  });

  it("topThemes ignores them", () => {
    const list = [entry({ themes: ["food"] }), mock({ themes: ["gaming"] }), mock({ themes: ["gaming"] })];
    expect(topThemes(list)).toEqual([{ theme: "food", count: 1 }]);
  });

  it("pastShares ignores them (a day with only test entries is not a day with data)", () => {
    const real = [entry({ categories: scores({ stress: 1 }) }), entry()];
    const mockOnly = [mock({ categories: scores({ fear: 1 }) })];
    expect(pastShares([real, real, mockOnly])).toBeNull();
    const p = pastShares([real, real, [...real, ...mockOnly]])!;
    expect(p.analyzed).toBe(6);
    expect(p.shares.fear).toBe(0);
    expect(p.heavyShare).toBeCloseTo(0.5);
  });

  it("sensitivity ignores them", () => {
    const rows = sensitivity([
      entry({ categories: scores({ anger: 0.9 }) }),
      mock({ categories: scores({ fear: 0.9 }) }),
    ]);
    expect(rows[1].counts.fear).toBe(0);
    expect(rows[1].ranking).toEqual(["anger"]);
  });
});

describe("feedMix", () => {
  it("is null below 20 analyzed Shorts (same threshold as percentages)", () => {
    expect(MIN_ITEMS_FOR_MIX).toBe(20);
    expect(MIN_ITEMS_FOR_MIX).toBe(MIN_ITEMS_FOR_PERCENT);
    expect(feedMix(0.9, 19)).toBeNull();
    expect(feedMix(0.9, 10)).toBeNull();
    expect(feedMix(0, 0)).toBeNull();
  });
  it("uses the 25% / 50% bands", () => {
    expect(feedMix(0, 20)).toBe("mostly_light");
    expect(feedMix(0.249, 20)).toBe("mostly_light");
    expect(feedMix(0.25, 20)).toBe("mixed");
    expect(feedMix(0.5, 20)).toBe("mixed");
    expect(feedMix(0.51, 20)).toBe("mostly_heavy");
    expect(feedMix(1, 100)).toBe("mostly_heavy");
  });
});

describe("formatCount", () => {
  it("shows counts only below 20", () => {
    expect(formatCount(3, 9)).toBe("3 of 9");
    expect(formatCount(5, 19)).toBe("5 of 19");
  });
  it("adds a rounded percentage from 20", () => {
    expect(formatCount(5, 20)).toBe("5 of 20 · 25%");
    expect(formatCount(31, 82)).toBe("31 of 82 · 38%");
    expect(formatCount(0, 20)).toBe("0 of 20 · 0%");
  });
});

describe("sessionComparison", () => {
  it("is null below 10 items", () => {
    expect(sessionComparison(rep(9, { stress: 1 }))).toBeNull();
    expect(sessionComparison([])).toBeNull();
  });

  it("uses halves (window 5) for 10-19 items", () => {
    const items = [...rep(5), ...rep(4, { stress: 0.8 }), ...rep(1)];
    const c = sessionComparison(items)!;
    expect(c.windowSize).toBe(5);
    expect(c.key).toBe("stress"); // tie with the heavy total → the specific category wins
    expect(c.firstCount).toBe(0);
    expect(c.lastCount).toBe(4);

    const c19 = sessionComparison([...rep(10), ...rep(9, { fear: 1 })])!;
    expect(c19.windowSize).toBe(5);
    expect(c19.firstCount).toBe(0);
    expect(c19.lastCount).toBe(5);
  });

  it("uses first 10 vs last 10 from 20 items", () => {
    const items = [...rep(2, { sadness: 1 }), ...rep(8), ...rep(5), ...rep(10, { sadness: 1 })];
    const c = sessionComparison(items)!;
    expect(c.windowSize).toBe(10);
    expect(c.firstCount).toBe(2);
    expect(c.lastCount).toBe(10);
  });

  it("picks the heavy category whose count changed most", () => {
    // first 5: 3 anger; last 5: 3 stress → heavy total unchanged (3 vs 3)
    const items = [...rep(3, { anger: 0.9 }), ...rep(2), ...rep(3, { stress: 0.9 }), ...rep(2)];
    const c = sessionComparison(items)!;
    expect(c.key).toBe("stress"); // first in HEAVY_KEYS order among equal deltas
    expect(c.firstCount).toBe(0);
    expect(c.lastCount).toBe(3);
  });

  it("ignores non-heavy categories when picking", () => {
    const items = [...rep(5), ...rep(5, { uplifting: 1 })];
    const c = sessionComparison(items)!;
    expect(c.key).toBe("heavy");
    expect(c.firstCount).toBe(0);
    expect(c.lastCount).toBe(0);
  });
});

describe("headsUpCheck", () => {
  it("needs at least 10 items", () => {
    expect(headsUpCheck(rep(9, { stress: 1 }))).toBeNull();
  });

  it("needs at least 6 heavy of the last 10", () => {
    expect(headsUpCheck([...rep(5, { stress: 1 }), ...rep(5)])).toBeNull();
    expect(headsUpCheck([...rep(6, { stress: 1 }), ...rep(4)])).toEqual({
      key: "stress",
      count: 6,
      window: 10,
    });
  });

  it("only looks at the last 10", () => {
    expect(headsUpCheck([...rep(10, { fear: 1 }), ...rep(10)])).toBeNull();
  });

  it("falls back to 'heavy' when no single category reaches 6", () => {
    const info = headsUpCheck([...rep(3, { stress: 1 }), ...rep(3, { anger: 1 }), ...rep(4)]);
    expect(info).toEqual({ key: "heavy", count: 6, window: 10 });
  });

  it("names the most frequent heavy category when it reaches 6", () => {
    const info = headsUpCheck([...rep(7, { comparison: 1, stress: 1 }), ...rep(1, { comparison: 1 }), ...rep(2)]);
    expect(info?.key).toBe("comparison");
    expect(info?.count).toBe(8);
  });

  it("adds firstCount when the session started lighter (15+ items)", () => {
    const info = headsUpCheck([...rep(5), ...rep(7, { stress: 1 }), ...rep(3)]);
    expect(info).toEqual({ key: "stress", count: 7, window: 10, firstCount: 0 });
  });

  it("omits firstCount when the start was just as heavy", () => {
    const info = headsUpCheck([...rep(5, { stress: 1 }), ...rep(7, { stress: 1 }), ...rep(3)]);
    expect(info?.firstCount).toBeUndefined();
  });

  it("omits firstCount below 15 items", () => {
    const info = headsUpCheck([...rep(4), ...rep(7, { stress: 1 }), ...rep(3)]);
    expect(info).not.toBeNull();
    expect(info?.firstCount).toBeUndefined();
  });
});

describe("topThemes", () => {
  it("counts themes of countable entries, sorted, limited", () => {
    const list = [
      entry({ themes: ["food", "animals"] }),
      entry({ themes: ["food"] }),
      entry({ themes: ["gaming"] }),
      entry({ themes: ["gaming"], isAd: true }),
      entry({ themes: ["gaming"], insufficientContext: true }),
    ];
    expect(topThemes(list)).toEqual([
      { theme: "food", count: 2 },
      { theme: "animals", count: 1 },
      { theme: "gaming", count: 1 },
    ]);
    expect(topThemes(list, 1)).toEqual([{ theme: "food", count: 2 }]);
    expect(topThemes([])).toEqual([]);
  });
});

describe("local dates", () => {
  const originalTZ = process.env.TZ;
  afterEach(() => {
    if (originalTZ === undefined) delete process.env.TZ;
    else process.env.TZ = originalTZ;
  });

  it("uses the local calendar day at 23:30", () => {
    const d = new Date(2026, 11, 31, 23, 30);
    expect(localDateKey(d)).toBe("dailyLog_2026-12-31");
    expect(localDateString(new Date(2026, 0, 5, 0, 10))).toBe("2026-01-05");
  });

  it("uses the LOCAL date, not UTC (UTC+5 evening)", () => {
    process.env.TZ = "Asia/Karachi"; // UTC+5, no DST
    const d = new Date(Date.UTC(2026, 11, 31, 20, 30)); // 01:30 on 1 Jan in Karachi
    expect(d.toISOString().slice(0, 10)).toBe("2026-12-31");
    expect(localDateKey(d)).toBe("dailyLog_2027-01-01");
  });

  it("uses the LOCAL date, not UTC (UTC-8 evening)", () => {
    process.env.TZ = "America/Los_Angeles";
    const d = new Date(Date.UTC(2026, 11, 20, 7, 30)); // 23:30 on 19 Dec in LA
    expect(localDateKey(d)).toBe("dailyLog_2026-12-19");
  });

  it("lastNDayKeys returns oldest first and crosses month/year", () => {
    expect(lastNDayKeys(3, new Date(2026, 0, 1, 12))).toEqual([
      "dailyLog_2025-12-30",
      "dailyLog_2025-12-31",
      "dailyLog_2026-01-01",
    ]);
    expect(lastNDayKeys(1, new Date(2026, 5, 15, 23, 59))).toEqual(["dailyLog_2026-06-15"]);
    expect(lastNDayKeys(7, new Date(2026, 2, 3))).toHaveLength(7);
  });

  it("expiredKeys removes dailyLog and aurSummary keys older than the retention window", () => {
    expect(RETENTION_DAYS).toBe(30);
    const today = new Date(2026, 11, 19, 9);
    const keys = [
      "dailyLog_2026-11-18", // 31 days ago → expired
      "dailyLog_2026-11-19", // exactly 30 days ago → kept
      "dailyLog_2026-12-01",
      "dailyLog_2025-01-01",
      "aur_settings",
      "aurSummary_2020-01-01",
    ];
    expect(expiredKeys(keys, today).sort()).toEqual([
      "aurSummary_2020-01-01",
      "dailyLog_2025-01-01",
      "dailyLog_2026-11-18",
    ]);
  });
});

// ── Insight helpers ─────────────────────────────────────────────────────────

/** n analyzed entries with the given scores (and optional themes). */
function day(n: number, partial: Partial<CategoryScores> = {}, themes: ThemeKey[] = []): DailyLogEntry[] {
  return Array.from({ length: n }, () => entry({ categories: scores(partial), themes }));
}

describe("pastShares (pooled previous 7 days)", () => {
  it("is null with fewer than 3 days of data", () => {
    expect(pastShares([])).toBeNull();
    expect(pastShares([day(10, { stress: 1 }), day(10), [], [], [], [], []])).toBeNull();
    // ads / insufficient context alone do not make a day "with data"
    expect(pastShares([day(5), day(5), [entry({ isAd: true }), entry({ insufficientContext: true })]])).toBeNull();
  });

  it("pools counts over all days (a busy day weighs more than a quiet one)", () => {
    // day 1: 90 Shorts, 9 stress (10%); day 2: 10 Shorts, 10 stress (100%); day 3: 0 of 100
    const past = pastShares([[...day(9, { stress: 1 }), ...day(81)], day(10, { stress: 1 }), day(100), []])!;
    expect(past.daysWithData).toBe(3);
    expect(past.analyzed).toBe(200);
    expect(past.shares.stress).toBeCloseTo(19 / 200); // pooled, not the 36.7% mean of daily shares
    expect(past.heavyShare).toBeCloseTo(19 / 200);
    expect(past.shares.uplifting).toBe(0);
  });

  it("counts a Short with two heavier categories once in the heavy share", () => {
    const past = pastShares([day(2, { stress: 1, fear: 1 }), day(2), day(4)])!;
    expect(past.shares.stress).toBeCloseTo(0.25);
    expect(past.shares.fear).toBeCloseTo(0.25);
    expect(past.heavyShare).toBeCloseTo(0.25);
  });
});

describe("insightFacts", () => {
  const quietWeek = [day(40), day(40), day(40), [], [], [], []]; // 0% of everything in the past

  it("returns null (empty state) when nothing was analyzed today", () => {
    expect(insightFacts([], quietWeek)).toBeNull();
    expect(insightFacts([entry({ isAd: true }), entry({ insufficientContext: true })], quietWeek)).toBeNull();
  });

  it("excludes ads and insufficient-context Shorts from n", () => {
    const today = [
      ...day(20),
      entry({ isAd: true, categories: scores({ stress: 1 }) }),
      entry({ insufficientContext: true }),
    ];
    const f = insightFacts(today, [])!;
    expect(f.n).toBe(20);
    expect(f.largest).toBeNull();
  });

  it("uses percentages from 20 analyzed Shorts", () => {
    expect(insightFacts(day(19), [])!.usePct).toBe(false);
    expect(insightFacts(day(20), [])!.usePct).toBe(true);
  });

  it("line 1: largest heavier category by count; ties named in fixed order; none when 0", () => {
    const f = insightFacts(
      [...day(3, { fear: 1 }), ...day(3, { comparison: 1 }), ...day(5, { uplifting: 1 }), ...day(9)],
      [],
    )!;
    // comparison before fear; both are named
    expect(f.largest).toEqual({ key: "comparison", count: 3, share: 3 / 20, tied: ["comparison", "fear"] });
    const none = insightFacts(day(12, { uplifting: 0.9, learning: 0.6 }), [])!;
    expect(none.largest).toBeNull();
    expect(none.heavyCount).toBe(0);
  });

  it("line 1 ignores lighter categories even when they are more frequent", () => {
    const f = insightFacts([...day(1, { sadness: 0.5 }), ...day(10, { uplifting: 1 })], [])!;
    expect(f.largest?.key).toBe("sadness");
    expect(f.largest?.count).toBe(1);
    expect(f.largest?.tied).toEqual(["sadness"]);
  });

  it("line 1: a single winner has tied = [key]", () => {
    const f = insightFacts([...day(4, { fear: 1 }), ...day(3, { stress: 1 }), ...day(2)], [])!;
    expect(f.largest).toEqual({ key: "fear", count: 4, share: 4 / 9, tied: ["fear"] });
  });

  it("line 1: a 3-way tie names all tied keys in HEAVY_KEYS order, even if entered in another order", () => {
    const f = insightFacts(
      [...day(2, { fear: 1 }), ...day(2, { anger: 1 }), ...day(2, { stress: 1 }), ...day(1, { sadness: 1 }), ...day(3)],
      [],
    )!;
    expect(f.largest?.tied).toEqual(["stress", "anger", "fear"]);
    expect(f.largest?.key).toBe("stress");
    expect(f.largest?.count).toBe(2);
  });

  it("line 2: when the top heavier categories are tied, the comparison subject is heavier content overall", () => {
    const past = [day(10, { anger: 1 }), day(10), day(20)]; // heavy share 10/40 = 25%
    const two = insightFacts([...day(6, { stress: 1 }), ...day(6, { fear: 1 }), ...day(8)], past)!;
    expect(two.largest?.tied).toEqual(["stress", "fear"]);
    expect(two.comparison).toEqual({ subject: "heavy", today: 0.6, past: 0.25, direction: "higher" });
    const three = insightFacts(
      [...day(5, { stress: 1 }), ...day(5, { comparison: 1 }), ...day(5, { sadness: 1 }), ...day(5)],
      past,
    )!;
    expect(three.largest?.tied).toEqual(["stress", "comparison", "sadness"]);
    expect(three.comparison?.subject).toBe("heavy");
    expect(three.comparison?.today).toBeCloseTo(0.75);
    // a single winner still compares that category
    const one = insightFacts([...day(6, { stress: 1 }), ...day(5, { fear: 1 }), ...day(9)], past)!;
    expect(one.comparison?.subject).toBe("stress");
  });

  it("excludes test-mode (model 'mock') entries from n and every fact", () => {
    const mock = (partial: Partial<CategoryScores>) =>
      entry({ model: "mock", categories: scores(partial), themes: ["food"] });
    const today = [
      ...day(3, { sadness: 1 }),
      mock({ fear: 1 }),
      mock({ fear: 1 }),
      mock({ fear: 1 }),
      mock({ fear: 1 }),
    ];
    const f = insightFacts(today, [])!;
    expect(f.n).toBe(3);
    expect(f.largest).toEqual({ key: "sadness", count: 3, share: 1, tied: ["sadness"] });
    expect(f.themes).toEqual([]);
    expect(insightFacts([mock({ stress: 1 })], [])).toBeNull();
  });

  it("line 2: needs 20 Shorts today and 3 past days", () => {
    const today = [...day(10, { stress: 1 }), ...day(10)];
    expect(insightFacts(today.slice(0, 19), quietWeek)!.comparison).toBeNull();
    expect(insightFacts(today, [day(40), day(40)])!.comparison).toBeNull();
    expect(insightFacts(today, quietWeek)!.comparison).toEqual({
      subject: "stress",
      today: 0.5,
      past: 0,
      direction: "higher",
    });
  });

  it("line 2: higher / lower / about_same with a 5-point margin", () => {
    const past = [[...day(30, { stress: 1 }), ...day(70)], day(50), day(50)]; // pooled stress share 30/200 = 15%
    const at = (k: number) => insightFacts([...day(k, { stress: 1 }), ...day(100 - k)], past)!.comparison!;
    expect(at(25).direction).toBe("higher"); // 25% vs 15%
    expect(at(19).direction).toBe("about_same"); // 19% vs 15%
    expect(at(11).direction).toBe("about_same"); // 11% vs 15%
    expect(at(5).direction).toBe("lower"); // 5% vs 15%
    expect(at(5).past).toBeCloseTo(0.15);
  });

  it("line 2: 'about the same' is decided on whole points (24.5% shows as 25%: 5 points higher than 20%)", () => {
    const pastDay = [...day(20, { stress: 1 }), ...day(80)];
    const past = [pastDay, pastDay, pastDay]; // stress 20%
    const at = (k: number) => insightFacts([...day(k, { stress: 1 }), ...day(200 - k)], past)!.comparison!;
    expect(at(49).direction).toBe("higher"); // 24.5% → 25 points vs 20: diff 5
    expect(at(48).direction).toBe("about_same"); // 24% vs 20%: diff 4
    expect(at(31).direction).toBe("about_same"); // 15.5% → 16 points vs 20: diff 4
    expect(at(30).direction).toBe("lower"); // 15% vs 20%: diff 5
  });

  it("line 2: compares heavier share when no heavier category is present today", () => {
    const past = [day(10, { anger: 1 }), day(10), day(20)]; // heavy share 10/40 = 25%
    const f = insightFacts(day(20, { learning: 1 }), past)!;
    expect(f.largest).toBeNull();
    expect(f.comparison).toEqual({ subject: "heavy", today: 0, past: 0.25, direction: "lower" });
  });

  it("line 3: up to 2 themes seen in at least 2 Shorts, 'other' left out", () => {
    const today = [
      ...day(5, {}, ["work_hustle"]),
      ...day(3, {}, ["money_investing", "other"]),
      ...day(4, {}, ["other"]),
      ...day(2, {}, ["food"]),
      ...day(1, {}, ["gaming"]),
    ];
    expect(insightFacts(today, [])!.themes).toEqual([
      { theme: "work_hustle", count: 5 },
      { theme: "money_investing", count: 3 },
    ]);
    expect(insightFacts([...day(1, {}, ["food"]), ...day(1, {}, ["gaming"])], [])!.themes).toEqual([]);
  });

  it("line 4: the single category with the largest change, only from 10 points", () => {
    const past = [day(50, {}), day(30, { comparison: 1 }).concat(day(20)), day(50, { learning: 1 })]; // comparison 30/150 = 20%, learning 50/150 ≈ 33%
    // today: comparison 45% (+25), learning 20% (-13), stress 10% (+10)
    const today = [...day(45, { comparison: 1 }), ...day(20, { learning: 1 }), ...day(10, { stress: 1 }), ...day(25)];
    const f = insightFacts(today, past)!;
    expect(f.notableChange?.key).toBe("comparison");
    expect(f.notableChange?.today).toBeCloseTo(0.45);
    expect(f.notableChange?.past).toBeCloseTo(0.2);
  });

  it("line 4: exactly 10 points counts; 9 points does not; none under 20 Shorts", () => {
    const past = [[...day(20, { anger: 1 }), ...day(80)], day(50), day(50)]; // anger 10%
    expect(insightFacts([...day(20, { anger: 1 }), ...day(80)], past)!.notableChange?.key).toBe("anger"); // 20% vs 10%
    expect(insightFacts([...day(19, { anger: 1 }), ...day(81)], past)!.notableChange).toBeNull(); // 19% vs 10%
    expect(insightFacts(day(19, { anger: 1 }), past)!.notableChange).toBeNull();
  });

  it("line 4: whole points; equal changes tie to CATEGORY_KEYS order (stress 30 vs 20 and anger 20 vs 10 → stress)", () => {
    // Raw floats would rank anger first (0.2 - 0.1 = 0.1 > 0.3 - 0.2 = 0.0999…).
    const pastDay = [...day(20, { stress: 1 }), ...day(10, { anger: 1 }), ...day(70)];
    const past = [pastDay, pastDay, pastDay]; // stress 20%, anger 10%
    const today = [...day(30, { stress: 1 }), ...day(20, { anger: 1 }), ...day(50)]; // stress 30%, anger 20%
    const f = insightFacts(today, past)!;
    expect(f.notableChange).toEqual({ key: "stress", today: 0.3, past: 0.2 });
  });

  it("line 4: a 9.5-point raw change that shows as 20% vs 10% is notable (whole points)", () => {
    const pastDay = [...day(10, { anger: 1 }), ...day(90)];
    const past = [pastDay, pastDay, pastDay]; // anger 10%
    // 39/200 = 19.5% → displayed and compared as 20 points; 20 - 10 = 10.
    const f = insightFacts([...day(39, { anger: 1 }), ...day(161)], past)!;
    expect(f.notableChange?.key).toBe("anger");
    // 37/200 = 18.5% → 19 points: 9 points, not notable.
    expect(insightFacts([...day(37, { anger: 1 }), ...day(163)], past)!.notableChange).toBeNull();
  });

  it("line 4 can be a lighter category", () => {
    const past = [day(30), day(30), day(30)];
    const f = insightFacts([...day(15, { uplifting: 1 }), ...day(15)], past)!;
    expect(f.notableChange).toEqual({ key: "uplifting", today: 0.5, past: 0 });
  });

  it("line 5: lighter counts always, shares only from 20 Shorts", () => {
    const small = insightFacts([...day(3, { uplifting: 1 }), ...day(1, { learning: 1 }), ...day(8)], [])!;
    expect(small.lighter).toEqual({ upliftingCount: 3, learningCount: 1, upliftingShare: null, learningShare: null });
    const big = insightFacts([...day(6, { uplifting: 1, learning: 1 }), ...day(14)], [])!;
    expect(big.lighter).toEqual({ upliftingCount: 6, learningCount: 6, upliftingShare: 0.3, learningShare: 0.3 });
  });

  it("line 6 is the fixed disclaimer", () => {
    expect(insightFacts(day(1), [])!.disclaimer).toBe("This describes your feed, not your mental health.");
    expect(INSIGHT_DISCLAIMER).toBe("This describes your feed, not your mental health.");
  });
});

describe("sensitivity", () => {
  it("reports counts and heavier-category order at each cut-off", () => {
    const today = [
      ...day(4, { stress: 0.6 }), // counts at 0.3 and 0.5
      ...day(3, { fear: 0.4 }), // counts only at 0.3
      ...day(2, { anger: 0.8 }), // counts everywhere
      entry({ isAd: true, categories: scores({ sadness: 1 }) }), // never counted
    ];
    const rows = sensitivity(today);
    expect(rows.map((r) => r.threshold)).toEqual([0.3, 0.5, 0.7]);
    const [loose, base, strict] = rows;
    expect(base.counts.stress).toBe(4);
    expect(base.counts.sadness).toBe(0);
    expect(base.ranking).toEqual(["stress", "anger"]);
    expect(base.sameAsDefault).toBe(true);
    expect(loose.ranking).toEqual(["stress", "fear", "anger"]);
    expect(loose.sameAsDefault).toBe(false);
    expect(strict.counts.stress).toBe(0);
    expect(strict.ranking).toEqual(["anger"]);
    expect(strict.sameAsDefault).toBe(false);
  });

  it("is stable when the scores are far from every cut-off", () => {
    const rows = sensitivity([
      ...day(5, { comparison: 0.9 }),
      ...day(2, { sadness: 0.9 }),
      ...day(5, { uplifting: 0.1 }),
    ]);
    expect(rows.every((r) => r.sameAsDefault)).toBe(true);
    expect(rows[0].ranking).toEqual(["comparison", "sadness"]);
  });

  it("accepts custom thresholds and compares with the 0.5 order even if 0.5 is not listed", () => {
    const rows = sensitivity(day(3, { stress: 0.45 }), [0.4]);
    expect(rows).toHaveLength(1);
    expect(rows[0].ranking).toEqual(["stress"]);
    expect(rows[0].sameAsDefault).toBe(false);
    expect(sensitivity([])[1].ranking).toEqual([]);
  });
});
