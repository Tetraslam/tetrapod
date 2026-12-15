import "./styles.css";
import { applyHighlights, getFullText, getSelectionAnchor, resolveTextOffset } from "./anchor";
import {
  createThread,
  deleteComment,
  deleteThread,
  fetchConfig,
  fetchDoc,
  fetchExportMarkdown,
  fetchLibrary,
  lockDoc,
  postReply,
  previewMarkdown,
  probeAuth,
  publishDoc,
  setThreadResolved,
  syncServerOpen,
  syncServerSave,
  unlockDoc,
} from "./api";
import { iconEl } from "./icons";
import { computeRailPositions } from "./layout";
import {
  extractFileNameFromInput,
  getLocalRecent,
  getLocalSaved,
  getSavedDisplayName,
  isLocalSaved,
  mergeLibrary,
  recordLocalOpen,
  setSavedDisplayName,
  toggleLocalSaved,
} from "./storage";
import type {
  Anchor,
  AppConfig,
  AuthUser,
  DocFile,
  LibraryEntry,
  ServerLibrary,
  ThreadItem,
} from "./types";

type Route =
  { kind: "home" } | { kind: "new" } | { kind: "doc"; fileName: string; justPublished?: boolean };

const appEl = document.getElementById("app")!;

let config: AppConfig = {
  docsPublicUrl: window.location.origin,
  ziplinePublicUrl: "https://i.tetraslam.world",
  autheliaUrl: "https://auth.tetraslam.world",
  uploadEnabled: false,
};
let authUser: AuthUser | null = null;
let serverLibrary: ServerLibrary | null = null;
let activeTab: "saved" | "recent" | "mine" = "saved";

// Reader state
let currentFile: DocFile | null = null;
let currentThreads: ThreadItem[] = [];
let activeThreadId: string | null = null;
let hoverThreadId: string | null = null;
let showResolved = false;
let draftAnchor: Anchor | null = null;
let pendingSelection: { anchor: Anchor; rect: DOMRect } | null = null;
let mobileDrawerOpen = false;
let replyOpenFor: string | null = null;
let justPublishedBanner: { fileName: string; hasPassword: boolean } | null = null;

// Live DOM refs for reader
let docArticleEl: HTMLElement | null = null;
let railCanvasEl: HTMLElement | null = null;
let selPopoverEl: HTMLButtonElement | null = null;
let firstMarkMap = new Map<string, HTMLElement>();
let toastTimer: number | null = null;

function signInUrl(targetPath = window.location.pathname + window.location.search): string {
  const rd = `${window.location.origin}${targetPath.startsWith("/") ? targetPath : `/${targetPath}`}`;
  return `${config.autheliaUrl}/?rd=${encodeURIComponent(rd)}`;
}

function parseRoute(): Route {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return { kind: "home" };
  if (path === "/new") return { kind: "new" };
  const seg = path.slice(1);
  if (seg.includes("/")) return { kind: "home" };
  try {
    return { kind: "doc", fileName: decodeURIComponent(seg) };
  } catch {
    return { kind: "home" };
  }
}

function navigate(path: string): void {
  if (window.location.pathname === path) return;
  window.history.pushState({}, "", path);
  void renderCurrentRoute();
}

function showToast(msg: string): void {
  for (const existing of document.querySelectorAll(".toast")) {
    existing.remove();
  }
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  document.body.appendChild(el);
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.remove();
    toastTimer = null;
  }, 2200);
}

async function copyText(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    showToast(label);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    showToast(label);
  }
}

