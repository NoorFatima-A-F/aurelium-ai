/**
 * youtube-shorts.ts
 *
 * Site adapter for YouTube Shorts.
 *
 * Extraction strategy (in priority order):
 *   1. Video ID from URL   used as the deduplication key (most reliable)
 *   2. document.title      primary text source (consistently contains video title)
 *   3. DOM selectors       supplement with description text if available
 *
 * YouTube's DOM changes frequently. This adapter uses defensive selectors
 * and fails gracefully when elements are unavailable.
 */

/** What the adapter returns for the Short on screen (content-script only). */
export interface ExtractionResult {
  supported: boolean;
  contentAvailable: boolean;
  /** Title/caption text. Empty for sponsored Shorts. Never stored. */
  text: string;
  fingerprint: string;
  isSponsored: boolean;
  observedAt: number;
  musicInfo?: string;
  topComments?: string[];
}

//  URL helpers 

/** Whether the current URL is a YouTube Shorts URL. */
export function isYouTubeShorts(): boolean {
  return (
    window.location.hostname === "www.youtube.com" &&
    window.location.pathname.startsWith("/shorts/")
  );
}

/** Extract the video ID from the current Shorts URL. Returns "" if not found. */
export function getCurrentShortId(): string {
  const match = window.location.pathname.match(/^\/shorts\/([^/?#]+)/);
  return match ? match[1] : "";
}

/** Whether the current URL is on YouTube at all. */
export function isYouTube(): boolean {
  return window.location.hostname === "www.youtube.com";
}

//  Fingerprint 

/**
 * Primary dedup key = video ID from URL.
 * This is stable across DOM mutations and never changes for the same Short.
 */
export function computeFingerprint(videoId: string, text: string): string {
  if (videoId) return `yt-short-${videoId}`;
  // Fallback: djb2 hash of text if videoId unavailable
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(16);
}

//  Text cleaning 

const MAX_TEXT_CHARS = 800;

/**
 * YouTube UI strings that are never video content.
 * If extraction returns only these words, treat as unavailable.
 */
const UI_BLOCKLIST = new Set([
  "comments", "subscribe", "like", "share", "follow",
  "shorts", "youtube", "home", "explore", "notifications",
  "search", "trending", "subscriptions", "library", "history",
]);

function isUsableText(text: string): boolean {
  if (!text || text.length < 4) return false;
  const lower = text.toLowerCase().trim();
  if (UI_BLOCKLIST.has(lower)) return false;
  return true;
}

function cleanTitle(raw: string): string {
  return raw
    .replace(/^\(\d+\)\s*/, "")              // strip notification badge "(4) "
    .replace(/\s*[-|]\s*YouTube\s*$/i, "")   // strip "- YouTube" suffix
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TEXT_CHARS);
}

function cleanText(raw: string): string {
  return raw
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TEXT_CHARS);
}

/**
 * Strip YouTube engagement metadata that sometimes leaks into DOM text.
 * Examples caught: "6kLikes339kViews9 Oct2026", "1.2M views", "5 Sept 2026"
 */
function stripEngagementMetadata(text: string): string {
  return text
    // Likes / views counts (e.g. "6kLikes", "1.2MLikes", "339kViews")
    .replace(/[\d,.]+\s*[kKmMbB]?\s*likes?/gi, "")
    .replace(/[\d,.]+\s*[kKmMbB]?\s*views?/gi, "")
    // Dates concatenated without spaces ("9 Oct2026", "9Oct2026", "Sept 2026")
    .replace(/\d{1,2}\s*(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\s*\d{4}/gi, "")
    .replace(/(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\s*\d{4}/gi, "")
    // Collapse leftover whitespace
    .replace(/\s+/g, " ")
    .trim();
}

//  Music extraction 

/**
 * The reel renderer for the Short currently on screen. YouTube now reuses a
 * single ytd-reel-video-renderer and no longer sets [is-active], so pick the
 * one crossing the vertical centre of the viewport.
 */
function getActiveReel(): ParentNode {
  const reels = Array.from(document.querySelectorAll("ytd-reel-video-renderer"));
  const mid = window.innerHeight / 2;
  const visible = reels.find((el) => {
    const r = el.getBoundingClientRect();
    return r.height > 0 && r.top < mid && r.bottom > mid;
  });
  return visible ?? reels[0] ?? document;
}

const AUDIO_CHIPS = "yt-reel-carousel-view-model button-view-model";

/**
 * The audio card is a <button> chip in the active Short's carousel whose text
 * is "Song  Artist". Other carousel chips (related videos) are <a href="/watch?v=">
 * links without the middle dot.
 *
 * ytInitialData is deliberately not used: it reflects only the first Short
 * loaded and would attach the same song to every subsequent Short.
 */
let lastMusicText = "";
let lastMusicVideoId = "";

function extractMusicFromYT(videoId: string): string {
  const chips = Array.from(getActiveReel().querySelectorAll<HTMLElement>(AUDIO_CHIPS));

  for (const chip of chips) {
    if (chip.querySelector("a[href*='/watch']")) continue;
    const text = chip.innerText.trim();
    if (!text.includes("\u00B7")) continue;

    console.log(`[AUR-YT]  Audio chip: "${text}"`);
    if (text === lastMusicText && videoId !== lastMusicVideoId) return "";
    lastMusicText = text;
    lastMusicVideoId = videoId;
    if (/original\s*(audio|sound)/i.test(text)) return "";

    const [song, ...artistParts] = text.split("\u00B7").map((s) => s.trim());
    const artist = artistParts.join(", ");
    return (artist ? `${artist} - ${song}` : song).slice(0, 150);
  }

  console.log(
    `[AUR-YT]  No audio chip. Carousel chips: ${JSON.stringify(chips.map((c) => c.innerText.trim()))}`
  );
  return "";
}

//  Comment extraction 

/**
 * Extract top comments from the YouTube comments panel.
 * Confirmed DOM structure via live inspection on Shorts:
 *   - Panel: ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-comments-section"]
 *   - Each comment: ytd-comment-thread-renderer
 *   - innerText per thread: "@username\nN time ago\ncomment text\n[like_count]\nReply\n[ N replies]"
 *   - Like count is a bare number (e.g. "1", "2.3K") on its own line just before "Reply"
 * The panel only exists when the user has opened it  returns [] gracefully if not.
 */
function extractCommentsFromYtPanel(): string[] {
  const panel = document.querySelector<HTMLElement>(
    'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-comments-section"]'
  );
  if (!panel) return [];

  const threads = Array.from(
    panel.querySelectorAll<HTMLElement>("ytd-comment-thread-renderer")
  );
  if (threads.length === 0) return [];

  // Lines to skip when parsing a thread's innerText
  const JUNK_LINES = new Set([
    "reply", "show less", "read more", "add a comment", "comments",
    "top is selected, so you'll see featured comments",
  ]);
  const TIMESTAMP_RE = /^\d+\s+(second|minute|hour|day|week|month|year)s?\s+ago$/i;
  // Like count: bare number or abbreviated (e.g. "1", "2.3K", "1,234")
  const LIKE_COUNT_RE = /^[\d,.]+[KkMm]?$/;

  function parseLikeCount(s: string): number {
    const lower = s.toLowerCase();
    const base = parseFloat(s.replace(/,/g, ""));
    if (isNaN(base)) return 0;
    if (lower.endsWith("k")) return Math.round(base * 1_000);
    if (lower.endsWith("m")) return Math.round(base * 1_000_000);
    return Math.round(base);
  }

  const collected: Array<{ text: string; likes: number }> = [];

  for (const thread of threads) {
    const lines = (thread.innerText ?? "")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    // Find @username line  marks start of comment block
    const usernameIdx = lines.findIndex((l) => l.startsWith("@"));
    if (usernameIdx === -1) continue;

    // Find "Reply"  marks end of comment block
    const replyIdx = lines.indexOf("Reply", usernameIdx);
    if (replyIdx === -1) continue;

    // All lines between username and Reply (exclusive)
    const between = lines.slice(usernameIdx + 1, replyIdx).filter((l) => {
      const lo = l.toLowerCase();
      return !TIMESTAMP_RE.test(l) && !JUNK_LINES.has(lo) && !lo.startsWith("translate");
    });

    // If last remaining line is a bare number it's the like count
    let likes = 0;
    let textLines = between;
    if (between.length > 0 && LIKE_COUNT_RE.test(between[between.length - 1])) {
      likes = parseLikeCount(between[between.length - 1]);
      textLines = between.slice(0, -1);
    }

    const text = textLines.join(" ").replace(/\s+/g, " ").trim();
    if (text.length >= 4 && text.length <= 400) {
      collected.push({ text, likes });
    }
  }

  console.log(`[AUR-YT]  Found ${collected.length} comments from panel`);

  // Sort by likes desc  comments with 0 likes keep their original order
  return collected
    .sort((a, b) => b.likes - a.likes)
    .slice(0, 5)
    .map((c) => c.text);
}

//  Sponsored detection 

/** Ad containers / markers that only appear on sponsored Shorts. */
const AD_ELEMENT_SELECTOR = [
  "ytd-ad-slot-renderer",
  "ytd-in-feed-ad-layout-renderer",
].join(", ");

/** Call-to-action labels used by Shorts ads. */
const AD_CTA_LABELS = new Set(["visit advertiser", "shop now"]);

/** Class token that is an ad badge ("ad-badge", "ytp-ad-badge", "ad-badge-view-model"…) but not e.g. "head-badge". */
const AD_BADGE_CLASS_RE = /(^|[^a-z0-9])ad-badge/i;

function hasAdBadgeClass(root: Element): boolean {
  const candidates = [root, ...Array.from(root.querySelectorAll('[class*="ad-badge"]'))];
  return candidates.some((el) =>
    Array.from(el.classList).some((cls) => AD_BADGE_CLASS_RE.test(cls))
  );
}

function hasAdCta(root: Element): boolean {
  const buttons = root.querySelectorAll<HTMLElement>(
    "a, button, [role='button'], yt-button-view-model, ytd-button-renderer"
  );
  for (const b of Array.from(buttons)) {
    const label = (b.innerText || b.textContent || b.getAttribute("aria-label") || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    if (AD_CTA_LABELS.has(label)) return true;
    const aria = (b.getAttribute("aria-label") || "").trim().toLowerCase();
    if (AD_CTA_LABELS.has(aria)) return true;
  }
  return false;
}

function hasSponsoredLine(root: HTMLElement): boolean {
  const text = root.innerText ?? root.textContent ?? "";
  return text.split("\n").some((line) => line.trim() === "Sponsored");
}

/**
 * Whether the Short on screen is an ad. Checks ONLY the active reel (never the
 * whole page, which may contain "Sponsored" elsewhere):
 *   1. the reel has the [is-ad] attribute, or sits inside / contains
 *      ytd-ad-slot-renderer or ytd-in-feed-ad-layout-renderer;
 *   2. an element in the reel has an "ad-badge" class token;
 *   3. a line of the reel's visible text is exactly "Sponsored";
 *   4. a link/button in the reel reads "Visit advertiser" or "Shop now".
 */
export function isActiveReelSponsored(): boolean {
  const reel = getActiveReel();
  if (!(reel instanceof HTMLElement)) return false;
  if (reel.hasAttribute("is-ad")) return true;
  if (reel.closest(AD_ELEMENT_SELECTOR) || reel.querySelector(AD_ELEMENT_SELECTOR)) return true;
  if (hasAdBadgeClass(reel)) return true;
  if (hasSponsoredLine(reel)) return true;
  if (hasAdCta(reel)) return true;
  return false;
}

/** djb2 hash → hex (used for ad fingerprints; never stored raw). */
function djb2(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(16);
}

//  Extraction 

let lastDescriptionText = "";
let lastDescriptionVideoId = "";

/**
 * Extract visible title/description from the current YouTube Shorts page.
 *
 * Primary strategy: document.title (consistently contains the video title,
 * even when DOM selectors break due to YouTube layout changes).
 * Secondary: DOM selectors for description/caption to enrich the text.
 * Sponsored Shorts return isSponsored:true and no text.
 */
export function extractYouTubeShortsContent(): ExtractionResult {
  const observedAt = Date.now();

  if (!isYouTubeShorts()) {
    return {
      supported: false,
      contentAvailable: false,
      text: "",
      fingerprint: "",
      isSponsored: false,
      observedAt,
    };
  }

  const videoId = getCurrentShortId();

  //  0. Sponsored Short: no text needed, never analyzed 
  if (isActiveReelSponsored()) {
    const reel = getActiveReel();
    const reelText = reel instanceof HTMLElement ? (reel.innerText ?? "").slice(0, 300) : "";
    // Ads may keep the previous Short's URL, so include a hash of the reel's
    // text to keep the fingerprint distinct.
    const fingerprint = `yt-ad-${videoId || "none"}-${djb2(reelText)}`;
    console.log("[AUR-YT]  Sponsored Short detected");
    return {
      supported: true,
      contentAvailable: true,
      text: "",
      fingerprint,
      isSponsored: true,
      observedAt,
    };
  }

  const parts: string[] = [];

  //  1. document.title (most reliable) 
  if (document.title) {
    const title = cleanTitle(document.title);
    if (isUsableText(title)) {
      parts.push(title);
    }
  }

  //  2. DOM title selectors (fallback/supplement if doc.title failed) 
  if (parts.length === 0) {
    const titleSelectors = [
      "yt-shorts-video-title-view-model",
      "h2.title yt-formatted-string",
      "#title yt-formatted-string",
      "yt-dynamic-text-view-model h2",
      "ytd-shorts-video-title-entity-header-renderer h2",
    ];
    for (const sel of titleSelectors) {
      const el = getActiveReel().querySelector(sel);
      const txt = el?.textContent?.trim();
      if (txt && isUsableText(txt)) {
        parts.push(cleanText(txt));
        break;
      }
    }
  }

  //  3. Description / caption (optional supplement) 
  // yt-attributed-string and ytd-structured-description-content-renderer are
  // intentionally excluded (junk metadata / stale shared panel).
  const descSelectors = ["#description-inline-expander"];
  for (const sel of descSelectors) {
    const el = getActiveReel().querySelector(sel);
    const rawTxt = el?.textContent?.trim();
    if (!rawTxt || !isUsableText(rawTxt) || rawTxt.length <= 10) continue;
    if (rawTxt === lastDescriptionText && videoId !== lastDescriptionVideoId) continue;
    lastDescriptionText = rawTxt;
    lastDescriptionVideoId = videoId;

    const txt = stripEngagementMetadata(rawTxt);
    if (!txt || !isUsableText(txt)) continue;

    // Only add if it's meaningfully different from the title
    const titleLower = (parts[0] ?? "").toLowerCase();
    if (!titleLower.includes(txt.slice(0, 15).toLowerCase())) {
      parts.push(cleanText(txt).slice(0, 200));
    }
    break;
  }

  const combined = parts.join("  ").trim();

  if (!combined || !isUsableText(combined)) {
    return {
      supported: true,
      contentAvailable: false,
      text: "",
      fingerprint: videoId ? `yt-short-${videoId}` : "",
      isSponsored: false,
      observedAt,
    };
  }

  const fingerprint = computeFingerprint(videoId, combined);

  // Audio track + top comments (both best-effort, fail silently)
  const musicInfo = extractMusicFromYT(videoId) || undefined;
  const rawComments = extractCommentsFromYtPanel();

  if (musicInfo) console.log(`[AUR-YT]  Music: ${musicInfo}`);
  if (rawComments.length) console.log(`[AUR-YT]  Comments: ${rawComments.length}`);

  return {
    supported: true,
    contentAvailable: true,
    text: combined,
    fingerprint,
    isSponsored: false,
    observedAt,
    musicInfo,
    topComments: rawComments.length > 0 ? rawComments : undefined,
  };
}
