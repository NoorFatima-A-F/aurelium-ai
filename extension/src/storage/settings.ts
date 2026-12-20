/**
 * settings.ts
 *
 * Reads and writes user settings in chrome.storage.local under "aur_settings".
 * Only non-sensitive preferences are stored here. Stored values are merged
 * over DEFAULT_SETTINGS; unknown or legacy keys (sensitivity, cooldownMinutes,
 * ...) are dropped and invalid values fall back to the defaults.
 */

import type { HeadsUpMode, Settings } from "../types";
import { DEFAULT_SETTINGS } from "../types";

export const SETTINGS_KEY = "aur_settings";

const HEADS_UP_MODES: readonly HeadsUpMode[] = ["off", "rare", "normal"];

/** Turn anything read from storage into a valid Settings object. */
export function normalizeSettings(stored: unknown): Settings {
  const out: Settings = { ...DEFAULT_SETTINGS };
  if (!stored || typeof stored !== "object") return out;
  const s = stored as Record<string, unknown>;

  if (typeof s.enabled === "boolean") out.enabled = s.enabled;
  if (typeof s.headsUp === "string" && (HEADS_UP_MODES as readonly string[]).includes(s.headsUp)) {
    out.headsUp = s.headsUp as HeadsUpMode;
  }
  if (typeof s.backendUrl === "string" && /^https?:\/\/\S+$/i.test(s.backendUrl.trim())) {
    out.backendUrl = s.backendUrl.trim().replace(/\/+$/, "");
  }
  return out;
}

export async function loadSettings(): Promise<Settings> {
  try {
    const result = await chrome.storage.local.get(SETTINGS_KEY);
    return normalizeSettings(result?.[SETTINGS_KEY]);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ [SETTINGS_KEY]: normalizeSettings(settings) });
}
