import type {
  Anchor,
  AppConfig,
  AuthUser,
  CommentItem,
  DocFile,
  ServerLibrary,
  ThreadItem,
} from "./types";

export type LoadFileResult =
  | { ok: true; file: DocFile; threads: ThreadItem[] }
  | { ok: false; kind: "password_required"; error: string }
  | { ok: false; kind: "not_found"; error: string }
  | { ok: false; kind: "unsupported"; error: string; rawUrl?: string }
  | { ok: false; kind: "error"; error: string };

export async function fetchConfig(): Promise<AppConfig> {
  const res = await fetch("/api/config");
  if (!res.ok) {
    return {
      docsPublicUrl: window.location.origin,
      ziplinePublicUrl: "https://i.tetraslam.world",
      autheliaUrl: "https://auth.tetraslam.world",
      uploadEnabled: false,
    };
  }
  return (await res.json()) as AppConfig;
}

/**
 * Probe Authelia-protected /api/auth/me without following redirects so
 * anonymous visitors never get bounced to the login page.
 */
export async function probeAuth(): Promise<AuthUser | null> {
  try {
    const res = await fetch("/api/auth/me", {
      credentials: "include",
      redirect: "manual",
    });
    if (res.status !== 200) return null;
    const data = (await res.json()) as Partial<AuthUser>;
    if (!data.authenticated || !data.user) return null;
    return data as AuthUser;
  } catch {
    return null;
  }
}

export async function fetchLibrary(): Promise<ServerLibrary | null> {
  try {
    const res = await fetch("/api/auth/library", {
      credentials: "include",
      redirect: "manual",
    });
    if (res.status !== 200) return null;
    return (await res.json()) as ServerLibrary;
  } catch {
    return null;
  }
}

export async function syncServerOpen(fileName: string, title: string): Promise<void> {
  await fetch("/api/auth/library/open", {
    method: "POST",
    credentials: "include",
    redirect: "manual",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ fileName, title }),
  }).catch(() => {});
}

export async function syncServerSave(
  fileName: string,
  saved: boolean,
  title: string,
): Promise<void> {
  await fetch("/api/auth/library/save", {
    method: "POST",
    credentials: "include",
    redirect: "manual",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ fileName, saved, title }),
  }).catch(() => {});
}

