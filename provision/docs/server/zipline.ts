import { isTextSupported } from "./markdown";

export const MAX_DOC_BYTES = 2 * 1024 * 1024; // 2 MiB
const PROBE_TTL_MS = 30 * 1000;
const PUBLIC_CACHE_TTL_MS = 10 * 60 * 1000;
const PROTECTED_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;

export type CachedFile = {
  fileName: string;
  content: string;
  contentType: string;
  originalName: string | null;
  size: number;
  passwordProtected: boolean;
  fetchedAt: number;
};

type ProbeEntry = {
  state: "public" | "protected" | "not_found" | "unsupported" | "too_large";
  contentType?: string;
  checkedAt: number;
};

export type FetchResult =
  | { status: "ok"; file: CachedFile }
  | { status: "password_required" }
  | { status: "not_found" }
  | { status: "unsupported"; contentType: string }
  | { status: "too_large" }
  | { status: "upstream_error"; code: number; message: string };

export type UnlockResult =
  | { ok: true; file: CachedFile }
  | { ok: false; status: number; code: "wrong_password" | "rate_limited" | "not_found" | "unsupported" | "too_large" | "upstream_error"; error: string };

export function parseContentDispositionName(header: string | null): string | null {
  if (!header) return null;
  const utf8 = header.match(/filename\*=utf-8''([^;]+)/i);
  if (utf8?.[1]) {
    try {
      return decodeURIComponent(utf8[1].trim());
    } catch {
      return utf8[1].trim();
    }
  }
  const plain = header.match(/filename="?([^";]+)"?/i);
  return plain?.[1]?.trim() ?? null;
}

