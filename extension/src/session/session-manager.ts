/**
 * session-manager.ts
 *
 * One "sitting" of Shorts. Holds only category scores in viewing order plus
 * counters — never text, titles, comments or video ids.
 *
 * A new session starts automatically when a Short arrives more than
 * SESSION_GAP_MS after the previous one. All user-facing numbers are computed
 * with metrics.ts so popup, dashboard and heads-up card always agree.
 */

import {
  CATEGORY_KEYS,
  SESSION_GAP_MS,
  type CategoryScores,
  type HeadsUpInfo,
  type HeadsUpMode,
  type InterventionState,
  type SessionSnapshot,
} from "../types";
import {
  emptyCounts,
  feedMix,
  headsUpCheck,
  isClear,
  isHeavy,
  sessionComparison,
} from "./metrics";

/** Max heads-up cards per session for each mode. */
export const MAX_PROMPTS: Record<HeadsUpMode, number> = { off: 0, rare: 1, normal: 2 };
/** A second heads-up needs at least this long since the first. */
export const MIN_PROMPT_GAP_MS = 10 * 60 * 1000;
/** A PROMPTED state with no answer falls back to MONITORING after this long. */
export const PROMPT_STALE_MS = 2 * 60 * 1000;
/** While the last Short is this recent, durationMs runs to "now". */
export const ACTIVE_WINDOW_MS = 2 * 60 * 1000;
/** Backend requests allowed per session. */
export const MAX_REQUESTS_PER_SESSION = 200;

/** Serialisable session state (chrome.storage.session "aurSession"). */
export interface SessionState {
  sessionId: string;
  sessionStartMs: number;
  lastItemAt: number | null;
  /** Analyzed, non-ad, non-insufficient items in viewing order. */
  items: CategoryScores[];
  adsSkipped: number;
  notAnalyzed: number;
  /** Shorts that could not be analyzed (backend offline, AI limit, timeout, queue dropped). */
  missed: number;
  interventionState: InterventionState;
  promptsThisSession: number;
  lastPromptAt: number | null;
  /** Backend requests made in this session (request cap). */
  requestCount: number;
}

export function newSessionId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function isScores(v: unknown): v is CategoryScores {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return CATEGORY_KEYS.every((k) => typeof o[k] === "number" && Number.isFinite(o[k]));
}

export class SessionManager {
  private s: SessionState;

  constructor(now: number = Date.now()) {
    this.s = SessionManager.fresh(now, false);
  }

  private static fresh(now: number, paused: boolean): SessionState {
    return {
      sessionId: newSessionId(),
      sessionStartMs: now,
      lastItemAt: null,
      items: [],
      adsSkipped: 0,
      notAnalyzed: 0,
      missed: 0,
      interventionState: paused ? "PAUSED" : "MONITORING",
      promptsThisSession: 0,
      lastPromptAt: null,
      requestCount: 0,
    };
  }

  // ── Persistence ──────────────────────────────────────────────────────────

  toState(): SessionState {
    return { ...this.s, items: this.s.items.map((c) => ({ ...c })) };
  }

  /**
   * Restore state saved by toState(). Returns false (and keeps a fresh
   * session) when the data is missing or in an old/unknown format.
   */
  loadState(state: unknown): boolean {
    if (!state || typeof state !== "object") return false;
    const st = state as Partial<SessionState>;
    if (
      typeof st.sessionId !== "string" ||
      !st.sessionId ||
      typeof st.sessionStartMs !== "number" ||
      !Array.isArray(st.items) ||
      !st.items.every(isScores)
    ) {
      return false;
    }
    const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
    const states: InterventionState[] = ["MONITORING", "PROMPTED", "PAUSED"];
    this.s = {
      sessionId: st.sessionId,
      sessionStartMs: st.sessionStartMs,
      lastItemAt: typeof st.lastItemAt === "number" ? st.lastItemAt : null,
      items: st.items.map((c) => ({ ...c })),
      adsSkipped: num(st.adsSkipped),
      notAnalyzed: num(st.notAnalyzed),
      missed: num(st.missed), // states saved before 0.2.1 have no counter: 0
      interventionState: states.includes(st.interventionState as InterventionState)
        ? (st.interventionState as InterventionState)
        : "MONITORING",
      promptsThisSession: num(st.promptsThisSession),
      lastPromptAt: typeof st.lastPromptAt === "number" ? st.lastPromptAt : null,
      requestCount: num(st.requestCount),
    };
    return true;
  }

  // ── Accessors ────────────────────────────────────────────────────────────