function relTime(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  const sec = Math.floor(diff / 1000);
  if (sec < 45) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function defaultAuthorName(): string {
  return authUser?.name || authUser?.user || getSavedDisplayName();
}

function isDocSaved(fileName: string): boolean {
  if (serverLibrary?.saved.some((i) => i.fileName === fileName)) return true;
  return isLocalSaved(fileName);
}

async function handleToggleSave(
  fileName: string,
  title: string,
  hasPassword?: boolean,
): Promise<boolean> {
  const next = !isDocSaved(fileName);
  toggleLocalSaved({ fileName, title, saved: next, hasPassword });
  if (authUser) {
    await syncServerSave(fileName, next, title);
    serverLibrary = await fetchLibrary();
  }
  showToast(next ? "saved to your list" : "removed from saved");
  return next;
}

function buildTopbar(opts: {
  leftExtra?: HTMLElement[];
  rightExtra?: HTMLElement[];
  backHome?: boolean;
}): HTMLElement {
  const bar = document.createElement("header");
  bar.className = "topbar";
  const inner = document.createElement("div");
  inner.className = "topbar-inner";

  const left = document.createElement("div");
  left.className = "topbar-left";

  const brand = document.createElement("a");
  brand.className = "brand";
  brand.href = "/";
  brand.addEventListener("click", (e) => {
    e.preventDefault();
    navigate("/");
  });
  if (opts.backHome) {
    brand.append(iconEl("arrowLeft"), document.createTextNode("docs"));
  } else {
    const dot = document.createElement("span");
    dot.className = "brand-dot";
    brand.append(dot, document.createTextNode("docs"));
  }
  left.appendChild(brand);

  if (opts.leftExtra) {
    for (const el of opts.leftExtra) left.appendChild(el);
  }

  const right = document.createElement("div");
  right.className = "topbar-right";

  if (opts.rightExtra) {
    for (const el of opts.rightExtra) right.appendChild(el);
  }

  if (authUser) {
    const chip = document.createElement("span");
    chip.className = "user-chip";
    chip.textContent = authUser.name || authUser.user;
    right.appendChild(chip);
  } else {
    const signIn = document.createElement("a");
    signIn.className = "btn btn-ghost";
    signIn.href = signInUrl();
    signIn.textContent = "sign in";
    right.appendChild(signIn);
  }

  inner.append(left, right);
  bar.appendChild(inner);
  return bar;
}

// =========================================================================
// HOME VIEW
// =========================================================================

function renderHome(): void {
  document.title = "docs";
  clearSelectionPopover();
  currentFile = null;
  docArticleEl = null;
  railCanvasEl = null;

  const newBtn = document.createElement("a");
  newBtn.className = "btn btn-primary";
  newBtn.href = "/new";
  newBtn.append(iconEl("plus"), document.createTextNode("new doc"));
  newBtn.addEventListener("click", (e) => {
    e.preventDefault();
    navigate("/new");
  });

  const saved = mergeLibrary(getLocalSaved(), serverLibrary?.saved ?? []).filter((i) => i.saved);
  const recent = mergeLibrary(getLocalRecent(), serverLibrary?.recent ?? []);
  const mine = serverLibrary?.mine ?? [];

  if (activeTab === "saved" && saved.length === 0 && recent.length > 0) {
    activeTab = "recent";
  }
  if (activeTab === "mine" && !authUser) {
    activeTab = saved.length > 0 ? "saved" : "recent";
  }

  const wrap = document.createElement("main");
  wrap.className = "home-wrap";

  const head = document.createElement("div");
  head.className = "home-head";
  const headText = document.createElement("div");
  const h1 = document.createElement("h1");
  h1.textContent = "docs";
  const sub = document.createElement("p");
  sub.className = "home-sub";
  sub.textContent = "read, highlight, and leave notes in the margin";
  headText.append(h1, sub);
  head.append(headText);

  // Paste link bar
  const openForm = document.createElement("form");
  openForm.className = "open-form";
  const openInput = document.createElement("input");
  openInput.className = "input";
  openInput.type = "text";
  openInput.placeholder =
    "paste a zipline link or filename (e.g. https://i.tetraslam.world/u/note.md)";
  const openBtn = document.createElement("button");
  openBtn.className = "btn";
  openBtn.type = "submit";
  openBtn.textContent = "open";
  openForm.append(openInput, openBtn);
  openForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const fn = extractFileNameFromInput(openInput.value);
    if (!fn) {
      showToast("paste a zipline link or filename first");
      return;
    }
    navigate(`/${encodeURIComponent(fn)}`);
  });

  // Tabs
  const tabs = document.createElement("div");
  tabs.className = "tabs";
  const tabSpecs: Array<{ id: "saved" | "recent" | "mine"; label: string; count: number }> = [
    { id: "saved", label: "saved", count: saved.length },
    { id: "recent", label: "recently opened", count: recent.length },
  ];
  if (authUser) {
    tabSpecs.push({ id: "mine", label: "my docs", count: mine.length });
  }
  for (const spec of tabSpecs) {
    const t = document.createElement("button");
    t.type = "button";
    t.className = `tab${activeTab === spec.id ? " active" : ""}`;
    t.append(document.createTextNode(spec.label));
    if (spec.count > 0) {
      const c = document.createElement("span");
      c.className = "tab-count";
      c.textContent = String(spec.count);
      t.appendChild(c);
    }
    t.addEventListener("click", () => {
      activeTab = spec.id;
      renderHome();
    });
    tabs.appendChild(t);
  }

  const listSlot = document.createElement("div");
  const items: LibraryEntry[] =
    activeTab === "saved"
      ? saved
      : activeTab === "recent"
        ? recent
        : mine.map((d) => ({
            fileName: d.fileName,
            title: d.title,
            saved: isDocSaved(d.fileName),
            lastOpenedAt: d.createdAt,
            hasPassword: d.hasPassword,
            openThreads: d.openThreads,
            author: d.author,
          }));

  if (items.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-box";
    const p = document.createElement("p");
    if (activeTab === "saved") {
      p.textContent = "no saved docs yet. hit save on any doc to pin it here.";
    } else if (activeTab === "recent") {
      p.textContent = "nothing opened yet. paste a link above or write a new doc.";
    } else {
      p.textContent = "you haven't published any docs yet.";
    }
    empty.appendChild(p);
    if (activeTab === "mine" || (activeTab === "recent" && saved.length === 0)) {
      const cta = document.createElement("a");
      cta.className = "btn btn-primary";
      cta.href = "/new";
      cta.append(iconEl("plus"), document.createTextNode("write a new doc"));
      cta.addEventListener("click", (e) => {
        e.preventDefault();
        navigate("/new");
      });
      empty.appendChild(cta);
    }
    listSlot.appendChild(empty);
  } else {
    const list = document.createElement("div");
    list.className = "doc-list";
    for (const item of items) {
      const row = document.createElement("div");
      row.className = "doc-row";

      const starBtn = document.createElement("button");
      starBtn.type = "button";
      const savedNow = isDocSaved(item.fileName);
      starBtn.className = `btn btn-ghost btn-icon${savedNow ? " btn-saved" : ""}`;
      starBtn.title = savedNow ? "remove from saved" : "save doc";
      starBtn.appendChild(iconEl(savedNow ? "bookmarkFill" : "bookmark"));
      starBtn.addEventListener("click", async () => {
        await handleToggleSave(item.fileName, item.title, item.hasPassword);
        renderHome();
      });

      const link = document.createElement("a");
      link.className = "doc-row-link";
      link.href = `/${encodeURIComponent(item.fileName)}`;
      link.addEventListener("click", (e) => {
        e.preventDefault();
        navigate(`/${encodeURIComponent(item.fileName)}`);
      });

      const titleEl = document.createElement("div");
      titleEl.className = "doc-row-title";
      if (item.hasPassword) {
        titleEl.appendChild(iconEl("lock"));
      }
      titleEl.appendChild(document.createTextNode(item.title || item.fileName));

      const meta = document.createElement("div");
      meta.className = "doc-row-meta";
      const fnSpan = document.createElement("span");
      fnSpan.className = "mono";
      fnSpan.textContent = item.fileName;
      meta.appendChild(fnSpan);

      if (item.openThreads && item.openThreads > 0) {
        const pill = document.createElement("span");
        pill.className = "pill pill-accent";
        pill.textContent = `${item.openThreads} ${item.openThreads === 1 ? "note" : "notes"}`;
        meta.appendChild(pill);
      }

      const timeSpan = document.createElement("span");
      timeSpan.textContent = relTime(item.lastOpenedAt);
      meta.appendChild(timeSpan);

      link.append(titleEl, meta);

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn btn-ghost btn-sm";
      copyBtn.append(iconEl("linkSimple"), document.createTextNode("copy link"));
      copyBtn.addEventListener("click", () => {
        const shareUrl = `${window.location.origin}/${encodeURIComponent(item.fileName)}`;
        void copyText(shareUrl, "link copied");
      });

      row.append(starBtn, link, copyBtn);
      list.appendChild(row);
    }
    listSlot.appendChild(list);
  }

  wrap.append(head, openForm, tabs, listSlot);
  appEl.replaceChildren(buildTopbar({ rightExtra: [newBtn] }), wrap);
}

// =========================================================================
// NEW DOC VIEW (/new)
// =========================================================================

