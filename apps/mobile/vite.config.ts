import { existsSync, createReadStream } from "node:fs";
import { cp, mkdir } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const mobileRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(mobileRoot, "..", "..");
const webFontsDir = resolve(repoRoot, "apps", "web", "public", "fonts");

const FONT_MIME: Record<string, string> = {
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8",
};

/**
 * Serves the monorepo's bundled SIL OFL fonts at `/fonts/*` during dev/preview
 * and copies the bundled font assets into `dist/fonts` at build time so the
 * offline Capacitor WebView never depends on network font fetches.
 */
function powlshawBundledFontsPlugin(): Plugin {
  return {
    name: "powlshaw-bundled-fonts",
    configureServer(server) {
      server.middlewares.use("/fonts", (req, res, next) => {
        const cleanUrl = (req.url ?? "/").split("?")[0] ?? "/";
        const decoded = decodeURIComponent(cleanUrl).replace(/^\/+/, "");
        if (!decoded || decoded.includes("..") || decoded.includes("\\")) {
          next();
          return;
        }
        const filePath = join(webFontsDir, decoded);
        if (!existsSync(filePath)) {
          next();
          return;
        }
        const ext = extname(filePath).toLowerCase();
        res.setHeader("Content-Type", FONT_MIME[ext] ?? "application/octet-stream");
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        createReadStream(filePath).pipe(res);
      });
    },
    async closeBundle() {
      const outFontsDir = resolve(mobileRoot, "dist", "fonts");
      if (existsSync(webFontsDir)) {
        await mkdir(outFontsDir, { recursive: true });
        await cp(webFontsDir, outFontsDir, { recursive: true, force: true });
      }
    },
  };
}

export default defineConfig({
  root: mobileRoot,
  base: "./",
  plugins: [react(), tailwindcss(), powlshawBundledFontsPlugin()],
  resolve: {
    alias: {
      "@": resolve(mobileRoot, "src"),
      "@powlshaw/contracts": resolve(repoRoot, "packages", "contracts", "src", "index.ts"),
      "@web-styles": resolve(repoRoot, "apps", "web", "src", "styles"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 4173,
    fs: {
      allow: [repoRoot],
    },
  },
  build: {
    outDir: resolve(mobileRoot, "dist"),
    emptyOutDir: true,
    target: "es2022",
    sourcemap: false,
    rollupOptions: {
      input: {
        main: resolve(mobileRoot, "index.html"),
        sandbox: resolve(mobileRoot, "reader-sandbox.html"),
      },
    },
  },
});
