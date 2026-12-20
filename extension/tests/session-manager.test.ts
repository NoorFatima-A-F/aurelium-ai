import { describe, it, expect } from "vitest";
import {
  SessionManager,
  MAX_REQUESTS_PER_SESSION,
  MIN_PROMPT_GAP_MS,
  ACTIVE_WINDOW_MS,
} from "../src/session/session-manager";
import { SESSION_GAP_MS } from "../src/types";
import { rep, scores } from "./helpers";

const T0 = 1_800_000_000_000;
const SEC = 1000;

function feed(sm: SessionManager, items: ReturnType<typeof rep>, start: number, step = 30 * SEC): number {
  let t = start;
  for (const c of items) {
    sm.recordAnalyzed(c, t);
    t += step;
  }
  return t - step; // time of the last item
}

describe("SessionManager — sessions", () => {
  it("keeps one session while Shorts keep coming", () => {
    const sm = new SessionManager(T0);
    const id1 = sm.recordAnalyzed(scores(), T0);
    const id2 = sm.recordAnalyzed(scores(), T0 + SESSION_GAP_MS); // exactly the gap → same session
    expect(id2).toBe(id1);
    expect(sm.getSnapshot(T0 + SESSION_GAP_MS).analyzedCount).toBe(2);
  });

  it("starts a new session with a new id after a gap > 10 min", () => {
    const sm = new SessionManager(T0);
    const id1 = sm.recordAnalyzed(scores({ stress: 1 }), T0);
    sm.recordAd(T0 + SEC);
    const later = T0 + SEC + SESSION_GAP_MS + 1;
    const id2 = sm.recordAnalyzed(scores(), later);
    expect(id2).not.toBe(id1);
    const snap = sm.getSnapshot(later);
    expect(snap.sessionId).toBe(id2);
    expect(snap.analyzedCount).toBe(1);
    expect(snap.adsSkipped).toBe(0);
    expect(snap.heavyCount).toBe(0);
    expect(snap.sessionStartMs).toBe(later);
  });

  it("a late-recorded Short (retried after a rate limit) never moves lastItemAt backwards", () => {
    const sm = new SessionManager(T0);
    const id = sm.recordAnalyzed(scores(), T0 + 60 * SEC);
    expect(sm.recordAnalyzed(scores(), T0 + 30 * SEC)).toBe(id); // detected earlier, recorded later
    const snap = sm.getSnapshot(T0 + 60 * SEC);
    expect(snap.lastItemAt).toBe(T0 + 60 * SEC);
    expect(snap.sessionStartMs).toBe(T0 + 30 * SEC);
    expect(snap.analyzedCount).toBe(2);
  });

  it("ads and insufficient-context items do not count as analyzed", () => {
    const sm = new SessionManager(T0);
    sm.recordAnalyzed(scores({ fear: 0.9 }), T0);
    sm.recordAd(T0 + SEC);
    sm.recordAd(T0 + 2 * SEC);
    sm.recordNotAnalyzed(T0 + 3 * SEC);
    const snap = sm.getSnapshot(T0 + 4 * SEC);
    expect(snap.analyzedCount).toBe(1);
    expect(snap.adsSkipped).toBe(2);
    expect(snap.notAnalyzedCount).toBe(1);
    expect(snap.heavyCount).toBe(1);
    expect(snap.heavyShare).toBe(1);
    expect(sm.items).toHaveLength(1);
  });

  it("ads keep the session alive", () => {
    const sm = new SessionManager(T0);
    const id = sm.recordAnalyzed(scores(), T0);
    sm.recordAd(T0 + 8 * 60 * SEC);
    expect(sm.recordAnalyzed(scores(), T0 + 16 * 60 * SEC)).toBe(id);
  });
});