function renderNewDoc(): void {
  document.title = "new doc · docs";
  clearSelectionPopover();
  currentFile = null;
  docArticleEl = null;
  railCanvasEl = null;

  const topbar = buildTopbar({ backHome: true });

  if (!authUser) {
    const card = document.createElement("main");
    card.className = "center-card";
    const icoBox = document.createElement("div");
    icoBox.className = "center-card-icon";
    icoBox.appendChild(iconEl("lock"));
    const h2 = document.createElement("h2");
    h2.textContent = "sign in to make a doc";
    const p = document.createElement("p");
    p.textContent =
      "anyone with a link can read and comment, and signing in lets you publish new docs and keep your saved list synced.";
    const btn = document.createElement("a");
    btn.className = "btn btn-primary";
    btn.href = signInUrl("/new");
    btn.textContent = "sign in";
    card.append(icoBox, h2, p, btn);
    appEl.replaceChildren(topbar, card);
    return;
  }

  let kind: "markdown" | "text" = "markdown";
  let mode: "write" | "preview" = "write";
  let contentVal = "";

  const wrap = document.createElement("main");
  wrap.className = "composer-wrap";

  const head = document.createElement("div");
  head.className = "composer-head";
  const h1 = document.createElement("h1");
  h1.textContent = "new doc";
  head.appendChild(h1);

  const card = document.createElement("form");
  card.className = "composer-card";

  // Title
  const titleField = document.createElement("div");
  titleField.className = "field";
  const titleLabel = document.createElement("label");
  titleLabel.htmlFor = "doc-title-input";
  titleLabel.textContent = "title (optional)";
  const titleInput = document.createElement("input");
  titleInput.id = "doc-title-input";
  titleInput.className = "input";
  titleInput.type = "text";
  titleInput.placeholder = "leave blank to use your first # heading";
  titleField.append(titleLabel, titleInput);

  // Toolbar: write/preview + markdown/plain text + upload file
  const toolbar = document.createElement("div");
  toolbar.className = "composer-toolbar";

  const leftTools = document.createElement("div");
  leftTools.style.display = "flex";
  leftTools.style.gap = "8px";
  leftTools.style.alignItems = "center";

  const modeSeg = document.createElement("div");
  modeSeg.className = "segmented";
  const writeTab = document.createElement("button");
  writeTab.type = "button";
  writeTab.className = "active";
  writeTab.textContent = "write";
  const previewTab = document.createElement("button");
  previewTab.type = "button";
  previewTab.textContent = "preview";
  modeSeg.append(writeTab, previewTab);

  const kindSeg = document.createElement("div");
  kindSeg.className = "segmented";
  const mdKind = document.createElement("button");
  mdKind.type = "button";
  mdKind.className = "active";
  mdKind.textContent = "markdown";
  const txtKind = document.createElement("button");
  txtKind.type = "button";
  txtKind.textContent = "plain text";
  kindSeg.append(mdKind, txtKind);

  leftTools.append(modeSeg, kindSeg);

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = ".md,.markdown,.txt,.text,text/markdown,text/plain";
  fileInput.hidden = true;

  const uploadBtn = document.createElement("button");
  uploadBtn.type = "button";
  uploadBtn.className = "btn btn-sm";
  uploadBtn.append(iconEl("upload"), document.createTextNode("load file"));
  uploadBtn.addEventListener("click", () => fileInput.click());

  toolbar.append(leftTools, uploadBtn, fileInput);

  // Editor & preview area
  const textarea = document.createElement("textarea");
  textarea.className = "textarea composer-textarea";
  textarea.placeholder = "write or paste your doc here, or drop a .md / .txt file onto this box...";
  textarea.addEventListener("input", () => {
    contentVal = textarea.value;
  });

  const previewBox = document.createElement("div");
  previewBox.className = "composer-preview prose";
  previewBox.hidden = true;

  const loadFileIntoEditor = async (file: File) => {
    const text = await file.text();
    contentVal = text;
    textarea.value = text;
    if (!titleInput.value.trim()) {
      titleInput.value = file.name.replace(/\.(md|markdown|txt|text)$/i, "");
    }
    if (/\.txt$/i.test(file.name)) {
      kind = "text";
      txtKind.classList.add("active");
      mdKind.classList.remove("active");
    } else {
      kind = "markdown";
      mdKind.classList.add("active");
      txtKind.classList.remove("active");
    }
    showToast(`loaded ${file.name}`);
  };

  fileInput.addEventListener("change", () => {
    const f = fileInput.files?.[0];
    if (f) void loadFileIntoEditor(f);
  });

  textarea.addEventListener("dragover", (e) => {
    e.preventDefault();
    textarea.classList.add("drop-active");
  });
  textarea.addEventListener("dragleave", () => textarea.classList.remove("drop-active"));
  textarea.addEventListener("drop", (e) => {
    e.preventDefault();
    textarea.classList.remove("drop-active");
    const f = e.dataTransfer?.files?.[0];
    if (f) void loadFileIntoEditor(f);
  });

  const switchMode = async (next: "write" | "preview") => {
    mode = next;
    writeTab.classList.toggle("active", mode === "write");
    previewTab.classList.toggle("active", mode === "preview");
    textarea.hidden = mode !== "write";
    previewBox.hidden = mode !== "preview";
    if (mode === "preview") {
      if (!contentVal.trim()) {
        previewBox.innerHTML = "<p style='color: var(--ink-faint)'>nothing to preview yet.</p>";
        return;
      }
      if (kind === "text") {
        const pre = document.createElement("pre");
        pre.textContent = contentVal;
        previewBox.replaceChildren(pre);
      } else {
        previewBox.innerHTML = "<p style='color: var(--ink-faint)'>rendering preview...</p>";
        const html = await previewMarkdown(contentVal);
        previewBox.innerHTML = html ?? "<p>could not render preview.</p>";
      }
    }
  };

  writeTab.addEventListener("click", () => void switchMode("write"));
  previewTab.addEventListener("click", () => void switchMode("preview"));
  mdKind.addEventListener("click", () => {
    kind = "markdown";
    mdKind.classList.add("active");
    txtKind.classList.remove("active");
    if (mode === "preview") void switchMode("preview");
  });
  txtKind.addEventListener("click", () => {
    kind = "text";
    txtKind.classList.add("active");
    mdKind.classList.remove("active");
    if (mode === "preview") void switchMode("preview");
  });

  // Footer: optional password + publish
  const footer = document.createElement("div");
  footer.className = "composer-footer";

  const pwWrap = document.createElement("div");
  pwWrap.className = "field";
  pwWrap.style.flex = "1";
  pwWrap.style.minWidth = "220px";
  const pwLabel = document.createElement("label");
  pwLabel.htmlFor = "doc-pw-input";
  pwLabel.textContent = "password (optional)";
  const pwField = document.createElement("div");
  pwField.className = "pw-field";
  const pwInput = document.createElement("input");
  pwInput.id = "doc-pw-input";
  pwInput.className = "input";
  pwInput.type = "password";
  pwInput.autocomplete = "new-password";
  pwInput.placeholder = "leave blank for anyone with the link";
  const pwEye = document.createElement("button");
  pwEye.type = "button";
  pwEye.className = "pw-toggle";
  pwEye.title = "show password";
  pwEye.appendChild(iconEl("eye"));
  pwEye.addEventListener("click", () => {
    const showing = pwInput.type === "text";
    pwInput.type = showing ? "password" : "text";
    pwEye.replaceChildren(iconEl(showing ? "eye" : "eyeSlash"));
  });
  pwField.append(pwInput, pwEye);
  pwWrap.append(pwLabel, pwField);

  const submitBtn = document.createElement("button");
  submitBtn.type = "submit";
  submitBtn.className = "btn btn-primary";
  submitBtn.textContent = "publish doc";

  footer.append(pwWrap, submitBtn);

  const errEl = document.createElement("p");
  errEl.className = "form-error";
  errEl.hidden = true;

  const doPublish = async () => {
    errEl.hidden = true;
    const text = textarea.value;
    if (!text.trim()) {
      errEl.textContent = "write or paste something first";
      errEl.hidden = false;
      return;
    }
    submitBtn.disabled = true;
    submitBtn.textContent = "publishing...";
    const res = await publishDoc({
      title: titleInput.value.trim(),
      content: text,
      kind,
      password: pwInput.value.trim(),
    });
    if (!res.ok) {
      submitBtn.disabled = false;
      submitBtn.textContent = "publish doc";
      errEl.textContent = res.error;
      errEl.hidden = false;
      return;
    }
    recordLocalOpen({
      fileName: res.doc.fileName,
      title: res.doc.title,
      hasPassword: res.doc.hasPassword,
      openThreads: 0,
      author: authUser?.user ?? null,
    });
    toggleLocalSaved({
      fileName: res.doc.fileName,
      title: res.doc.title,
      saved: true,
      hasPassword: res.doc.hasPassword,
    });
    serverLibrary = await fetchLibrary();
    justPublishedBanner = { fileName: res.doc.fileName, hasPassword: res.doc.hasPassword };
    navigate(`/${encodeURIComponent(res.doc.fileName)}`);
  };

  card.addEventListener("submit", (e) => {
    e.preventDefault();
    void doPublish();
  });

  textarea.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void doPublish();
    }
  });

  card.append(titleField, toolbar, textarea, previewBox, footer, errEl);
  wrap.append(head, card);
  appEl.replaceChildren(topbar, wrap);
  textarea.focus();
}

