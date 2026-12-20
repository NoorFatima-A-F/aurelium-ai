import { describe, it, expect } from "vitest";
import {
  PAST_PERIOD,
  comparisonText,
  dayRange,
  emptySessionLine,
  largestText,
  localSummary,
  notableText,
  sessionStatusRows,
} from "../src/dashboard/dashboard";
import { insightFacts, INSIGHT_DISCLAIMER } from "../src/session/metrics";
import type { CategoryScores, DailyLogEntry, SessionSnapshot } from "../src/types";
import { entry, scores } from "./helpers";

function day(n: number, partial: Partial<CategoryScores> = {}): DailyLogEntry[] {
  return Array.from({ length: n }, () => entry({ categories: scores(partial) }));
}

describe("Most common heavier category wording", () => {
  it("single winner keeps the existing sentence", () => {
    const f = insightFacts([...day(3, { fear: 1 }), ...day(1, { stress: 1 }), ...day(5)], [])!;
    expect(largestText(f)).toBe("3 of today's 9 Shorts contained fear or doom content.");
    const p = insightFacts([...day(13, { fear: 1 }), ...day(31)], [])!;
    expect(largestText(p)).toBe("30% of today's 44 Shorts contained fear or doom content.");
  });

  it("2-way tie names both in HEAVY_KEYS order", () => {
    const f = insightFacts([...day(3, { fear: 1 }), ...day(3, { stress: 1 }), ...day(3)], [])!;
    expect(largestText(f)).toBe(
      "Stress or pressure and fear or doom content were tied: each in 3 of today's 9 Shorts.",
    );
  });

  it("3-way tie lists a, b and c", () => {
    const f = insightFacts([...day(2, { fear: 1 }), ...day(2, { anger: 1 }), ...day(2, { stress: 1 }), ...day(3)], [])!;
    expect(largestText(f)).toBe(
      "Stress or pressure, anger or conflict and fear or doom content were tied: each in 2 of today's 9 Shorts.",
    );
  });

  it("tie with percentages", () => {
    const f = insightFacts([...day(13, { fear: 1 }), ...day(13, { stress: 1 }), ...day(18)], [])!;
    expect(largestText(f)).toBe(
      "Stress or pressure and fear or doom content were tied: each in 30% of today's 44 Shorts.",
    );
  });

  it("none present", () => {
    const f = insightFacts(day(5, { uplifting: 1 }), [])!;
    expect(largestText(f)).toBe("None of today's 5 Shorts clearly contained heavier content.");
  });

  it("local summary uses the same sentence, compares heavier content overall when tied, ends with the disclaimer", () => {
    const past = [day(10, { anger: 1 }), day(10), day(20)]; // heavy 25%
    const f = insightFacts([...day(6, { stress: 1 }), ...day(6, { fear: 1 }), ...day(8)], past)!;
    const text = localSummary(f);
    expect(
      text.startsWith("Stress or pressure and fear or doom content were tied: each in 30% of today's 20 Shorts."),
    ).toBe(true);
    expect(text).toContain("Heavier content overall: higher than the 7 days before today (25%).");
    expect(text.endsWith(INSIGHT_DISCLAIMER)).toBe(true);
  });
});

function snap(over: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    sessionId: "s",
    sessionStartMs: 0,
    lastItemAt: null,
    durationMs: 0,
    analyzedCount: 0,
    adsSkipped: 0,
    notAnalyzedCount: 0,
    missedCount: 0,
    waitingCount: 0,
    categoryCounts: { stress: 0, comparison: 0, anger: 0, sadness: 0, fear: 0, uplifting: 0, learning: 0 },
    heavyCount: 0,
    heavyShare: 0,
    feedMix: null,
    comparison: null,
    interventionState: "MONITORING",
    promptsThisSession: 0,
    ...over,
  };
}

describe("This session status rows", () => {
  it("shows only non-zero statuses, in fixed order", () => {
    expect(sessionStatusRows(snap())).toEqual([]);
    expect(sessionStatusRows(snap({ waitingCount: 2, missedCount: 3, notAnalyzedCount: 1 }))).toEqual([
      ["Waiting", "2"],
      ["Couldn't analyze", "3"],
      ["Not enough information", "1"],
    ]);
    expect(sessionStatusRows(snap({ missedCount: 1 }))).toEqual([["Couldn't analyze", "1"]]);
  });

  it("tolerates an older service worker without missedCount / waitingCount", () => {
    const old = snap();
    delete (old as Partial<SessionSnapshot>).missedCount;
    delete (old as Partial<SessionSnapshot>).waitingCount;
    expect(sessionStatusRows(old)).toEqual([]);
  });

  it("empty session explains Shorts that were not analyzed", () => {
    expect(emptySessionLine(snap())).toBe("A session ends after 10 minutes without a new Short.");
    expect(emptySessionLine(snap({ missedCount: 3, adsSkipped: 1 }))).toBe(
      "1 ad not counted. Couldn't analyze: 3 (backend offline or AI limit). A session ends after 10 minutes without a new Short.",
    );
    expect(emptySessionLine(snap({ waitingCount: 2, notAnalyzedCount: 1 }))).toBe(
      "Waiting: 2 (AI limit reached, retrying automatically). Not enough information: 1. A session ends after 10 minutes without a new Short.",
    );
  });
});

describe("one name for the comparison period", () => {
  // Past days: 7 days before today with data (3 needed). Today: 20 Shorts.
  const past = [day(10, { anger: 1 }), day(10), day(20)]; // heavier 25%, anger 25%

  it("is the same phrase the backend uses", () => {
    expect(PAST_PERIOD).toBe("the 7 days before today");
  });

  it("comparison, notable change and local summary all use it, never the old names", () => {
    const f = insightFacts([...day(8, { anger: 1 }), ...day(12, { learning: 1 })], past)!;
    const lines = [comparisonText(f), notableText(f), localSummary(f)].filter((x): x is string => !!x);
    expect(lines.length).toBe(3);
    expect(comparisonText(f)).toBe("Higher than the 7 days before today (25%).");
    expect(notableText(f)).toBe("Learning: 60% today, 0% in the 7 days before today.");
    for (const line of lines) {
      expect(line.toLowerCase()).not.toMatch(/past 7 days|last week|this week|watched|viewed/);
    }
  });

  it("the weekly table's columns name their own dates", () => {
    expect(dayRange(["dailyLog_2026-12-14", "dailyLog_2026-12-20"])).toBe(
      `${new Date(2026, 11, 14).toLocaleDateString(undefined, { day: "numeric", month: "short" })} – ` +
        `${new Date(2026, 11, 20).toLocaleDateString(undefined, { day: "numeric", month: "short" })}`,
    );
  });
});
