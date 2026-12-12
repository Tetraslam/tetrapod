import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  TranscriptCache,
  formatHistoryVoice,
  formatTranscriptNote,
  isAudioAttachment,
  parseModels,
  transcribeFile,
} from "./transcribe";

async function audioFile(bytes = 64): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kestrel-transcribe-"));
  const path = join(dir, "voice-message.ogg");
  await writeFile(path, new Uint8Array(bytes).fill(1));
  return path;
}

type Call = { model: string };

function fakeFetch(responses: Array<{ status: number; body: unknown } | Error>, calls: Call[]) {
  return (async (_url: string, init: RequestInit) => {
    const form = init.body as FormData;
    calls.push({ model: String(form.get("model")) });
    const next = responses.shift();
    if (!next) throw new Error("unexpected extra request");
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next.body), { status: next.status });
  }) as unknown as typeof fetch;
}

describe("isAudioAttachment", () => {
  test("voice messages carry a duration", () => {
    expect(isAudioAttachment({ name: "voice-message.ogg", duration: 8.6 })).toBe(true);
  });
  test("audio content type or extension", () => {
    expect(isAudioAttachment({ name: "x.bin", contentType: "audio/ogg" })).toBe(true);
    expect(isAudioAttachment({ name: "memo.M4A" })).toBe(true);
  });
  test("non-audio files", () => {
    expect(isAudioAttachment({ name: "shot.png", contentType: "image/png" })).toBe(false);
    expect(isAudioAttachment({ name: "notes" })).toBe(false);
  });
});

describe("parseModels", () => {
  test("defaults and dedupes", () => {
    expect(parseModels(undefined)).toEqual(["gpt-transcribe", "gpt-4o-transcribe", "whisper-1"]);
    expect(parseModels(" whisper-1 , whisper-1,,gpt-transcribe ")).toEqual(["whisper-1", "gpt-transcribe"]);
  });
});

describe("transcribeFile", () => {
  test("returns text from the first model", async () => {
    const calls: Call[] = [];
    const res = await transcribeFile(await audioFile(), {
      apiKey: "k",
      models: ["a", "b"],
      fetchImpl: fakeFetch([{ status: 200, body: { text: "  hi kestrel  " } }], calls),
    });
    expect(res).toEqual({ ok: true, text: "hi kestrel", model: "a" });
    expect(calls.map((c) => c.model)).toEqual(["a"]);
  });

  test("retries a transient failure once, then falls back", async () => {
    const calls: Call[] = [];
    const res = await transcribeFile(await audioFile(), {
      apiKey: "k",
      models: ["a", "b"],
      fetchImpl: fakeFetch(
        [
          { status: 503, body: { error: { message: "busy" } } },
          new Error("socket hang up"),
          { status: 200, body: { text: "fallback works" } },
        ],
        calls,
      ),
    });
    expect(res).toEqual({
      ok: true,
      text: "fallback works",
      model: "b",
      skipped: ["a: busy", "a: socket hang up"],
    });
    expect(calls.map((c) => c.model)).toEqual(["a", "a", "b"]);
  });

  test("does not retry a permanent failure on the same model", async () => {
    const calls: Call[] = [];
    const res = await transcribeFile(await audioFile(), {
      apiKey: "k",
      models: ["bad", "good"],
      fetchImpl: fakeFetch(
        [
          { status: 400, body: { error: { message: "model not found" } } },
          { status: 200, body: { text: "ok" } },
        ],
        calls,
      ),
    });
    expect(res.ok).toBe(true);
    expect(calls.map((c) => c.model)).toEqual(["bad", "good"]);
  });

  test("reports every failure when all models fail", async () => {
    const res = await transcribeFile(await audioFile(), {
      apiKey: "k",
      models: ["a"],
      fetchImpl: fakeFetch([{ status: 401, body: { error: { message: "bad key" } } }], []),
    });
    expect(res).toEqual({ ok: false, error: "a: bad key" });
  });

  test("an empty transcript falls back and is recorded as skipped", async () => {
    const res = await transcribeFile(await audioFile(), {
      apiKey: "k",
      models: ["a", "b"],
      fetchImpl: fakeFetch([{ status: 200, body: { text: "" } }, { status: 200, body: { text: "Meow." } }], []),
    });
    expect(res).toEqual({ ok: true, text: "Meow.", model: "b", skipped: ["a: empty transcript"] });
  });

  test("empty transcripts are failures, not blank prompts", async () => {
    const res = await transcribeFile(await audioFile(), {
      apiKey: "k",
      models: ["a"],
      fetchImpl: fakeFetch([{ status: 200, body: { text: "   " } }], []),
    });
    expect(res).toEqual({ ok: false, error: "a: empty transcript" });
  });

  test("guards: missing key, missing file, empty file", async () => {
    expect((await transcribeFile("/nope.ogg", { apiKey: "" })).ok).toBe(false);
    const missing = await transcribeFile("/definitely/missing.ogg", { apiKey: "k" });
    expect(missing.ok).toBe(false);
    const empty = await transcribeFile(await audioFile(0), { apiKey: "k", fetchImpl: fakeFetch([], []) });
    expect(empty).toEqual({ ok: false, error: "audio file is empty" });
  });
});

describe("formatting", () => {
  test("transcript note", () => {
    const note = formatTranscriptNote("/tmp/a.ogg", { ok: true, text: "hello", model: "gpt-transcribe" }, 8.62);
    expect(note).toBe("[voice message, auto-transcribed (8.6s, gpt-transcribe); audio at /tmp/a.ogg]: hello");
  });
  test("failure note keeps the audio path", () => {
    const note = formatTranscriptNote("/tmp/a.ogg", { ok: false, error: "a: bad key" });
    expect(note).toBe("[voice message could not be transcribed (a: bad key); audio saved at /tmp/a.ogg]");
  });
  test("history form flattens and clips", () => {
    expect(formatHistoryVoice("hi\n  there")).toBe('[voice: "hi there"]');
    expect(formatHistoryVoice("x".repeat(10), 5)).toBe('[voice: "xxxx…"]');
  });
});

describe("TranscriptCache", () => {
  test("evicts the oldest entry past the limit", () => {
    const cache = new TranscriptCache(2);
    cache.set("1", "a");
    cache.set("2", "b");
    cache.get("1");
    cache.set("3", "c");
    expect(cache.get("1")).toBeUndefined();
    expect(cache.get("2")).toBe("b");
    expect(cache.get("3")).toBe("c");
    expect(cache.size).toBe(2);
  });
});