// =========================================================================
// DOCUMENT VIEW (/<fileName>)
// =========================================================================

async function renderDocRoute(fileName: string): Promise<void> {
  clearSelectionPopover();
  draftAnchor = null;
  activeThreadId = null;
  hoverThreadId = null;
  replyOpenFor = null;
  mobileDrawerOpen = false;
  showResolved = false;

  document.title = `${fileName} · docs`;
  const loading = document.createElement("div");
  loading.className = "center-card";
  loading.innerHTML = "<p style='margin:0;color:var(--ink-muted)'>loading doc...</p>";
  appEl.replaceChildren(buildTopbar({ backHome: true }), loading);

  const result = await fetchDoc(fileName);
  if (result.ok) {
    openLoadedDoc(result.file, result.threads);
    return;
  }

  if (result.kind === "password_required") {
    renderPasswordGate(fileName, result.error);
    return;
  }

  const card = document.createElement("main");
  card.className = "center-card";
  const icoBox = document.createElement("div");
  icoBox.className = "center-card-icon";
  icoBox.appendChild(iconEl("fileText"));
  const h2 = document.createElement("h2");
  h2.textContent = result.kind === "not_found" ? "doc not found" : "can't open this file here";
  const p = document.createElement("p");
  p.textContent = result.error;
  card.append(icoBox, h2, p);

  const row = document.createElement("div");
  row.style.display = "flex";
  row.style.gap = "8px";
  const homeLink = document.createElement("a");
  homeLink.className = "btn";
  homeLink.href = "/";
  homeLink.textContent = "back to docs";
  homeLink.addEventListener("click", (e) => {
    e.preventDefault();
    navigate("/");
  });
  row.appendChild(homeLink);

  if (result.kind === "unsupported" && result.rawUrl) {
    const raw = document.createElement("a");
    raw.className = "btn btn-primary";
    raw.href = result.rawUrl;
    raw.target = "_blank";
    raw.rel = "noopener noreferrer";
    raw.textContent = "open raw file";
    row.appendChild(raw);
  }
  card.appendChild(row);
  appEl.replaceChildren(buildTopbar({ backHome: true }), card);
}

function renderPasswordGate(fileName: string, initialMsg?: string): void {
  document.title = `locked · ${fileName}`;
  const card = document.createElement("main");
  card.className = "center-card";

  const icoBox = document.createElement("div");
  icoBox.className = "center-card-icon";
  icoBox.appendChild(iconEl("lock"));

  const h2 = document.createElement("h2");
  h2.textContent = "password required";

  const p = document.createElement("p");
  p.append(
    document.createTextNode("enter the password to read and comment on "),
    Object.assign(document.createElement("span"), { className: "mono", textContent: fileName }),
  );

  const form = document.createElement("form");
  form.style.display = "flex";
  form.style.flexDirection = "column";
  form.style.gap = "10px";

  const pwField = document.createElement("div");
  pwField.className = "pw-field";
  const input = document.createElement("input");
  input.className = "input";
  input.type = "password";
  input.placeholder = "password";
  input.autocomplete = "current-password";
  const eyeBtn = document.createElement("button");
  eyeBtn.type = "button";
  eyeBtn.className = "pw-toggle";
  eyeBtn.title = "show password";
  eyeBtn.appendChild(iconEl("eye"));
  eyeBtn.addEventListener("click", () => {
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    eyeBtn.replaceChildren(iconEl(showing ? "eye" : "eyeSlash"));
  });
  pwField.append(input, eyeBtn);

  const btn = document.createElement("button");
  btn.type = "submit";
  btn.className = "btn btn-primary";
  btn.textContent = "unlock";

  const err = document.createElement("p");
  err.className = "form-error";
  if (initialMsg && /expired/i.test(initialMsg)) {
    err.textContent = initialMsg;
  } else {
    err.hidden = true;
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const pw = input.value;
    if (!pw) {
      err.textContent = "enter the password first";
      err.hidden = false;
      return;
    }
    err.hidden = true;
    btn.disabled = true;
    btn.textContent = "unlocking...";
    const res = await unlockDoc(fileName, pw);
    if (!res.ok) {
      btn.disabled = false;
      btn.textContent = "unlock";
      err.textContent = res.error;
      err.hidden = false;
      input.select();
      return;
    }
    openLoadedDoc(res.file, res.threads);
  });

  form.append(pwField, btn, err);
  card.append(icoBox, h2, p, form);
  appEl.replaceChildren(buildTopbar({ backHome: true }), card);
  input.focus();
}

function openLoadedDoc(file: DocFile, threads: ThreadItem[]): void {
  currentFile = file;
  currentThreads = threads;
  document.title = `${file.title} · docs`;

  const openCount = threads.filter((t) => !t.resolved).length;
  recordLocalOpen({
    fileName: file.fileName,
    title: file.title,
    hasPassword: file.passwordProtected,
    openThreads: openCount,
    author: file.author,
  });
  if (authUser) {
    void syncServerOpen(file.fileName, file.title).then(async () => {
      serverLibrary = await fetchLibrary();
    });
  }

  renderReader();
}

