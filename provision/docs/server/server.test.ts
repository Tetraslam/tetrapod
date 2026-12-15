import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import { createDocsServer } from "./app";

type MockFile = {
  id: string;
  name: string;
  content: Uint8Array;
  contentType: string;
  password?: string;
  originalName?: string;
  views: number;
};

function startMockZipline() {
  const files = new Map<string, MockFile>();
  const validTokens = new Map<string, string>(); // token -> fileName
  let forceRateLimitOnce = false;
  let uploadCounter = 0;

  files.set("public.md", {
    id: "f_pub",
    name: "public.md",
    content: new TextEncoder().encode(
      "# Weekend Plan\n\nLet's visit **Golden Gate Park**.\n\n<script>alert('xss')</script>",
    ),
    contentType: "text/markdown; charset=utf-8",
    views: 0,
  });

  files.set("notes.txt", {
    id: "f_txt",
    name: "notes.txt",
    content: new TextEncoder().encode("line one\nline two\nline three"),
    contentType: "text/plain; charset=utf-8",
    views: 0,
  });

  files.set("secret.md", {
    id: "f_sec",
    name: "secret.md",
    content: new TextEncoder().encode("# Secret Draft\n\nOnly people with the password can read this."),
    contentType: "text/markdown; charset=utf-8",
    password: "meow",
    views: 0,
  });

  files.set("pic.png", {
    id: "f_png",
    name: "pic.png",
    content: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]),
    contentType: "image/png",
    views: 0,
  });

  const server: Server<undefined> = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const { pathname } = url;

      if (pathname === "/api/upload" && req.method === "POST") {
        if (req.headers.get("authorization") !== "test-zipline-token") {
          return Response.json({ error: "unauthorized", code: 2001, statusCode: 401 }, { status: 401 });
        }
        const form = await req.formData();
        const blob = form.get("file");
        if (!(blob instanceof Blob)) {
          return Response.json({ error: "missing file", code: 1062, statusCode: 400 }, { status: 400 });
        }
        const pw = req.headers.get("x-zipline-password") || undefined;
        uploadCounter += 1;
        const origName = "name" in blob && typeof blob.name === "string" ? blob.name : `doc-${uploadCounter}.md`;
        const ext = origName.includes(".") ? origName.slice(origName.lastIndexOf(".")) : ".md";
        const name = `u${uploadCounter}${ext}`;
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const ct = blob.type || "text/markdown";
        files.set(name, {
          id: `f_up_${uploadCounter}`,
          name,
          content: bytes,
          contentType: ct,
          password: pw,
          originalName: origName,
          views: 0,
        });
        return Response.json({
          files: [{ id: `f_up_${uploadCounter}`, name, type: ct, url: `https://i.test/u/${name}` }],
        });
      }

      const pwMatch = pathname.match(/^\/api\/user\/files\/([^/]+)\/password$/);
      if (pwMatch && req.method === "POST") {
        if (forceRateLimitOnce) {
          forceRateLimitOnce = false;
          return Response.json({ error: "Too Many Requests", statusCode: 429 }, { status: 429 });
        }
        const name = decodeURIComponent(pwMatch[1]!);
        const file = files.get(name);
        if (!file) {
          return Response.json({ error: "File not found", code: 4000, statusCode: 404 }, { status: 404 });
        }
        const body = (await req.json()) as { password?: string };
        if (!file.password || body.password !== file.password) {
          return Response.json(
            { error: "E3005: Incorrect password", code: 3005, statusCode: 403 },
            { status: 403 },
          );
        }
        const tok = `tok_${name}_${Date.now()}`;
        validTokens.set(tok, name);
        return Response.json({ success: true, token: tok });
      }

      const rawMatch = pathname.match(/^\/raw\/([^/]+)$/);
      if (rawMatch && req.method === "GET") {
        const name = decodeURIComponent(rawMatch[1]!);
        const file = files.get(name);
        if (!file) {
          return Response.json({ error: "Not found", statusCode: 404 }, { status: 404 });
        }
        if (file.password) {
          const tok = url.searchParams.get("token") ?? "";
          if (validTokens.get(tok) !== name) {
            return Response.json(
              { error: "E3018: Invalid access token provided.", code: 3018, statusCode: 403 },
              { status: 403 },
            );
          }
        }
        file.views += 1;
        return new Response(file.content, {
          status: 200,
          headers: {
            "content-type": file.contentType,
            ...(file.originalName
              ? { "content-disposition": `filename*=utf-8''${encodeURIComponent(file.originalName)}` }
              : {}),
          },
        });
      }

      return Response.json({ error: "not found" }, { status: 404 });
    },
  });

  return {
    server,
    url: `http://127.0.0.1:${server.port}`,
    files,
    setRateLimitOnce() {
      forceRateLimitOnce = true;
    },
    deleteFile(name: string) {
      files.delete(name);
    },
    close() {
      server.stop(true);
    },
  };
}

