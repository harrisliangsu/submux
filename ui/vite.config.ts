import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const uiDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(uiDir, "..");
const outDir = path.resolve(repoRoot, "dist/ui");

function renameHtmlToAppPlugin(): Plugin {
  return {
    name: "submux-rename-index-to-app-html",
    closeBundle() {
      const indexPath = path.join(outDir, "index.html");
      const appPath = path.join(outDir, "app.html");
      if (fs.existsSync(indexPath)) {
        fs.renameSync(indexPath, appPath);
      }
    }
  };
}

export default defineConfig({
  root: uiDir,
  plugins: [react(), viteSingleFile(), renameHtmlToAppPlugin()],
  build: {
    outDir,
    emptyOutDir: true,
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    minify: true,
    rollupOptions: {
      input: path.resolve(uiDir, "index.html")
    }
  }
});
