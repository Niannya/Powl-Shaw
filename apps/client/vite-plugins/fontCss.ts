import { existsSync, readFileSync } from "node:fs";
import type { Plugin } from "vite";

// --font-ui is a system stack. Only the body, display, English and mono
// stacks need bundled faces before the reader requests additional families.
const coreFamilies = new Set([
  "PS-CJK-Punct-Body",
  "Source Han Serif SC",
  "PS-CJK-Punct-Display",
  "GenRyuMin",
  "Newsreader",
  "Newsreader Italic",
  "JetBrains Mono",
]);

function splitFontCss(source: string) {
  const relative = source.replace(/url\((\s*["']?)\/fonts\//g, "url($1./fonts/");
  const optional: string[] = [];
  // The generator emits flat @font-face blocks. Keep every weight, unicode
  // range and local fallback with its family, preserving their source order.
  const core = relative.replace(/@font-face\s*\{[^{}]*\}\s*/gi, (rule) => {
    const family = rule.match(/font-family:\s*["']([^"']+)["']/i)?.[1];
    if (!family) throw new Error("Missing font family in generated @font-face");
    if (coreFamilies.has(family.replace(/ Fallback$/, ""))) return rule;
    optional.push(rule);
    return "";
  });
  return { "fonts.css": core, "fonts-optional.css": optional.join("") };
}

export function powlshawFontCssPlugin(fontCssPath: string): Plugin {
  let isBuild = false;
  const readFontCss = () => {
    if (!existsSync(fontCssPath)) {
      throw new Error(`Missing generated font stylesheet: ${fontCssPath}`);
    }
    return splitFontCss(readFileSync(fontCssPath, "utf8"));
  };

  return {
    name: "powlshaw-v3-font-css",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    // Only the core stylesheet is part of the initial document.
    transformIndexHtml: {
      order: "post",
      handler() {
        return [
          {
            tag: "link",
            attrs: { rel: "stylesheet", href: isBuild ? "./fonts.css" : "/fonts.css" },
            injectTo: "head",
          },
        ];
      },
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = (request.url ?? "").split("?", 1)[0];
        if (pathname !== "/fonts.css" && pathname !== "/fonts-optional.css") {
          next();
          return;
        }
        try {
          const styles = readFontCss();
          response.statusCode = 200;
          response.setHeader("Content-Type", "text/css; charset=utf-8");
          response.setHeader("Cache-Control", "no-cache");
          response.end(
            pathname === "/fonts.css" ? styles["fonts.css"] : styles["fonts-optional.css"],
          );
        } catch (error) {
          next(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    buildStart() {
      if (!isBuild) return;
      for (const [fileName, source] of Object.entries(readFontCss())) {
        this.emitFile({ type: "asset", fileName, source });
      }
    },
  };
}
