/**
 * summary-policy.ts — when the dashboard may call POST /api/summary.
 *
 * The daily summary is cached in chrome.storage.local under `aurSummary_<date>`
 * (deleted by "Delete my data" and after 30 days). It is never requested on
 * every log write.
 */

export type SummarySource = "gemini" | "template" | "local";

export interface CachedSummary {
  analyzed: number;
  text: string;
  source: SummarySource;
  at: number;
  /** SUMMARY_WORDING when the text was written; older entries have none. */
  wording?: number;
}

/**
 * Bump when the summary wording changes, so a summary cached earlier today is
 * replaced at once instead of after 10 more Shorts.
 * 2: the comparison period is called "the 7 days before today" (was "your past 7 days").
 */
export const SUMMARY_WORDING = 2;

/** A cached entry that is well-formed and written with the current wording. */
export function isCurrentCachedSummary(v: unknown): v is CachedSummary {
  const c = v as CachedSummary | null;
  return (
    !!c && typeof c.text === "string" && typeof c.analyzed === "number" && c.wording === SUMMARY_WORDING
  );
}

/** Re-request only when today's analyzed count moved by at least this much... */
export const SUMMARY_REFRESH_DELTA = 10;
/** ...and, after a template or failed summary, at most once per this interval. */
export const SUMMARY_RETRY_MS = 10 * 60 * 1000;

/**
 * Whether to call the backend for a new summary: without a cache, or once the
 * analyzed count moved by >= SUMMARY_REFRESH_DELTA; when the cached text is a
 * template (backend fallback or backend unreachable), also not within
 * SUMMARY_RETRY_MS of the previous attempt.
 */
export function shouldRequestSummary(cached: CachedSummary | null, analyzed: number, now: number): boolean {
  if (!cached) return true;
  if (Math.abs(analyzed - cached.analyzed) < SUMMARY_REFRESH_DELTA) return false;
  if (cached.source !== "gemini" && now - cached.at < SUMMARY_RETRY_MS) return false;
  return true;
}
