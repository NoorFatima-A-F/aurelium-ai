/**
 * service-worker.ts — MV3 background: message router and backend bridge.
 *
 * MV3 service workers can be stopped at any time, so the session lives in
 * chrome.storage.session ("aurSession") and is restored on start; every
 * message waits for `ready` so nothing is recorded into a session that is
 * about to be replaced.
 *
 * Privacy: text, titles, comments and video ids are sent to the backend only
 * and are never written to any storage. Dedup keys are stored as hashes.
 * Gemini's per-category `evidence` phrases are used in memory only and are not
 * written to the daily log.
 *
 * Rate limits: when the backend answers HTTP 429 (Gemini free-tier quota) the
 * Short is kept in an in-memory retry queue (never in storage) and retried
 * after the backend's Retry-After. Dedup keys of queued / in-flight Shorts are
 * kept in memory only, so a Short lost with a suspended worker is simply
 * detected again next time.
 */

import { SessionManager } from "../session/session-manager";
import { expiredKeys, localDateKey } from "../session/metrics";
import { loadSettings, saveSettings, SETTINGS_KEY, normalizeSettings } from "../storage/settings";
import {
  CATEGORY_KEYS,
  DEFAULT_SETTINGS,
  THEME_KEYS,
  type CategoryKey,
  type CategoryScores,
  type ContentFeatures,
  type DailyLogEntry,
  type ExtensionMessage,
  type LastResult,
  type Settings,
  type ThemeKey,
} from "../types";

const DASHBOARD_PATH = "dashboard/dashboard.html";
const ANALYSIS_TIMEOUT_MS = 30_000; // backend retries a hung Gemini call once (2 x 9 s) plus pacing
/** Retry queue for rate-limited Shorts (HTTP 429). */
export const RETRY_QUEUE_MAX = 8;
export const RETRY_QUEUE_MAX_AGE_MS = 3 * 60 * 1000;
export const RETRY_AFTER_DEFAULT_S = 20;
const RETRY_AFTER_MIN_S = 1;
const RETRY_AFTER_MAX_S = 120;
const MAX_ENRICHED_CHARS = 2000;
const MAX_SEEN = 5000;

let session = new SessionManager();
let currentSettings: Settings = { ...DEFAULT_SETTINGS };

/**
 * Hashed dedup keys ("f:" fingerprint, "t:" text). Never raw values.
 * `seen` holds finished Shorts (analyzed / ad / insufficient) and is persisted;
 * `pending` holds Shorts in flight or in the retry queue and is memory-only.
 */
const seen = new Set<string>();
const pending = new Set<string>();
/**
 * Shorts analyzed in Test mode (backend without a Gemini key, model "mock").
 * Memory-only and emptied by Start new session, so the same Shorts can be
 * analyzed by Gemini after the key is added (test results never reach the log).
 */
const testSeen = new Set<string>();

/**
 * fpKeys of Shorts in the current session that ended as "Couldn't analyze"
 * (each counted once in session.missed). Persisted in chrome.storage.session
 * "aurMissed" together with the session id they belong to; a new session
 * (rollover, Start new session, Delete my data) empties it.
 */
const missedKeys = new Set<string>();
let missedSessionId = "";

/** A Short waiting for (or in) a backend call. Lives in memory only. */
interface PendingShort {
  /** Enriched text for the backend. Never written to storage. */
  text: string;
  fpKey: string;
  textKey: string | null;
  tabId: number | undefined;
  /** Detection time; the log entry keeps it even after retries. */
  detectedAt: number;
  /** Session the Short was detected in. */
  sessionId: string;
  /** clearGeneration at detection; a cleared session discards the result. */
  generation: number;
  /** Times this Short was re-queued after the backend timed out (HTTP 504). */
  timeoutRetries?: number;
}

let retryQueue: PendingShort[] = [];
/** A backend timeout (504) re-queues the Short this many times, after this delay. */
const TIMEOUT_REQUEUE_MAX = 1;
const TIMEOUT_REQUEUE_DELAY_S = 5;
/** Epoch ms before which the backend must not be called again. */
let cooldownUntil = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let draining = false;
/** Bumped by CLEAR_SESSION / DELETE_ALL_DATA so late results are discarded. */
let clearGeneration = 0;

