import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { build, defineConfig } from "vite";

const rootDir = fileURLToPath(new URL(".", import.meta.url));
const outDir = resolve(rootDir, "../../dist/extension");
let contentScriptOutDir = outDir;

export default defineConfig({
  plugins: [{
    name: "manifest-content-script",
    configResolved(config) {
      contentScriptOutDir = resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      // Manifest content scripts execute as classic scripts, so bundle their
      // dependencies into one IIFE instead of sharing ESM chunks with the worker.
      await build({
        configFile: false,
        publicDir: false,
        build: {
          outDir: contentScriptOutDir,
          emptyOutDir: false,
          lib: {
            entry: resolve(rootDir, "src/content-script.ts"),
            name: "JobCtrlContentScript",
            formats: ["iife"],
            fileName: () => "content-script.js",
          },
        },
      });
    },
  }],
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: {
      input: {
        background: resolve(rootDir, "src/background.ts"),
        popup: resolve(rootDir, "popup.html"),
        "posting-inspection": resolve(rootDir, "posting-inspection.html"),
      },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name].js",
        assetFileNames: "assets/[name][extname]",
      },
    },
  },
  publicDir: "public",
});