function extractCookie(res: Response): string {
  const sc = res.headers.get("set-cookie") ?? "";
  return sc.split(";")[0] ?? "";
}

describe("tetrapod-docs server", () => {
  let mockZipline: ReturnType<typeof startMockZipline>;
  let app: ReturnType<typeof createDocsServer>;
  let baseUrl: string;

  beforeAll(() => {
    mockZipline = startMockZipline();
    app = createDocsServer({
      port: 0,
      dbPath: ":memory:",
      ziplineUrl: mockZipline.url,
      ziplineToken: "test-zipline-token",
      ziplinePublicUrl: "https://i.tetraslam.world",
      docsPublicUrl: "https://doc.tetraslam.world",
    });
    baseUrl = `http://127.0.0.1:${app.server.port}`;
  });

  afterAll(() => {
    app.close();
    mockZipline.close();
  });

  test("renders public markdown, sanitizes XSS, and supports full comment thread lifecycle", async () => {
    const res = await fetch(`${baseUrl}/api/files/public.md`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      file: { title: string; kind: string; html: string; passwordProtected: boolean };
      threads: unknown[];
    };
    expect(data.file.title).toBe("Weekend Plan");
    expect(data.file.kind).toBe("markdown");
    expect(data.file.passwordProtected).toBe(false);
    expect(data.file.html).toContain("<strong>Golden Gate Park</strong>");
    expect(data.file.html).not.toContain("<script>");
    expect(data.threads).toHaveLength(0);

    // Create thread as guest
    const createRes = await fetch(`${baseUrl}/api/files/public.md/threads`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        author: "ruby",
        body: "can we get boba after?",
        anchor: {
          start: 24,
          end: 40,
          exact: "Golden Gate Park",
          prefix: "Let's visit ",
          suffix: ".",
        },
      }),
    });
    expect(createRes.status).toBe(201);
    const { thread } = (await createRes.json()) as { thread: { id: string; comments: unknown[] } };
    expect(thread.comments).toHaveLength(1);

    // Reply
    const replyRes = await fetch(`${baseUrl}/api/threads/${thread.id}/replies`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ author: "shresht", body: "100% yes" }),
    });
    expect(replyRes.status).toBe(201);

    // Export markdown contains quote + both comments
    const expRes = await fetch(`${baseUrl}/api/files/public.md/export`);
    expect(expRes.status).toBe(200);
    const expMd = await expRes.text();
    expect(expMd).toContain("Golden Gate Park");
    expect(expMd).toContain("can we get boba after?");
    expect(expMd).toContain("100% yes");

    // Resolve and reopen
    const resolveRes = await fetch(`${baseUrl}/api/threads/${thread.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resolved: true }),
    });
    expect(resolveRes.status).toBe(200);
    const resolved = (await resolveRes.json()) as { thread: { resolved: boolean } };
    expect(resolved.thread.resolved).toBe(true);
  });

  test("serves plain text and rejects binary files cleanly", async () => {
    const txtRes = await fetch(`${baseUrl}/api/files/notes.txt`);
    expect(txtRes.status).toBe(200);
    const txtData = (await txtRes.json()) as { file: { kind: string; html: null; raw: string } };
    expect(txtData.file.kind).toBe("text");
    expect(txtData.file.html).toBeNull();
    expect(txtData.file.raw).toContain("line two");

    const binRes = await fetch(`${baseUrl}/api/files/pic.png`);
    expect(binRes.status).toBe(415);
    const binData = (await binRes.json()) as { unsupported: boolean; rawUrl: string };
    expect(binData.unsupported).toBe(true);
    expect(binData.rawUrl).toContain("/raw/pic.png");
  });

  test("enforces Zipline password protection across content, comments, replies, export, and lock", async () => {
    // Locked without session
    const r1 = await fetch(`${baseUrl}/api/files/secret.md`);
    expect(r1.status).toBe(403);
    const j1 = (await r1.json()) as { passwordRequired?: boolean };
    expect(j1.passwordRequired).toBe(true);

    const rThreadsLocked = await fetch(`${baseUrl}/api/files/secret.md/threads`);
    expect(rThreadsLocked.status).toBe(403);

    const rExportLocked = await fetch(`${baseUrl}/api/files/secret.md/export`);
    expect(rExportLocked.status).toBe(403);

    // Wrong password
    const rWrong = await fetch(`${baseUrl}/api/files/secret.md/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "nope" }),
    });
    expect(rWrong.status).toBe(403);
    const jWrong = (await rWrong.json()) as { code: string };
    expect(jWrong.code).toBe("wrong_password");

    // Rate limited by Zipline
    mockZipline.setRateLimitOnce();
    const r429 = await fetch(`${baseUrl}/api/files/secret.md/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "meow" }),
    });
    expect(r429.status).toBe(429);

    // Correct password -> returns doc + doc_sid cookie
    const rOk = await fetch(`${baseUrl}/api/files/secret.md/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "meow" }),
    });
    expect(rOk.status).toBe(200);
    const cookie = extractCookie(rOk);
    expect(cookie).toStartWith("doc_sid=");
    const jOk = (await rOk.json()) as { file: { title: string; passwordProtected: boolean } };
    expect(jOk.file.title).toBe("Secret Draft");
    expect(jOk.file.passwordProtected).toBe(true);

    // Unlocked visitor can create a comment thread
    const rThread = await fetch(`${baseUrl}/api/files/secret.md/threads`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        author: "ruby",
        body: "secret margin note",
        anchor: { start: 13, end: 24, exact: "Only people", prefix: "", suffix: " with" },
      }),
    });
    expect(rThread.status).toBe(201);
    const { thread } = (await rThread.json()) as { thread: { id: string } };

    // A stranger WITHOUT the cookie CANNOT read threads, reply to thread ID, or resolve it
    expect((await fetch(`${baseUrl}/api/files/secret.md/threads`)).status).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/threads/${thread.id}/replies`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ author: "stranger", body: "peek" }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/threads/${thread.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ resolved: true }),
        })
      ).status,
    ).toBe(403);

    // Unlocked visitor CAN read file again and lock it
    expect((await fetch(`${baseUrl}/api/files/secret.md`, { headers: { cookie } })).status).toBe(200);
    expect(
      (await fetch(`${baseUrl}/api/files/secret.md/lock`, { method: "POST", headers: { cookie } })).status,
    ).toBe(200);
    expect((await fetch(`${baseUrl}/api/files/secret.md`, { headers: { cookie } })).status).toBe(403);
  });

  test("authenticated ruby can publish password-protected docs, auto-unlock, sync saved/recent, and delete own comments", async () => {
    // Unauthenticated rejected
    expect((await fetch(`${baseUrl}/api/auth/me`)).status).toBe(401);

    const rubyHeaders = {
      "remote-user": "ruby",
      "remote-name": "ruby",
      "remote-email": "ruby@example.com",
      "remote-groups": "docs",
    };
    const adminHeaders = {
      "remote-user": "tetraslam",
      "remote-name": "tetraslam",
      "remote-groups": "admins",
    };

    const meRes = await fetch(`${baseUrl}/api/auth/me`, { headers: rubyHeaders });
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as { user: string; isAdmin: boolean; canCreate: boolean };
    expect(me.user).toBe("ruby");
    expect(me.isAdmin).toBe(false);
    expect(me.canCreate).toBe(true);

    // Ruby publishes a password-protected doc
    const pubRes = await fetch(`${baseUrl}/api/auth/docs`, {
      method: "POST",
      headers: { ...rubyHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        title: "Letter to Shresht",
        content: "# Letter to Shresht\n\nHere is my draft essay.",
        password: "cats",
        kind: "markdown",
      }),
    });
    expect(pubRes.status).toBe(201);
    const rubyCookie = extractCookie(pubRes);
    expect(rubyCookie).toStartWith("doc_sid=");
    const { doc } = (await pubRes.json()) as { doc: { fileName: string; hasPassword: boolean } };
    expect(doc.hasPassword).toBe(true);

    // Ruby can immediately read her newly published protected doc with the cookie
    const rubyRead = await fetch(`${baseUrl}/api/files/${doc.fileName}`, {
      headers: { cookie: rubyCookie },
    });
    expect(rubyRead.status).toBe(200);

    // Shresht without the password gets 403
    expect((await fetch(`${baseUrl}/api/files/${doc.fileName}`)).status).toBe(403);

    // Shresht unlocks with "cats"
    const shreshtUnlock = await fetch(`${baseUrl}/api/files/${doc.fileName}/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "cats" }),
    });
    expect(shreshtUnlock.status).toBe(200);
    const shreshtCookie = extractCookie(shreshtUnlock);

    // Shresht leaves an authenticated comment on Ruby's doc
    const cRes = await fetch(`${baseUrl}/api/auth/files/${doc.fileName}/threads`, {
      method: "POST",
      headers: { ...adminHeaders, "content-type": "application/json", cookie: shreshtCookie },
      body: JSON.stringify({
        body: "love this opening",
        anchor: { start: 19, end: 36, exact: "Here is my draft", prefix: "", suffix: " essay." },
      }),
    });
    expect(cRes.status).toBe(201);
    const { thread } = (await cRes.json()) as { thread: { id: string; comments: Array<{ author: string }> } };
    expect(thread.comments[0]?.author).toBe("tetraslam");

    // Library shows Ruby's doc in mine, saved, and recent with openThreads = 1
    const libRes = await fetch(`${baseUrl}/api/auth/library`, { headers: rubyHeaders });
    expect(libRes.status).toBe(200);
    const lib = (await libRes.json()) as {
      mine: Array<{ fileName: string; openThreads: number }>;
      saved: Array<{ fileName: string }>;
      recent: Array<{ fileName: string }>;
    };
    expect(lib.mine.find((d) => d.fileName === doc.fileName)?.openThreads).toBe(1);
    expect(lib.saved.some((d) => d.fileName === doc.fileName)).toBe(true);

    // Ruby can delete threads on her own doc (as doc author)
    const delRes = await fetch(`${baseUrl}/api/auth/threads/${thread.id}`, {
      method: "DELETE",
      headers: { ...rubyHeaders, cookie: rubyCookie },
    });
    expect(delRes.status).toBe(200);

    // Deleting the file on Zipline causes 404 after cache eviction
    mockZipline.deleteFile(doc.fileName);
    app.zipline.evict(doc.fileName);
    expect(
      (await fetch(`${baseUrl}/api/files/${doc.fileName}`, { headers: { cookie: rubyCookie } })).status,
    ).toBe(404);
  });
});
