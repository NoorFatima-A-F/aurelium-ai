/**
 * content.ts — content script for YouTube Shorts.
 *
 *   1. Detect when a new Short is on screen (URL polling + MutationObserver
 *      with debounce; fast scrolling is rescheduled, not dropped).
 *   2. Extract text / audio track / comments, or detect a sponsored Short, and
 *      send CONTENT_DETECTED to the service worker.
 *   3. Show the heads-up card on SHOW_HEADS_UP.
 *
 * Extracted text is sent once and never stored.
 */

import { extractYouTubeShortsContent, isYouTubeShorts } from "./adapters/youtube-shorts";
import { showHeadsUp, hideHeadsUp } from "./heads-up-ui";
import { detectCurrentPage } from "./site-detection";
import { loadSettings } from "../storage/settings";
import type { ExtensionMessage, LastResult } from "../types";

//  Rate limiting
const MIN_REQUEST_INTERVAL_MS = 2000;
let lastRequestAt = 0;

//  Observer / interval handles
let mutationObserver: MutationObserver | null = null;
let navigationCheckInterval: ReturnType<typeof setInterval> | null = null;
let lastPath = window.location.pathname;
let monitoring = true;
let orphaned = false;

/** SW replies after which the same Short must not be sent again. */
const FINAL_REASONS = new Set<LastResult["reason"]>([
  "analyzed",
  "duplicate",
  "ad_skipped",
  "insufficient_context",
]);

/** Fingerprint of the last Short sent successfully (skip repeats from DOM churn). */
let lastSentFingerprint = "";

//  Debounce
const DEBOUNCE_MS = 600;
const STABILIZE_YT_MS = 600;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleExtraction(delay = DEBOUNCE_MS): void {
  if (debounceTimer !== null) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void attemptExtraction();
  }, delay);
}

function extensionAlive(): boolean {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}

/** The extension was reloaded/updated: this copy can never reach it again. */
function stopAsOrphan(): void {
  if (orphaned) return;
  orphaned = true;
  monitoring = false;
  stopObserver();
  stopNavigationCheck();
  if (debounceTimer) clearTimeout(debounceTimer);
  hideHeadsUp();
  console.warn("[AUR] Extension was reloaded — this old copy has stopped.");
}

//  Main extraction
async function attemptExtraction(): Promise<void> {
  if (!monitoring) return;
  if (!extensionAlive()) return stopAsOrphan();

  // Don't analyze content in a background tab.
  if (document.visibilityState !== "visible") return;

  const page = detectCurrentPage();
  if (!page.supported) return;

  const now = Date.now();
  if (now - lastRequestAt < MIN_REQUEST_INTERVAL_MS) {
    // Too soon after the last Short: try again once the interval has passed
    // instead of silently dropping this one (fast scrolling).
    scheduleExtraction(MIN_REQUEST_INTERVAL_MS - (now - lastRequestAt) + 50);
    return;
  }

  const result = extractYouTubeShortsContent();
  if (!result.contentAvailable || (!result.isSponsored && !result.text)) return;
  if (!result.fingerprint || result.fingerprint === lastSentFingerprint) return;

  lastRequestAt = now;
  lastSentFingerprint = result.fingerprint;

  const msg: ExtensionMessage = {
    type: "CONTENT_DETECTED",
    payload: {
      text: result.isSponsored ? "" : result.text,
      fingerprint: result.fingerprint,
      isSponsored: result.isSponsored,
      musicInfo: result.musicInfo,
      topComments: result.topComments,
    },
  };

  try {
    const resp = (await chrome.runtime.sendMessage(msg)) as LastResult | { ok: false } | undefined;
    const reason = resp && "reason" in resp ? resp.reason : undefined;
    console.log(`[AUR] ${result.isSponsored ? "Sponsored Short" : "Short"} → ${reason ?? "no reply"}`);
    // Not recorded (backend error, paused, cap…): allow it to be sent again.
    if (!reason || !FINAL_REASONS.has(reason)) lastSentFingerprint = "";
  } catch (err) {
    lastSentFingerprint = "";
    if (!extensionAlive()) return stopAsOrphan();
    console.warn("[AUR] Could not send CONTENT_DETECTED:", err);
  }
}

