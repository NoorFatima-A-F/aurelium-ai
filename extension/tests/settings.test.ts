import { describe, it, expect, beforeEach, vi } from "vitest";
import { loadSettings, saveSettings, normalizeSettings, SETTINGS_KEY } from "../src/storage/settings";
import { DEFAULT_SETTINGS } from "../src/types";

let store: Record<string, unknown> = {};

beforeEach(() => {
  store = {};
  (globalThis as unknown as { chrome: unknown }).chrome = {
    storage: {
      local: {
        get: vi.fn(async (key: string) => (key in store ? { [key]: store[key] } : {})),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.assign(store, JSON.parse(JSON.stringify(items)));
        }),
      },
    },
  };
});

describe("settings", () => {
  it("returns defaults when nothing is stored", async () => {
    expect(await loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it("merges stored values over the defaults", async () => {
    store[SETTINGS_KEY] = { enabled: false };
    expect(await loadSettings()).toEqual({ ...DEFAULT_SETTINGS, enabled: false });
  });

  it("drops unknown / legacy keys", async () => {
    store[SETTINGS_KEY] = {
      enabled: true,
      headsUp: "normal",
      sensitivity: "high",
      cooldownMinutes: 15,
      maxPromptsPerSession: 3,
    };
    const s = await loadSettings();
    expect(Object.keys(s).sort()).toEqual(["backendUrl", "enabled", "headsUp"]);
    expect(s.headsUp).toBe("normal");
  });

  it("validates headsUp", async () => {
    for (const mode of ["off", "rare", "normal"] as const) {
      expect(normalizeSettings({ headsUp: mode }).headsUp).toBe(mode);
    }
    expect(normalizeSettings({ headsUp: "often" }).headsUp).toBe(DEFAULT_SETTINGS.headsUp);
    expect(normalizeSettings({ headsUp: 2 }).headsUp).toBe(DEFAULT_SETTINGS.headsUp);
  });

  it("rejects bad types and URLs", () => {
    const s = normalizeSettings({ enabled: "no", backendUrl: "javascript:alert(1)" });
    expect(s.enabled).toBe(DEFAULT_SETTINGS.enabled);
    expect(s.backendUrl).toBe(DEFAULT_SETTINGS.backendUrl);
    expect(normalizeSettings({ backendUrl: "http://localhost:8787/" }).backendUrl).toBe(
      "http://localhost:8787"
    );
    expect(normalizeSettings("garbage")).toEqual(DEFAULT_SETTINGS);
  });

  it("saveSettings writes under aur_settings and round-trips", async () => {
    const s = { enabled: false, headsUp: "off" as const, backendUrl: "http://127.0.0.1:9000" };
    await saveSettings(s);
    expect(Object.keys(store)).toEqual([SETTINGS_KEY]);
    expect(await loadSettings()).toEqual(s);
  });

  it("falls back to defaults if storage throws", async () => {
    (globalThis as any).chrome.storage.local.get = vi.fn(async () => {
      throw new Error("boom");
    });
    expect(await loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it("does not hand out the shared DEFAULT_SETTINGS object", async () => {
    const s = await loadSettings();
    s.enabled = !s.enabled;
    expect(DEFAULT_SETTINGS.enabled).toBe(true);
  });
});
