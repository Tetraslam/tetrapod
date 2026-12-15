import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";

export type Anchor = {
  start: number;
  end: number;
  exact: string;
  prefix: string;
  suffix: string;
};

export type CommentRow = {
  id: string;
  threadId: string;
  author: string;
  authorUser: string | null;
  body: string;
  createdAt: number;
};

export type ThreadWithComments = {
  id: string;
  fileName: string;
  anchor: Anchor;
  resolved: boolean;
  createdAt: number;
  updatedAt: number;
  comments: CommentRow[];
};

export type DocRecord = {
  fileName: string;
  title: string;
  author: string;
  hasPassword: boolean;
  mimetype: string;
  createdAt: number;
  openThreads: number;
  totalThreads: number;
};

export type UserDocRecord = {
  fileName: string;
  title: string;
  saved: boolean;
  lastOpenedAt: number;
  hasPassword: boolean;
  openThreads: number;
  author: string | null;
};

function newId(prefix: string): string {
  return `${prefix}_${randomBytes(9).toString("base64url")}`;
}

export class DocsDb {
  readonly db: Database;

  constructor(path: string) {
    this.db = new Database(path, { create: true });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS docs (
        file_name TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        has_password INTEGER NOT NULL DEFAULT 0,
        mimetype TEXT NOT NULL DEFAULT 'text/markdown',
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        file_name TEXT NOT NULL,
        anchor_json TEXT NOT NULL,
        resolved INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS comments (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        author TEXT NOT NULL,
        author_user TEXT,
        body TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS unlock_sessions (
        session_id TEXT NOT NULL,
        file_name TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY (session_id, file_name)
      );

      CREATE TABLE IF NOT EXISTS user_docs (
        username TEXT NOT NULL,
        file_name TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        saved INTEGER NOT NULL DEFAULT 0,
        last_opened_at INTEGER NOT NULL,
        PRIMARY KEY (username, file_name)
      );

      CREATE INDEX IF NOT EXISTS idx_threads_file ON threads(file_name, created_at);
      CREATE INDEX IF NOT EXISTS idx_comments_thread ON comments(thread_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_unlock_exp ON unlock_sessions(expires_at);
      CREATE INDEX IF NOT EXISTS idx_docs_author ON docs(author, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_user_docs_user ON user_docs(username, saved DESC, last_opened_at DESC);
    `);
  }

  close(): void {
    this.db.close();
  }

  // ---- docs catalog ----

  upsertDoc(doc: {
    fileName: string;
    title: string;
    author: string;
    hasPassword: boolean;
    mimetype: string;
    createdAt?: number;
  }): void {
    const now = doc.createdAt ?? Date.now();
    this.db
      .query(
        `INSERT INTO docs (file_name, title, author, has_password, mimetype, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(file_name) DO UPDATE SET
           title = excluded.title,
           has_password = excluded.has_password,
           mimetype = excluded.mimetype`,
      )
      .run(doc.fileName, doc.title, doc.author, doc.hasPassword ? 1 : 0, doc.mimetype, now);
  }

  getDoc(fileName: string): {
    fileName: string;
    title: string;
    author: string;
    hasPassword: boolean;
    mimetype: string;
    createdAt: number;
  } | null {
    const row = this.db
      .query(
        `SELECT file_name, title, author, has_password, mimetype, created_at
         FROM docs WHERE file_name = ?`,
      )
      .get(fileName) as
      | {
          file_name: string;
          title: string;
          author: string;
          has_password: number;
          mimetype: string;
          created_at: number;
        }
      | null;
    if (!row) return null;
    return {
      fileName: row.file_name,
      title: row.title,
      author: row.author,
      hasPassword: row.has_password === 1,
      mimetype: row.mimetype,
      createdAt: row.created_at,
    };
  }

  listDocsByAuthor(author: string, limit = 100): DocRecord[] {
    const rows = this.db
      .query(
        `SELECT d.file_name, d.title, d.author, d.has_password, d.mimetype, d.created_at,
                SUM(CASE WHEN t.id IS NOT NULL AND t.resolved = 0 THEN 1 ELSE 0 END) AS open_threads,
                COUNT(t.id) AS total_threads
         FROM docs d
         LEFT JOIN threads t ON t.file_name = d.file_name
         WHERE d.author = ?
         GROUP BY d.file_name
         ORDER BY d.created_at DESC
         LIMIT ?`,
      )
      .all(author, limit) as Array<{
      file_name: string;
      title: string;
      author: string;
      has_password: number;
      mimetype: string;
      created_at: number;
      open_threads: number | null;
      total_threads: number;
    }>;

    return rows.map((r) => ({
      fileName: r.file_name,
      title: r.title,
      author: r.author,
      hasPassword: r.has_password === 1,
      mimetype: r.mimetype,
      createdAt: r.created_at,
      openThreads: Number(r.open_threads ?? 0),
      totalThreads: Number(r.total_threads ?? 0),
    }));
  }

  // ---- user saved / recent library ----

  recordOpen(username: string, fileName: string, title?: string): void {
    const now = Date.now();
    this.db
      .query(
        `INSERT INTO user_docs (username, file_name, title, saved, last_opened_at)
         VALUES (?, ?, ?, 0, ?)
         ON CONFLICT(username, file_name) DO UPDATE SET
           title = CASE WHEN excluded.title != '' THEN excluded.title ELSE user_docs.title END,
           last_opened_at = excluded.last_opened_at`,
      )
      .run(username, fileName, title ?? "", now);
  }

  setSaved(username: string, fileName: string, saved: boolean, title?: string): void {
    const now = Date.now();
    this.db
      .query(
        `INSERT INTO user_docs (username, file_name, title, saved, last_opened_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(username, file_name) DO UPDATE SET
           title = CASE WHEN excluded.title != '' THEN excluded.title ELSE user_docs.title END,
           saved = excluded.saved`,
      )
      .run(username, fileName, title ?? "", saved ? 1 : 0, now);
  }

  listUserDocs(username: string, limit = 80): { saved: UserDocRecord[]; recent: UserDocRecord[] } {
    const rows = this.db
      .query(
        `SELECT u.file_name, u.title, u.saved, u.last_opened_at,
                COALESCE(d.has_password, 0) AS has_password,
                d.title AS doc_title,
                d.author AS doc_author,
                SUM(CASE WHEN t.id IS NOT NULL AND t.resolved = 0 THEN 1 ELSE 0 END) AS open_threads
         FROM user_docs u
         LEFT JOIN docs d ON d.file_name = u.file_name
         LEFT JOIN threads t ON t.file_name = u.file_name
         WHERE u.username = ?
         GROUP BY u.file_name
         ORDER BY u.last_opened_at DESC
         LIMIT ?`,
      )
      .all(username, limit) as Array<{
      file_name: string;
      title: string;
      saved: number;
      last_opened_at: number;
      has_password: number;
      doc_title: string | null;
      doc_author: string | null;
      open_threads: number | null;
    }>;

    const all: UserDocRecord[] = rows.map((r) => ({
      fileName: r.file_name,
      title: r.title || r.doc_title || r.file_name,
      saved: r.saved === 1,
      lastOpenedAt: r.last_opened_at,
      hasPassword: r.has_password === 1,
      openThreads: Number(r.open_threads ?? 0),
      author: r.doc_author,
    }));

    return {
      saved: all.filter((item) => item.saved),
      recent: all,
    };
  }

  // ---- threads & comments ----

  listThreads(fileName: string): ThreadWithComments[] {
    const threadRows = this.db
      .query(
        `SELECT id, file_name, anchor_json, resolved, created_at, updated_at
         FROM threads
         WHERE file_name = ?
         ORDER BY created_at ASC`,
      )
      .all(fileName) as Array<{
      id: string;
      file_name: string;
      anchor_json: string;
      resolved: number;
      created_at: number;
      updated_at: number;
    }>;

    if (threadRows.length === 0) return [];

    const commentRows = this.db
      .query(
        `SELECT c.id, c.thread_id, c.author, c.author_user, c.body, c.created_at
         FROM comments c
         INNER JOIN threads t ON t.id = c.thread_id
         WHERE t.file_name = ?
         ORDER BY c.created_at ASC`,
      )
      .all(fileName) as Array<{
      id: string;
      thread_id: string;
      author: string;
      author_user: string | null;
      body: string;
      created_at: number;
    }>;

    const byThread = new Map<string, CommentRow[]>();
    for (const c of commentRows) {
      const list = byThread.get(c.thread_id) ?? [];
      list.push({
        id: c.id,
        threadId: c.thread_id,
        author: c.author,
        authorUser: c.author_user,
        body: c.body,
        createdAt: c.created_at,
      });
      byThread.set(c.thread_id, list);
    }

    return threadRows.map((t) => ({
      id: t.id,
      fileName: t.file_name,
      anchor: JSON.parse(t.anchor_json) as Anchor,
      resolved: t.resolved === 1,
      createdAt: t.created_at,
      updatedAt: t.updated_at,
      comments: byThread.get(t.id) ?? [],
    }));
  }

  getThread(threadId: string): ThreadWithComments | null {
    const t = this.db
      .query(
        `SELECT id, file_name, anchor_json, resolved, created_at, updated_at
         FROM threads WHERE id = ?`,
      )
      .get(threadId) as
      | {
          id: string;
          file_name: string;
          anchor_json: string;
          resolved: number;
          created_at: number;
          updated_at: number;
        }
      | null;
    if (!t) return null;

    const comments = (
      this.db
        .query(
          `SELECT id, thread_id, author, author_user, body, created_at
           FROM comments WHERE thread_id = ? ORDER BY created_at ASC`,
        )
        .all(threadId) as Array<{
        id: string;
        thread_id: string;
        author: string;
        author_user: string | null;
        body: string;
        created_at: number;
      }>
    ).map((c) => ({
      id: c.id,
      threadId: c.thread_id,
      author: c.author,
      authorUser: c.author_user,
      body: c.body,
      createdAt: c.created_at,
    }));

    return {
      id: t.id,
      fileName: t.file_name,
      anchor: JSON.parse(t.anchor_json) as Anchor,
      resolved: t.resolved === 1,
      createdAt: t.created_at,
      updatedAt: t.updated_at,
      comments,
    };
  }

  getComment(commentId: string): (CommentRow & { fileName: string }) | null {
    const row = this.db
      .query(
        `SELECT c.id, c.thread_id, c.author, c.author_user, c.body, c.created_at, t.file_name
         FROM comments c
         INNER JOIN threads t ON t.id = c.thread_id
         WHERE c.id = ?`,
      )
      .get(commentId) as
      | {
          id: string;
          thread_id: string;
          author: string;
          author_user: string | null;
          body: string;
          created_at: number;
          file_name: string;
        }
      | null;
    if (!row) return null;
    return {
      id: row.id,
      threadId: row.thread_id,
      author: row.author,
      authorUser: row.author_user,
      body: row.body,
      createdAt: row.created_at,
      fileName: row.file_name,
    };
  }

  createThread(input: {
    fileName: string;
    anchor: Anchor;
    author: string;
    authorUser: string | null;
    body: string;
  }): ThreadWithComments {
    const now = Date.now();
    const threadId = newId("thr");
    const commentId = newId("cmt");
    const tx = this.db.transaction(() => {
      this.db
        .query(
          `INSERT INTO threads (id, file_name, anchor_json, resolved, created_at, updated_at)
           VALUES (?, ?, ?, 0, ?, ?)`,
        )
        .run(threadId, input.fileName, JSON.stringify(input.anchor), now, now);
      this.db
        .query(
          `INSERT INTO comments (id, thread_id, author, author_user, body, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(commentId, threadId, input.author, input.authorUser, input.body, now);
    });
    tx();
    return {
      id: threadId,
      fileName: input.fileName,
      anchor: input.anchor,
      resolved: false,
      createdAt: now,
      updatedAt: now,
      comments: [
        {
          id: commentId,
          threadId,
          author: input.author,
          authorUser: input.authorUser,
          body: input.body,
          createdAt: now,
        },
      ],
    };
  }

  addReply(input: {
    threadId: string;
    author: string;
    authorUser: string | null;
    body: string;
  }): CommentRow | null {
    const exists = this.db.query("SELECT id FROM threads WHERE id = ?").get(input.threadId);
    if (!exists) return null;
    const now = Date.now();
    const commentId = newId("cmt");
    const tx = this.db.transaction(() => {
      this.db
        .query(
          `INSERT INTO comments (id, thread_id, author, author_user, body, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(commentId, input.threadId, input.author, input.authorUser, input.body, now);
      this.db.query("UPDATE threads SET updated_at = ? WHERE id = ?").run(now, input.threadId);
    });
    tx();
    return {
      id: commentId,
      threadId: input.threadId,
      author: input.author,
      authorUser: input.authorUser,
      body: input.body,
      createdAt: now,
    };
  }

  setThreadResolved(threadId: string, resolved: boolean): boolean {
    const res = this.db
      .query("UPDATE threads SET resolved = ?, updated_at = ? WHERE id = ?")
      .run(resolved ? 1 : 0, Date.now(), threadId);
    return res.changes > 0;
  }

  deleteThread(threadId: string): boolean {
    const res = this.db.query("DELETE FROM threads WHERE id = ?").run(threadId);
    return res.changes > 0;
  }

  deleteComment(commentId: string): { deleted: boolean; deletedThread: boolean } {
    const row = this.db
      .query("SELECT thread_id FROM comments WHERE id = ?")
      .get(commentId) as { thread_id: string } | null;
    if (!row) return { deleted: false, deletedThread: false };
    let deletedThread = false;
    const tx = this.db.transaction(() => {
      this.db.query("DELETE FROM comments WHERE id = ?").run(commentId);
      const countRow = this.db
        .query("SELECT COUNT(*) AS n FROM comments WHERE thread_id = ?")
        .get(row.thread_id) as { n: number };
      if (countRow.n === 0) {
        this.db.query("DELETE FROM threads WHERE id = ?").run(row.thread_id);
        deletedThread = true;
      }
    });
    tx();
    return { deleted: true, deletedThread };
  }

  // ---- password unlock sessions ----

  grantUnlock(sessionId: string, fileName: string, ttlMs = 12 * 60 * 60 * 1000): void {
    const expiresAt = Date.now() + ttlMs;
    this.db
      .query(
        `INSERT INTO unlock_sessions (session_id, file_name, expires_at)
         VALUES (?, ?, ?)
         ON CONFLICT(session_id, file_name) DO UPDATE SET expires_at = excluded.expires_at`,
      )
      .run(sessionId, fileName, expiresAt);
  }

  hasUnlock(sessionId: string | null, fileName: string): boolean {
    if (!sessionId) return false;
    const now = Date.now();
    const row = this.db
      .query(
        `SELECT expires_at FROM unlock_sessions WHERE session_id = ? AND file_name = ?`,
      )
      .get(sessionId, fileName) as { expires_at: number } | null;
    if (!row) return false;
    if (row.expires_at <= now) {
      this.db
        .query("DELETE FROM unlock_sessions WHERE session_id = ? AND file_name = ?")
        .run(sessionId, fileName);
      return false;
    }
    return true;
  }

  revokeUnlock(sessionId: string, fileName: string): void {
    this.db
      .query("DELETE FROM unlock_sessions WHERE session_id = ? AND file_name = ?")
      .run(sessionId, fileName);
  }

  pruneExpiredUnlocks(): void {
    this.db.query("DELETE FROM unlock_sessions WHERE expires_at <= ?").run(Date.now());
  }
}
