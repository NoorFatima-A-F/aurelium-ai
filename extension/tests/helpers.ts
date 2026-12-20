import { CATEGORY_KEYS, type CategoryScores, type DailyLogEntry } from "../src/types";

export function scores(partial: Partial<CategoryScores> = {}): CategoryScores {
  const out = Object.fromEntries(CATEGORY_KEYS.map((k) => [k, 0])) as CategoryScores;
  return { ...out, ...partial };
}

export function entry(partial: Partial<DailyLogEntry> = {}): DailyLogEntry {
  return {
    timestamp: 0,
    sessionId: "s1",
    isAd: false,
    insufficientContext: false,
    categories: scores(),
    intensity: 0,
    themes: [],
    model: "test",
    promptVersion: "v1",
    ...partial,
  };
}

/** n copies of the same scores. */
export function rep(n: number, partial: Partial<CategoryScores> = {}): CategoryScores[] {
  return Array.from({ length: n }, () => scores(partial));
}
