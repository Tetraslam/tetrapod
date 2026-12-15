import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join, normalize, sep } from "node:path";
import type { Server } from "bun";
import { type Anchor, DocsDb, type ThreadWithComments } from "./db";
import { extractTitle, isMarkdownFile, renderMarkdown } from "./markdown";
import { type CachedFile, MAX_DOC_BYTES, ZiplineClient } from "./zipline";

export type DocsServerOptions = {
  port?: number;
  hostname?: string;
  dbPath: string;
  webDir?: string;
  ziplineUrl: string;
  ziplinePublicUrl?: string;
  ziplineToken?: string;
  docsPublicUrl?: string;
  autheliaUrl?: string;
  unlockTtlMs?: number;
  rateLimitMax?: number;
};

type AuthIdentity = {
  user: string;
  name: string;
  email: string;
  groups: string[];
  isAdmin: boolean;
  canCreate: boolean;
};

class SlidingRateLimiter {
  private readonly hits = new Map<string, number[]>();

  allow(key: string, max: number, windowMs: number): boolean {
    const now = Date.now();
    const cutoff = now - windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (list.length >= max) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 5000) {
      for (const [k, v] of this.hits) {
        if (v.length === 0 || v[v.length - 1]! < cutoff) this.hits.delete(k);
      }
    }
    return true;
  }
}

export function validateFileName(raw: string): string | null {
  let name: string;
  try {
    name = decodeURIComponent(raw).trim();
  } catch {
    return null;
  }
  if (!name || name.length > 200) return null;
  if (name.includes("/") || name.includes("\\") || name.includes("..")) return null;
  if (/[\x00-\x1f\x7f]/.test(name)) return null;
  if (name.startsWith(".thumbnail")) return null;
  return name;
}

