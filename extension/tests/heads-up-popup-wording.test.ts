/**
 * User-facing wording of the heads-up card title and the popup status line.
 */
import { describe, it, expect, vi } from "vitest";
import { headsUpTitle, PREVIEW_TAG } from "../src/content/heads-up-ui";

describe("heads-up card title", () => {
  it("says 'analyzed Shorts' and uses the lower-case phrase, never the '&' label", () => {
    expect(headsUpTitle({ key: "heavy", count: 6, window: 10 })).toBe(
      "Heads-up: 6 of your last 10 analyzed Shorts were heavier content",
    );
    expect(headsUpTitle({ key: "fear", count: 7, window: 10 })).toBe(
      "Heads-up: 7 of your last 10 analyzed Shorts were fear or doom content",
    );
    const phrases = {
      stress: "stress or pressure",
      comparison: "comparison or envy",
      anger: "anger or conflict",
      sadness: "sadness or loneliness",
    } as const;
    for (const [key, phrase] of Object.entries(phrases)) {
      const t = headsUpTitle({ key: key as keyof typeof phrases, count: 6, window: 10 });
      expect(t).toBe(`Heads-up: 6 of your last 10 analyzed Shorts were ${phrase} content`);
      expect(t).not.toContain("&");
    }
  });

  it("has the preview tag text", () => {
    expect(PREVIEW_TAG).toBe("Preview \u2014 not based on your feed");
  });
});

describe("popup status line", () => {
  it("lists only non-zero parts, in order, and is empty when all are zero", async () => {
    vi.stubGlobal("document", { addEventListener: vi.fn() });
    const { statusLine } = await import("../src/popup/popup");
    expect(statusLine({ waitingCount: 0, missedCount: 0, notAnalyzedCount: 0 })).toBe("");
    expect(statusLine({ waitingCount: 2, missedCount: 3, notAnalyzedCount: 1 })).toBe(
      "Waiting: 2 · Couldn't analyze: 3 · Not enough information: 1",
    );
    expect(statusLine({ waitingCount: 0, missedCount: 4, notAnalyzedCount: 0 })).toBe("Couldn't analyze: 4");
    // An older service worker without the new fields.
    expect(statusLine({ notAnalyzedCount: 2 } as any)).toBe("Not enough information: 2");
    vi.unstubAllGlobals();
  });
});
