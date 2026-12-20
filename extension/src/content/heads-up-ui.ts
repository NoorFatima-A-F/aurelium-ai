/**
 * heads-up-ui.ts
 *
 * A small, NON-modal heads-up card in the bottom-right corner. It never stops
 * or covers the video (no backdrop), lives in a Shadow DOM so YouTube CSS
 * can't leak in, is announced politely to screen readers, follows the light /
 * dark colour scheme, respects reduced motion, and dismisses itself after
 * 12 s unless hovered or focused. Escape closes it.
 *
 * Wording describes what is in the feed (exposure), never the viewer.
 */

import type { CategoryKey, HeadsUpInfo } from "../types";

export type HeadsUpAction = "open_report" | "ok" | "mute_session";

const HOST_ID = "aur-heads-up-host";
const AUTO_DISMISS_MS = 12_000;

const STYLES = `
:host {
  all: initial;
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2147483647;
  max-width: 360px;
  width: calc(100vw - 32px);
  display: block;
  pointer-events: none;
}
.card {
  pointer-events: auto;
  box-sizing: border-box;
  max-width: 360px;
  margin-left: auto;
  padding: 14px 16px 12px;
  border-radius: 14px;
  font: 14px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  background: #ffffff;
  color: #1c1b22;
  border: 1px solid rgba(0, 0, 0, 0.12);
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.22);
  animation: aur-in 220ms ease-out;
}
.brand {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: #8a6d1f;
  margin-bottom: 6px;
}
.mark { font-size: 13px; }
.title { margin: 0 0 6px; font-size: 15px; font-weight: 650; line-height: 1.35; }
p { margin: 0 0 6px; }
.note { font-size: 13px; opacity: 0.85; }
.preview-tag {
  display: inline-block;
  margin: 0 0 6px;
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: rgba(201, 162, 58, 0.18);
  border: 1px solid rgba(201, 162, 58, 0.6);
}
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
button {
  font: inherit;
  font-size: 13px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid rgba(0, 0, 0, 0.2);
  background: transparent;
  color: inherit;
  cursor: pointer;
}
button.primary { background: #1c1b22; color: #ffffff; border-color: #1c1b22; }
button:hover { filter: brightness(0.95); }
button:focus-visible { outline: 2px solid #c9a23a; outline-offset: 2px; }
@media (prefers-color-scheme: dark) {
  .card { background: #1f1e26; color: #f1eff7; border-color: rgba(255, 255, 255, 0.14); }
  .brand { color: #e0bd5c; }
  button { border-color: rgba(255, 255, 255, 0.25); }
  button.primary { background: #f1eff7; color: #1f1e26; border-color: #f1eff7; }
}
@keyframes aur-in {
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: none; }
}
@media (prefers-reduced-motion: reduce) {
  .card { animation: none; }
}
`;

let removeCurrent: (() => void) | null = null;

/** Lower-case phrases used in the title ("were fear or doom content"). */
const PHRASES: Record<CategoryKey | "heavy", string> = {
  heavy: "heavier",
  stress: "stress or pressure",
  comparison: "comparison or envy",
  anger: "anger or conflict",
  sadness: "sadness or loneliness",
  fear: "fear or doom",
  uplifting: "uplifting or funny",
  learning: "learning",
};

export const PREVIEW_TAG = "Preview \u2014 not based on your feed";

/** Title line, exported for tests/other callers. */
export function headsUpTitle(info: HeadsUpInfo): string {
  const phrase = PHRASES[info.key] ?? "heavier";
  return `Heads-up: ${info.count} of your last ${info.window} analyzed Shorts were ${phrase} content`;
}

export function hideHeadsUp(): void {
  removeCurrent?.();
}

/** Show the card (replacing any card already shown). */
export function showHeadsUp(info: HeadsUpInfo, onAction: (action: HeadsUpAction) => void): void {
  hideHeadsUp();
  document.getElementById(HOST_ID)?.remove();

  const host = document.createElement("div");
  host.id = HOST_ID;
  const root = host.attachShadow({ mode: "closed" });

  const style = document.createElement("style");
  style.textContent = STYLES;
  root.appendChild(style);

  const card = document.createElement("div");
  card.className = "card";
  card.setAttribute("role", "status");
  card.setAttribute("aria-live", "polite");

  const brand = document.createElement("div");
  brand.className = "brand";
  const mark = document.createElement("span");
  mark.className = "mark";
  mark.setAttribute("aria-hidden", "true");
  mark.textContent = "\u2726"; // ✦
  const brandName = document.createElement("span");
  brandName.textContent = "Aurelium AI";
  brand.append(mark, brandName);

  const title = document.createElement("p");
  title.className = "title";
  title.textContent = headsUpTitle(info);

  card.append(brand);
  if (info.preview === true) {
    const tag = document.createElement("p");
    tag.className = "preview-tag";
    tag.textContent = PREVIEW_TAG;
    card.appendChild(tag);
  }
  card.appendChild(title);

  if (info.key === "heavy") {
    const note = document.createElement("p");
    note.className = "note";
    note.textContent = "Heavier content means stress, comparison, anger, sadness or fear content.";
    card.appendChild(note);
  }

  const body = document.createElement("p");
  body.textContent = "Just so you know what is in your feed right now.";
  card.appendChild(body);

  if (typeof info.firstCount === "number") {
    const cmp = document.createElement("p");
    cmp.textContent = `That is more than at the start of this session (${info.firstCount} of the first 5).`;
    card.appendChild(cmp);
  }

  const actions = document.createElement("div");
  actions.className = "actions";
  const mkButton = (label: string, action: HeadsUpAction, primary = false) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    if (primary) b.className = "primary";
    b.addEventListener("click", () => close(action));
    return b;
  };
  actions.append(
    mkButton("See my feed summary", "open_report", true),
    mkButton("OK", "ok"),
    mkButton("Not this session", "mute_session"),
  );
  card.appendChild(actions);
  root.appendChild(card);

  // ── Auto-dismiss (paused while hovered or focused) ──
  let timer: ReturnType<typeof setTimeout> | null = null;
  let hovered = false;
  let focused = false;
  const stopTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const startTimer = () => {
    stopTimer();
    if (hovered || focused) return;
    timer = setTimeout(() => close("ok"), AUTO_DISMISS_MS);
  };
  card.addEventListener("mouseenter", () => {
    hovered = true;
    stopTimer();
  });
  card.addEventListener("mouseleave", () => {
    hovered = false;
    startTimer();
  });
  card.addEventListener("focusin", () => {
    focused = true;
    stopTimer();
  });
  card.addEventListener("focusout", (e) => {
    const next = (e as FocusEvent).relatedTarget as Node | null;
    if (next && card.contains(next)) return;
    focused = false;
    startTimer();
  });

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close("ok");
  };

  let closed = false;
  function teardown(): void {
    if (closed) return;
    closed = true;
    stopTimer();
    document.removeEventListener("keydown", onKey, true);
    host.remove();
    if (removeCurrent === teardown) removeCurrent = null;
  }
  function close(action: HeadsUpAction): void {
    if (closed) return;
    teardown();
    onAction(action);
  }

  document.addEventListener("keydown", onKey, true);
  removeCurrent = teardown;
  (document.body ?? document.documentElement).appendChild(host);
  startTimer();
}