export async function fetchDoc(fileName: string): Promise<LoadFileResult> {
  try {
    const res = await fetch(`/api/files/${encodeURIComponent(fileName)}`, {
      credentials: "include",
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 200) {
      return {
        ok: true,
        file: data.file as DocFile,
        threads: (data.threads as ThreadItem[]) ?? [],
      };
    }
    if (res.status === 403 && data.passwordRequired) {
      return {
        ok: false,
        kind: "password_required",
        error: String(data.error ?? "password required"),
      };
    }
    if (res.status === 404) {
      return { ok: false, kind: "not_found", error: String(data.error ?? "file not found") };
    }
    if (res.status === 415 || res.status === 413) {
      return {
        ok: false,
        kind: "unsupported",
        error: String(data.error ?? "cannot preview this file"),
        rawUrl: typeof data.rawUrl === "string" ? data.rawUrl : undefined,
      };
    }
    return { ok: false, kind: "error", error: String(data.error ?? `failed (${res.status})`) };
  } catch {
    return { ok: false, kind: "error", error: "could not reach the server" };
  }
}

export async function unlockDoc(
  fileName: string,
  password: string,
): Promise<
  | { ok: true; file: DocFile; threads: ThreadItem[] }
  | { ok: false; error: string; rateLimited?: boolean }
> {
  try {
    const res = await fetch(`/api/files/${encodeURIComponent(fileName)}/unlock`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 200) {
      return {
        ok: true,
        file: data.file as DocFile,
        threads: (data.threads as ThreadItem[]) ?? [],
      };
    }
    return {
      ok: false,
      error: String(data.error ?? "wrong password"),
      rateLimited: res.status === 429,
    };
  } catch {
    return { ok: false, error: "could not reach the server" };
  }
}

export async function lockDoc(fileName: string): Promise<void> {
  await fetch(`/api/files/${encodeURIComponent(fileName)}/lock`, {
    method: "POST",
    credentials: "include",
  });
}

export async function createThread(input: {
  fileName: string;
  anchor: Anchor;
  author: string;
  body: string;
  authenticated: boolean;
}): Promise<
  { ok: true; thread: ThreadItem } | { ok: false; error: string; passwordRequired?: boolean }
> {
  const endpoint = input.authenticated
    ? `/api/auth/files/${encodeURIComponent(input.fileName)}/threads`
    : `/api/files/${encodeURIComponent(input.fileName)}/threads`;
  const res = await fetch(endpoint, {
    method: "POST",
    credentials: "include",
    redirect: "manual",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      anchor: input.anchor,
      author: input.author,
      body: input.body,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 201 && data.thread) {
    return { ok: true, thread: data.thread as ThreadItem };
  }
  return {
    ok: false,
    error: String(data.error ?? "could not post comment"),
    passwordRequired: Boolean(data.passwordRequired),
  };
}

export async function postReply(input: {
  threadId: string;
  author: string;
  body: string;
  authenticated: boolean;
}): Promise<{ ok: true; comment: CommentItem } | { ok: false; error: string }> {
  const endpoint = input.authenticated
    ? `/api/auth/threads/${encodeURIComponent(input.threadId)}/replies`
    : `/api/threads/${encodeURIComponent(input.threadId)}/replies`;
  const res = await fetch(endpoint, {
    method: "POST",
    credentials: "include",
    redirect: "manual",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ author: input.author, body: input.body }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 201 && data.comment) {
    return { ok: true, comment: data.comment as CommentItem };
  }
  return { ok: false, error: String(data.error ?? "could not post reply") };
}

export async function setThreadResolved(
  threadId: string,
  resolved: boolean,
): Promise<{ ok: true; thread: ThreadItem } | { ok: false; error: string }> {
  const res = await fetch(`/api/threads/${encodeURIComponent(threadId)}`, {
    method: "PATCH",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ resolved }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 200 && data.thread) {
    return { ok: true, thread: data.thread as ThreadItem };
  }
  return { ok: false, error: String(data.error ?? "could not update thread") };
}

export async function deleteThread(threadId: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`/api/auth/threads/${encodeURIComponent(threadId)}`, {
    method: "DELETE",
    credentials: "include",
    redirect: "manual",
  });
  if (res.status === 200) return { ok: true };
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: false, error: String(data.error ?? "could not delete thread") };
}

export async function deleteComment(
  commentId: string,
): Promise<{ ok: boolean; deletedThread?: boolean; error?: string }> {
  const res = await fetch(`/api/auth/comments/${encodeURIComponent(commentId)}`, {
    method: "DELETE",
    credentials: "include",
    redirect: "manual",
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 200) {
    return { ok: true, deletedThread: Boolean(data.deletedThread) };
  }
  return { ok: false, error: String(data.error ?? "could not delete comment") };
}

export async function publishDoc(input: {
  title: string;
  content: string;
  kind: "markdown" | "text";
  password: string;
}): Promise<
  | { ok: true; doc: { fileName: string; title: string; hasPassword: boolean; url: string } }
  | { ok: false; error: string }
> {
  const res = await fetch("/api/auth/docs", {
    method: "POST",
    credentials: "include",
    redirect: "manual",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (res.status === 0 || res.status === 401 || res.status === 302) {
    return { ok: false, error: "your sign-in expired, please sign in again" };
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 201 && data.doc) {
    return {
      ok: true,
      doc: data.doc as { fileName: string; title: string; hasPassword: boolean; url: string },
    };
  }
  return { ok: false, error: String(data.error ?? `publish failed (${res.status})`) };
}

export async function previewMarkdown(content: string): Promise<string | null> {
  const res = await fetch("/api/auth/preview", {
    method: "POST",
    credentials: "include",
    redirect: "manual",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content }),
  });
  if (res.status !== 200) return null;
  const data = (await res.json()) as { html?: string };
  return data.html ?? null;
}

export async function fetchExportMarkdown(fileName: string): Promise<string | null> {
  const res = await fetch(`/api/files/${encodeURIComponent(fileName)}/export`, {
    credentials: "include",
  });
  if (!res.ok) return null;
  return await res.text();
}
