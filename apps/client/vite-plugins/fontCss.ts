import { existsSync, readFileSync } from "node:fs";
import type { Plugin } from "vite";

function toRelativeFontUrls(source: string) {
  return source.replace(/url\((\s*["']?)\/fonts\//g, "url($1./fonts/");
}

export function powlshawFontCssPlugin(fontCssPath: string): Plugin {
  const readFontCss = () => {
    if (!existsSync(fontCssPath)) {
      throw new Error(`Missing generated font stylesheet: ${fontCssPath}`);
    }
    return toRelativeFontUrls(readFileSync(fontCssPath, "utf8"));
  };

  return {
    name: "powlshaw-v3-font-css",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = (request.url ?? "").split("?", 1)[0];
        if (pathname !== "/fonts.css") {
          next();
          return;
        }
        try {
          response.statusCode = 200;
          response.setHeader("Content-Type", "text/css; charset=utf-8");
          response.setHeader("Cache-Control", "no-cache");
          response.end(readFontCss());
        } catch (error) {
          next(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    buildStart() {
      this.emitFile({ type: "asset", fileName: "fonts.css", source: readFontCss() });
    },
  };
}