describe("SessionManager — snapshot", () => {
  it("fills every contract field", () => {
    const sm = new SessionManager(T0);
    const items = [...rep(4), ...rep(6, { stress: 0.8 })];
    const last = feed(sm, items, T0);
    const snap = sm.getSnapshot(last + 10 * SEC);
    expect(snap).toMatchObject({
      sessionStartMs: T0,
      lastItemAt: last,
      durationMs: last + 10 * SEC - T0,
      analyzedCount: 10,
      adsSkipped: 0,
      notAnalyzedCount: 0,
      heavyCount: 6,
      feedMix: null, // Feed mix needs 20 analyzed Shorts
      interventionState: "MONITORING",
      promptsThisSession: 0,
    });
    expect(snap.heavyShare).toBeCloseTo(0.6);
    expect(snap.categoryCounts.stress).toBe(6);
    expect(snap.categoryCounts.uplifting).toBe(0);
    // stress and "heavy" change equally → the specific category (stress) is named
    expect(snap.comparison).toEqual({ key: "stress", windowSize: 5, firstCount: 1, lastCount: 5 });
    expect(typeof snap.sessionId).toBe("string");
    expect(snap.sessionId.length).toBeGreaterThan(8);
  });

  it("shows the Feed mix from 20 analyzed Shorts", () => {
    const sm = new SessionManager(T0);
    const last = feed(sm, rep(19, { comparison: 1 }), T0);
    expect(sm.getSnapshot(last + SEC).feedMix).toBeNull();
    sm.recordAnalyzed(scores(), last + 30 * SEC);
    expect(sm.getSnapshot(last + 31 * SEC).feedMix).toBe("mostly_heavy");
  });

  it("has null feedMix and comparison below 10 items", () => {
    const sm = new SessionManager(T0);
    feed(sm, rep(9, { anger: 1 }), T0);
    const snap = sm.getSnapshot(T0 + 5 * 60 * SEC);
    expect(snap.feedMix).toBeNull();
    expect(snap.comparison).toBeNull();
    expect(snap.heavyCount).toBe(9);
  });

  it("durationMs stops at the last Short once the user has been idle a while", () => {
    const sm = new SessionManager(T0);
    sm.recordAnalyzed(scores(), T0);
    sm.recordAnalyzed(scores(), T0 + 60 * SEC);
    expect(sm.getSnapshot(T0 + 60 * SEC + ACTIVE_WINDOW_MS + 1).durationMs).toBe(60 * SEC);
  });

  it("an empty session has zero duration", () => {
    const snap = new SessionManager(T0).getSnapshot(T0 + 60 * SEC);
    expect(snap.analyzedCount).toBe(0);
    expect(snap.lastItemAt).toBeNull();
    expect(snap.durationMs).toBe(0);
    expect(snap.heavyShare).toBe(0);
  });

  it("returns an empty snapshot for a fresh session once the gap has passed", () => {
    const sm = new SessionManager(T0);
    const last = feed(sm, rep(12, { sadness: 1 }), T0);
    sm.recordAd(last + SEC);
    const old = sm.getSnapshot(last + SEC).sessionId;
    const snap = sm.getSnapshot(last + SEC + SESSION_GAP_MS + 1);
    expect(snap.sessionId).not.toBe(old);
    expect(snap).toMatchObject({
      analyzedCount: 0,
      adsSkipped: 0,
      notAnalyzedCount: 0,
      heavyCount: 0,
      heavyShare: 0,
      lastItemAt: null,
      durationMs: 0,
      feedMix: null,
      comparison: null,
      promptsThisSession: 0,
    });
    // The next Short joins that fresh session.
    expect(sm.recordAnalyzed(scores(), last + SESSION_GAP_MS + 5 * SEC)).toBe(snap.sessionId);
  });
});

describe("SessionManager — persistence", () => {
  it("toState/loadState round-trips", () => {
    const sm = new SessionManager(T0);
    feed(sm, rep(11, { comparison: 0.7 }), T0);
    sm.recordAd(T0 + 400 * SEC);
    sm.recordNotAnalyzed(T0 + 401 * SEC);
    sm.countRequest();
    sm.markPrompted(T0 + 402 * SEC);
    const state = sm.toState();

    const restored = new SessionManager(T0 + 999 * SEC);
    expect(restored.loadState(JSON.parse(JSON.stringify(state)))).toBe(true);
    expect(restored.toState()).toEqual(state);
    expect(restored.getSnapshot(T0 + 403 * SEC)).toEqual(sm.getSnapshot(T0 + 403 * SEC));
  });

  it("toState returns a copy", () => {
    const sm = new SessionManager(T0);
    sm.recordAnalyzed(scores(), T0);
    const st = sm.toState();
    st.items.push(scores());
    st.items[0].stress = 1;
    expect(sm.items).toHaveLength(1);
    expect(sm.items[0].stress).toBe(0);
  });

  it("rejects legacy v0.1 state and keeps a fresh session", () => {
    const sm = new SessionManager(T0);
    const legacy = {
      items: [{ observedAt: T0, contentImpact: 0.4, sentiment: 0, emotionalIntensity: 0.3, topicTags: [] }],
      sessionStartMs: T0,
      observedItemCount: 3,
      totalAnalyzedCount: 1,
      interventionState: "COOLDOWN",
      promptsThisSession: 0,
    };
    expect(sm.loadState(legacy)).toBe(false);
    expect(sm.loadState(null)).toBe(false);
    expect(sm.getSnapshot(T0).analyzedCount).toBe(0);
  });

  it("keeps the paused state across a new session", () => {
    const sm = new SessionManager(T0);
    sm.recordAnalyzed(scores(), T0);
    sm.pause();
    sm.reset(T0 + SEC);
    expect(sm.interventionState).toBe("PAUSED");
    sm.resume();
    expect(sm.interventionState).toBe("MONITORING");
  });
});

