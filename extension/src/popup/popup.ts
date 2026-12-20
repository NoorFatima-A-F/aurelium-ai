/**
 * popup.ts — toolbar popup.
 *
 * Shows the current site, monitoring state, backend status, what happened to
 * the last Short, and a short summary of the current session. Numbers describe
 * the content of the Shorts, never the viewer.
 */

import {
  CATEGORY_KEYS,
  CATEGORY_LABELS,
  FEED_MIX_LABELS,
  type ExtensionMessage,
  type HealthResponse,
  type HeadsUpMode,
  type LastResult,
  type SessionSnapshot,
} from "../types";
import { MIN_ITEMS_FOR_MIX, formatCount } from "../session/metrics";
import { loadSettings, saveSettings } from "../storage/settings";

const REFRESH_MS = 3000;
const HEALTH_TIMEOUT_MS = 3000;

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

let announceTimer: ReturnType<typeof setTimeout> | null = null;

/** Visible + screen-reader status line under the controls; clears itself after 8 s. */
function announce(text: string): void {
  $("action-status").textContent = text;
  if (announceTimer !== null) clearTimeout(announceTimer);
  announceTimer = setTimeout(() => {
    $("action-status").textContent = "";
    announceTimer = null;
  }, 8000);
}

// ── Site line ───────────────────────────────────────────────────────────────

type SiteKind = "shorts" | "youtube" | "other";

async function detectSite(): Promise<SiteKind> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = tab?.url ? new URL(tab.url) : null;
    if (!url) return "other";
    const host = url.hostname.replace(/^www\.|^m\./, "");
    if (host !== "youtube.com") return "other";
    return url.pathname.startsWith("/shorts") ? "shorts" : "youtube";
  } catch {
    return "other";
  }
}

const SITE_TEXT: Record<SiteKind, string> = {
  shorts: "YouTube Shorts · supported ✓",
  youtube: "YouTube · open a Short to start",
  other: "Open YouTube Shorts to start",
};

// ── Data fetches ────────────────────────────────────────────────────────────

/** Guards against an older service worker that answers with a different shape. */
function isSnapshot(p: unknown): p is SessionSnapshot {
  const s = p as SessionSnapshot | null;
  return (
    !!s &&
    typeof s.analyzedCount === "number" &&
    typeof s.heavyCount === "number" &&
    !!s.categoryCounts &&
    typeof s.categoryCounts === "object" &&
    typeof s.adsSkipped === "number"
  );
}

async function requestSnapshot(): Promise<SessionSnapshot | null> {
  try {
    const msg: ExtensionMessage = { type: "SESSION_SNAPSHOT_REQUEST" };
    const res = (await chrome.runtime.sendMessage(msg)) as ExtensionMessage | undefined;
    if (res && res.type === "SESSION_SNAPSHOT" && isSnapshot(res.payload)) return res.payload;
  } catch {
    /* service worker unavailable */
  }
  return null;
}

async function fetchHealth(backendUrl: string): Promise<HealthResponse | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), HEALTH_TIMEOUT_MS);
  try {
    const res = await fetch(`${backendUrl.replace(/\/+$/, "")}/health`, { signal: ctrl.signal });
    if (!res.ok) return null;
    const data = (await res.json()) as HealthResponse;
    return data && data.status === "ok" ? data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function readLastResult(): Promise<LastResult | null> {
  try {
    const out = await chrome.storage.session.get("aurLastResult");
    const v = out["aurLastResult"] as LastResult | undefined;
    return v && typeof v.reason === "string" ? v : null;
  } catch {
    return null;
  }
}

// ── Rendering ───────────────────────────────────────────────────────────────

function ago(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.round(m / 60)}h ago`;
}

function lastResultText(r: LastResult): { text: string; cls: string } {
  switch (r.reason) {
    case "analyzed":
      return { text: "Analyzed ✓", cls: "ok" };
    case "paused":
      return { text: "Not analyzed · monitoring paused", cls: "" };
    case "duplicate":
      return { text: "Already counted", cls: "" };
    case "ad_skipped":
      return { text: "Ad · not counted", cls: "" };
    case "insufficient_context":
      return { text: "Not enough information", cls: "" };
    case "request_cap_reached":
      return { text: "Couldn't analyze · session limit reached", cls: "warn" };
    case "rate_limited":
      return { text: r.detail ? `Waiting · ${r.detail}` : "Waiting", cls: "warn" };
    case "backend_error":
      // "not reachable" = fetch failed (network): the local backend is not running.
      if (r.detail === "not reachable") return { text: "Couldn't analyze · backend offline", cls: "err" };
      return { text: r.detail ? `Couldn't analyze · ${r.detail}` : "Couldn't analyze", cls: "err" };
    default:
      return { text: "–", cls: "" };
  }
}

