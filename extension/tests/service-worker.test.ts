/**
 * Pipeline tests for the service worker with a minimal in-memory chrome mock.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { CATEGORY_KEYS, type ExtensionMessage, type LastResult } from "../src/types";
import { localDateKey } from "../src/session/metrics";

type Listener = (...args: any[]) => any;

function makeArea() {
  const data: Record<string, unknown> = {};
  return {
    data,
    get: vi.fn(async (keys: string | string[] | null) => {
      const clone = (v: unknown) => JSON.parse(JSON.stringify(v));
      if (keys === null) return clone(data);
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of list) if (k in data) out[k] = clone(data[k]);
      return out;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      // Yield first so overlapping read-modify-writes would race without the lock.
      await new Promise((r) => setTimeout(r, 1));
      Object.assign(data, JSON.parse(JSON.stringify(items)));
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k];
    }),
  };
}

let local: ReturnType<typeof makeArea>;
let sessionArea: ReturnType<typeof makeArea>;
let onMessage: Listener;
let tabMessages: { tabId: number; msg: ExtensionMessage }[];
let createdTabs: string[];

function installChrome() {
  local = makeArea();
  sessionArea = makeArea();
  tabMessages = [];
  createdTabs = [];
  (globalThis as any).chrome = {
    storage: { local, session: sessionArea, onChanged: { addListener: vi.fn() } },
    runtime: {
      onInstalled: { addListener: vi.fn() },
      onMessage: { addListener: (fn: Listener) => (onMessage = fn) },
      getURL: (p: string) => `chrome-extension://abc/${p}`,
      id: "abc",
    },
    alarms: { create: vi.fn(), onAlarm: { addListener: vi.fn() } },
    tabs: {
      query: vi.fn(async () => []),
      sendMessage: vi.fn(async (tabId: number, msg: ExtensionMessage) => {
        tabMessages.push({ tabId, msg });
        return { ok: true };
      }),
      create: vi.fn(async ({ url }: { url: string }) => {
        createdTabs.push(url);
        return {};
      }),
      update: vi.fn(async () => ({})),
    },
    windows: { update: vi.fn(async () => ({})) },
    scripting: { executeScript: vi.fn(async () => []) },
  };
}

function send(message: ExtensionMessage, tabId = 7): Promise<any> {
  return new Promise((resolve) => onMessage(message, { tab: { id: tabId } }, resolve));
}

function content(
  fp: string,
  text: string,
  extra: Partial<{ isSponsored: boolean; musicInfo: string; topComments: string[] }> = {},
) {
  return send({
    type: "CONTENT_DETECTED",
    payload: { text, fingerprint: fp, isSponsored: false, ...extra },
  });
}

function features(over: Record<string, unknown> = {}) {
  const categories = Object.fromEntries(CATEGORY_KEYS.map((k) => [k, 0]));
  return {
    categories,
    intensity: 0.3,
    sentiment: 0,
    themes: ["food"],
    evidence: {},
    isPromotional: false,
    language: "en",
    insufficientContext: false,
    model: "mock-1",
    promptVersion: "p2",
    ...over,
  };
}

function okResponse(body: unknown) {
  return { ok: true, status: 200, json: async () => body } as Response;
}

let fetchMock: ReturnType<typeof vi.fn<any[], Promise<Response>>>;

async function loadWorker(preload?: () => void) {
  vi.resetModules();
  installChrome();
  preload?.();
  fetchMock = vi.fn<any[], Promise<Response>>(async () => okResponse(features()));
  (globalThis as any).fetch = fetchMock;
  await import("../src/background/service-worker");
  // Let init() finish.
  await send({ type: "SESSION_SNAPSHOT_REQUEST" });
}

const todayLog = () => (local.data[localDateKey()] as any[]) ?? [];

describe("service worker pipeline", () => {
  beforeEach(async () => {
    await loadWorker();
  });

  it("analyzes a Short, logs it without text, and counts it", async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse(
        features({ categories: { ...features().categories, stress: 0.8 }, evidence: { stress: "deadline panic" } }),
      ),
    );
    const r: LastResult = await content("yt-short-abc123", "My secret title", {
      musicInfo: "Artist - Song",
      topComments: ["nice"],
    });
    expect(r.reason).toBe("analyzed");

    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.source).toBe("youtube_shorts");
    expect(body.text).toContain('Audio track: "Artist - Song"');
    expect(body.text).toContain("Top comments:");
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:8787/api/analyze");

    const log = todayLog();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ isAd: false, insufficientContext: false, model: "mock-1", promptVersion: "p2" });
    expect(log[0].categories.stress).toBe(0.8);
    expect("evidence" in log[0]).toBe(false);

    const everything = JSON.stringify([local.data, sessionArea.data]);
    expect(everything).not.toContain("secret");
    expect(everything).not.toContain("abc123");
    expect(everything).not.toContain("nice");
    expect(everything).not.toContain("deadline panic");

    const snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.type).toBe("SESSION_SNAPSHOT");
    expect(snap.payload.analyzedCount).toBe(1);
    expect(snap.payload.heavyCount).toBe(1);
    expect(log[0].sessionId).toBe(snap.payload.sessionId);
  });

  it("never stores Gemini's evidence phrases in any log entry", async () => {
    const cats = features().categories;
    fetchMock
      .mockResolvedValueOnce(
        okResponse(
          features({
            categories: { ...cats, fear: 0.9, anger: 0.7 },
            evidence: { fear: "doom headline", anger: "shouting match" },
          }),
        ),
      )
      .mockResolvedValueOnce(okResponse(features({ isPromotional: true, evidence: { stress: "buy now pressure" } })))
      .mockResolvedValueOnce(okResponse(features({ insufficientContext: true, evidence: { sadness: "sad emoji" } })));
    await content("ev1", "evidence one");
    await content("ev2", "evidence two");
    await content("ev3", "evidence three");
    const log = todayLog();
    expect(log).toHaveLength(3);
    for (const e of log) expect(Object.keys(e)).not.toContain("evidence");
    const everything = JSON.stringify([local.data, sessionArea.data]);
    expect(everything).not.toContain("evidence");
    expect(everything).not.toContain("doom headline");
    expect(everything).not.toContain("shouting match");
  });

  it("a backend reply resolving during DELETE_ALL_DATA does not re-create a log entry", async () => {
    await content("keep", "logged before delete");
    expect(todayLog()).toHaveLength(1);

    let resolveFetch!: (r: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (resolveFetch = r)));
    const pendingShort = content("race", "in flight during delete");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    // The delete's first storage read releases the backend reply mid-delete.
    const realGet = local.get.getMockImplementation()!;
    local.get.mockImplementationOnce(async (keys: string | string[] | null) => {
      resolveFetch(okResponse(features({ categories: { ...features().categories, stress: 0.9 } })));
      await new Promise((r) => setTimeout(r, 5));
      return realGet(keys);
    });
    const deleted = send({ type: "DELETE_ALL_DATA" });
    const [r, d] = await Promise.all([pendingShort, deleted]);
    expect(d).toEqual({ ok: true });
    expect(r.reason).not.toBe("analyzed");
    await new Promise((res) => setTimeout(res, 20));

    expect(Object.keys(local.data).filter((k) => k.startsWith("dailyLog_"))).toEqual([]);
    expect(sessionArea.data.aurLastResult).toBeUndefined();
    const snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload.analyzedCount).toBe(0);
    // Not marked seen: it can be analyzed again after the delete.
    expect((await content("race", "in flight during delete")).reason).toBe("analyzed");
    expect(todayLog()).toHaveLength(1);
  });

  it("skips sponsored Shorts without calling the backend", async () => {
    const r = await content("yt-ad-x-1", "", { isSponsored: true });
    expect(r.reason).toBe("ad_skipped");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(todayLog()[0]).toMatchObject({ isAd: true, themes: [] });
    expect(Object.values(todayLog()[0].categories).every((v) => v === 0)).toBe(true);
    const snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload.adsSkipped).toBe(1);
    expect(snap.payload.analyzedCount).toBe(0);
  });

  it("treats promotional responses as ads and insufficient context as not analyzed", async () => {
    fetchMock.mockResolvedValueOnce(okResponse(features({ isPromotional: true })));
    expect((await content("f1", "Buy this now")).reason).toBe("ad_skipped");
    fetchMock.mockResolvedValueOnce(okResponse(features({ insufficientContext: true })));
    expect((await content("f2", "#shorts")).reason).toBe("insufficient_context");
    const log = todayLog();
    expect(log.map((e) => [e.isAd, e.insufficientContext])).toEqual([
      [true, false],
      [false, true],
    ]);
    const snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload).toMatchObject({ analyzedCount: 0, adsSkipped: 1, notAnalyzedCount: 1 });
  });

  it("dedups by fingerprint and by text, and allows a retry after a backend error", async () => {
    expect((await content("f1", "Same text")).reason).toBe("analyzed");
    expect((await content("f1", "Other text")).reason).toBe("duplicate");
    expect((await content("f2", "Same text")).reason).toBe("duplicate");

    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) } as Response);
    const err = await content("f3", "Fails once");
    expect(err).toMatchObject({ ok: false, reason: "backend_error", detail: "HTTP 500" });
    expect((await content("f3", "Fails once")).reason).toBe("analyzed");
  });

  it("reports invalid backend responses as backend_error", async () => {
    fetchMock.mockResolvedValueOnce(okResponse({ hello: "world" }));
    expect(await content("bad", "x y z")).toMatchObject({ reason: "backend_error", detail: "invalid response" });
  });

  it("never loses concurrent daily-log appends", async () => {
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => content(`c${i}`, `text ${i}`)));
    expect(results.every((r) => r.reason === "analyzed")).toBe(true);
    expect(todayLog()).toHaveLength(8);
  });

  it("reports paused when monitoring is off", async () => {
    expect(await send({ type: "SET_MONITORING", payload: { enabled: false } })).toEqual({ ok: true });
    expect((local.data.aur_settings as any).enabled).toBe(false);
    expect((await content("p1", "paused text")).reason).toBe("paused");
    const snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload.interventionState).toBe("PAUSED");
    await send({ type: "SET_MONITORING", payload: { enabled: true } });
    expect((await content("p1", "paused text")).reason).toBe("analyzed");
  });

  it("sends a heads-up after enough heavy Shorts and handles the response", async () => {
    const heavy = features({ categories: { ...features().categories, fear: 0.9 } });
    for (let i = 0; i < 10; i++) {
      fetchMock.mockResolvedValueOnce(okResponse(i < 4 ? features() : heavy));
      await content(`h${i}`, `heavy ${i}`);
    }
    const shown = tabMessages.filter((m) => m.msg.type === "SHOW_HEADS_UP");
    expect(shown).toHaveLength(1);
    expect(shown[0].tabId).toBe(7);
    expect((shown[0].msg as any).payload).toEqual({ key: "fear", count: 6, window: 10 });
    let snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload).toMatchObject({ interventionState: "PROMPTED", promptsThisSession: 1 });

    await send({ type: "HEADS_UP_RESPONSE", payload: { action: "open_report" } });
    expect(createdTabs).toEqual(["chrome-extension://abc/dashboard/dashboard.html"]);
    snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload.interventionState).toBe("MONITORING");
  });

  it("CLEAR_SESSION and DELETE_ALL_DATA reset state but keep settings", async () => {
    await content("d1", "one");
    local.data["aurSummary_2026-12-18"] = { summary: "x" };
    local.data["aur_settings"] = { enabled: true, headsUp: "normal", backendUrl: "http://127.0.0.1:8787" };
    expect(await send({ type: "CLEAR_SESSION" })).toEqual({ ok: true });
    let snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload.analyzedCount).toBe(0);
    expect(sessionArea.data.aurLastResult).toBeUndefined();
    // B1: a new session keeps dedup, so today's report never counts a Short twice.
    expect((await content("d1", "one")).reason).toBe("duplicate");

    expect(await send({ type: "DELETE_ALL_DATA" })).toEqual({ ok: true });
    expect(Object.keys(local.data)).toEqual(["aur_settings"]);
    snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload.analyzedCount).toBe(0);
  });

  it("B1: Start new session keeps dedup: the same Short is not analyzed or logged twice", async () => {
    expect((await content("b1", "Seen before the new session")).reason).toBe("analyzed");
    expect(todayLog()).toHaveLength(1);
    expect(await send({ type: "CLEAR_SESSION" })).toEqual({ ok: true });
    expect((await content("b1", "Seen before the new session")).reason).toBe("duplicate");
    expect((await content("b1-other-fp", "Seen before the new session")).reason).toBe("duplicate");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(todayLog()).toHaveLength(1);
    const snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload.analyzedCount).toBe(0);
    // aurSeen still holds the hashed keys (persisted for this browser session).
    expect((sessionArea.data.aurSeen as string[]).length).toBeGreaterThan(0);
  });

  it("B1: Delete my data clears dedup, so a Short can be analyzed again", async () => {
    await content("b1d", "Deleted later");
    expect(await send({ type: "DELETE_ALL_DATA" })).toEqual({ ok: true });
    await new Promise((r) => setTimeout(r, 5));
    expect(sessionArea.data.aurSeen).toEqual([]);
    expect((await content("b1d", "Deleted later")).reason).toBe("analyzed");
    expect(todayLog()).toHaveLength(1);
  });

  it("B2: a Short that couldn't be analyzed is counted once and resolved when analyzed later", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await content("m1", "Backend offline")).toMatchObject({ reason: "backend_error", detail: "not reachable" });
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) } as Response);
    expect((await content("m1", "Backend offline")).reason).toBe("backend_error");
    let snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload).toMatchObject({ missedCount: 1, waitingCount: 0, analyzedCount: 0 });
    expect(todayLog()).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 5));
    expect((sessionArea.data.aurMissed as any).keys).toHaveLength(1);

    expect((await content("m1", "Backend offline")).reason).toBe("analyzed");
    snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload).toMatchObject({ missedCount: 0, analyzedCount: 1 });
    await new Promise((r) => setTimeout(r, 5));
    expect((sessionArea.data.aurMissed as any).keys).toEqual([]);
  });

  it("B2: missed Shorts survive a worker restart and are cleared by Start new session", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await content("mr", "Missed then restart");
    await new Promise((r) => setTimeout(r, 5));
    const saved = JSON.parse(JSON.stringify(sessionArea.data));
    await loadWorker(() => Object.assign(sessionArea.data, saved));
    let snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload.missedCount).toBe(1);
    // Resolved after the restart too.
    expect((await content("mr", "Missed then restart")).reason).toBe("analyzed");
    snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload.missedCount).toBe(0);

    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await content("mr2", "Missed then new session");
    await send({ type: "CLEAR_SESSION" });
    snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload.missedCount).toBe(0);
    expect((await content("mr2", "Missed then new session")).reason).toBe("analyzed");
    snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload).toMatchObject({ missedCount: 0, analyzedCount: 1 });
  });

  it("B2: the request cap counts as couldn't analyze", async () => {
    const now = Date.now();
    await loadWorker(() => {
      sessionArea.data.aurSession = {
        sessionId: "cap",
        sessionStartMs: now,
        lastItemAt: now,
        items: [],
        adsSkipped: 0,
        notAnalyzed: 0,
        interventionState: "MONITORING",
        promptsThisSession: 0,
        lastPromptAt: null,
        requestCount: 200,
      };
    });
    expect((await content("cap1", "Over the cap")).reason).toBe("request_cap_reached");
    expect((await content("cap1", "Over the cap")).reason).toBe("request_cap_reached");
    const snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload).toMatchObject({ sessionId: "cap", missedCount: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("B4: Test mode results update the session but are never written to the daily log", async () => {
    const cats = features().categories;
    fetchMock
      .mockResolvedValueOnce(okResponse(features({ model: "mock", categories: { ...cats, fear: 0.9 } })))
      .mockResolvedValueOnce(okResponse(features({ model: "mock", isPromotional: true })))
      .mockResolvedValueOnce(okResponse(features({ model: "mock", insufficientContext: true })));
    expect((await content("t1", "test one")).reason).toBe("analyzed");
    expect((await content("t2", "test two")).reason).toBe("ad_skipped");
    expect((await content("t3", "test three")).reason).toBe("insufficient_context");
    expect(todayLog()).toHaveLength(0);
    expect(Object.keys(local.data).filter((k) => k.startsWith("dailyLog_"))).toEqual([]);
    let snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload).toMatchObject({ analyzedCount: 1, adsSkipped: 1, notAnalyzedCount: 1 });
    // Still deduplicated inside the test session…
    expect((await content("t1", "test one")).reason).toBe("duplicate");
    // …but after Start new session (e.g. the Gemini key was added) Gemini can analyze it.
    await send({ type: "CLEAR_SESSION" });
    expect((await content("t1", "test one")).reason).toBe("analyzed");
    expect(todayLog()).toHaveLength(1);
    expect(todayLog()[0].model).toBe("mock-1");
    snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload.analyzedCount).toBe(1);
  });

  it("re-injects the content script once when the heads-up card cannot be delivered", async () => {
    const heavy = features({ categories: { ...features().categories, fear: 0.9 } });
    (chrome.tabs.sendMessage as any).mockRejectedValueOnce(new Error("Receiving end does not exist."));
    for (let i = 0; i < 10; i++) {
      fetchMock.mockResolvedValueOnce(okResponse(i < 4 ? features() : heavy));
      await content(`inj${i}`, `heavy ${i}`);
    }
    expect(chrome.scripting.executeScript).toHaveBeenCalledWith({
      target: { tabId: 7 },
      files: ["content/content.js"],
    });
    expect(tabMessages.filter((m) => m.msg.type === "SHOW_HEADS_UP")).toHaveLength(1);
    const snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload).toMatchObject({ interventionState: "PROMPTED", promptsThisSession: 1 });
  });

  it("leaves heads-up state unchanged when delivery fails even after re-injection", async () => {
    const heavy = features({ categories: { ...features().categories, fear: 0.9 } });
    (chrome.tabs.sendMessage as any)
      .mockRejectedValueOnce(new Error("Receiving end does not exist."))
      .mockRejectedValueOnce(new Error("Receiving end does not exist."));
    for (let i = 0; i < 10; i++) {
      fetchMock.mockResolvedValueOnce(okResponse(i < 4 ? features() : heavy));
      await content(`fail${i}`, `heavy ${i}`);
    }
    expect(chrome.scripting.executeScript).toHaveBeenCalledTimes(1);
    const snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload).toMatchObject({ interventionState: "MONITORING", promptsThisSession: 0 });
  });

  it("PREVIEW_HEADS_UP shows a sample card on the active Shorts tab and records nothing", async () => {
    const fromPopup = (message: ExtensionMessage) =>
      new Promise<any>((resolve) =>
        onMessage(message, { id: "abc", url: "chrome-extension://abc/popup/popup.html" }, resolve),
      );
    (chrome.tabs.query as any).mockResolvedValueOnce([{ id: 11, url: "https://www.youtube.com/watch?v=x" }]);
    expect(await fromPopup({ type: "PREVIEW_HEADS_UP" })).toEqual({ ok: false, reason: "not_shorts" });
    expect(tabMessages).toHaveLength(0);

    (chrome.tabs.query as any).mockResolvedValueOnce([{ id: 12, url: "https://www.youtube.com/shorts/abc" }]);
    expect(await fromPopup({ type: "PREVIEW_HEADS_UP" })).toEqual({ ok: true });
    expect(tabMessages).toEqual([
      { tabId: 12, msg: { type: "SHOW_HEADS_UP", payload: { key: "heavy", count: 6, window: 10, preview: true } } },
    ]);
    const snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload).toMatchObject({ interventionState: "MONITORING", promptsThisSession: 0 });

    // Not accepted from a content script.
    expect(await send({ type: "PREVIEW_HEADS_UP" })).toEqual({ ok: false });
  });

  it("OPEN_REPORT focuses an existing dashboard tab", async () => {
    (chrome.tabs.query as any).mockResolvedValueOnce([
      { id: 42, windowId: 3, url: "chrome-extension://abc/dashboard/dashboard.html#today" },
    ]);
    await send({ type: "OPEN_REPORT" });
    expect(chrome.tabs.update).toHaveBeenCalledWith(42, { active: true });
    expect(createdTabs).toEqual([]);
  });
});

function tooMany(retryAfter?: number, inBody?: number) {
  const headers = new Headers();
  if (retryAfter !== undefined) headers.set("Retry-After", String(retryAfter));
  return {
    ok: false,
    status: 429,
    headers,
    json: async () => ({ detail: "Gemini quota full", ...(inBody !== undefined ? { retryAfter: inBody } : {}) }),
  } as unknown as Response;
}

const sentTexts = () =>
  fetchMock.mock.calls.map((c) => JSON.parse((c[1] as RequestInit).body as string).text as string);
const lastResult = () => sessionArea.data.aurLastResult as LastResult | undefined;

describe("service worker retry queue (HTTP 429)", () => {
  beforeEach(async () => {
    await loadWorker();
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("queues a rate-limited Short, reports rate_limited, and keeps its key reserved", async () => {
    fetchMock.mockResolvedValueOnce(tooMany(30));
    const r = await content("q1", "Queued text");
    expect(r).toMatchObject({ ok: false, reason: "rate_limited", detail: "will retry in 30s" });
    expect(todayLog()).toHaveLength(0);
    // Still reserved: seeing it again during the wait is a duplicate.
    expect((await content("q1", "Queued text")).reason).toBe("duplicate");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("uses the JSON retryAfter when there is no header, defaults to 20 s, and clamps to 1..120", async () => {
    fetchMock.mockResolvedValueOnce(tooMany(undefined, 9));
    expect((await content("j1", "json delay")).detail).toBe("will retry in 9s");
    await vi.advanceTimersByTimeAsync(9_000);
    await vi.waitFor(() => expect(todayLog()).toHaveLength(1));

    fetchMock.mockResolvedValueOnce(tooMany());
    expect((await content("j2", "default delay")).detail).toBe("will retry in 20s");
    await vi.advanceTimersByTimeAsync(20_000);
    await vi.waitFor(() => expect(todayLog()).toHaveLength(2));

    fetchMock.mockResolvedValueOnce(tooMany(999));
    expect((await content("j3", "huge delay")).detail).toBe("will retry in 120s");
  });

  it("retries after Retry-After and logs with the original detection time and session", async () => {
    fetchMock.mockResolvedValueOnce(tooMany(5));
    const detectedAt = Date.now();
    await content("r1", "Retry me", { musicInfo: "Song" });
    const snap0 = await send({ type: "SESSION_SNAPSHOT_REQUEST" });

    await vi.advanceTimersByTimeAsync(4_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.waitFor(() => expect(todayLog()).toHaveLength(1));

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sentTexts()[1]).toBe(sentTexts()[0]);
    const log = todayLog();
    expect(log[0].timestamp).toBeGreaterThanOrEqual(detectedAt);
    expect(log[0].timestamp).toBeLessThan(detectedAt + 1_000);
    expect(log[0].sessionId).toBe(snap0.payload.sessionId);
    await vi.waitFor(() => expect(lastResult()?.reason).toBe("analyzed"));
    const snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload.analyzedCount).toBe(1);
    // Analyzed now: a later sighting is a duplicate.
    expect((await content("r1", "Retry me")).reason).toBe("duplicate");
  });

  it("re-queues on a second 429 with the new delay, then succeeds", async () => {
    fetchMock.mockResolvedValueOnce(tooMany(5)).mockResolvedValueOnce(tooMany(7));
    await content("rr", "Twice limited");
    await vi.advanceTimersByTimeAsync(5_100);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(lastResult()).toMatchObject({ reason: "rate_limited", detail: "will retry in 7s" }));
    expect(todayLog()).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(6_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.waitFor(() => expect(todayLog()).toHaveLength(1));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("re-queues once after a backend timeout (504), then gives up with backend_error", async () => {
    const gatewayTimeout = () =>
      ({
        ok: false,
        status: 504,
        headers: new Headers(),
        json: async () => ({ detail: "timed out" }),
      }) as unknown as Response;
    fetchMock.mockResolvedValueOnce(gatewayTimeout());
    const r = await content("t1", "Slow one");
    expect(r).toMatchObject({ ok: false, reason: "rate_limited", detail: "Gemini was slow · will retry in 5s" });
    await vi.advanceTimersByTimeAsync(5_100);
    await vi.waitFor(() => expect(todayLog()).toHaveLength(1));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockResolvedValueOnce(gatewayTimeout()).mockResolvedValueOnce(gatewayTimeout());
    await content("t2", "Slow twice");
    await vi.advanceTimersByTimeAsync(5_100);
    await vi.waitFor(() => expect(lastResult()).toMatchObject({ reason: "backend_error" }));
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(todayLog()).toHaveLength(1);
  });

  it("queues new Shorts during the cooldown without calling the backend, then retries in FIFO order", async () => {
    fetchMock.mockResolvedValueOnce(tooMany(10));
    await content("a", "first");
    await vi.advanceTimersByTimeAsync(2_000);
    const b = await content("b", "second");
    const c = await content("c", "third");
    expect(b).toMatchObject({ reason: "rate_limited", detail: "will retry in 8s" });
    expect(c.reason).toBe("rate_limited");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(8_500);
    await vi.waitFor(() => expect(todayLog()).toHaveLength(3));
    expect(sentTexts()).toEqual(["first", "first", "second", "third"]);
    const ts = todayLog().map((e) => e.timestamp);
    expect(ts[1] - ts[0]).toBeGreaterThanOrEqual(2_000);
  });

  it("drops the oldest Short when more than 8 are queued and releases its key", async () => {
    fetchMock.mockResolvedValueOnce(tooMany(60));
    await content("o0", "oldest");
    for (let i = 1; i <= 8; i++) {
      await vi.advanceTimersByTimeAsync(10);
      expect((await content(`o${i}`, `queued ${i}`)).reason).toBe("rate_limited");
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // o0 was dropped: it can be detected again (and is queued again).
    expect((await content("o0", "oldest")).reason).toBe("rate_limited");
    // o1 was dropped by that re-queue; o2 is still reserved.
    expect((await content("o2", "queued 2")).reason).toBe("duplicate");
    expect((await content("o1", "queued 1")).reason).toBe("rate_limited");

    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(todayLog()).toHaveLength(8));
    expect(sentTexts().slice(1)).toEqual([
      "queued 3",
      "queued 4",
      "queued 5",
      "queued 6",
      "queued 7",
      "queued 8",
      "oldest",
      "queued 1",
    ]);
  });

  it("drops queued Shorts older than 3 minutes and releases their keys", async () => {
    fetchMock.mockResolvedValueOnce(tooMany(120)).mockResolvedValueOnce(tooMany(120));
    await content("old", "Too old");
    await vi.advanceTimersByTimeAsync(120_500);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    // Next retry would be at ~240 s, past the 3-minute limit: dropped, no call.
    await vi.advanceTimersByTimeAsync(121_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(todayLog()).toHaveLength(0);
    expect((await content("old", "Too old")).reason).toBe("analyzed");
  });

  it("other errors on retry become backend_error and release the key", async () => {
    fetchMock
      .mockResolvedValueOnce(tooMany(3))
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) } as Response);
    await content("e1", "Error later");
    await vi.advanceTimersByTimeAsync(3_100);
    await vi.waitFor(() => expect(lastResult()).toMatchObject({ reason: "backend_error", detail: "HTTP 500" }));
    expect((await content("e1", "Error later")).reason).toBe("analyzed");
  });

  it("never writes queued text or dedup keys of queued Shorts to storage", async () => {
    fetchMock.mockResolvedValueOnce(tooMany(30));
    await content("yt-short-zzz999", "Secret queued caption", { topComments: ["hidden comment"] });
    await content("yt-short-yyy888", "Another secret caption");
    await vi.advanceTimersByTimeAsync(50);
    const everything = JSON.stringify([local.data, sessionArea.data]);
    expect(everything).not.toContain("Secret");
    expect(everything).not.toContain("secret");
    expect(everything).not.toContain("zzz999");
    expect(everything).not.toContain("hidden comment");
    expect((sessionArea.data.aurSeen as string[] | undefined) ?? []).toHaveLength(0);
  });

  it("a restarted worker does not treat Shorts lost from the queue as seen", async () => {
    fetchMock.mockResolvedValueOnce(tooMany(30));
    await content("lost", "Lost on restart");
    await vi.advanceTimersByTimeAsync(50);
    const saved = JSON.parse(JSON.stringify(sessionArea.data));
    vi.useRealTimers();
    await loadWorker(() => Object.assign(sessionArea.data, saved));
    expect((await content("lost", "Lost on restart")).reason).toBe("analyzed");
  });

  it("CLEAR_SESSION empties the queue", async () => {
    fetchMock.mockResolvedValueOnce(tooMany(5));
    await content("cq", "Clear me");
    await send({ type: "CLEAR_SESSION" });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(todayLog()).toHaveLength(0);
    const snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload).toMatchObject({ missedCount: 0, waitingCount: 0 });
  });

  it("B2: reports waitingCount from the retry queue", async () => {
    fetchMock.mockResolvedValueOnce(tooMany(30));
    await content("w1", "wait one");
    await content("w2", "wait two");
    const snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload).toMatchObject({ waitingCount: 2, missedCount: 0 });
  });

  it("B2: queue drops (overflow, age) and Pause monitoring count as couldn't analyze", async () => {
    fetchMock.mockResolvedValueOnce(tooMany(60));
    await content("d0", "oldest");
    for (let i = 1; i <= 8; i++) {
      await vi.advanceTimersByTimeAsync(10);
      await content(`d${i}`, `queued ${i}`);
    }
    let snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload).toMatchObject({ waitingCount: 8, missedCount: 1 }); // d0 dropped by overflow

    await send({ type: "SET_MONITORING", payload: { enabled: false } });
    snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload).toMatchObject({ waitingCount: 0, missedCount: 9 });
    expect(todayLog()).toHaveLength(0);
  });

  it("B2: a queued Short older than 3 minutes counts as couldn't analyze", async () => {
    fetchMock.mockResolvedValueOnce(tooMany(120)).mockResolvedValueOnce(tooMany(120));
    await content("aged", "Too old");
    await vi.advanceTimersByTimeAsync(120_500);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(121_000);
    const snap = await send({ type: "SESSION_SNAPSHOT_REQUEST" });
    expect(snap.payload).toMatchObject({ waitingCount: 0, missedCount: 1 });
  });
});

describe("service worker init", () => {
  it("removes expired and legacy daily logs and raw fingerprints", async () => {
    const valid = {
      timestamp: 1,
      sessionId: "s",
      isAd: false,
      insufficientContext: false,
      categories: {},
      intensity: 0,
      themes: [],
      model: "",
      promptVersion: "",
    };
    const legacy = { timestamp: 1, source: "youtube_shorts", impact: 0.4, rageBait: 0.1 };
    const today = localDateKey();
    await loadWorker(() => {
      local.data["dailyLog_2020-01-01"] = [valid];
      local.data["dailyLog_2099-01-01"] = [legacy];
      local.data[today] = [legacy, valid];
      local.data["aur_settings"] = { enabled: true, headsUp: "rare", sensitivity: "high" };
      sessionArea.data["seenFingerprints"] = ["yt-short-abc"];
      sessionArea.data["aurSession"] = { items: [{ contentImpact: 1 }], sessionStartMs: 1 };
    });
    expect(local.data["dailyLog_2020-01-01"]).toBeUndefined();
    expect(local.data["dailyLog_2099-01-01"]).toBeUndefined();
    expect(local.data[today]).toEqual([valid]);
    expect(local.data["aur_settings"]).toBeDefined();
    expect(sessionArea.data["seenFingerprints"]).toBeUndefined();
    expect((sessionArea.data["aurSession"] as any).sessionId).toEqual(expect.any(String));
  });

  it('B4: removes Test-mode (model "mock") entries written by earlier versions', async () => {
    const base = {
      timestamp: 1,
      sessionId: "s",
      isAd: false,
      insufficientContext: false,
      categories: { stress: 0.8 },
      intensity: 0,
      themes: [],
      model: "gemini-x",
      promptVersion: "p",
    };
    const today = localDateKey();
    await loadWorker(() => {
      local.data[today] = [{ ...base, model: "mock" }, base, { ...base, isAd: true, model: "mock" }];
      local.data["dailyLog_2099-01-02"] = [{ ...base, model: "mock" }];
    });
    expect(local.data[today]).toEqual([base]);
    expect(local.data["dailyLog_2099-01-02"]).toBeUndefined();
  });

  it("strips evidence from entries stored by an earlier version", async () => {
    const base = {
      timestamp: 1,
      sessionId: "s",
      isAd: false,
      insufficientContext: false,
      categories: { stress: 0.8 },
      intensity: 0,
      themes: [],
      model: "m",
      promptVersion: "p",
    };
    const today = localDateKey();
    await loadWorker(() => {
      local.data[today] = [{ ...base, evidence: { stress: "old cue" } }, base];
    });
    expect(local.data[today]).toEqual([base, base]);
    expect(JSON.stringify(local.data)).not.toContain("evidence");
  });
});