function slugifyFileName(title: string, kind: "markdown" | "text"): string {
  const ext = kind === "text" ? ".txt" : ".md";
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${base || "note"}${ext}`;
}

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.get("cookie");
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function getSessionId(req: Request): string | null {
  const sid = parseCookies(req).doc_sid;
  if (!sid || !/^[a-f0-9]{32,128}$/i.test(sid)) return null;
  return sid;
}

function isHttpsRequest(req: Request): boolean {
  const proto = req.headers.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0]?.trim().toLowerCase() === "https";
  return req.url.startsWith("https://");
}

function buildSessionCookie(sid: string, req: Request): string {
  const parts = [
    `doc_sid=${sid}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${30 * 24 * 60 * 60}`,
  ];
  if (isHttpsRequest(req)) parts.push("Secure");
  return parts.join("; ");
}

function getClientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "127.0.0.1";
}

function getAuthIdentity(req: Request): AuthIdentity | null {
  const user = req.headers.get("remote-user")?.trim();
  if (!user) return null;
  const groupsRaw = req.headers.get("remote-groups") ?? "";
  const groups = groupsRaw
    .split(",")
    .map((g) => g.trim().toLowerCase())
    .filter(Boolean);
  const isAdmin = groups.includes("admins");
  const canCreate = isAdmin || groups.includes("docs");
  const name = req.headers.get("remote-name")?.trim() || user;
  const email = req.headers.get("remote-email")?.trim() || "";
  return { user, name, email, groups, isAdmin, canCreate };
}

function validateAnchor(raw: unknown): Anchor | null {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as Record<string, unknown>;
  const start = Number(a.start);
  const end = Number(a.end);
  const exact = typeof a.exact === "string" ? a.exact : "";
  const prefix = typeof a.prefix === "string" ? a.prefix.slice(-120) : "";
  const suffix = typeof a.suffix === "string" ? a.suffix.slice(0, 120) : "";

  if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
  if (start < 0 || end <= start) return null;
  if (!exact.trim() || exact.length > 2000) return null;
  return { start, end, exact, prefix, suffix };
}

function json(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

async function readJson<T = Record<string, unknown>>(req: Request): Promise<T | null> {
  try {
    const data = await req.json();
    if (data && typeof data === "object") return data as T;
    return null;
  } catch {
    return null;
  }
}

function formatThreadsAsMarkdown(title: string, fileName: string, threads: ThreadWithComments[]): string {
  const open = threads.filter((t) => !t.resolved);
  const lines: string[] = [`# Comments on ${title} (${fileName})`, ""];
  if (open.length === 0) {
    lines.push("_No open comments._");
    return lines.join("\n");
  }
  for (let i = 0; i < open.length; i++) {
    const t = open[i]!;
    const quote = t.anchor.exact.replace(/\s+/g, " ").trim();
    lines.push(`## ${i + 1}. "${quote}"`);
    for (const c of t.comments) {
      lines.push(`- **${c.author}**: ${c.body.trim()}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

function contentTypeForStatic(path: string): string {
  if (path.endsWith(".html")) return "text/html; charset=utf-8";
  if (path.endsWith(".js") || path.endsWith(".mjs")) return "text/javascript; charset=utf-8";
  if (path.endsWith(".css")) return "text/css; charset=utf-8";
  if (path.endsWith(".svg")) return "image/svg+xml";
  if (path.endsWith(".woff2")) return "font/woff2";
  if (path.endsWith(".woff")) return "font/woff";
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".ico")) return "image/x-icon";
  if (path.endsWith(".json")) return "application/json; charset=utf-8";
  return "application/octet-stream";
}

const DOC_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'";

export function createDocsServer(opts: DocsServerOptions): {
  server: Server<undefined>;
  db: DocsDb;
  zipline: ZiplineClient;
  close: () => void;
} {
  const db = new DocsDb(opts.dbPath);
  const zipline = new ZiplineClient({
    baseUrl: opts.ziplineUrl,
    token: opts.ziplineToken,
  });
  const ziplinePublicUrl = (opts.ziplinePublicUrl ?? "https://i.tetraslam.world").replace(/\/+$/, "");
  const docsPublicUrl = (opts.docsPublicUrl ?? "https://doc.tetraslam.world").replace(/\/+$/, "");
  const autheliaUrl = (opts.autheliaUrl ?? "https://auth.tetraslam.world").replace(/\/+$/, "");
  const unlockTtlMs = opts.unlockTtlMs ?? 12 * 60 * 60 * 1000;
  const rateLimitMax = opts.rateLimitMax ?? 60;
  const limiter = new SlidingRateLimiter();

  const pruneInterval = setInterval(() => db.pruneExpiredUnlocks(), 15 * 60 * 1000);
  if (typeof pruneInterval.unref === "function") pruneInterval.unref();

  type AccessResult =
    | { ok: true; file: CachedFile | null; passwordProtected: boolean }
    | { ok: false; response: Response };

  async function requireFileAccess(
    req: Request,
    fileName: string,
    needContent: boolean,
  ): Promise<AccessResult> {
    const inspected = await zipline.inspectFile(fileName);
    if (inspected.status === "not_found") {
      return { ok: false, response: json({ error: "file not found", fileName }, 404) };
    }
    if (inspected.status === "too_large") {
      return {
        ok: false,
        response: json(
          {
            error: "file is larger than 2 MiB",
            fileName,
            rawUrl: `${ziplinePublicUrl}/raw/${encodeURIComponent(fileName)}`,
          },
          413,
        ),
      };
    }
    if (inspected.status === "unsupported") {
      return {
        ok: false,
        response: json(
          {
            error: `this file (${inspected.contentType}) isn't a text or markdown document`,
            fileName,
            unsupported: true,
            contentType: inspected.contentType,
            rawUrl: `${ziplinePublicUrl}/raw/${encodeURIComponent(fileName)}`,
          },
          415,
        ),
      };
    }
    if (inspected.status === "upstream_error") {
      return {
        ok: false,
        response: json({ error: inspected.message }, inspected.code >= 400 ? inspected.code : 502),
      };
    }

    if (inspected.status === "password_required") {
      const sid = getSessionId(req);
      if (!db.hasUnlock(sid, fileName)) {
        return {
          ok: false,
          response: json(
            { error: "password required", passwordRequired: true, fileName },
            403,
          ),
        };
      }
      const cached = zipline.getCachedContent(fileName);
      if (needContent && !cached) {
        if (sid) db.revokeUnlock(sid, fileName);
        return {
          ok: false,
          response: json(
            {
              error: "session expired, enter the password again",
              passwordRequired: true,
              fileName,
            },
            403,
          ),
        };
      }
      return { ok: true, file: cached, passwordProtected: true };
    }

    return { ok: true, file: inspected.file, passwordProtected: false };
  }

  async function serializeFilePayload(file: CachedFile) {
    const docMeta = db.getDoc(file.fileName);
    const md = isMarkdownFile(file.fileName, file.contentType);
    const html = md ? await renderMarkdown(file.content) : null;
    const title =
      docMeta?.title ||
      extractTitle(file.content, file.originalName || file.fileName, md);
    return {
      fileName: file.fileName,
      title,
      author: docMeta?.author ?? null,
      kind: md ? ("markdown" as const) : ("text" as const),
      contentType: file.contentType,
      originalName: file.originalName,
      size: file.size,
      passwordProtected: file.passwordProtected,
      raw: file.content,
      html,
      rawUrl: `${ziplinePublicUrl}/raw/${encodeURIComponent(file.fileName)}`,
      docUrl: `${docsPublicUrl}/${encodeURIComponent(file.fileName)}`,
    };
  }

  async function handleCreateThread(
    req: Request,
    fileName: string,
    auth: AuthIdentity | null,
  ): Promise<Response> {
    const ip = getClientIp(req);
    if (!limiter.allow(`write:${ip}`, rateLimitMax, 60_000)) {
      return json({ error: "slow down a bit, too many requests" }, 429);
    }
    const access = await requireFileAccess(req, fileName, false);
    if (!access.ok) return access.response;

    const payload = await readJson(req);
    if (!payload) return json({ error: "invalid json body" }, 400);

    const anchor = validateAnchor(payload.anchor);
    if (!anchor) return json({ error: "invalid text selection anchor" }, 400);

    const body = typeof payload.body === "string" ? payload.body.trim() : "";
    if (!body || body.length > 10_000) {
      return json({ error: "comment must be between 1 and 10,000 characters" }, 400);
    }

    const rawAuthor = typeof payload.author === "string" ? payload.author.trim() : "";
    const author = (auth ? rawAuthor || auth.name : rawAuthor).slice(0, 80);
    if (!author) {
      return json({ error: "please enter your name" }, 400);
    }

    const thread = db.createThread({
      fileName,
      anchor,
      author,
      authorUser: auth?.user ?? null,
      body,
    });
    return json({ thread }, 201);
  }

  async function handleAddReply(
    req: Request,
    threadId: string,
    auth: AuthIdentity | null,
  ): Promise<Response> {
    const ip = getClientIp(req);
    if (!limiter.allow(`write:${ip}`, rateLimitMax, 60_000)) {
      return json({ error: "slow down a bit, too many requests" }, 429);
    }
    const thread = db.getThread(threadId);
    if (!thread) return json({ error: "thread not found" }, 404);

    const access = await requireFileAccess(req, thread.fileName, false);
    if (!access.ok) return access.response;

    const payload = await readJson(req);
    if (!payload) return json({ error: "invalid json body" }, 400);

    const body = typeof payload.body === "string" ? payload.body.trim() : "";
    if (!body || body.length > 10_000) {
      return json({ error: "reply must be between 1 and 10,000 characters" }, 400);
    }

    const rawAuthor = typeof payload.author === "string" ? payload.author.trim() : "";
    const author = (auth ? rawAuthor || auth.name : rawAuthor).slice(0, 80);
    if (!author) {
      return json({ error: "please enter your name" }, 400);
    }

    const comment = db.addReply({
      threadId,
      author,
      authorUser: auth?.user ?? null,
      body,
    });
    if (!comment) return json({ error: "thread not found" }, 404);
    return json({ comment }, 201);
  }

  async function handlePatchThread(req: Request, threadId: string): Promise<Response> {
    const ip = getClientIp(req);
    if (!limiter.allow(`write:${ip}`, rateLimitMax, 60_000)) {
      return json({ error: "slow down a bit, too many requests" }, 429);
    }
    const thread = db.getThread(threadId);
    if (!thread) return json({ error: "thread not found" }, 404);

    const access = await requireFileAccess(req, thread.fileName, false);
    if (!access.ok) return access.response;

    const payload = await readJson(req);
    if (!payload || typeof payload.resolved !== "boolean") {
      return json({ error: "resolved boolean is required" }, 400);
    }

    db.setThreadResolved(threadId, payload.resolved);
    return json({ thread: db.getThread(threadId) });
  }

  async function serveStatic(pathname: string): Promise<Response> {
    if (!opts.webDir || !existsSync(opts.webDir)) {
      return new Response("web UI not built yet", { status: 404 });
    }
    const webRoot = normalize(opts.webDir);
    const cleaned = pathname === "/" ? "/index.html" : pathname;
    const candidate = normalize(join(webRoot, cleaned));
    const inside = candidate === webRoot || candidate.startsWith(webRoot + sep);

    if (inside && existsSync(candidate)) {
      const file = Bun.file(candidate);
      if (await file.exists()) {
        const stat = await file.stat();
        if (!stat.isDirectory()) {
          const isAsset = pathname.startsWith("/assets/");
          return new Response(file, {
            headers: {
              "content-type": contentTypeForStatic(candidate),
              "cache-control": isAsset ? "public, max-age=31536000, immutable" : "no-cache",
              "content-security-policy": DOC_CSP,
            },
          });
        }
      }
    }

    // SPA fallback for /, /new, /<filename>
    const indexPath = join(webRoot, "index.html");
    if (!existsSync(indexPath)) {
      return new Response("index.html missing", { status: 404 });
    }
    return new Response(Bun.file(indexPath), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-cache",
        "content-security-policy": DOC_CSP,
      },
    });
  }

  const server = Bun.serve({
    port: opts.port ?? 3205,
    hostname: opts.hostname ?? "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const { pathname } = url;
      const method = req.method.toUpperCase();

      if (pathname === "/health" && method === "GET") {
        return json({ ok: true, uploadEnabled: zipline.hasUploadToken() });
      }

      if (pathname === "/api/config" && method === "GET") {
        return json({
          docsPublicUrl,
          ziplinePublicUrl,
          autheliaUrl,
          uploadEnabled: zipline.hasUploadToken(),
        });
      }

      // ---- authenticated endpoints (/api/auth/* behind Authelia forward_auth) ----
      if (pathname.startsWith("/api/auth/")) {
        const auth = getAuthIdentity(req);
        if (!auth) {
          return json({ error: "sign in required" }, 401);
        }

        if (pathname === "/api/auth/me" && method === "GET") {
          return json({
            authenticated: true,
            user: auth.user,
            name: auth.name,
            email: auth.email,
            groups: auth.groups,
            isAdmin: auth.isAdmin,
            canCreate: auth.canCreate,
          });
        }

        if (pathname === "/api/auth/preview" && method === "POST") {
          const payload = await readJson(req);
          const content = typeof payload?.content === "string" ? payload.content : "";
          if (Buffer.byteLength(content, "utf8") > MAX_DOC_BYTES) {
            return json({ error: "document is larger than 2 MiB" }, 413);
          }
          const html = await renderMarkdown(content);
          return json({ html });
        }

        if (pathname === "/api/auth/docs" && method === "GET") {
          return json({ docs: db.listDocsByAuthor(auth.user) });
        }

        if (pathname === "/api/auth/docs" && method === "POST") {
          if (!auth.canCreate) {
            return json({ error: "your account is not allowed to create docs" }, 403);
          }
          if (!zipline.hasUploadToken()) {
            return json({ error: "zipline upload token is not configured on this server" }, 503);
          }
          const payload = await readJson(req);
          if (!payload) return json({ error: "invalid json body" }, 400);

          const content = typeof payload.content === "string" ? payload.content : "";
          if (!content.trim()) {
            return json({ error: "document content cannot be empty" }, 400);
          }
          if (Buffer.byteLength(content, "utf8") > MAX_DOC_BYTES) {
            return json({ error: "document is larger than 2 MiB" }, 413);
          }

          const kind: "markdown" | "text" = payload.kind === "text" ? "text" : "markdown";
          const rawTitle = typeof payload.title === "string" ? payload.title.trim().slice(0, 180) : "";
          const title = rawTitle || extractTitle(content, "untitled note", kind === "markdown");
          const password = typeof payload.password === "string" ? payload.password.trim() : "";
          if (password.length > 200) {
            return json({ error: "password is too long" }, 400);
          }

          const uploadName = slugifyFileName(title, kind);
          const contentType = kind === "text" ? "text/plain; charset=utf-8" : "text/markdown; charset=utf-8";

          let uploaded: { id: string; name: string; type: string; url: string };
          try {
            uploaded = await zipline.uploadDoc({
              fileName: uploadName,
              content,
              contentType,
              password: password || undefined,
            });
          } catch (err) {
            return json(
              { error: err instanceof Error ? err.message : "zipline upload failed" },
              502,
            );
          }

          db.upsertDoc({
            fileName: uploaded.name,
            title,
            author: auth.user,
            hasPassword: Boolean(password),
            mimetype: uploaded.type,
          });
          db.recordOpen(auth.user, uploaded.name, title);
          if (payload.save !== false) {
            db.setSaved(auth.user, uploaded.name, true, title);
          }

          const headers: Record<string, string> = {};
          if (password) {
            const sid = getSessionId(req) ?? randomBytes(32).toString("hex");
            db.grantUnlock(sid, uploaded.name, unlockTtlMs);
            headers["set-cookie"] = buildSessionCookie(sid, req);
          }

          return json(
            {
              doc: {
                fileName: uploaded.name,
                title,
                author: auth.user,
                hasPassword: Boolean(password),
                url: `${docsPublicUrl}/${encodeURIComponent(uploaded.name)}`,
                ziplineUrl: uploaded.url,
              },
            },
            201,
            headers,
          );
        }

        if (pathname === "/api/auth/library" && method === "GET") {
          const lib = db.listUserDocs(auth.user);
          const mine = db.listDocsByAuthor(auth.user);
          return json({
            saved: lib.saved,
            recent: lib.recent,
            mine,
          });
        }

        if (pathname === "/api/auth/library/open" && method === "POST") {
          const payload = await readJson(req);
          const fileName = validateFileName(String(payload?.fileName ?? ""));
          if (!fileName) return json({ error: "invalid file name" }, 400);
          const title = typeof payload?.title === "string" ? payload.title.trim().slice(0, 180) : "";
          db.recordOpen(auth.user, fileName, title);
          return json({ ok: true });
        }

        if (pathname === "/api/auth/library/save" && method === "POST") {
          const payload = await readJson(req);
          const fileName = validateFileName(String(payload?.fileName ?? ""));
          if (!fileName) return json({ error: "invalid file name" }, 400);
          const saved = Boolean(payload?.saved);
          const title = typeof payload?.title === "string" ? payload.title.trim().slice(0, 180) : "";
          db.setSaved(auth.user, fileName, saved, title);
          return json({ ok: true, saved });
        }

        // Authenticated comment creation/reply/resolve (stamps authoritative authorUser)
        const authFileThreads = pathname.match(/^\/api\/auth\/files\/([^/]+)\/threads$/);
        if (authFileThreads && method === "POST") {
          const fileName = validateFileName(authFileThreads[1]!);
          if (!fileName) return json({ error: "invalid file name" }, 400);
          return handleCreateThread(req, fileName, auth);
        }

        const authReply = pathname.match(/^\/api\/auth\/threads\/([^/]+)\/replies$/);
        if (authReply && method === "POST") {
          return handleAddReply(req, authReply[1]!, auth);
        }

        const authThread = pathname.match(/^\/api\/auth\/threads\/([^/]+)$/);
        if (authThread && method === "PATCH") {
          return handlePatchThread(req, authThread[1]!);
        }
        if (authThread && method === "DELETE") {
          const threadId = authThread[1]!;
          const thread = db.getThread(threadId);
          if (!thread) return json({ error: "thread not found" }, 404);
          const doc = db.getDoc(thread.fileName);
          const firstAuthor = thread.comments[0]?.authorUser ?? null;
          const allowed = auth.isAdmin || firstAuthor === auth.user || doc?.author === auth.user;
          if (!allowed) return json({ error: "not allowed to delete this thread" }, 403);
          if (!auth.isAdmin) {
            const access = await requireFileAccess(req, thread.fileName, false);
            if (!access.ok) return access.response;
          }
          db.deleteThread(threadId);
          return json({ ok: true });
        }

        const authComment = pathname.match(/^\/api\/auth\/comments\/([^/]+)$/);
        if (authComment && method === "DELETE") {
          const commentId = authComment[1]!;
          const comment = db.getComment(commentId);
          if (!comment) return json({ error: "comment not found" }, 404);
          const doc = db.getDoc(comment.fileName);
          const allowed = auth.isAdmin || comment.authorUser === auth.user || doc?.author === auth.user;
          if (!allowed) return json({ error: "not allowed to delete this comment" }, 403);
          if (!auth.isAdmin) {
            const access = await requireFileAccess(req, comment.fileName, false);
            if (!access.ok) return access.response;
          }
          const result = db.deleteComment(commentId);
          return json({ ok: true, deletedThread: result.deletedThread });
        }

        return json({ error: "not found" }, 404);
      }

      // ---- public file & comment API (password-gated per Zipline file) ----

      const fileUnlock = pathname.match(/^\/api\/files\/([^/]+)\/unlock$/);
      if (fileUnlock && method === "POST") {
        const fileName = validateFileName(fileUnlock[1]!);
        if (!fileName) return json({ error: "invalid file name" }, 400);

        const ip = getClientIp(req);
        if (!limiter.allow(`unlock:${ip}`, 20, 60_000)) {
          return json({ error: "too many password tries, wait a few seconds and try again" }, 429);
        }

        const payload = await readJson(req);
        const password = typeof payload?.password === "string" ? payload.password : "";
        if (!password) return json({ error: "enter a password" }, 400);

        const result = await zipline.unlockFile(fileName, password, ip);
        if (!result.ok) {
          return json(
            {
              error: result.error,
              code: result.code,
              passwordRequired: result.code === "wrong_password" || result.code === "rate_limited",
            },
            result.status,
          );
        }

        const sid = getSessionId(req) ?? randomBytes(32).toString("hex");
        db.grantUnlock(sid, fileName, unlockTtlMs);
        const serialized = await serializeFilePayload(result.file);
        return json(
          { file: serialized, threads: db.listThreads(fileName) },
          200,
          { "set-cookie": buildSessionCookie(sid, req) },
        );
      }

      const fileLock = pathname.match(/^\/api\/files\/([^/]+)\/lock$/);
      if (fileLock && method === "POST") {
        const fileName = validateFileName(fileLock[1]!);
        if (!fileName) return json({ error: "invalid file name" }, 400);
        const sid = getSessionId(req);
        if (sid) db.revokeUnlock(sid, fileName);
        return json({ ok: true });
      }

      const fileThreads = pathname.match(/^\/api\/files\/([^/]+)\/threads$/);
      if (fileThreads) {
        const fileName = validateFileName(fileThreads[1]!);
        if (!fileName) return json({ error: "invalid file name" }, 400);
        if (method === "GET") {
          const access = await requireFileAccess(req, fileName, false);
          if (!access.ok) return access.response;
          return json({ threads: db.listThreads(fileName) });
        }
        if (method === "POST") {
          return handleCreateThread(req, fileName, null);
        }
      }

      const fileExport = pathname.match(/^\/api\/files\/([^/]+)\/export$/);
      if (fileExport && method === "GET") {
        const fileName = validateFileName(fileExport[1]!);
        if (!fileName) return json({ error: "invalid file name" }, 400);
        const access = await requireFileAccess(req, fileName, true);
        if (!access.ok) return access.response;
        const file = access.file!;
        const docMeta = db.getDoc(fileName);
        const title =
          docMeta?.title ||
          extractTitle(file.content, file.originalName || fileName, isMarkdownFile(fileName, file.contentType));
        const md = formatThreadsAsMarkdown(title, fileName, db.listThreads(fileName));
        return new Response(md, {
          status: 200,
          headers: {
            "content-type": "text/markdown; charset=utf-8",
            "cache-control": "no-store",
          },
        });
      }

      const fileGet = pathname.match(/^\/api\/files\/([^/]+)$/);
      if (fileGet && method === "GET") {
        const fileName = validateFileName(fileGet[1]!);
        if (!fileName) return json({ error: "invalid file name" }, 400);
        const access = await requireFileAccess(req, fileName, true);
        if (!access.ok) return access.response;
        const serialized = await serializeFilePayload(access.file!);
        return json({ file: serialized, threads: db.listThreads(fileName) });
      }

      const threadReplies = pathname.match(/^\/api\/threads\/([^/]+)\/replies$/);
      if (threadReplies && method === "POST") {
        return handleAddReply(req, threadReplies[1]!, null);
      }

      const threadPatch = pathname.match(/^\/api\/threads\/([^/]+)$/);
      if (threadPatch && method === "PATCH") {
        return handlePatchThread(req, threadPatch[1]!);
      }

      if (pathname.startsWith("/api/")) {
        return json({ error: "not found" }, 404);
      }

      if (method === "GET" || method === "HEAD") {
        return serveStatic(pathname);
      }

      return json({ error: "method not allowed" }, 405);
    },
  });

  return {
    server,
    db,
    zipline,
    close() {
      clearInterval(pruneInterval);
      server.stop(true);
      db.close();
    },
  };
}
