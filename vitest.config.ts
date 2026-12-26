import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const webRequire = createRequire(new URL("./apps/web/package.json", import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      // Tests run from the workspace root; Next is declared by the web package.
      "next/server": webRequire.resolve("next/server"),
      "@powlshaw/contracts": fileURLToPath(
        new URL("./packages/contracts/src/index.ts", import.meta.url),
      ),
      "@powlshaw/reader-core": fileURLToPath(
        new URL("./packages/reader-core/src/index.ts", import.meta.url),
      ),
      "@powlshaw/reader-foliate": fileURLToPath(
        new URL("./packages/reader-foliate/src/index.ts", import.meta.url),
      ),
      "@powlshaw/asset-pipeline": fileURLToPath(
        new URL("./tools/asset-pipeline/src/index.ts", import.meta.url),
      ),
    },
  },
  test: {
    include: ["tests/**/*.test.ts", "packages/**/*.test.ts", "tools/**/*.test.ts"],
    environment: "node",
    // @libsql/client ships a native addon that can segfault a worker thread at
    // exit; fork isolation keeps the vitest process exit code truthful.
    pool: "forks",
  },
});
