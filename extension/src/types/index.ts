/**
 * types/index.ts — shared contract for the whole extension (v0.2).
 *
 * Aurelium AI measures what Shorts CONTAIN (exposure), never what they do to
 * the viewer. Scores are estimates of content characteristics from an LLM.
 * Raw titles/captions/comments are never stored anywhere in the extension.
 */

// ── Categories ──────────────────────────────────────────────────────────────

export const CATEGORY_KEYS = ["stress", "comparison", "anger", "sadness", "fear", "uplifting", "learning"] as const;
export type CategoryKey = (typeof CATEGORY_KEYS)[number];

/** The five categories that make a Short count as "heavy". */
export const HEAVY_KEYS: readonly CategoryKey[] = ["stress", "comparison", "anger", "sadness", "fear"];

export const CATEGORY_LABELS: Record<CategoryKey, string> = {
  stress: "Stress & pressure",
  comparison: "Comparison & envy",
  anger: "Anger & conflict",
  sadness: "Sadness & loneliness",
  fear: "Fear & doom",
  uplifting: "Uplifting & funny",
  learning: "Learning",
};

/** A category is "clearly present" in a Short when its score is >= this. */
export const CLEAR_THRESHOLD = 0.5;

export type CategoryScores = Record<CategoryKey, number>;

// ── Themes (fixed list; the model picks up to 2) ────────────────────────────

export const THEME_KEYS = [
  "wealth_luxury",
  "appearance_fitness",
  "relationships_dating",
  "family",
  "work_hustle",
  "money_investing",
  "news_politics",
  "crime_accidents",
  "health_scares",
  "comedy_pranks",
  "food",
  "animals",
  "sport",
  "gaming",
  "music_dance",
  "tech",
  "religion",
  "motivation",
  "education",
  "other",
] as const;
export type ThemeKey = (typeof THEME_KEYS)[number];

export const THEME_LABELS: Record<ThemeKey, string> = {
  wealth_luxury: "Wealth & luxury",
  appearance_fitness: "Appearance & fitness",
  relationships_dating: "Relationships & dating",
  family: "Family",
  work_hustle: "Work & hustle",
  money_investing: "Money & investing",
  news_politics: "News & politics",
  crime_accidents: "Crime & accidents",
  health_scares: "Health scares",
  comedy_pranks: "Comedy & pranks",
  food: "Food",
  animals: "Animals",
  sport: "Sport",
  gaming: "Gaming",
  music_dance: "Music & dance",
  tech: "Tech",
  religion: "Religion",
  motivation: "Motivation",
  education: "Education",
  other: "Other",
};

// ── Backend contract ────────────────────────────────────────────────────────

/** POST {backendUrl}/api/analyze  body: AnalyzeRequest → ContentFeatures */
export interface AnalyzeRequest {
  text: string; // max 2000 chars
  source: "youtube_shorts";
}

export interface ContentFeatures {
  categories: CategoryScores; // each 0..1
  intensity: number; // 0..1, valence-free (comedy can be intense)
  sentiment: number; // -1..1
  themes: ThemeKey[]; // 0..2 items
  /** Short phrase per category with score >= 0.5 naming the cue; never quotes the video. */
  evidence: Partial<Record<CategoryKey, string>>;
  isPromotional: boolean; // ad / product promotion
  language: string; // e.g. "en", "ur", "hi", "mixed"
  insufficientContext: boolean;
  model: string;
  promptVersion: string;
}

/** GET {backendUrl}/health → HealthResponse */
export interface HealthResponse {
  status: "ok";
  provider: "gemini" | "mock";
  model: string;
  promptVersion: string;
  version: string;
}

/** POST {backendUrl}/api/summary  body: SummaryRequest → SummaryResponse */
export interface SummaryRequest {
  date: string; // YYYY-MM-DD (local)
  analyzed: number;
  adsSkipped: number;
  categoryCounts: Record<CategoryKey, number>;
  heavyCount: number;
  /**
   * POOLED share per category over the previous 7 local days (sum of counts /
   * sum of analyzed, 0..1), or null when fewer than 3 of those days have data.
   */
  weeklyShares: Record<CategoryKey, number> | null;
  weeklyHeavyShare: number | null; // pooled the same way
  topThemes: { theme: ThemeKey; count: number }[]; // up to 5
}

export interface SummaryResponse {
  summary: string; // 2-4 sentences, ends with the fixed disclaimer
  source: "gemini" | "template";
  model?: string;
}

// ── Stored data ─────────────────────────────────────────────────────────────

/**
 * One entry per Short in chrome.storage.local under `dailyLog_YYYY-MM-DD`
 * (LOCAL date, see metrics.localDateKey). Never contains titles, captions,
 * comments, video ids or the model's evidence phrases. Entries older than 30 days are deleted.
 */