function renderReader(): void {
  const file = currentFile;
  if (!file) return;

  const sep = document.createElement("span");
  sep.className = "sep";
  sep.textContent = "/";

  const titleSpan = document.createElement("span");
  titleSpan.className = "doc-bar-title";
  titleSpan.textContent = file.title;

  const leftExtra: HTMLElement[] = [sep, titleSpan];
  if (file.passwordProtected) {
    const lockBtn = document.createElement("button");
    lockBtn.type = "button";
    lockBtn.className = "btn btn-ghost btn-sm";
    lockBtn.title = "lock this doc again";
    lockBtn.append(
      iconEl("lock"),
      Object.assign(document.createElement("span"), {
        className: "btn-label-hide-sm",
        textContent: "lock",
      }),
    );
    lockBtn.addEventListener("click", async () => {
      await lockDoc(file.fileName);
      currentFile = null;
      renderPasswordGate(file.fileName);
    });
    leftExtra.push(lockBtn);
  }

  // Right actions
  const rightExtra: HTMLElement[] = [];

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  const updateSaveBtn = () => {
    const savedNow = isDocSaved(file.fileName);
    saveBtn.className = `btn btn-sm${savedNow ? " btn-saved" : ""}`;
    saveBtn.replaceChildren(
      iconEl(savedNow ? "bookmarkFill" : "bookmark"),
      Object.assign(document.createElement("span"), {
        className: "btn-label-hide-sm",
        textContent: savedNow ? "saved" : "save",
      }),
    );
  };
  updateSaveBtn();
  saveBtn.addEventListener("click", async () => {
    await handleToggleSave(file.fileName, file.title, file.passwordProtected);
    updateSaveBtn();
  });
  rightExtra.push(saveBtn);

  const copyLinkBtn = document.createElement("button");
  copyLinkBtn.type = "button";
  copyLinkBtn.className = "btn btn-sm";
  copyLinkBtn.append(
    iconEl("linkSimple"),
    Object.assign(document.createElement("span"), {
      className: "btn-label-hide-sm",
      textContent: "copy link",
    }),
  );
  copyLinkBtn.addEventListener("click", () => {
    void copyText(`${window.location.origin}/${encodeURIComponent(file.fileName)}`, "link copied");
  });
  rightExtra.push(copyLinkBtn);

  if (currentThreads.some((t) => !t.resolved)) {
    const copyNotesBtn = document.createElement("button");
    copyNotesBtn.type = "button";
    copyNotesBtn.className = "btn btn-sm";
    copyNotesBtn.title = "copy open comments as markdown";
    copyNotesBtn.append(
      iconEl("copy"),
      Object.assign(document.createElement("span"), {
        className: "btn-label-hide-sm",
        textContent: "copy notes",
      }),
    );
    copyNotesBtn.addEventListener("click", async () => {
      const md = await fetchExportMarkdown(file.fileName);
      if (md) void copyText(md, "comments copied as markdown");
      else showToast("could not export comments");
    });
    rightExtra.push(copyNotesBtn);
  }

  const topbar = buildTopbar({ backHome: true, leftExtra, rightExtra });

  const frag = document.createDocumentFragment();
  frag.appendChild(topbar);

  // Just-published banner
  if (justPublishedBanner && justPublishedBanner.fileName === file.fileName) {
    const banner = document.createElement("div");
    banner.className = "banner";
    const inner = document.createElement("div");
    inner.className = "banner-inner";
    const msg = document.createElement("span");
    msg.textContent = justPublishedBanner.hasPassword
      ? "published and locked with your password. share the link and password to let someone read and comment."
      : "published. send the link to let someone read and leave margin comments.";
    const actions = document.createElement("div");
    actions.style.display = "flex";
    actions.style.gap = "6px";
    const cBtn = document.createElement("button");
    cBtn.type = "button";
    cBtn.className = "btn btn-primary btn-sm";
    cBtn.append(iconEl("linkSimple"), document.createTextNode("copy share link"));
    cBtn.addEventListener("click", () => {
      void copyText(
        `${window.location.origin}/${encodeURIComponent(file.fileName)}`,
        "share link copied",
      );
    });
    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "btn btn-ghost btn-icon";
    dismissBtn.appendChild(iconEl("x"));
    dismissBtn.addEventListener("click", () => {
      justPublishedBanner = null;
      banner.remove();
    });
    actions.append(cBtn, dismissBtn);
    inner.append(msg, actions);
    banner.appendChild(inner);
    frag.appendChild(banner);
  }

  // Main two-column shell
  const shell = document.createElement("div");
  shell.className = "reader-shell";

  const docCol = document.createElement("div");
  docCol.className = "doc-column";

  const metaStrip = document.createElement("div");
  metaStrip.className = "doc-meta-strip";
  const metaLeft = document.createElement("div");
  metaLeft.className = "doc-meta-left";
  const fnEl = document.createElement("span");
  fnEl.className = "mono";
  fnEl.textContent = file.fileName;
  metaLeft.appendChild(fnEl);
  if (file.author) {
    const by = document.createElement("span");
    by.textContent = `by ${file.author}`;
    metaLeft.appendChild(by);
  }
  if (file.passwordProtected) {
    const locked = document.createElement("span");
    locked.className = "pill";
    locked.append(iconEl("lock"), document.createTextNode("password locked"));
    metaLeft.appendChild(locked);
  }
  if (!file.passwordProtected) {
    const rawLink = document.createElement("a");
    rawLink.href = file.rawUrl;
    rawLink.target = "_blank";
    rawLink.rel = "noopener noreferrer";
    rawLink.textContent = "raw";
    metaLeft.appendChild(rawLink);
  }

  const hint = document.createElement("span");
  hint.className = "doc-hint";
  const openCount = currentThreads.filter((t) => !t.resolved).length;
  hint.textContent =
    openCount === 0
      ? "highlight any text to comment"
      : `${openCount} ${openCount === 1 ? "comment" : "comments"}`;

  metaStrip.append(metaLeft, hint);

  // Document body
  const article = document.createElement("article");
  if (file.kind === "markdown" && file.html !== null) {
    article.className = "prose";
    article.innerHTML = file.html;
  } else {
    article.className = "plain-doc";
    const lines = file.raw.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const row = document.createElement("div");
      row.className = "plain-line";
      const ln = document.createElement("span");
      ln.className = "plain-ln";
      ln.setAttribute("data-no-anchor", "1");
      ln.textContent = String(i + 1);
      const lc = document.createElement("span");
      lc.className = "plain-lc";
      lc.textContent = i < lines.length - 1 ? `${lines[i]}\n` : lines[i]!;
      row.append(ln, lc);
      article.appendChild(row);
    }
  }
  docArticleEl = article;

  article.addEventListener("mouseup", () => {
    window.setTimeout(checkTextSelection, 10);
  });
  article.addEventListener("touchend", () => {
    window.setTimeout(checkTextSelection, 80);
  });

  article.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    const mark = target?.closest("mark.hl") as HTMLElement | null;
    if (!mark) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    const ids = (mark.dataset.threads ?? "").split(",").filter(Boolean);
    const first = ids.find((id) => id !== "__draft__");
    if (!first) return;
    activeThreadId = first;
    if (window.innerWidth <= 1040) {
      mobileDrawerOpen = true;
    }
    refreshHighlightsAndRail();
    renderMobileDrawer();
  });

  article.addEventListener("mouseover", (e) => {
    const mark = (e.target as HTMLElement | null)?.closest("mark.hl") as HTMLElement | null;
    const id = mark?.dataset.threads?.split(",")[0] ?? null;
    const nextHover = id && id !== "__draft__" ? id : null;
    if (nextHover !== hoverThreadId) {
      hoverThreadId = nextHover;
      updateHoverClasses();
    }
  });
  article.addEventListener("mouseout", (e) => {
    const related = e.relatedTarget as HTMLElement | null;
    if (!related?.closest("mark.hl") && hoverThreadId !== null) {
      hoverThreadId = null;
      updateHoverClasses();
    }
  });

  docCol.append(metaStrip, article);

  // Margin rail (desktop)
  const rail = document.createElement("aside");
  rail.className = "margin-rail";

  const railControls = document.createElement("div");
  railControls.className = "rail-controls";
  const resolvedCount = currentThreads.filter((t) => t.resolved).length;
  const railSummary = document.createElement("span");
  railSummary.textContent =
    openCount === 0 && resolvedCount === 0
      ? "margin notes"
      : `${openCount} open${resolvedCount > 0 ? ` · ${resolvedCount} resolved` : ""}`;
  railControls.appendChild(railSummary);

  if (resolvedCount > 0) {
    const toggleResolvedBtn = document.createElement("button");
    toggleResolvedBtn.type = "button";
    toggleResolvedBtn.className = "btn btn-ghost btn-sm";
    toggleResolvedBtn.textContent = showResolved ? "hide resolved" : "show resolved";
    toggleResolvedBtn.addEventListener("click", () => {
      showResolved = !showResolved;
      renderReader();
    });
    railControls.appendChild(toggleResolvedBtn);
  }

  const railCanvas = document.createElement("div");
  railCanvas.className = "rail-canvas";
  railCanvasEl = railCanvas;

  rail.append(railControls, railCanvas);
  shell.append(docCol, rail);
  frag.appendChild(shell);

  // Mobile floating comments button
  const fab = document.createElement("button");
  fab.type = "button";
  fab.className = "mobile-fab";
  fab.append(
    iconEl("chatText"),
    document.createTextNode(openCount > 0 ? `comments (${openCount})` : "comments"),
  );
  fab.addEventListener("click", () => {
    mobileDrawerOpen = true;
    renderMobileDrawer();
  });
  frag.appendChild(fab);

  appEl.replaceChildren(frag);
  refreshHighlightsAndRail();
  renderMobileDrawer();
}