  get sessionId(): string {
    return this.s.sessionId;
  }
  get items(): readonly CategoryScores[] {
    return this.s.items;
  }
  get interventionState(): InterventionState {
    return this.s.interventionState;
  }
  get promptsThisSession(): number {
    return this.s.promptsThisSession;
  }
  get requestCount(): number {
    return this.s.requestCount;
  }
  get isPaused(): boolean {
    return this.s.interventionState === "PAUSED";
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────

  /** Whether the session has gone quiet for longer than SESSION_GAP_MS. */
  isStale(now: number = Date.now()): boolean {
    return this.s.lastItemAt !== null && now - this.s.lastItemAt > SESSION_GAP_MS;
  }

  /** Start a new session if the previous one is stale. Returns true if it did. */
  rolloverIfStale(now: number = Date.now()): boolean {
    if (!this.isStale(now)) return false;
    this.reset(now);
    return true;
  }

  /** Start a new, empty session (keeps the paused state). */
  reset(now: number = Date.now()): void {
    this.s = SessionManager.fresh(now, this.isPaused);
  }

  pause(): void {
    this.s.interventionState = "PAUSED";
  }

  resume(): void {
    if (this.s.interventionState === "PAUSED") this.s.interventionState = "MONITORING";
  }

  /** Count one backend request against the per-session cap. */
  countRequest(): void {
    this.s.requestCount++;
  }

  canRequest(): boolean {
    return this.s.requestCount < MAX_REQUESTS_PER_SESSION;
  }

  /**
   * `now` may be slightly in the past (a rate-limited Short recorded after a
   * retry keeps its detection time): never move lastItemAt backwards.
   */
  private touch(now: number): void {
    this.rolloverIfStale(now);
    if (this.s.lastItemAt === null) {
      this.s.sessionStartMs = now;
      this.s.lastItemAt = now;
    } else {
      if (now < this.s.sessionStartMs) this.s.sessionStartMs = now;
      this.s.lastItemAt = Math.max(this.s.lastItemAt, now);
    }
  }

  // ── Recording (each returns the session id the item belongs to) ──────────

  recordAnalyzed(categories: CategoryScores, now: number = Date.now()): string {
    this.touch(now);
    const copy = Object.fromEntries(
      CATEGORY_KEYS.map((k) => [k, categories[k] ?? 0])
    ) as CategoryScores;
    this.s.items.push(copy);
    return this.s.sessionId;
  }

  recordAd(now: number = Date.now()): string {
    this.touch(now);
    this.s.adsSkipped++;
    return this.s.sessionId;
  }

  recordNotAnalyzed(now: number = Date.now()): string {
    this.touch(now);
    this.s.notAnalyzed++;
    return this.s.sessionId;
  }

  /** A Short in this session that could not be analyzed (never counted in any number). */
  recordMissed(now: number = Date.now()): string {
    this.touch(now);
    this.s.missed++;
    return this.s.sessionId;
  }

  /** A Short counted by recordMissed() was analyzed after all. */
  resolveMissed(): void {
    this.s.missed = Math.max(0, this.s.missed - 1);
  }

  // ── Heads-up ─────────────────────────────────────────────────────────────

  /**
   * Whether a heads-up card should show now (does not change state; call
   * markPrompted() once the card was actually delivered).
   */
  checkHeadsUp(mode: HeadsUpMode, now: number = Date.now()): HeadsUpInfo | null {
    if (mode === "off") return null;
    // An unanswered card (tab closed, message lost) must not block forever.
    if (
      this.s.interventionState === "PROMPTED" &&
      this.s.lastPromptAt !== null &&
      now - this.s.lastPromptAt > PROMPT_STALE_MS
    ) {
      this.s.interventionState = "MONITORING";
    }
    if (this.s.interventionState !== "MONITORING") return null;
    if (this.s.promptsThisSession >= MAX_PROMPTS[mode]) return null;
    if (
      this.s.promptsThisSession > 0 &&
      this.s.lastPromptAt !== null &&
      now - this.s.lastPromptAt < MIN_PROMPT_GAP_MS
    ) {
      return null;
    }
    return headsUpCheck(this.s.items);
  }

  markPrompted(now: number = Date.now()): void {
    this.s.interventionState = "PROMPTED";
    this.s.promptsThisSession++;
    this.s.lastPromptAt = now;
  }

  headsUpResponse(action: "open_report" | "ok" | "mute_session"): void {
    if (this.s.interventionState === "PROMPTED") this.s.interventionState = "MONITORING";
    if (action === "mute_session") {
      this.s.promptsThisSession = Math.max(this.s.promptsThisSession, MAX_PROMPTS.normal);
    }
  }

  // ── Snapshot ─────────────────────────────────────────────────────────────

  /**
   * Snapshot for popup/dashboard. When the session has gone stale a new empty
   * session is started first, so a stale sitting is never shown as current.
   */
  getSnapshot(now: number = Date.now()): SessionSnapshot {
    this.rolloverIfStale(now);
    const s = this.s;
    const items = s.items;
    const counts = emptyCounts();
    let heavyCount = 0;
    for (const c of items) {
      for (const k of CATEGORY_KEYS) if (isClear(c[k])) counts[k]++;
      if (isHeavy(c)) heavyCount++;
    }
    const n = items.length;
    const heavyShare = n ? heavyCount / n : 0;

    let durationMs = 0;
    if (s.lastItemAt !== null) {
      const end = now - s.lastItemAt <= ACTIVE_WINDOW_MS ? now : s.lastItemAt;
      durationMs = Math.max(0, end - s.sessionStartMs);
    }

    return {
      sessionId: s.sessionId,
      sessionStartMs: s.sessionStartMs,
      lastItemAt: s.lastItemAt,
      durationMs,
      analyzedCount: n,
      adsSkipped: s.adsSkipped,
      notAnalyzedCount: s.notAnalyzed,
      missedCount: s.missed,
      waitingCount: 0, // the service worker fills in its retry-queue length
      categoryCounts: counts,
      heavyCount,
      heavyShare,
      feedMix: feedMix(heavyShare, n),
      comparison: sessionComparison(items),
      interventionState: s.interventionState,
      promptsThisSession: s.promptsThisSession,
    };
  }
}