export interface DailyLogEntry {
  timestamp: number; // epoch ms
  sessionId: string;
  isAd: boolean; // sponsored Short (skipped, not analyzed) or model said promotional
  insufficientContext: boolean;
  categories: CategoryScores; // all 0 for ads
  intensity: number;
  themes: ThemeKey[];
  // No `evidence`: Gemini's evidence phrases are not persisted (removed in 0.2.x;
  // older stored entries are stripped by the service worker's storage cleanup).
  model: string;
  promptVersion: string;
}

// ── Session ─────────────────────────────────────────────────────────────────

/** A session ends after this much time without a new Short. */
export const SESSION_GAP_MS = 10 * 60 * 1000;

export type FeedMix = "mostly_light" | "mixed" | "mostly_heavy";

export const FEED_MIX_LABELS: Record<FeedMix, string> = {
  mostly_light: "Mostly light",
  mixed: "Mixed",
  mostly_heavy: "Mostly heavy",
};

/** First-vs-last comparison inside one sitting, in counts. */
export interface SessionComparison {
  /** "heavy" = any heavy category clearly present. */
  key: CategoryKey | "heavy";
  windowSize: number; // 5 (halves of 10-19) or 10 (20+)
  firstCount: number; // in the first `windowSize` analyzed Shorts
  lastCount: number; // in the last `windowSize` analyzed Shorts
}

export type InterventionState = "MONITORING" | "PROMPTED" | "PAUSED";

export interface SessionSnapshot {
  sessionId: string;
  sessionStartMs: number;
  lastItemAt: number | null;
  durationMs: number; // first to last Short (or to now while active)
  analyzedCount: number; // analyzed, excluding ads and insufficient-context items
  adsSkipped: number;
  notAnalyzedCount: number; // insufficient context ("Not enough information")
  /** Shorts in this session that could not be analyzed (backend offline, AI limit, timeout, queue dropped). Never counted in any number. */
  missedCount: number;
  /** Shorts waiting in the retry queue right now (filled in by the service worker). */
  waitingCount: number;
  categoryCounts: Record<CategoryKey, number>;
  heavyCount: number;
  heavyShare: number; // heavyCount / analyzedCount (0 when none)
  feedMix: FeedMix | null; // null when analyzedCount < MIN_ITEMS_FOR_MIX
  comparison: SessionComparison | null; // null when analyzedCount < 10
  interventionState: InterventionState;
  promptsThisSession: number;
}

// ── Settings ────────────────────────────────────────────────────────────────

/** off = never; rare = at most 1 heads-up per session; normal = at most 2. */
export type HeadsUpMode = "off" | "rare" | "normal";

export interface Settings {
  enabled: boolean;
  headsUp: HeadsUpMode;
  backendUrl: string;
}

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  headsUp: "rare",
  backendUrl: "http://127.0.0.1:8787",
};

// ── Messages ────────────────────────────────────────────────────────────────

export interface HeadsUpInfo {
  key: CategoryKey | "heavy"; // dominant heavy category in the window, or "heavy"
  count: number; // Shorts with it in the last `window`
  window: number; // 10
  /** Present only when the session started lighter: count in the first 5. */
  firstCount?: number;
  /** True for the "Preview card" button: a sample card, not based on the feed and not recorded. */
  preview?: boolean;
}

export type ExtensionMessage =
  | {
      type: "CONTENT_DETECTED";
      payload: {
        text: string; // never stored; sent to the backend only
        fingerprint: string;
        isSponsored: boolean;
        musicInfo?: string;
        topComments?: string[];
      };
    }
  | { type: "SESSION_SNAPSHOT_REQUEST" }
  | { type: "SESSION_SNAPSHOT"; payload: SessionSnapshot }
  | { type: "SET_MONITORING"; payload: { enabled: boolean } }
  | { type: "CLEAR_SESSION" }
  | { type: "DELETE_ALL_DATA" }
  | { type: "SHOW_HEADS_UP"; payload: HeadsUpInfo }
  | { type: "HEADS_UP_RESPONSE"; payload: { action: "open_report" | "ok" | "mute_session" } }
  | { type: "OPEN_REPORT" }
  /** Popup "Preview card": show a sample heads-up card on the active Shorts tab (not recorded). */
  | { type: "PREVIEW_HEADS_UP" };

/**
 * What happened to the most recent Short (chrome.storage.session `aurLastResult`).
 * "rate_limited": Gemini's per-minute quota was full; the Short is queued in memory
 * and retried automatically (detail may say when).
 */
export interface LastResult {
  ok: boolean;
  reason:
    | "analyzed"
    | "paused"
    | "duplicate"
    | "ad_skipped"
    | "insufficient_context"
    | "request_cap_reached"
    | "backend_error"
    | "rate_limited";
  detail?: string;
  at: number;
}