// ── Storage helpers ─────────────────────────────────────────────────────────

function persistSession(): void {
  chrome.storage.session.set({ aurSession: session.toState() }).catch(() => {});
}

function persistSeen(): void {
  const arr = [...seen].slice(-MAX_SEEN);
  chrome.storage.session.set({ aurSeen: arr }).catch(() => {});
}

function persistMissed(): void {
  chrome.storage.session
    .set({ aurMissed: { sessionId: missedSessionId, keys: [...missedKeys].slice(-MAX_SEEN) } })
    .catch(() => {});
}

/** Forget missed keys that belong to an earlier session. */
function syncMissed(): void {
  if (missedSessionId === session.sessionId) return;
  missedKeys.clear();
  missedSessionId = session.sessionId;
}

/**
 * A Short ended as "Couldn't analyze". Counted once per session, only while the
 * session it was detected in is still the live one and was not cleared.
 */
function noteMissed(fpKey: string, sessionId: string, at: number, generation: number): void {
  if (generation !== clearGeneration || session.sessionId !== sessionId) return;
  syncMissed();
  if (missedKeys.has(fpKey)) return;
  session.recordMissed(at);
  syncMissed();
  missedKeys.add(fpKey);
  persistMissed();
  persistSession();
}

/** A previously missed Short reached a final outcome (analyzed / ad / not enough information). */
function resolveMissed(fpKey: string): void {
  syncMissed();
  if (!missedKeys.delete(fpKey)) return;
  session.resolveMissed();
  persistMissed();
  persistSession();
}

function reportResult(ok: boolean, reason: LastResult["reason"], detail?: string): LastResult {
  const result: LastResult = { ok, reason, at: Date.now() };
  if (detail) result.detail = detail;
  chrome.storage.session.set({ aurLastResult: result }).catch(() => {});
  return result;
}

/**
 * Every read-modify-write of chrome.storage.local goes through this chain so
 * concurrent messages never overwrite each other's daily-log appends.
 */
let storageChain: Promise<unknown> = Promise.resolve();
function withStorageLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = storageChain.then(fn, fn);
  storageChain = run.catch(() => {});
  return run;
}

/**
 * Append one entry to its day's log. `generation` is the clearGeneration
 * captured when the Short was detected: if CLEAR_SESSION / DELETE_ALL_DATA ran
 * since then, the write is skipped (checked inside the lock, so a reply that
 * arrives while a delete is running cannot re-create a deleted log).
 * Resolves true when the entry was written.
 */
function appendLogEntry(entry: DailyLogEntry, generation: number): Promise<boolean> {
  // Test mode (no Gemini key): placeholder scores are never saved to the report.
  if (entry.model === "mock") return Promise.resolve(false);
  const key = localDateKey(new Date(entry.timestamp));
  return withStorageLock(async () => {
    if (generation !== clearGeneration) return false;
    const res = await chrome.storage.local.get(key);
    if (generation !== clearGeneration) return false;
    const existing = Array.isArray(res[key]) ? (res[key] as DailyLogEntry[]) : [];
    existing.push(entry);
    await chrome.storage.local.set({ [key]: existing });
    return true;
  }).catch((err) => {
    console.warn("[AUR SW] Could not write daily log:", err);
    return false;
  });
}

