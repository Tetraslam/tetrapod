export type Anchor = {
  start: number;
  end: number;
  exact: string;
  prefix: string;
  suffix: string;
};

export type CommentItem = {
  id: string;
  threadId: string;
  author: string;
  authorUser: string | null;
  body: string;
  createdAt: number;
};

export type ThreadItem = {
  id: string;
  fileName: string;
  anchor: Anchor;
  resolved: boolean;
  createdAt: number;
  updatedAt: number;
  comments: CommentItem[];
};

export type DocFile = {
  fileName: string;
  title: string;
  author: string | null;
  kind: "markdown" | "text";
  contentType: string;
  originalName: string | null;
  size: number;
  passwordProtected: boolean;
  raw: string;
  html: string | null;
  rawUrl: string;
  docUrl: string;
};

export type AuthUser = {
  authenticated: true;
  user: string;
  name: string;
  email: string;
  groups: string[];
  isAdmin: boolean;
  canCreate: boolean;
};

export type AppConfig = {
  docsPublicUrl: string;
  ziplinePublicUrl: string;
  autheliaUrl: string;
  uploadEnabled: boolean;
};

export type LibraryEntry = {
  fileName: string;
  title: string;
  saved: boolean;
  lastOpenedAt: number;
  hasPassword?: boolean;
  openThreads?: number;
  author?: string | null;
};

export type CreatedDocEntry = {
  fileName: string;
  title: string;
  author: string;
  hasPassword: boolean;
  mimetype: string;
  createdAt: number;
  openThreads: number;
  totalThreads: number;
};

export type ServerLibrary = {
  saved: LibraryEntry[];
  recent: LibraryEntry[];
  mine: CreatedDocEntry[];
};