function renderLastResult(r: LastResult | null): void {
  const dd = $("last-value");
  dd.replaceChildren();
  dd.className = "";
  if (!r) {
    dd.textContent = "None yet";
    return;
  }
  const { text, cls } = lastResultText(r);
  dd.className = cls;
  dd.append(document.createTextNode(text + " "), el("span", `(${ago(r.at)})`, "ago"));
}

function renderBackend(health: HealthResponse | null): void {
  const dd = $("backend-value");
  if (health) {
    dd.textContent = `Connected · ${health.model}`;
    dd.className = "ok";
    dd.removeAttribute("title");
  } else {
    dd.textContent = "Offline · run Start Aurelium AI.bat";
    dd.className = "err";
    dd.title =
      'The local backend is not answering. Double-click "Start Aurelium AI.bat" in the Aurelium AI folder, then reopen this popup.';
  }
  $("test-badge").hidden = !(health && health.provider === "mock");
}

const STATUS_TITLE =
  "Only analyzed Shorts are counted. Waiting = AI limit reached, retrying automatically. " +
  "Couldn't analyze = backend offline, AI limit or slow reply. Not enough information = too little text to judge.";

/** "Waiting: W · Couldn't analyze: X · Not enough information: Y" (zero parts omitted); "" when all zero. */
export function statusLine(s: Pick<SessionSnapshot, "waitingCount" | "missedCount" | "notAnalyzedCount">): string {
  const parts: string[] = [];
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  if (n(s.waitingCount) > 0) parts.push(`Waiting: ${n(s.waitingCount)}`);
  if (n(s.missedCount) > 0) parts.push(`Couldn't analyze: ${n(s.missedCount)}`);
  if (n(s.notAnalyzedCount) > 0) parts.push(`Not enough information: ${n(s.notAnalyzedCount)}`);
  return parts.join(" · ");
}

function renderSession(s: SessionSnapshot | null): void {
  const body = $("session-body");
  body.replaceChildren();
  if (!s) {
    body.append(el("p", "Session data unavailable", "muted"));
    return;
  }

  const analyzed = el("p", undefined, "stat-line");
  analyzed.append("Shorts analyzed: ", el("strong", String(s.analyzedCount)));
  if (s.adsSkipped > 0) analyzed.append(el("span", ` · ads not counted: ${s.adsSkipped}`, "sub"));
  body.append(analyzed);

  const statusText = statusLine(s);
  if (statusText) {
    const status = el("p", statusText, "sub stat-line");
    status.title = STATUS_TITLE;
    body.append(status);
  }

  if (s.analyzedCount === 0) {
    body.append(el("p", "No Shorts analyzed in this session yet.", "muted"));
    return;
  }

  const mix = el("p", undefined, "stat-line");
  mix.append(
    "Feed mix: ",
    s.feedMix ? el("strong", FEED_MIX_LABELS[s.feedMix]) : el("span", `needs ${MIN_ITEMS_FOR_MIX} Shorts`, "sub"),
  );
  body.append(mix);

  const heavy = el("p", undefined, "stat-line");
  heavy.append("Heavier content: ", el("strong", formatCount(s.heavyCount, s.analyzedCount)));
  body.append(heavy);

  const top = CATEGORY_KEYS.filter((k) => s.categoryCounts[k] > 0)
    .sort((a, b) => s.categoryCounts[b] - s.categoryCounts[a])
    .slice(0, 3);
  if (top.length === 0) {
    body.append(el("p", "No category clearly present yet", "muted"));
  } else {
    const list = el("ul", undefined, "cat-list");
    list.setAttribute("aria-label", "Most common categories this session");
    for (const k of top) {
      const li = el("li");
      li.append(el("span", CATEGORY_LABELS[k]), el("span", formatCount(s.categoryCounts[k], s.analyzedCount)));
      list.append(li);
    }
    body.append(list);
  }

  const c = s.comparison;
  if (c) {
    const label = c.key === "heavy" ? "Heavier content" : CATEGORY_LABELS[c.key];
    const p = el("p", undefined, "compare");
    p.append(
      el("strong", `${label}: `),
      `${c.firstCount} of first ${c.windowSize} → ${c.lastCount} of last ${c.windowSize}`,
    );
    body.append(p);
  }
}