//  Mutation observer
function startObserver(): void {
  if (mutationObserver || !document.body) return;
  mutationObserver = new MutationObserver(() => {
    if (!monitoring || !isYouTubeShorts()) return;
    scheduleExtraction();
  });
  mutationObserver.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: false,
    attributes: false,
  });
}

function stopObserver(): void {
  mutationObserver?.disconnect();
  mutationObserver = null;
}

//  URL navigation detection
function startNavigationCheck(): void {
  if (navigationCheckInterval) return;
  navigationCheckInterval = setInterval(() => {
    if (!extensionAlive()) return stopAsOrphan();
    const currentPath = window.location.pathname;
    if (currentPath === lastPath) return;
    lastPath = currentPath;
    if (!monitoring) return;
    if (isYouTubeShorts()) {
      startObserver();
      scheduleExtraction(STABILIZE_YT_MS);
    }
  }, 300);
}

function stopNavigationCheck(): void {
  if (navigationCheckInterval) {
    clearInterval(navigationCheckInterval);
    navigationCheckInterval = null;
  }
}

function setMonitoring(enabled: boolean): void {
  monitoring = enabled;
  if (enabled) {
    startObserver();
    startNavigationCheck();
    if (isYouTubeShorts()) scheduleExtraction(STABILIZE_YT_MS);
  } else {
    stopObserver();
    if (debounceTimer) clearTimeout(debounceTimer);
    hideHeadsUp();
    // Keep URL polling so orphan detection still works; it does nothing while paused.
  }
}

//  Incoming messages
function onExtensionMessage(
  message: ExtensionMessage,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void
): boolean {
  switch (message.type) {
    case "SHOW_HEADS_UP": {
      const preview = message.payload?.preview === true;
      showHeadsUp(message.payload, (action) => {
        // A preview card is not based on the feed: it never changes session state.
        // Its "See my feed summary" button still opens the report.
        let response: ExtensionMessage | null;
        if (!preview) response = { type: "HEADS_UP_RESPONSE", payload: { action } };
        else response = action === "open_report" ? { type: "OPEN_REPORT" } : null;
        if (response) chrome.runtime.sendMessage(response).catch(() => {});
      });
      sendResponse({ ok: true });
      break;
    }

    case "SET_MONITORING":
      setMonitoring(message.payload.enabled);
      sendResponse({ ok: true });
      break;

    default:
      break;
  }
  return false;
}

function onVisibilityChange(): void {
  if (document.visibilityState !== "visible" || !monitoring) return;
  if (isYouTubeShorts()) scheduleExtraction();
}

//  Bootstrap
function start(): void {
  chrome.runtime.onMessage.addListener(onExtensionMessage);
  document.addEventListener("visibilitychange", onVisibilityChange);
  startNavigationCheck();
  if (isYouTubeShorts()) {
    startObserver();
    scheduleExtraction(STABILIZE_YT_MS);
  }
  loadSettings()
    .then((s) => {
      if (!s.enabled) setMonitoring(false);
    })
    .catch(() => {});
}

/**
 * The service worker may inject this script again (after an extension reload,
 * or to deliver a heads-up card). Run only one live copy per page: a copy
 * orphaned by a reload reports itself as not alive, so the new copy takes over.
 */
const ALIVE_KEY = "__aurContentAlive";
const pageGlobal = globalThis as unknown as Record<string, unknown>;
function liveCopyRunning(): boolean {
  const check = pageGlobal[ALIVE_KEY];
  if (typeof check !== "function") return false;
  try {
    return (check as () => boolean)() === true;
  } catch {
    return false;
  }
}
if (!liveCopyRunning()) {
  pageGlobal[ALIVE_KEY] = () => !orphaned && extensionAlive();
  start();
}
