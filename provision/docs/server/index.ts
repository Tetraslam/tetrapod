import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createDocsServer } from "./app";

const PORT = Number(process.env.DOCS_PORT || "3205");
const HOSTNAME = process.env.DOCS_HOSTNAME || "127.0.0.1";
const DATA_DIR = process.env.DOCS_DATA_DIR || "/opt/tetrapod/docs";
const WEB_DIR = process.env.DOCS_WEB_DIR || join(import.meta.dir, "../web/dist");
const ZIPLINE_URL = process.env.ZIPLINE_URL || "http://127.0.0.1:3200";
const ZIPLINE_PUBLIC_URL = process.env.ZIPLINE_PUBLIC_URL || "https://i.tetraslam.world";
const ZIPLINE_TOKEN = process.env.ZIPLINE_TOKEN || "";
const DOCS_PUBLIC_URL = process.env.DOCS_PUBLIC_URL || "https://doc.tetraslam.world";
const AUTHELIA_URL = process.env.AUTHELIA_URL || "https://auth.tetraslam.world";

mkdirSync(DATA_DIR, { recursive: true });

const { server } = createDocsServer({
  port: PORT,
  hostname: HOSTNAME,
  dbPath: join(DATA_DIR, "docs.db"),
  webDir: WEB_DIR,
  ziplineUrl: ZIPLINE_URL,
  ziplinePublicUrl: ZIPLINE_PUBLIC_URL,
  ziplineToken: ZIPLINE_TOKEN,
  docsPublicUrl: DOCS_PUBLIC_URL,
  autheliaUrl: AUTHELIA_URL,
});

console.log(`tetrapod-docs listening on http://${server.hostname}:${server.port}`);
