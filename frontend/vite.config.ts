import { defineConfig } from "vite";

// Built files go to ../web, which the Python server serves (so end users never need Node).
// `vite build --mode web` (TonyFlowCharts web, for a website: talks to Binance from the browser) goes to frontend/dist-web (a website: Cloudflare Pages builds it).
export default defineConfig(({ mode }) => ({
  base: "./",
  build: { outDir: mode === "web" ? "dist-web" : "../web", emptyOutDir: true, sourcemap: false },
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:8765" } },
}));