export class ZiplineClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly probeCache = new Map<string, ProbeEntry>();
  private readonly contentCache = new Map<string, CachedFile>();

  constructor(opts: { baseUrl: string; token?: string }) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.token = (opts.token ?? "").trim();
  }

  hasUploadToken(): boolean {
    return this.token.length > 0;
  }

  private putContentCache(file: CachedFile): void {
    // Refresh insertion order for LRU eviction.
    this.contentCache.delete(file.fileName);
    this.contentCache.set(file.fileName, file);
    while (this.contentCache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.contentCache.keys().next().value;
      if (!oldest) break;
      this.contentCache.delete(oldest);
    }
  }

  getCachedContent(fileName: string): CachedFile | null {
    const entry = this.contentCache.get(fileName);
    if (!entry) return null;
    const ttl = entry.passwordProtected ? PROTECTED_CACHE_TTL_MS : PUBLIC_CACHE_TTL_MS;
    if (Date.now() - entry.fetchedAt > ttl) {
      this.contentCache.delete(fileName);
      return null;
    }
    // Touch LRU
    this.contentCache.delete(fileName);
    this.contentCache.set(fileName, entry);
    return entry;
  }

  evict(fileName: string): void {
    this.probeCache.delete(fileName);
    this.contentCache.delete(fileName);
  }

  /**
   * Check whether a file exists and whether it is password-protected on Zipline.
   * For protected files, calling /raw/:name without a token returns 403 (code 3018)
   * BEFORE Zipline increments the view counter.
   * For public files, this returns the fetched content directly and caches it.
   */
  async inspectFile(fileName: string, opts?: { bypassProbeCache?: boolean }): Promise<FetchResult> {
    const now = Date.now();
    const probe = opts?.bypassProbeCache ? undefined : this.probeCache.get(fileName);

    if (probe && now - probe.checkedAt < PROBE_TTL_MS) {
      if (probe.state === "not_found") return { status: "not_found" };
      if (probe.state === "protected") return { status: "password_required" };
      if (probe.state === "too_large") return { status: "too_large" };
      if (probe.state === "unsupported") {
        return { status: "unsupported", contentType: probe.contentType ?? "application/octet-stream" };
      }
      if (probe.state === "public") {
        const cached = this.getCachedContent(fileName);
        if (cached && !cached.passwordProtected) {
          return { status: "ok", file: cached };
        }
      }
    }

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/raw/${encodeURIComponent(fileName)}`, {
        redirect: "manual",
      });
    } catch (err) {
      return {
        status: "upstream_error",
        code: 502,
        message: `could not reach zipline: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (res.status === 404) {
      this.contentCache.delete(fileName);
      this.probeCache.set(fileName, { state: "not_found", checkedAt: now });
      return { status: "not_found" };
    }

    if (res.status === 403) {
      // Verify it's Zipline's password protection error (E3018 / 3004) or treat 403 on /raw as protected.
      const body = (await res.json().catch(() => null)) as { code?: number; error?: string } | null;
      if (!body || body.code === 3018 || body.code === 3004 || /token|password/i.test(body.error ?? "")) {
        this.probeCache.set(fileName, { state: "protected", checkedAt: now });
        return { status: "password_required" };
      }
      return { status: "upstream_error", code: 403, message: body.error ?? "forbidden" };
    }

    if (!res.ok) {
      return { status: "upstream_error", code: res.status, message: `zipline returned ${res.status}` };
    }

    const parsed = await this.readTextResponse(fileName, res, false);
    if (parsed.status === "ok") {
      this.probeCache.set(fileName, { state: "public", checkedAt: now });
      this.putContentCache(parsed.file);
    } else if (parsed.status === "too_large") {
      this.probeCache.set(fileName, { state: "too_large", checkedAt: now });
    } else if (parsed.status === "unsupported") {
      this.probeCache.set(fileName, {
        state: "unsupported",
        contentType: parsed.contentType,
        checkedAt: now,
      });
    }
    return parsed;
  }

  /**
   * Verify a password against Zipline, exchange it for a short-lived raw token,
   * fetch the file immediately, and store the content in the bounded in-memory LRU cache.
   */
  async unlockFile(fileName: string, password: string, clientIp?: string): Promise<UnlockResult> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (clientIp) {
      headers["x-forwarded-for"] = clientIp;
    }

    let pwRes: Response;
    try {
      pwRes = await fetch(
        `${this.baseUrl}/api/user/files/${encodeURIComponent(fileName)}/password`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ password }),
        },
      );
    } catch (err) {
      return {
        ok: false,
        status: 502,
        code: "upstream_error",
        error: `could not reach zipline: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (pwRes.status === 429) {
      return {
        ok: false,
        status: 429,
        code: "rate_limited",
        error: "too many password tries, wait a few seconds and try again",
      };
    }

    if (pwRes.status === 404) {
      this.evict(fileName);
      this.probeCache.set(fileName, { state: "not_found", checkedAt: Date.now() });
      return { ok: false, status: 404, code: "not_found", error: "file not found" };
    }

    if (pwRes.status === 403 || pwRes.status === 401) {
      return { ok: false, status: 403, code: "wrong_password", error: "wrong password" };
    }

    if (!pwRes.ok) {
      const text = await pwRes.text().catch(() => "");
      return {
        ok: false,
        status: 502,
        code: "upstream_error",
        error: text || `zipline returned ${pwRes.status}`,
      };
    }

    const data = (await pwRes.json().catch(() => null)) as { success?: boolean; token?: string } | null;
    if (!data?.token) {
      return { ok: false, status: 502, code: "upstream_error", error: "zipline did not return an access token" };
    }

    let rawRes: Response;
    try {
      rawRes = await fetch(
        `${this.baseUrl}/raw/${encodeURIComponent(fileName)}?token=${encodeURIComponent(data.token)}`,
        { redirect: "manual" },
      );
    } catch (err) {
      return {
        ok: false,
        status: 502,
        code: "upstream_error",
        error: `could not fetch file from zipline: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (rawRes.status === 404) {
      this.evict(fileName);
      return { ok: false, status: 404, code: "not_found", error: "file not found" };
    }

    if (!rawRes.ok) {
      return {
        ok: false,
        status: 502,
        code: "upstream_error",
        error: `zipline raw fetch failed (${rawRes.status})`,
      };
    }

    const parsed = await this.readTextResponse(fileName, rawRes, true);
    if (parsed.status === "ok") {
      this.probeCache.set(fileName, { state: "protected", checkedAt: Date.now() });
      this.putContentCache(parsed.file);
      return { ok: true, file: parsed.file };
    }
    if (parsed.status === "too_large") {
      return { ok: false, status: 413, code: "too_large", error: "file is larger than 2 MiB" };
    }
    if (parsed.status === "unsupported") {
      return {
        ok: false,
        status: 415,
        code: "unsupported",
        error: `this file (${parsed.contentType}) isn't a text or markdown document`,
      };
    }
    return { ok: false, status: 502, code: "upstream_error", error: "could not read file" };
  }

  async uploadDoc(input: {
    fileName: string;
    content: string;
    contentType: string;
    password?: string;
  }): Promise<{ id: string; name: string; type: string; url: string }> {
    if (!this.token) {
      throw new Error("ZIPLINE_TOKEN is not configured on this server");
    }

    const form = new FormData();
    form.append("file", new Blob([input.content], { type: input.contentType }), input.fileName);

    const headers: Record<string, string> = {
      authorization: this.token,
      "x-zipline-deletes-at": "never",
    };
    const pw = input.password?.trim() ?? "";
    if (pw) {
      headers["x-zipline-password"] = pw;
    }

    const res = await fetch(`${this.baseUrl}/api/upload`, {
      method: "POST",
      headers,
      body: form,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`zipline upload failed (${res.status}): ${text}`);
    }

    const data = (await res.json()) as {
      files?: Array<{ id?: string; name?: string; type?: string; url?: string }>;
    };
    const first = data.files?.[0];
    if (!first?.name) {
      throw new Error("zipline returned an unexpected upload response");
    }

    const now = Date.now();
    const cached: CachedFile = {
      fileName: first.name,
      content: input.content,
      contentType: first.type || input.contentType,
      originalName: input.fileName,
      size: Buffer.byteLength(input.content, "utf8"),
      passwordProtected: Boolean(pw),
      fetchedAt: now,
    };
    this.probeCache.set(first.name, {
      state: pw ? "protected" : "public",
      checkedAt: now,
    });
    this.putContentCache(cached);

    return {
      id: String(first.id ?? ""),
      name: first.name,
      type: first.type || input.contentType,
      url: String(first.url ?? ""),
    };
  }

  private async readTextResponse(
    fileName: string,
    res: Response,
    passwordProtected: boolean,
  ): Promise<FetchResult> {
    const contentType = res.headers.get("content-type") ?? "application/octet-stream";
    const clHeader = res.headers.get("content-length");
    if (clHeader && Number(clHeader) > MAX_DOC_BYTES) {
      return { status: "too_large" };
    }

    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > MAX_DOC_BYTES) {
      return { status: "too_large" };
    }

    if (!isTextSupported(fileName, contentType, buf)) {
      return { status: "unsupported", contentType };
    }

    const content = new TextDecoder("utf-8", { fatal: false }).decode(buf);
    return {
      status: "ok",
      file: {
        fileName,
        content,
        contentType,
        originalName: parseContentDispositionName(res.headers.get("content-disposition")),
        size: buf.byteLength,
        passwordProtected,
        fetchedAt: Date.now(),
      },
    };
  }
}