/** SHA-256 → 16 hex chars; used so dedup keys never store video ids or text. */
async function hashKey(prefix: string, value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const buf = await crypto.subtle.digest("SHA-256", data);
  const hex = Array.from(new Uint8Array(buf).slice(0, 8))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${prefix}:${hex}`;
}

// ── Init ────────────────────────────────────────────────────────────────────

function isCurrentEntry(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const c = (e as { categories?: unknown }).categories;
  return !!c && typeof c === "object" && !Array.isArray(c);
}

function stripEvidence(e: DailyLogEntry): DailyLogEntry {
  const { evidence: _evidence, ...rest } = e as DailyLogEntry & { evidence?: unknown };
  return rest;
}

/** Delete expired daily logs and any legacy (pre-0.2) entries or keys; strip stored evidence. */
async function cleanupStorage(): Promise<void> {
  await withStorageLock(async () => {
    const all = await chrome.storage.local.get(null);
    const keys = Object.keys(all);
    const toRemove = new Set(expiredKeys(keys));
    const toSet: Record<string, DailyLogEntry[]> = {};
    for (const key of keys) {
      if (!key.startsWith("dailyLog_") || toRemove.has(key)) continue;
      const value = all[key];
      if (!Array.isArray(value)) {
        toRemove.add(key);
        continue;
      }
      // Test-mode entries (model "mock") written by earlier versions are removed too.
      const valid = value.filter(
        (e) => isCurrentEntry(e) && (e as DailyLogEntry).model !== "mock"
      ) as DailyLogEntry[];
      // Entries written before evidence stopped being persisted: drop the field.
      const hadEvidence = valid.some((e) => "evidence" in (e as object));
      const stripped = hadEvidence ? valid.map(stripEvidence) : valid;
      if (stripped.length === 0) toRemove.add(key);
      else if (stripped.length !== value.length || hadEvidence) toSet[key] = stripped;
    }
    if (toRemove.size) await chrome.storage.local.remove([...toRemove]);
    if (Object.keys(toSet).length) await chrome.storage.local.set(toSet);
    if (toRemove.size || Object.keys(toSet).length) {
      console.log(
        `[AUR SW] Storage cleanup: removed ${toRemove.size} key(s), trimmed ${Object.keys(toSet).length}`
      );
    }
  });
}

async function init(): Promise<void> {
  currentSettings = await loadSettings();
  session = new SessionManager();
  try {
    const saved = await chrome.storage.session.get(["aurSession", "aurSeen", "aurMissed"]);
    if (saved.aurSession && !session.loadState(saved.aurSession)) {
      console.log("[AUR SW] Discarded session state in an old format");
    }
    if (Array.isArray(saved.aurSeen)) {
      for (const k of saved.aurSeen) if (typeof k === "string") seen.add(k);
    }
    const m = saved.aurMissed as { sessionId?: unknown; keys?: unknown } | undefined;
    if (m && typeof m.sessionId === "string" && Array.isArray(m.keys)) {
      missedSessionId = m.sessionId;
      for (const k of m.keys) if (typeof k === "string") missedKeys.add(k);
    }
    // v0.1 stored raw fingerprints (containing video ids): remove them.
    await chrome.storage.session.remove("seenFingerprints");
  } catch {
    // storage.session unavailable — start fresh
  }
  if (currentSettings.enabled) session.resume();
  else session.pause();
  persistSession();

  try {
    await cleanupStorage();
  } catch (err) {
    console.warn("[AUR SW] Storage cleanup failed:", err);
  }
}

// After install/update/reload, Chrome does not put the new content script
// into tabs that are already open. Inject it so open YouTube tabs keep working.
chrome.runtime.onInstalled.addListener(async () => {
  try {
    const tabs = await chrome.tabs.query({ url: ["https://www.youtube.com/*"] });
    for (const tab of tabs) {
      if (tab.id === undefined) continue;
      chrome.scripting
        .executeScript({ target: { tabId: tab.id }, files: ["content/content.js"] })
        .catch(() => {});
    }
    console.log(`[AUR SW] Re-injected content script into ${tabs.length} open tab(s)`);
  } catch (err) {
    console.warn("[AUR SW] Could not re-inject content scripts:", err);
  }
});

const ready = init().catch(console.error);

// Keep the worker alive while backend calls are in flight.
chrome.alarms.create("keepalive", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "keepalive") {
    chrome.storage.session.set({ swLastPing: Date.now() }).catch(() => {});
    // setTimeout does not survive a suspended worker: retry here as well.
    ready.then(drainRetryQueue).catch(() => {});
  }
});

// The popup saves settings directly; keep our copy in step.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes[SETTINGS_KEY]) return;
  ready.then(() => {
    currentSettings = normalizeSettings(changes[SETTINGS_KEY].newValue);
    if (currentSettings.enabled) session.resume();
    else {
      session.pause();
      dropRetryQueue(true);
    }
    persistSession();
  });
});

// ── Backend ─────────────────────────────────────────────────────────────────

/** Caption + audio track + top comments, max 2000 chars. */
export function buildEnrichedText(caption: string, musicInfo?: string, topComments?: string[]): string {
  const parts: string[] = [caption];
  if (musicInfo) parts.push(`\n\nAudio track: "${musicInfo}"`);
  if (topComments && topComments.length > 0) {
    const formatted = topComments
      .slice(0, 5)
      .map((c, i) => `  ${i + 1}. ${c}`)
      .join("\n");
    parts.push(`\n\nTop comments:\n${formatted}`);
  }
  return parts.join("").slice(0, MAX_ENRICHED_CHARS);
}

const clamp01 = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;

/** Validate and normalise a backend response; null when unusable. */
function parseFeatures(raw: unknown): ContentFeatures | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const cats = r.categories as Record<string, unknown> | undefined;
  if (!cats || typeof cats !== "object") return null;
  const categories = Object.fromEntries(
    CATEGORY_KEYS.map((k) => [k, clamp01(cats[k])])
  ) as CategoryScores;
  const themes = (Array.isArray(r.themes) ? r.themes : [])
    .filter((t): t is ThemeKey => (THEME_KEYS as readonly string[]).includes(t as string))
    .slice(0, 2);
  const evidence: Partial<Record<CategoryKey, string>> = {};
  if (r.evidence && typeof r.evidence === "object") {
    for (const k of CATEGORY_KEYS) {
      const v = (r.evidence as Record<string, unknown>)[k];
      if (typeof v === "string" && v.trim() && categories[k] >= 0.5) evidence[k] = v.trim().slice(0, 80);
    }
  }
  return {
    categories,
    intensity: clamp01(r.intensity),
    sentiment: typeof r.sentiment === "number" ? Math.max(-1, Math.min(1, r.sentiment)) : 0,
    themes,
    evidence,
    isPromotional: r.isPromotional === true,
    language: typeof r.language === "string" ? r.language : "",
    insufficientContext: r.insufficientContext === true,
    model: typeof r.model === "string" ? r.model : "",
    promptVersion: typeof r.promptVersion === "string" ? r.promptVersion : "",
  };
}

type BackendResult =
  | { ok: true; features: ContentFeatures }
  | { ok: false; rateLimited: true; retryAfterS: number }
  | { ok: false; rateLimited?: false; timedOut?: boolean; error: string };

const clampRetryAfter = (s: number): number =>
  Math.min(RETRY_AFTER_MAX_S, Math.max(RETRY_AFTER_MIN_S, Math.round(s)));

/** Seconds to wait after a 429: Retry-After header, else JSON retryAfter, else 20 (1..120). */
async function retryAfterSeconds(response: Response): Promise<number> {
  const header = response.headers?.get?.("Retry-After");
  if (header && /^\s*\d+(\.\d+)?\s*$/.test(header)) return clampRetryAfter(Number(header));
  try {
    const body = (await response.json()) as { retryAfter?: unknown } | null;
    const v = body?.retryAfter;
    if (typeof v === "number" && Number.isFinite(v)) return clampRetryAfter(v);
  } catch {
    // no usable body
  }
  return RETRY_AFTER_DEFAULT_S;
}

async function postAnalyze(text: string): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ANALYSIS_TIMEOUT_MS);
  try {
    return await fetch(`${currentSettings.backendUrl}/api/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, source: "youtube_shorts" }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function callBackend(text: string): Promise<BackendResult> {
  try {
    const response = await postAnalyze(text);
    if (response.status === 429) {
      return { ok: false, rateLimited: true, retryAfterS: await retryAfterSeconds(response) };
    }
    if (response.status === 504) return { ok: false, timedOut: true, error: "Gemini timed out" };
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}` };
    const features = parseFeatures(await response.json());
    if (!features) return { ok: false, error: "invalid response" };
    return { ok: true, features };
  } catch (err) {
    if ((err as Error).name === "AbortError") return { ok: false, error: "timed out" };
    return { ok: false, error: "not reachable" };
  }
}

// ── Tabs ────────────────────────────────────────────────────────────────────

async function openReport(): Promise<void> {
  const url = chrome.runtime.getURL(DASHBOARD_PATH);
  try {
    const tabs = await chrome.tabs.query({});
    const existing = tabs.find((t) => t.url?.startsWith(url));
    if (existing?.id !== undefined) {
      await chrome.tabs.update(existing.id, { active: true });
      if (existing.windowId !== undefined) {
        await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
      }
      return;
    }
  } catch {
    // fall through to create
  }
  await chrome.tabs.create({ url });
}

async function forwardToYouTubeTabs(message: ExtensionMessage): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({ url: ["https://www.youtube.com/*"] });
    for (const tab of tabs) {
      if (tab.id !== undefined) chrome.tabs.sendMessage(tab.id, message).catch(() => {});
    }
  } catch {
    // ignore
  }
}

/**
 * Send a message to a tab's content script. If that fails (content script
 * missing, e.g. after the extension was reloaded), inject content/content.js
 * once and retry once. Resolves true when delivered.
 */
async function sendToTab(tabId: number, msg: ExtensionMessage): Promise<boolean> {
  try {
    await chrome.tabs.sendMessage(tabId, msg);
    return true;
  } catch {
    // fall through to one re-injection
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content/content.js"] });
    await chrome.tabs.sendMessage(tabId, msg);
    return true;
  } catch {
    return false;
  }
}

async function maybeShowHeadsUp(tabId: number | undefined): Promise<void> {
  if (tabId === undefined) return;
  const info = session.checkHeadsUp(currentSettings.headsUp);
  if (!info) return;
  const msg: ExtensionMessage = { type: "SHOW_HEADS_UP", payload: info };
  if (await sendToTab(tabId, msg)) {
    session.markPrompted();
    persistSession();
  }
  // Not delivered (tab gone): state unchanged, try again after the next Short.
}

export function isShortsUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    // Same host as the manifest's content script.
    return u.protocol === "https:" && u.hostname === "www.youtube.com" && u.pathname.startsWith("/shorts/");
  } catch {
    return false;
  }
}

/** Popup "Preview card": a sample card on the active Shorts tab. Records nothing. */
async function previewHeadsUp(): Promise<{ ok: boolean; reason?: string }> {
  let tab: chrome.tabs.Tab | undefined;
  try {
    [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  } catch {
    tab = undefined;
  }
  if (!tab || tab.id === undefined || !isShortsUrl(tab.url)) return { ok: false, reason: "not_shorts" };
  const msg: ExtensionMessage = {
    type: "SHOW_HEADS_UP",
    payload: { key: "heavy", count: 6, window: 10, preview: true },
  };
  return (await sendToTab(tab.id, msg)) ? { ok: true } : { ok: false, reason: "not_delivered" };
}

// ── Messages ────────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message: ExtensionMessage, sender, sendResponse) => {
  ready
    .then(() => handleMessage(message, sender))
    .then(sendResponse)
    .catch((err) => {
      console.error("[AUR SW] Message handler error:", err);
      sendResponse({ ok: false });
    });
  return true; // async response
});

function zeroScores(): CategoryScores {
  return Object.fromEntries(CATEGORY_KEYS.map((k) => [k, 0])) as CategoryScores;
}

function baseEntry(sessionId: string, now: number): DailyLogEntry {
  return {
    timestamp: now,
    sessionId,
    isAd: false,
    insufficientContext: false,
    categories: zeroScores(),
    intensity: 0,
    themes: [],
    model: "",
    promptVersion: "",
  };
}

// ── Retry queue (HTTP 429) ──────────────────────────────────────────────────

function releaseKeys(item: PendingShort): void {
  pending.delete(item.fpKey);
  if (item.textKey) pending.delete(item.textKey);
}

function inCooldown(now: number = Date.now()): boolean {
  return now < cooldownUntil;
}

function secondsUntilRetry(now: number = Date.now()): number {
  return Math.max(RETRY_AFTER_MIN_S, Math.ceil((cooldownUntil - now) / 1000));
}

function rateLimitedResult(seconds: number): LastResult {
  return reportResult(false, "rate_limited", `will retry in ${seconds}s`);
}

/** A queued Short given up on: free its keys and show it as "Couldn't analyze". */
function dropQueued(item: PendingShort): void {
  releaseKeys(item);
  noteMissed(item.fpKey, item.sessionId, item.detectedAt, item.generation);
}

/** Drop items older than 3 minutes, then the oldest while over the limit; release their keys. */
function enforceQueueLimits(now: number = Date.now()): void {
  const kept: PendingShort[] = [];
  for (const item of retryQueue) {
    if (now - item.detectedAt > RETRY_QUEUE_MAX_AGE_MS) dropQueued(item);
    else kept.push(item);
  }
  while (kept.length > RETRY_QUEUE_MAX) {
    let oldest = 0;
    for (let i = 1; i < kept.length; i++) if (kept[i].detectedAt < kept[oldest].detectedAt) oldest = i;
    dropQueued(kept[oldest]);
    kept.splice(oldest, 1);
  }
  retryQueue = kept;
}

function enqueue(item: PendingShort, atFront: boolean): void {
  if (atFront) retryQueue.unshift(item);
  else retryQueue.push(item);
  enforceQueueLimits();
  scheduleRetry();
}

/**
 * Empty the retry queue. `countAsMissed`: true for Pause monitoring (the Shorts
 * show as "Couldn't analyze"), false for Start new session / Delete my data.
 */
function dropRetryQueue(countAsMissed: boolean): void {
  for (const item of retryQueue) {
    if (countAsMissed) dropQueued(item);
    else releaseKeys(item);
  }
  retryQueue = [];
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = null;
}

function scheduleRetry(): void {
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = null;
  if (draining || retryQueue.length === 0) return;
  const delay = Math.max(0, cooldownUntil - Date.now());
  retryTimer = setTimeout(() => {
    retryTimer = null;
    drainRetryQueue().catch((err) => console.warn("[AUR SW] Retry queue failed:", err));
  }, delay);
}

/** Retry queued Shorts in FIFO order, one at a time, while not cooling down. */
async function drainRetryQueue(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    while (retryQueue.length > 0) {
      if (!currentSettings.enabled) {
        dropRetryQueue(true);
        break;
      }
      enforceQueueLimits();
      if (retryQueue.length === 0 || inCooldown()) break;
      const item = retryQueue.shift()!;
      await analyzeShort(item, true);
    }
  } finally {
    draining = false;
    scheduleRetry();
  }
}

// ── Analysis ────────────────────────────────────────────────────────────────

/**
 * Mark a finished Short as seen (persisted) and free its in-memory keys.
 * Test-mode results go to the memory-only `testSeen` instead.
 */
function markSeen(item: PendingShort, testMode: boolean): void {
  releaseKeys(item);
  const target = testMode ? testSeen : seen;
  target.add(item.fpKey);
  if (item.textKey) target.add(item.textKey);
  if (!testMode) persistSeen();
  resolveMissed(item.fpKey);
}

function clearedResult(): LastResult {
  return { ok: false, reason: "duplicate", detail: "cleared", at: Date.now() };
}

/**
 * Call the backend for one Short and record the outcome. A 429 re-queues it
 * (at the front when it was already a retry). The log entry always keeps the
 * detection time and session id.
 */
async function analyzeShort(item: PendingShort, isRetry: boolean): Promise<LastResult> {
  const result = await callBackend(item.text);

  if (item.generation !== clearGeneration) {
    // Session data was cleared meanwhile: discard without recording anything.
    releaseKeys(item);
    return clearedResult();
  }

  if (!result.ok && result.rateLimited) {
    cooldownUntil = Math.max(cooldownUntil, Date.now() + result.retryAfterS * 1000);
    enqueue(item, isRetry);
    return rateLimitedResult(result.retryAfterS);
  }
  if (!result.ok && result.timedOut && (item.timeoutRetries ?? 0) < TIMEOUT_REQUEUE_MAX) {
    // Gemini occasionally hangs: give this Short one more try a few seconds later.
    item.timeoutRetries = (item.timeoutRetries ?? 0) + 1;
    cooldownUntil = Math.max(cooldownUntil, Date.now() + TIMEOUT_REQUEUE_DELAY_S * 1000);
    enqueue(item, isRetry);
    return reportResult(false, "rate_limited", `Gemini was slow · will retry in ${TIMEOUT_REQUEUE_DELAY_S}s`);
  }
  if (!result.ok) {
    // Let this Short be retried next time it is seen; until then it shows as "Couldn't analyze".
    releaseKeys(item);
    noteMissed(item.fpKey, item.sessionId, item.detectedAt, item.generation);
    return reportResult(false, "backend_error", result.error);
  }

  markSeen(item, result.features.model === "mock");
  const f = result.features;
  const at = item.detectedAt;
  // Add to the live session only if it is still the one the Short was seen in.
  const live = session.sessionId === item.sessionId;

  if (f.isPromotional) {
    const sessionId = live ? session.recordAd(at) : item.sessionId;
    persistSession();
    await appendLogEntry(
      { ...baseEntry(sessionId, at), isAd: true, model: f.model, promptVersion: f.promptVersion },
      item.generation
    );
    if (item.generation !== clearGeneration) return clearedResult();
    return reportResult(true, "ad_skipped", "promotional");
  }

  if (f.insufficientContext) {
    const sessionId = live ? session.recordNotAnalyzed(at) : item.sessionId;
    persistSession();
    await appendLogEntry(
      { ...baseEntry(sessionId, at), insufficientContext: true, model: f.model, promptVersion: f.promptVersion },
      item.generation
    );
    if (item.generation !== clearGeneration) return clearedResult();
    return reportResult(false, "insufficient_context");
  }

  const sessionId = live ? session.recordAnalyzed(f.categories, at) : item.sessionId;
  persistSession();
  const entry: DailyLogEntry = {
    timestamp: at,
    sessionId,
    isAd: false,
    insufficientContext: false,
    categories: f.categories,
    intensity: f.intensity,
    themes: f.themes,
    model: f.model,
    promptVersion: f.promptVersion,
  };
  // Gemini's evidence phrases are not persisted (privacy): only scores and themes are stored.
  await appendLogEntry(entry, item.generation);
  if (item.generation !== clearGeneration) return clearedResult();

  if (live) await maybeShowHeadsUp(item.tabId);
  return reportResult(true, "analyzed");
}

async function handleContent(
  payload: Extract<ExtensionMessage, { type: "CONTENT_DETECTED" }>["payload"],
  sender: chrome.runtime.MessageSender
): Promise<LastResult> {
  if (!currentSettings.enabled) return reportResult(false, "paused");
  const now = Date.now();
  // Captured before any await: a clear/delete from here on discards this Short.
  const generation = clearGeneration;
  session.rolloverIfStale(now);

  const { fingerprint, isSponsored, musicInfo, topComments } = payload;
  const text = (payload.text ?? "").trim();

  // Dedup by fingerprint and by text (hashed — never stored raw).
  const fpKey = await hashKey("f", fingerprint || text);
  const textKey = text ? await hashKey("t", text) : null;
  const known = (k: string | null) => k !== null && (seen.has(k) || pending.has(k) || testSeen.has(k));
  if (known(fpKey) || known(textKey)) return reportResult(false, "duplicate");
  if (generation !== clearGeneration) return clearedResult();

  if (isSponsored) {
    seen.add(fpKey);
    persistSeen();
    const sessionId = session.recordAd(now);
    resolveMissed(fpKey);
    persistSession();
    await appendLogEntry({ ...baseEntry(sessionId, now), isAd: true }, generation);
    if (generation !== clearGeneration) return clearedResult();
    return reportResult(true, "ad_skipped");
  }

  if (!text) return reportResult(false, "insufficient_context", "no text found");
  if (!session.canRequest()) {
    noteMissed(fpKey, session.sessionId, now, generation);
    return reportResult(false, "request_cap_reached");
  }

  // Reserve the keys in memory only until the Short is finished.
  pending.add(fpKey);
  if (textKey) pending.add(textKey);
  session.countRequest();
  persistSession();

  const item: PendingShort = {
    text: buildEnrichedText(text, musicInfo, topComments),
    fpKey,
    textKey,
    tabId: sender.tab?.id,
    detectedAt: now,
    sessionId: session.sessionId,
    generation,
  };

  // While Gemini is cooling down, do not hammer the backend: queue it.
  if (inCooldown(now)) {
    enqueue(item, false);
    return rateLimitedResult(secondsUntilRetry(now));
  }
  return analyzeShort(item, false);
}

/**
 * Synchronous part of CLEAR_SESSION ("Start new session"). Runs BEFORE any
 * storage await so that backend replies arriving meanwhile see the new
 * generation and are discarded (analyzeShort and appendLogEntry both re-check it).
 *
 * `seen` is KEPT: today's report keeps every Short already counted, so a Short
 * shown again after a new session started must not be logged a second time.
 * (After a browser or extension restart `seen` is empty: known limitation.)
 */
function resetSessionState(): void {
  clearGeneration++;
  dropRetryQueue(false);
  pending.clear();
  testSeen.clear();
  session.reset();
  missedKeys.clear();
  missedSessionId = session.sessionId;
  persistSession();
  persistMissed();
}

/** DELETE_ALL_DATA: the logs are deleted too, so dedup starts again from scratch. */
function resetAllState(): void {
  resetSessionState();
  seen.clear();
  persistSeen();
}

async function clearSessionData(): Promise<void> {
  resetSessionState();
  await chrome.storage.session.remove("aurLastResult").catch(() => {});
}

async function handleMessage(
  message: ExtensionMessage,
  sender: chrome.runtime.MessageSender
): Promise<unknown> {
  switch (message.type) {
    case "CONTENT_DETECTED":
      return handleContent(message.payload, sender);

    case "HEADS_UP_RESPONSE": {
      const action = message.payload?.action;
      if (action !== "open_report" && action !== "ok" && action !== "mute_session") {
        return { ok: false };
      }
      session.headsUpResponse(action);
      persistSession();
      if (action === "open_report") await openReport();
      return { ok: true };
    }

    case "OPEN_REPORT":
      await openReport();
      return { ok: true };

    case "PREVIEW_HEADS_UP": {
      // Only from an extension page (the popup), never from a content script.
      const fromExtensionPage = !sender.tab || (sender.url ?? "").startsWith(chrome.runtime.getURL(""));
      if (!fromExtensionPage) return { ok: false };
      return previewHeadsUp();
    }

    case "SESSION_SNAPSHOT_REQUEST": {
      const snapshot = session.getSnapshot(Date.now());
      snapshot.waitingCount = retryQueue.length;
      persistSession();
      const response: ExtensionMessage = { type: "SESSION_SNAPSHOT", payload: snapshot };
      return response;
    }

    case "SET_MONITORING": {
      const enabled = message.payload?.enabled === true;
      currentSettings = { ...currentSettings, enabled };
      if (enabled) session.resume();
      else {
        session.pause();
        dropRetryQueue(true);
      }
      persistSession();
      await saveSettings(currentSettings);
      forwardToYouTubeTabs({ type: "SET_MONITORING", payload: { enabled } });
      return { ok: true };
    }

    case "CLEAR_SESSION":
      await clearSessionData();
      return { ok: true };

    case "DELETE_ALL_DATA": {
      // Bump the generation and drop the queue first, then delete under the lock.
      resetAllState();
      await withStorageLock(async () => {
        const all = await chrome.storage.local.get(null);
        const keys = Object.keys(all).filter(
          (k) => k.startsWith("dailyLog_") || k.startsWith("aurSummary_")
        );
        if (keys.length) await chrome.storage.local.remove(keys);
      });
      await chrome.storage.session.remove("aurLastResult").catch(() => {});
      return { ok: true };
    }

    default:
      return { ok: false, reason: "unknown_message_type" };
  }
}
