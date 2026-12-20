/**
 * site-detection.ts
 *
 * Determines whether the current page is a supported surface.
 * Only YouTube Shorts is supported.
 */

import { isYouTubeShorts } from "./adapters/youtube-shorts";

export type PageStatus = { supported: true; source: "youtube_shorts" } | { supported: false };

export function detectCurrentPage(): PageStatus {
  if (isYouTubeShorts()) return { supported: true, source: "youtube_shorts" };
  return { supported: false };
}