function visibleThreads(): ThreadItem[] {
  return currentThreads.filter((t) => showResolved || !t.resolved);
}

function refreshHighlightsAndRail(): void {
  if (!docArticleEl || !currentFile) return;

  const fullText = getFullText(docArticleEl);
  const spans: Array<{ id: string; start: number; end: number; isDraft?: boolean }> = [];

  for (const t of visibleThreads()) {
    const resolved = resolveTextOffset(fullText, t.anchor);
    if (resolved) {
      spans.push({ id: t.id, start: resolved.start, end: resolved.end });
    }
  }
  if (draftAnchor) {
    const resolved = resolveTextOffset(fullText, draftAnchor);
    if (resolved) {
      spans.push({ id: "__draft__", start: resolved.start, end: resolved.end, isDraft: true });
    }
  }

  firstMarkMap = applyHighlights(docArticleEl, spans, activeThreadId, hoverThreadId);
  renderRailCards();
}

function updateHoverClasses(): void {
  if (!docArticleEl) return;
  for (const mark of docArticleEl.querySelectorAll("mark.hl")) {
    const ids = (mark.getAttribute("data-threads") ?? "").split(",");
    mark.classList.toggle("hl-hover", Boolean(hoverThreadId && ids.includes(hoverThreadId)));
  }
}

function buildDraftCard(anchor: Anchor): HTMLElement {
  const card = document.createElement("div");
  card.className = "thread-card active";
  card.dataset.cardId = "__draft__";

  const quote = document.createElement("div");
  quote.className = "thread-quote";
  quote.textContent = `"${anchor.exact.replace(/\s+/g, " ").trim()}"`;

  const form = document.createElement("form");
  form.className = "draft-form";

  const nameInput = document.createElement("input");
  nameInput.className = "input";
  nameInput.type = "text";
  nameInput.placeholder = "your name";
  nameInput.value = defaultAuthorName();
  if (authUser) {
    nameInput.hidden = true;
  }

  const bodyInput = document.createElement("textarea");
  bodyInput.className = "textarea";
  bodyInput.placeholder = "add a margin comment...";

  const errEl = document.createElement("p");
  errEl.className = "form-error";
  errEl.hidden = true;

  const row = document.createElement("div");
  row.className = "form-row";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "btn btn-ghost btn-sm";
  cancelBtn.textContent = "cancel";
  cancelBtn.addEventListener("click", () => {
    draftAnchor = null;
    refreshHighlightsAndRail();
    renderMobileDrawer();
  });

  const postBtn = document.createElement("button");
  postBtn.type = "submit";
  postBtn.className = "btn btn-primary btn-sm";
  postBtn.textContent = "comment";
  row.append(cancelBtn, postBtn);

  const doPost = async () => {
    if (!currentFile) return;
    const author = (authUser ? authUser.name || authUser.user : nameInput.value).trim();
    const body = bodyInput.value.trim();
    if (!author) {
      errEl.textContent = "enter your name";
      errEl.hidden = false;
      nameInput.focus();
      return;
    }
    if (!body) {
      errEl.textContent = "write a comment first";
      errEl.hidden = false;
      bodyInput.focus();
      return;
    }
    if (!authUser) setSavedDisplayName(author);

    postBtn.disabled = true;
    postBtn.textContent = "posting...";
    const res = await createThread({
      fileName: currentFile.fileName,
      anchor,
      author,
      body,
      authenticated: Boolean(authUser),
    });
    if (!res.ok) {
      postBtn.disabled = false;
      postBtn.textContent = "comment";
      errEl.textContent = res.error;
      errEl.hidden = false;
      if (res.passwordRequired) {
        renderPasswordGate(currentFile.fileName, res.error);
      }
      return;
    }

    currentThreads = [...currentThreads, res.thread];
    draftAnchor = null;
    activeThreadId = res.thread.id;
    renderReader();
  };

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    void doPost();
  });
  bodyInput.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void doPost();
    } else if (e.key === "Escape") {
      draftAnchor = null;
      refreshHighlightsAndRail();
      renderMobileDrawer();
    }
  });

  form.append(nameInput, bodyInput, errEl, row);
  card.append(quote, form);
  window.setTimeout(() => {
    if (!authUser && !nameInput.value.trim()) nameInput.focus();
    else bodyInput.focus();
  }, 20);
  return card;
}

