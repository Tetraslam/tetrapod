import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";

const MARKDOWN_EXTS = new Set(["md", "markdown", "mdown", "mkd", "mdx"]);

const TEXT_EXTS = new Set([
  ...MARKDOWN_EXTS,
  "txt",
  "text",
  "log",
  "csv",
  "tsv",
  "json",
  "jsonl",
  "yaml",
  "yml",
  "toml",
  "ini",
  "conf",
  "cfg",
  "env",
  "xml",
  "html",
  "htm",
  "css",
  "scss",
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "mts",
  "cts",
  "tsx",
  "py",
  "rs",
  "go",
  "c",
  "h",
  "cc",
  "cpp",
  "hpp",
  "java",
  "kt",
  "swift",
  "rb",
  "sh",
  "bash",
  "zsh",
  "fish",
  "sql",
  "graphql",
  "proto",
  "zig",
  "nix",
  "lua",
  "r",
  "tex",
  "typ",
  "rst",
  "org",
  "diff",
  "patch",
  "dockerfile",
  "makefile",
]);

const TEXT_MIMES = new Set([
  "application/json",
  "application/ld+json",
  "application/xml",
  "application/javascript",
  "application/x-javascript",
  "application/typescript",
  "application/x-yaml",
  "application/yaml",
  "application/toml",
  "application/x-sh",
  "application/sql",
  "application/x-tex",
]);

const sanitizeSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    code: [["className", /^language-[a-z0-9_-]+$/i]],
  },
};

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype)
  .use(rehypeSanitize, sanitizeSchema)
  .use(rehypeStringify);

export async function renderMarkdown(source: string): Promise<string> {
  const file = await processor.process(source);
  return String(file);
}

export function getExtension(fileName: string): string {
  const clean = fileName.trim().toLowerCase();
  const dot = clean.lastIndexOf(".");
  if (dot <= 0 || dot === clean.length - 1) return "";
  return clean.slice(dot + 1);
}

export function isMarkdownFile(fileName: string, contentType: string): boolean {
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime === "text/markdown" || mime === "text/x-markdown") return true;
  return MARKDOWN_EXTS.has(getExtension(fileName));
}

export function isTextSupported(fileName: string, contentType: string, sampleBytes?: Uint8Array): boolean {
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (
    mime.startsWith("image/") ||
    mime.startsWith("video/") ||
    mime.startsWith("audio/") ||
    mime === "application/pdf" ||
    mime === "application/zip" ||
    mime === "application/gzip"
  ) {
    return false;
  }

  const ext = getExtension(fileName);
  const mimeLooksText = mime.startsWith("text/") || TEXT_MIMES.has(mime);
  const extLooksText = TEXT_EXTS.has(ext);
  if (!mimeLooksText && !extLooksText) {
    return false;
  }

  // Reject binary payloads masquerading as text (NUL byte in first 8 KiB).
  if (sampleBytes) {
    const limit = Math.min(sampleBytes.length, 8192);
    for (let i = 0; i < limit; i++) {
      if (sampleBytes[i] === 0) return false;
    }
  }
  return true;
}

export function extractTitle(source: string, fallbackName: string, isMarkdown: boolean): string {
  if (isMarkdown) {
    const lines = source.split(/\r?\n/, 40);
    for (const line of lines) {
      const m = line.match(/^#\s+(.+?)\s*#*$/);
      if (m?.[1]) {
        return m[1].trim().slice(0, 180);
      }
    }
  }
  return fallbackName;
}
