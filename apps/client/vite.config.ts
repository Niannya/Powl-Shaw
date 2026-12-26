import { existsSync, createReadStream, statSync } from "node:fs";
import { cp } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { powlshawFontCssPlugin } from "./vite-plugins/fontCss.ts";

const clientRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(clientRoot, "..", "..");
const webFontsDir = resolve(repoRoot, "apps", "web", "public", "fonts");

const FONT_MIME: Record<string, string> = {
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8",
};

function powlshawBundledFontsPlugin(): Plugin {
  return {
    name: "powlshaw-v3-bundled-fonts",
    buildStart() {
      if (!statSync(webFontsDir, { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error(`Missing source fonts directory: ${webFontsDir}`);
      }
    },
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
    async writeBundle(output) {
      const outFontsDir = resolve(output.dir ?? resolve(clientRoot, "dist"), "fonts");
      await cp(webFontsDir, outFontsDir, {
        recursive: true,
        force: true,
        // Only the server's Open Graph renderer uses this subset.
        filter: (source) => basename(source) !== "og-display-subset.ttf",
      });
    },
  };
}

const tauriDevHost = process.env.TAURI_DEV_HOST;

export default defineConfig({
  root: clientRoot,
  base: "./",
  clearScreen: false,
  envPrefix: ["VITE_", "TAURI_ENV_"],
  plugins: [
    react(),
    tailwindcss(),
    powlshawBundledFontsPlugin(),
    powlshawFontCssPlugin(resolve(repoRoot, "apps", "web", "src", "styles", "generated-fonts.css")),
  ],
  resolve: {
    alias: {
      "@": resolve(clientRoot, "src"),
      "@powlshaw/contracts": resolve(repoRoot, "packages", "contracts", "src", "index.ts"),
      "@powlshaw/reader-core": resolve(repoRoot, "packages", "reader-core", "src", "index.ts"),
      "@powlshaw/reader-foliate": resolve(
        repoRoot,
        "packages",
        "reader-foliate",
        "src",
        "index.ts",
      ),
      "@web-styles": resolve(repoRoot, "apps", "web", "src", "styles"),
    },
  },
  server: {
    host: tauriDevHost || "127.0.0.1",
    port: 1420,
    strictPort: true,
    ...(tauriDevHost
      ? {
          hmr: {
            protocol: "ws",
            host: tauriDevHost,
            port: 1421,
          },
        }
      : {}),
    fs: {
      allow: [repoRoot],
    },
  },
  build: {
    outDir: resolve(clientRoot, "dist"),
    emptyOutDir: true,
    target: process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari15",
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalizedId = id.replace(/\\/g, "/");
          if (normalizedId.includes("node_modules/react")) {
            return "react-vendor";
          }
          if (normalizedId.includes("node_modules/lucide-react")) return "lucide-vendor";
          if (normalizedId.includes("packages/contracts/src")) {
            return "contracts-vendor";
          }
          return undefined;
        },
      },
    },
  },
});
