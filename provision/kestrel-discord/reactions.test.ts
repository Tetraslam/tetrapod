import { describe, expect, test } from "bun:test";
import { ReactionBuffer, emojiLabel, formatReactions, snippetOf } from "./reactions";

const base = { messageId: "m1", snippet: "pretty page", emoji: "❤️", user: "@tetraslam", removed: false };

describe("emojiLabel", () => {
  test("unicode and custom emoji", () => {
    expect(emojiLabel({ name: "🔥" })).toBe("🔥");
    expect(emojiLabel({ id: "123", name: "kestrel_wave" })).toBe(":kestrel_wave:");
    expect(emojiLabel({})).toBe("?");
  });
});

describe("formatReactions", () => {
  test("counts above one get a multiplier, zeros are dropped", () => {
    expect(formatReactions([{ emoji: "❤️", count: 2 }, { emoji: "🔥", count: 1 }, { emoji: "x", count: 0 }])).toBe(
      " [reactions: ❤️ x2, 🔥]",
    );
  });
  test("nothing to show", () => {
    expect(formatReactions([])).toBe("");
  });
});

describe("ReactionBuffer", () => {
  test("flush renders and clears", () => {
    const b = new ReactionBuffer();
    b.add("c", base);
    expect(b.flush("c")).toBe(
      '[reactions on your earlier messages since last turn]\n@tetraslam reacted ❤️ on kestrel: "pretty page"\n',
    );
    expect(b.flush("c")).toBe("");
  });

  test("a remove cancels the matching pending add", () => {
    const b = new ReactionBuffer();
    b.add("c", base);
    b.add("c", { ...base, removed: true });
    expect(b.size("c")).toBe(0);
    expect(b.flush("c")).toBe("");
  });

  test("a remove with no pending add is reported", () => {
    const b = new ReactionBuffer();
    b.add("c", { ...base, removed: true });
    expect(b.flush("c")).toContain("@tetraslam removed ❤️");
  });

  test("messages already in the history window are skipped", () => {
    const b = new ReactionBuffer();
    b.add("c", base);
    b.add("c", { ...base, messageId: "m2", snippet: "older" });
    const out = b.flush("c", new Set(["m1"]));
    expect(out).toContain('"older"');
    expect(out).not.toContain("pretty page");
  });

  test("channels are independent and bounded", () => {
    const b = new ReactionBuffer(3);
    for (let i = 0; i < 5; i++) b.add("c", { ...base, messageId: `m${i}` });
    b.add("d", base);
    expect(b.size("c")).toBe(3);
    expect(b.size("d")).toBe(1);
    expect(b.flush("c")).not.toContain("m0");
  });
});

describe("snippetOf", () => {
  test("flattens and clips", () => {
    expect(snippetOf("a\n b")).toBe("a b");
    expect(snippetOf("x".repeat(10), 5)).toBe("xxxx…");
  });
});