describe("SessionManager — heads-up and cap", () => {
  const heavy = () => [...rep(4), ...rep(6, { stress: 1 })];

  it("never prompts when off or paused", () => {
    const sm = new SessionManager(T0);
    const last = feed(sm, heavy(), T0);
    expect(sm.checkHeadsUp("off", last)).toBeNull();
    sm.pause();
    expect(sm.checkHeadsUp("normal", last)).toBeNull();
  });

  it("rare: at most one per session", () => {
    const sm = new SessionManager(T0);
    let last = feed(sm, heavy(), T0);
    const info = sm.checkHeadsUp("rare", last);
    expect(info).toEqual({ key: "stress", count: 6, window: 10 });
    sm.markPrompted(last);
    expect(sm.interventionState).toBe("PROMPTED");
    expect(sm.checkHeadsUp("rare", last)).toBeNull();
    sm.headsUpResponse("ok");
    expect(sm.interventionState).toBe("MONITORING");
    last = feed(sm, rep(10, { stress: 1 }), last + 30 * SEC, 2 * 60 * SEC);
    expect(sm.checkHeadsUp("rare", last)).toBeNull();
  });

  it("normal: a second prompt needs 10 minutes since the first", () => {
    const sm = new SessionManager(T0);
    const last = feed(sm, heavy(), T0);
    sm.markPrompted(last);
    sm.headsUpResponse("ok");
    expect(sm.checkHeadsUp("normal", last + MIN_PROMPT_GAP_MS - 1)).toBeNull();
    expect(sm.checkHeadsUp("normal", last + MIN_PROMPT_GAP_MS)).not.toBeNull();
    sm.markPrompted(last + MIN_PROMPT_GAP_MS);
    sm.headsUpResponse("ok");
    expect(sm.checkHeadsUp("normal", last + 3 * MIN_PROMPT_GAP_MS)).toBeNull();
    expect(sm.promptsThisSession).toBe(2);
  });

  it("mute_session stops prompts for this session only", () => {
    const sm = new SessionManager(T0);
    const last = feed(sm, heavy(), T0);
    sm.markPrompted(last);
    sm.headsUpResponse("mute_session");
    expect(sm.interventionState).toBe("MONITORING");
    expect(sm.checkHeadsUp("normal", last + 2 * MIN_PROMPT_GAP_MS)).toBeNull();
    const next = last + SESSION_GAP_MS + 1;
    feed(sm, heavy(), next);
    expect(sm.promptsThisSession).toBe(0);
    expect(sm.checkHeadsUp("normal", next + 10 * 30 * SEC)).not.toBeNull();
  });

  it("an unanswered card does not block forever", () => {
    const sm = new SessionManager(T0);
    const last = feed(sm, heavy(), T0);
    sm.markPrompted(last);
    expect(sm.checkHeadsUp("normal", last + MIN_PROMPT_GAP_MS)).not.toBeNull();
    expect(sm.interventionState).toBe("MONITORING");
  });

  it("caps backend requests per session and resets with a new session", () => {
    const sm = new SessionManager(T0);
    sm.recordAnalyzed(scores(), T0);
    for (let i = 0; i < MAX_REQUESTS_PER_SESSION; i++) sm.countRequest();
    expect(sm.canRequest()).toBe(false);
    sm.rolloverIfStale(T0 + SESSION_GAP_MS + 1);
    expect(sm.canRequest()).toBe(true);
    expect(MAX_REQUESTS_PER_SESSION).toBe(200);
  });
});

describe("SessionManager — couldn't analyze (missed) counter", () => {
  it("counts missed Shorts, resolves them, never below 0, and reports waitingCount 0", () => {
    const sm = new SessionManager(T0);
    const id = sm.recordMissed(T0);
    sm.recordMissed(T0 + SEC);
    let snap = sm.getSnapshot(T0 + 2 * SEC);
    expect(snap.sessionId).toBe(id);
    expect(snap).toMatchObject({ missedCount: 2, waitingCount: 0, analyzedCount: 0, lastItemAt: T0 + SEC });
    sm.resolveMissed();
    sm.resolveMissed();
    sm.resolveMissed();
    snap = sm.getSnapshot(T0 + 2 * SEC);
    expect(snap.missedCount).toBe(0);
  });

  it("a new session (reset or rollover) starts with 0 missed", () => {
    const sm = new SessionManager(T0);
    sm.recordMissed(T0);
    sm.reset(T0 + SEC);
    expect(sm.getSnapshot(T0 + SEC).missedCount).toBe(0);
    sm.recordMissed(T0 + 2 * SEC);
    expect(sm.getSnapshot(T0 + 3 * SEC + SESSION_GAP_MS).missedCount).toBe(0);
  });

  it("persists the counter and loads states saved before it existed with 0", () => {
    const sm = new SessionManager(T0);
    sm.recordMissed(T0);
    const restored = new SessionManager(T0);
    expect(restored.loadState(JSON.parse(JSON.stringify(sm.toState())))).toBe(true);
    expect(restored.getSnapshot(T0).missedCount).toBe(1);

    const { missed: _missed, ...oldState } = sm.toState();
    const old = new SessionManager(T0);
    expect(old.loadState(oldState)).toBe(true);
    expect(old.getSnapshot(T0).missedCount).toBe(0);
    expect(old.sessionId).toBe(sm.sessionId);
  });
});