let monitoringEnabled = true;

function renderMonitoring(enabled: boolean, site: SiteKind): void {
  monitoringEnabled = enabled;
  const dd = $("monitoring-value");
  dd.textContent = enabled ? "Active" : "Paused";
  dd.className = enabled ? "ok" : "warn";

  const btn = $("toggle-btn") as HTMLButtonElement;
  btn.textContent = enabled ? "Pause monitoring" : "Resume monitoring";
  btn.classList.toggle("is-paused", !enabled);

  const dot = $("status-dot");
  let state: "active" | "paused" | "unsupported";
  if (!enabled) state = "paused";
  else if (site === "shorts") state = "active";
  else state = "unsupported";
  dot.className = `dot ${state}`;
  const label = {
    active: "Status: monitoring this Short",
    paused: "Status: monitoring paused",
    unsupported: "Status: not on YouTube Shorts",
  }[state];
  dot.setAttribute("aria-label", label);
  dot.title = label.replace("Status: ", "");
}

// ── Refresh loop ────────────────────────────────────────────────────────────

let refreshing = false;

async function refresh(): Promise<void> {
  if (refreshing) return;
  refreshing = true;
  try {
    const settings = await loadSettings();
    const [site, snapshot, last, health] = await Promise.all([
      detectSite(),
      requestSnapshot(),
      readLastResult(),
      fetchHealth(settings.backendUrl),
    ]);
    $("site-line").textContent = SITE_TEXT[site];
    const enabled = snapshot ? snapshot.interventionState !== "PAUSED" : settings.enabled;
    renderMonitoring(enabled, site);
    renderBackend(health);
    renderLastResult(last);
    renderSession(snapshot);

    const select = $("headsup-select") as HTMLSelectElement;
    if (document.activeElement !== select) select.value = settings.headsUp;
  } finally {
    refreshing = false;
  }
}

// ── Controls ────────────────────────────────────────────────────────────────

async function send(msg: ExtensionMessage): Promise<boolean> {
  try {
    await chrome.runtime.sendMessage(msg);
    return true;
  } catch {
    return false;
  }
}

function wireControls(): void {
  const toggle = $("toggle-btn") as HTMLButtonElement;
  toggle.addEventListener("click", async () => {
    const enable = !monitoringEnabled;
    toggle.disabled = true;
    const ok = await send({ type: "SET_MONITORING", payload: { enabled: enable } });
    toggle.disabled = false;
    announce(ok ? (enable ? "Monitoring resumed" : "Monitoring paused") : "Could not reach the extension");
    await refresh();
  });

  $("report-btn").addEventListener("click", () => {
    void chrome.tabs.create({ url: chrome.runtime.getURL("dashboard/dashboard.html") });
    window.close();
  });

  const clear = $("clear-btn") as HTMLButtonElement;
  clear.addEventListener("click", async () => {
    clear.disabled = true;
    const ok = await send({ type: "CLEAR_SESSION" });
    clear.disabled = false;
    announce(ok ? "New session started" : "Could not reach the extension");
    await refresh();
  });

  const preview = $("preview-btn") as HTMLButtonElement;
  preview.addEventListener("click", async () => {
    preview.disabled = true;
    let res: { ok?: boolean; reason?: string } | undefined;
    try {
      const msg: ExtensionMessage = { type: "PREVIEW_HEADS_UP" };
      res = (await chrome.runtime.sendMessage(msg)) as typeof res;
    } catch {
      res = undefined;
    }
    preview.disabled = false;
    if (res?.ok) announce("Preview card shown on the Shorts tab");
    else if (res?.reason === "not_shorts") announce("Open a YouTube Shorts tab to preview the card");
    else if (res) announce("Could not show the card. Reload the Shorts tab and try again");
    else announce("Could not reach the extension");
  });

  const select = $("headsup-select") as HTMLSelectElement;
  select.addEventListener("change", async () => {
    const current = await loadSettings();
    await saveSettings({ ...current, headsUp: select.value as HeadsUpMode });
    announce(`Heads-up cards: ${select.options[select.selectedIndex].text}`);
  });
}

document.addEventListener("DOMContentLoaded", () => {
  wireControls();
  void refresh();
  setInterval(() => void refresh(), REFRESH_MS);
});
