import { defineConfig } from "vite";

const apiTarget = process.env.DOCS_API_ORIGIN || "http://127.0.0.1:3205";

export default defineConfig({
  build: { outDir: "dist", emptyOutDir: true, target: "es2022" },
  server: {
    proxy: {
      "/api": { target: apiTarget, changeOrigin: true },
      "/health": { target: apiTarget, changeOrigin: true },
    },
  },
});