function buildThreadCard(thread: ThreadItem): HTMLElement {
  const card = document.createElement("div");
  const isActive = activeThreadId === thread.id;
  card.className = `thread-card${isActive ? " active" : ""}${thread.resolved ? " resolved" : ""}`;
  card.dataset.cardId = thread.id;

  card.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("button, input, textarea, form")) return;
    if (activeThreadId !== thread.id) {
      activeThreadId = thread.id;
      refreshHighlightsAndRail();
      firstMarkMap.get(thread.id)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  });
  card.addEventListener("mouseenter", () => {
    hoverThreadId = thread.id;
    updateHoverClasses();
  });
  card.addEventListener("mouseleave", () => {
    if (hoverThreadId === thread.id) {
      hoverThreadId = null;
      updateHoverClasses();
    }
  });

  const quote = document.createElement("div");
  quote.className = "thread-quote";
  quote.textContent = `"${thread.anchor.exact.replace(/\s+/g, " ").trim()}"`;
  card.appendChild(quote);

  const list = document.createElement("div");
  list.className = "comment-list";

  for (const c of thread.comments) {
    const item = document.createElement("div");
    item.className = "comment-item";
    const head = document.createElement("div");
    head.className = "comment-head";

    const left = document.createElement("div");
    left.style.display = "flex";
    left.style.alignItems = "center";
    left.style.gap = "6px";
    const author = document.createElement("span");
    author.className = "comment-author";
    author.textContent = c.author;
    const time = document.createElement("span");
    time.className = "comment-time";
    time.textContent = relTime(c.createdAt);
    left.append(author, time);
    head.appendChild(left);

    const canDeleteComment =
      Boolean(authUser) &&
      (authUser!.isAdmin ||
        c.authorUser === authUser!.user ||
        currentFile?.author === authUser!.user);
    if (canDeleteComment && thread.comments.length > 1) {
      const delC = document.createElement("button");
      delC.type = "button";
      delC.className = "btn btn-ghost btn-danger";
      delC.style.height = "22px";
      delC.style.padding = "0 4px";
      delC.title = "delete comment";
      delC.appendChild(iconEl("trash"));
      delC.addEventListener("click", async () => {
        const res = await deleteComment(c.id);
        if (!res.ok) {
          showToast(res.error ?? "could not delete comment");
          return;
        }
        if (res.deletedThread) {
          currentThreads = currentThreads.filter((t) => t.id !== thread.id);
        } else {
          currentThreads = currentThreads.map((t) =>
            t.id === thread.id ? { ...t, comments: t.comments.filter((x) => x.id !== c.id) } : t,
          );
        }
        renderReader();
      });
      head.appendChild(delC);
    }

    const body = document.createElement("div");
    body.className = "comment-body";
    body.textContent = c.body;
    item.append(head, body);
    list.appendChild(item);
  }
  card.appendChild(list);

  // Reply box (when replyOpenFor === thread.id)
  if (replyOpenFor === thread.id) {
    const form = document.createElement("form");
    form.className = "reply-form";

    const nameInput = document.createElement("input");
    nameInput.className = "input";
    nameInput.type = "text";
    nameInput.placeholder = "your name";
    nameInput.value = defaultAuthorName();
    if (authUser) nameInput.hidden = true;

    const bodyInput = document.createElement("textarea");
    bodyInput.className = "textarea";
    bodyInput.placeholder = "write a reply...";

    const row = document.createElement("div");
    row.className = "form-row";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "btn btn-ghost btn-sm";
    cancel.textContent = "cancel";
    cancel.addEventListener("click", () => {
      replyOpenFor = null;
      renderRailCards();
      renderMobileDrawer();
    });
    const send = document.createElement("button");
    send.type = "submit";
    send.className = "btn btn-primary btn-sm";
    send.textContent = "reply";
    row.append(cancel, send);

    const doReply = async () => {
      const author = (authUser ? authUser.name || authUser.user : nameInput.value).trim();
      const body = bodyInput.value.trim();
      if (!author || !body) {
        showToast(!author ? "enter your name" : "write a reply first");
        return;
      }
      if (!authUser) setSavedDisplayName(author);
      send.disabled = true;
      const res = await postReply({
        threadId: thread.id,
        author,
        body,
        authenticated: Boolean(authUser),
      });
      if (!res.ok) {
        send.disabled = false;
        showToast(res.error);
        return;
      }
      currentThreads = currentThreads.map((t) =>
        t.id === thread.id ? { ...t, comments: [...t.comments, res.comment] } : t,
      );
      replyOpenFor = null;
      renderRailCards();
      renderMobileDrawer();
    };

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void doReply();
    });
    bodyInput.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        void doReply();
      } else if (e.key === "Escape") {
        replyOpenFor = null;
        renderRailCards();
        renderMobileDrawer();
      }
    });

    form.append(nameInput, bodyInput, row);
    card.appendChild(form);
    window.setTimeout(() => {
      if (!authUser && !nameInput.value.trim()) nameInput.focus();
      else bodyInput.focus();
    }, 20);
  }

  // Footer actions
  const actions = document.createElement("div");
  actions.className = "thread-actions";
  const left = document.createElement("div");
  left.className = "thread-actions-left";
  const right = document.createElement("div");
  right.className = "thread-actions-right";

  if (replyOpenFor !== thread.id) {
    const replyBtn = document.createElement("button");
    replyBtn.type = "button";
    replyBtn.className = "btn btn-ghost btn-sm";
    replyBtn.textContent = "reply";
    replyBtn.addEventListener("click", () => {
      activeThreadId = thread.id;
      replyOpenFor = thread.id;
      refreshHighlightsAndRail();
      renderMobileDrawer();
    });
    left.appendChild(replyBtn);
  }

  const resolveBtn = document.createElement("button");
  resolveBtn.type = "button";
  resolveBtn.className = "btn btn-ghost btn-sm";
  resolveBtn.append(
    iconEl("check"),
    document.createTextNode(thread.resolved ? "reopen" : "resolve"),
  );
  resolveBtn.addEventListener("click", async () => {
    const res = await setThreadResolved(thread.id, !thread.resolved);
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    currentThreads = currentThreads.map((t) => (t.id === thread.id ? res.thread : t));
    if (res.thread.resolved && activeThreadId === thread.id) activeThreadId = null;
    renderReader();
  });
  right.appendChild(resolveBtn);

  const canDeleteThread =
    Boolean(authUser) &&
    (authUser!.isAdmin ||
      thread.comments[0]?.authorUser === authUser!.user ||
      currentFile?.author === authUser!.user);
  if (canDeleteThread) {
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-ghost btn-sm btn-danger";
    delBtn.title = "delete thread";
    delBtn.appendChild(iconEl("trash"));
    delBtn.addEventListener("click", async () => {
      const res = await deleteThread(thread.id);
      if (!res.ok) {
        showToast(res.error ?? "could not delete thread");
        return;
      }
      currentThreads = currentThreads.filter((t) => t.id !== thread.id);
      if (activeThreadId === thread.id) activeThreadId = null;
      renderReader();
    });
    right.appendChild(delBtn);
  }

  actions.append(left, right);
  card.appendChild(actions);
  return card;
}

