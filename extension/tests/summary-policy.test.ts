import { describe, it, expect } from "vitest";
import {
  SUMMARY_RETRY_MS,
  SUMMARY_WORDING,
  isCurrentCachedSummary,
  shouldRequestSummary,
  type CachedSummary,
} from "../src/dashboard/summary-policy";

const NOW = 1_800_000_000_000;
const cache = (over: Partial<CachedSummary> = {}): CachedSummary => ({
  analyzed: 20,
  text: "x",
  source: "gemini",
  at: NOW - 60_000,
  ...over,
});

describe("shouldRequestSummary", () => {
  it("requests when nothing is cached", () => {
    expect(shouldRequestSummary(null, 1, NOW)).toBe(true);
  });

  it("keeps the >= 10 change rule (never on every log write)", () => {
    expect(shouldRequestSummary(cache(), 21, NOW)).toBe(false);
    expect(shouldRequestSummary(cache(), 29, NOW)).toBe(false);
    expect(shouldRequestSummary(cache(), 30, NOW)).toBe(true);
    expect(shouldRequestSummary(cache(), 10, NOW)).toBe(true);
  });

  it("after a template or failed summary, retries the backend at most once per 10 minutes", () => {
    const failed = cache({ source: "template", at: NOW - 60_000 });
    expect(shouldRequestSummary(failed, 25, NOW)).toBe(false); // < 10 change
    expect(shouldRequestSummary(failed, 35, NOW)).toBe(false); // >= 10 change, but within 10 min
    expect(shouldRequestSummary(cache({ source: "template", at: NOW - SUMMARY_RETRY_MS }), 35, NOW)).toBe(true);
    expect(shouldRequestSummary(cache({ source: "template", at: NOW - SUMMARY_RETRY_MS }), 25, NOW)).toBe(false);
  });
});

describe("cached summary wording version", () => {
  it("accepts only entries written with the current wording", () => {
    expect(isCurrentCachedSummary(cache({ wording: SUMMARY_WORDING }))).toBe(true);
    // Written before the wording change ("your past 7 days"): treated as no cache.
    expect(isCurrentCachedSummary(cache())).toBe(false);
    expect(isCurrentCachedSummary(cache({ wording: SUMMARY_WORDING - 1 }))).toBe(false);
    expect(isCurrentCachedSummary(null)).toBe(false);
    expect(isCurrentCachedSummary({ wording: SUMMARY_WORDING })).toBe(false);
  });
});
