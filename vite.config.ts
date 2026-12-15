import { readdirSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  define: {
    __CREST_IDS__: JSON.stringify(
      readdirSync("public/logos").filter((name) => name.endsWith(".webp")).map((name) => `t-${name.slice(0, -5)}`),
    ),
  },
  // absolute, not "./": routes are real paths now, so "./assets/…" resolved to
  // /player/assets/… on a deep link and the module 404ed with a blank page
  base: "/",
  build: { outDir: "dist", assetsDir: "assets" },
  server: {
    // the admin API runs as the real Netlify function under scripts/cms-dev-server.mjs
    // (`npm run cms` starts both); in production /api/* is the deployed function
    proxy: {
      "/api": { target: "http://localhost:8787", changeOrigin: false },
      // uploaded headshots and logos are served by the same function in production
      "/media": { target: "http://localhost:8787", changeOrigin: false },
    },
  },
});
