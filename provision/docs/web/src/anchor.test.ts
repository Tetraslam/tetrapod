import { describe, expect, test } from "bun:test";
import { resolveTextOffset } from "./anchor";
import { computeRailPositions } from "./layout";
import { extractFileNameFromInput } from "./storage";

describe("resolveTextOffset", () => {
  test("matches exact offsets directly", () => {
    const text = "Hello world, hello moon.";
    const res = resolveTextOffset(text, {
      start: 6,
      end: 11,
      exact: "world",
      prefix: "Hello ",
      suffix: ", hello",
    });
    expect(res).toEqual({ start: 6, end: 11 });
  });

  test("falls back to prefix/suffix disambiguation when offsets shift", () => {
    const text = "Prefix added. Hello cat, and then hello cat again.";
    const res = resolveTextOffset(text, {
      start: 0,
      end: 3,
      exact: "cat",
      prefix: "then hello ",
      suffix: " again.",
    });
    expect(res).toEqual({ start: 40, end: 43 });
  });
});

describe("computeRailPositions", () => {
  test("pushes overlapping cards downward without overlap", () => {
    const pos = computeRailPositions(
      [
        { id: "a", targetTop: 100, height: 120 },
        { id: "b", targetTop: 110, height: 90 },
        { id: "c", targetTop: 150, height: 80 },
      ],
      null,
      12,
    );
    expect(pos.get("a")).toBe(100);
    expect(pos.get("b")).toBe(232);
    expect(pos.get("c")).toBe(334);
  });

  test("pins active card at targetTop and pushes neighbors above and below without clipping below 0", () => {
    const pos = computeRailPositions(
      [
        { id: "a", targetTop: 180, height: 100 },
        { id: "b", targetTop: 200, height: 100 },
        { id: "c", targetTop: 220, height: 100 },
      ],
      "b",
      12,
    );
    expect(pos.get("b")).toBe(200);
    expect(pos.get("a")).toBe(88);
    expect(pos.get("c")).toBe(312);
  });
});

describe("extractFileNameFromInput", () => {
  test("extracts filenames from zipline, doc, and bare inputs", () => {
    expect(extractFileNameFromInput("https://i.tetraslam.world/u/NFT2l2.md")).toBe("NFT2l2.md");
    expect(extractFileNameFromInput("https://i.tetraslam.world/raw/abc.txt?download=1")).toBe(
      "abc.txt",
    );
    expect(extractFileNameFromInput("https://doc.tetraslam.world/note.md")).toBe("note.md");
    expect(extractFileNameFromInput("  draft.md  ")).toBe("draft.md");
  });
});
