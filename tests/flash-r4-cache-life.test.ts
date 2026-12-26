/**
 * r4 — core-owned cached queries must pin the `01 §4 R6` cacheLife profile.
 *
 * A `'use cache'` scope without `cacheLife()` falls back to Next's default
 * profile (stale 5m / revalidate 15m / expire never), which silently diverges
 * from the V6 registry. These three queries were the core-owned `'use cache'`
 * scopes missing a profile; `server/queries/lab.ts` belongs to the external P6
 * lane and is tracked separately.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CACHE_TAGS, cacheLifeForTag } from "@powlshaw/contracts";

const CACHED_QUERIES = [
  {
    file: "apps/web/src/server/queries/home.ts",
    fn: "getHomePageDataCached",
    tag: "home",
    tagExpr: 'cacheTag("home")',
    life: "minutes",
  },
  {
    file: "apps/web/src/server/queries/search-directory.ts",
    fn: "getSearchDirectoryWorks",
    tag: "search-facets",
    tagExpr: "CACHE_TAGS.searchFacets()",
    life: "minutes",
  },
  {
    file: "apps/web/src/server/queries/wander.ts",
    fn: "getWanderPoolDataCached",
    tag: "wander",
    tagExpr: 'cacheTag("wander")',
    life: "hours",
  },
] as const;

/** Slice one `async function ...` body up to its closing brace at column 0. */
function cachedScope(source: string, fn: string): string {
  const start = source.indexOf(`async function ${fn}(`);
  if (start === -1) throw new Error(`missing cached function ${fn}`);
  const end = source.indexOf("\n}\n", start);
  if (end === -1) throw new Error(`unterminated cached function ${fn}`);
  return source.slice(start, end);
}

describe("r4 cacheLife registry", () => {
  it("pins the R6 profile on every core-owned cached query", () => {
    expect(CACHE_TAGS.searchFacets()).toBe("search-facets");
    for (const { file, fn, tag, tagExpr, life } of CACHED_QUERIES) {
      const source = readFileSync(join(process.cwd(), file), "utf8");
      const scope = cachedScope(source, fn);
      expect(scope, `${file}:${fn} must stay 'use cache'`).toContain('"use cache"');
      expect(scope, `${file}:${fn} must call cacheLife("${life}")`).toContain(
        `cacheLife("${life}")`,
      );
      expect(
        scope.includes(`cacheTag("${tag}")`) ||
          (scope.includes("cacheTag(") && scope.includes(tagExpr)),
        `${file}:${fn} must tag "${tag}"`,
      ).toBe(true);
      expect(cacheLifeForTag(tag), `${tag} registry drift`).toBe(life);
      expect(source).toContain('import { cacheLife, cacheTag } from "next/cache"');
    }
  });
});
