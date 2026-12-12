// Voice-message transcription for kestrel-discord.
//
// Discord voice messages (and plain audio uploads) are transcribed by the
// bridge before the prompt reaches OpenCode, so the agent receives text
// directly instead of spending a tool call on every voice note.

import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";

export const AUDIO_EXTENSIONS = new Set([
  ".ogg",
  ".oga",
  ".opus",
  ".mp3",
  ".mpga",
  ".mpeg",
  ".m4a",
  ".mp4",
  ".wav",
  ".webm",
  ".flac",
]);

// OpenAI's transcription endpoint rejects uploads above 25 MB.
export const MAX_TRANSCRIBE_BYTES = 25 * 1024 * 1024;

const DEFAULT_PROMPT =
  "Discord voice message to kestrel, an agent on the tetrapod server " +
  "(Jellyfin, Radarr, Sonarr, qBittorrent, Seerr, Bazarr, Mindustry arena).";

export type AudioLike = {
  name?: string | null;
  contentType?: string | null;
  duration?: number | null;
  size?: number | null;
};

export type TranscribeConfig = {
  apiKey: string;
  baseUrl?: string;
  models?: string[];
  prompt?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

export type TranscriptResult =
  | { ok: true; text: string; model: string; skipped?: string[] }
  | { ok: false; error: string };

export function isAudioAttachment(att: AudioLike): boolean {
  if (typeof att.duration === "number" && att.duration > 0) return true;
  const type = (att.contentType || "").toLowerCase();
  if (type.startsWith("audio/")) return true;
  return AUDIO_EXTENSIONS.has(extname(att.name || "").toLowerCase());
}

export function parseModels(raw: string | undefined): string[] {
  const models = (raw || "gpt-transcribe,gpt-4o-transcribe,whisper-1")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return [...new Set(models)];
}

function mimeFor(path: string): string {
  switch (extname(path).toLowerCase()) {
    case ".ogg":
    case ".oga":
    case ".opus":
      return "audio/ogg";
    case ".mp3":
    case ".mpga":
    case ".mpeg":
      return "audio/mpeg";
    case ".m4a":
    case ".mp4":
      return "audio/mp4";
    case ".wav":
      return "audio/wav";
    case ".webm":
      return "audio/webm";
    case ".flac":
      return "audio/flac";
    default:
      return "application/octet-stream";
  }
}

// Transient failures are worth one retry on the same model; anything else
// (bad model name, unsupported format, auth) moves straight to the next model.
function isTransient(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

async function attempt(
  cfg: TranscribeConfig,
  model: string,
  bytes: Uint8Array<ArrayBuffer>,
  path: string,
): Promise<{ text?: string; status: number; error?: string }> {
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: mimeFor(path) }), basename(path));
  form.append("model", model);
  form.append("response_format", "json");
  form.append("prompt", cfg.prompt ?? DEFAULT_PROMPT);

  const doFetch = cfg.fetchImpl ?? fetch;
  const base = (cfg.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  try {
    const resp = await doFetch(`${base}/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(cfg.timeoutMs ?? 60_000),
    });
    const body: any = await resp.json().catch(() => null);
    if (!resp.ok) {
      return { status: resp.status, error: body?.error?.message || `HTTP ${resp.status}` };
    }
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    return { status: resp.status, text };
  } catch (err: any) {
    // Network errors and timeouts count as transient.
    return { status: 599, error: String(err?.name === "TimeoutError" ? "timed out" : err?.message || err) };
  }
}

export async function transcribeFile(path: string, cfg: TranscribeConfig): Promise<TranscriptResult> {
  if (!cfg.apiKey) return { ok: false, error: "no OPENAI_API_KEY configured" };

  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = new Uint8Array(await readFile(path));
  } catch (err: any) {
    return { ok: false, error: `could not read audio: ${err?.message || err}` };
  }
  if (bytes.byteLength === 0) return { ok: false, error: "audio file is empty" };
  if (bytes.byteLength > MAX_TRANSCRIBE_BYTES) return { ok: false, error: "audio is larger than 25 MB" };

  const errors: string[] = [];
  for (const model of cfg.models?.length ? cfg.models : parseModels(undefined)) {
    for (let tries = 0; tries < 2; tries++) {
      const res = await attempt(cfg, model, bytes, path);
      if (res.text !== undefined) {
        if (res.text) return errors.length ? { ok: true, text: res.text, model, skipped: errors } : { ok: true, text: res.text, model };
        errors.push(`${model}: empty transcript`);
        break;
      }
      errors.push(`${model}: ${res.error}`);
      if (!isTransient(res.status)) break;
    }
  }
  return { ok: false, error: errors.join("; ").slice(0, 300) };
}

function fmtDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return "";
  return `${Math.round(seconds * 10) / 10}s`;
}

// Line injected into the agent prompt for one audio attachment.
export function formatTranscriptNote(
  path: string,
  result: TranscriptResult,
  durationSec?: number | null,
): string {
  const dur = fmtDuration(durationSec);
  const meta = [dur, result.ok ? result.model : ""].filter(Boolean).join(", ");
  if (result.ok) {
    // The path always travels with the transcript so the agent can check the
    // audio itself when the transcript looks wrong.
    return `[voice message, auto-transcribed${meta ? ` (${meta})` : ""}; audio at ${path}]: ${result.text}`;
  }
  return `[voice message could not be transcribed (${result.error}); audio saved at ${path}]`;
}

// Short form used inside the recent-history block.
export function formatHistoryVoice(text: string, maxLen = 280): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const clipped = flat.length > maxLen ? `${flat.slice(0, maxLen - 1)}…` : flat;
  return `[voice: "${clipped}"]`;
}

// Small bounded cache so history can show transcripts of earlier voice notes
// without re-transcribing them.
export class TranscriptCache {
  private map = new Map<string, string>();
  constructor(private limit = 300) {}
  get(id: string): string | undefined {
    return this.map.get(id);
  }
  set(id: string, text: string): void {
    this.map.delete(id);
    this.map.set(id, text);
    while (this.map.size > this.limit) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }
  get size(): number {
    return this.map.size;
  }
}