function renderRailCards(): void {
  if (!railCanvasEl || !docArticleEl) return;
  const prevTops = new Map<string, number>();
  for (const child of railCanvasEl.children) {
    const el = child as HTMLElement;
    const id = el.dataset.cardId;
    const y = Number(el.dataset.y);
    if (id && Number.isFinite(y)) prevTops.set(id, y);
  }

  const threads = visibleThreads();
  const cards: HTMLElement[] = [];

  if (draftAnchor) {
    cards.push(buildDraftCard(draftAnchor));
  }
  for (const t of threads) {
    cards.push(buildThreadCard(t));
  }

  railCanvasEl.replaceChildren(...cards);
  positionRailCards(prevTops);
}

function positionRailCards(prevTops?: Map<string, number>): void {
  if (!railCanvasEl || !docArticleEl) return;
  const railRect = railCanvasEl.getBoundingClientRect();
  const inputs: Array<{ id: string; targetTop: number; height: number; el: HTMLElement }> = [];

  for (const child of railCanvasEl.children) {
    const el = child as HTMLElement;
    const id = el.dataset.cardId;
    if (!id) continue;
    const mark = firstMarkMap.get(id);
    const targetTop = mark ? mark.getBoundingClientRect().top - railRect.top : 0;
    inputs.push({ id, targetTop, height: el.offsetHeight || 110, el });
  }

  const focusId = draftAnchor ? "__draft__" : activeThreadId;
  const pos = computeRailPositions(inputs, focusId, 12);
  let maxBottom = 240;

  // Position new cards instantaneously in place; animate only cards that moved from a previous y.
  const animated: Array<{ el: HTMLElement; y: number }> = [];
  for (const item of inputs) {
    const y = pos.get(item.id) ?? 0;
    const prevY = prevTops?.get(item.id);
    item.el.dataset.y = String(y);
    if (prevY !== undefined && prevY !== y) {
      item.el.style.transition = "none";
      item.el.style.transform = `translateY(${prevY}px)`;
      animated.push({ el: item.el, y });
    } else {
      item.el.style.transition = "none";
      item.el.style.transform = `translateY(${y}px)`;
    }
    maxBottom = Math.max(maxBottom, y + item.height + 24);
  }
  railCanvasEl.style.minHeight = `${maxBottom}px`;

  // Flush layout so initial positions paint immediately, then re-enable transitions.
  void railCanvasEl.offsetHeight;
  for (const item of inputs) {
    item.el.style.transition = "";
  }
  for (const move of animated) {
    move.el.style.transform = `translateY(${move.y}px)`;
  }
}

function renderMobileDrawer(): void {
  for (const existing of document.querySelectorAll(".drawer-backdrop")) {
    existing.remove();
  }
  if (!mobileDrawerOpen || !currentFile) return;

  const backdrop = document.createElement("div");
  backdrop.className = "drawer-backdrop";
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) {
      mobileDrawerOpen = false;
      renderMobileDrawer();
    }
  });

  const sheet = document.createElement("div");
  sheet.className = "drawer-sheet";

  const head = document.createElement("div");
  head.className = "drawer-head";
  const title = document.createElement("span");
  const openCount = currentThreads.filter((t) => !t.resolved).length;
  title.textContent = `comments (${openCount})`;
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "btn btn-ghost btn-icon";
  closeBtn.appendChild(iconEl("x"));
  closeBtn.addEventListener("click", () => {
    mobileDrawerOpen = false;
    renderMobileDrawer();
  });
  head.append(title, closeBtn);

  const body = document.createElement("div");
  body.className = "drawer-body";
  const threads = visibleThreads();

  if (draftAnchor) {
    body.appendChild(buildDraftCard(draftAnchor));
  }
  if (threads.length === 0 && !draftAnchor) {
    const empty = document.createElement("div");
    empty.className = "empty-box";
    empty.textContent = "no comments yet. highlight any text in the doc to add one.";
    body.appendChild(empty);
  } else {
    for (const t of threads) {
      const c = buildThreadCard(t);
      body.appendChild(c);
      if (t.id === activeThreadId) {
        window.setTimeout(() => c.scrollIntoView({ block: "nearest" }), 30);
      }
    }
  }

  sheet.append(head, body);
  backdrop.appendChild(sheet);
  document.body.appendChild(backdrop);
}

// =========================================================================
// SELECTION POPOVER
// =========================================================================

function clearSelectionPopover(): void {
  if (selPopoverEl) {
    selPopoverEl.remove();
    selPopoverEl = null;
  }
  pendingSelection = null;
}

function checkTextSelection(): void {
  if (!docArticleEl || !currentFile) {
    clearSelectionPopover();
    return;
  }
  const sel = window.getSelection();
  const found = getSelectionAnchor(docArticleEl, sel);
  if (!found) {
    clearSelectionPopover();
    return;
  }
  pendingSelection = found;

  if (!selPopoverEl) {
    selPopoverEl = document.createElement("button");
    selPopoverEl.type = "button";
    selPopoverEl.className = "sel-popover";
    selPopoverEl.append(iconEl("chatText"), document.createTextNode("comment"));
    selPopoverEl.addEventListener("mousedown", (e) => {
      // Keep selection intact until click fires
      e.preventDefault();
    });
    selPopoverEl.addEventListener("click", () => {
      if (!pendingSelection) return;
      draftAnchor = pendingSelection.anchor;
      activeThreadId = null;
      replyOpenFor = null;
      window.getSelection()?.removeAllRanges();
      clearSelectionPopover();
      if (window.innerWidth <= 1040) {
        mobileDrawerOpen = true;
      }
      refreshHighlightsAndRail();
      renderMobileDrawer();
    });
    document.body.appendChild(selPopoverEl);
  }

  const left = Math.min(
    Math.max(found.rect.left + found.rect.width / 2, 70),
    window.innerWidth - 70,
  );
  const top = Math.max(found.rect.top - 8, 56);
  selPopoverEl.style.left = `${left}px`;
  selPopoverEl.style.top = `${top}px`;
}

// =========================================================================
// BOOT & GLOBAL LISTENERS
// =========================================================================

window.addEventListener("popstate", () => {
  void renderCurrentRoute();
});

window.addEventListener("resize", () => {
  if (currentFile) positionRailCards();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (selPopoverEl) clearSelectionPopover();
    if (mobileDrawerOpen) {
      mobileDrawerOpen = false;
      renderMobileDrawer();
    }
  }
});

document.addEventListener("mousedown", (e) => {
  const target = e.target as HTMLElement | null;
  if (selPopoverEl && target !== selPopoverEl && !selPopoverEl.contains(target)) {
    window.setTimeout(checkTextSelection, 30);
  }
});

async function renderCurrentRoute(): Promise<void> {
  const route = parseRoute();
  if (route.kind === "home") {
    if (authUser) {
      serverLibrary = await fetchLibrary();
    }
    renderHome();
    return;
  }
  if (route.kind === "new") {
    renderNewDoc();
    return;
  }
  await renderDocRoute(route.fileName);
}

async function boot(): Promise<void> {
  const [cfg, me] = await Promise.all([fetchConfig(), probeAuth()]);
  config = cfg;
  authUser = me;
  if (authUser) {
    serverLibrary = await fetchLibrary();
  }
  await renderCurrentRoute();
}

void boot();
