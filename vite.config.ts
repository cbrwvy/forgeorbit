import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { verifiedView } from "./scripts/electrobun-sdk.ts";

export default defineConfig({
  plugins: [react()],
  root: "src/mainview",
  resolve: {
    alias: {
      "electrobun/view": verifiedView(import.meta.dirname),
      "@": path.resolve(import.meta.dirname, "src/mainview"),
    },
  },
  build: {
    outDir: "../../dist",
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
