/**
 * P6 · MT-P6-19 — independent static audit of the `D73` dormant lab stack.
 *
 * This file is a pure Node static scan (no DB, no network): it walks
 * `apps/web/src` + `packages/contracts/src` and asserts the V6.0 hard
 * boundaries:
 *
 * 1. The eight D73 dormant tables (`AGENTS.md` §5) have zero SQL references
 *    (`FROM/JOIN/INTO/UPDATE/DELETE FROM`) and zero Drizzle table-object
 *    references in `apps/web/src/**\/*.{ts,tsx}` — comments/type-only
 *    occurrences are allowed, SQL is not.
 * 2. `/lab` stays a single static catalogue: no `lab` subroute files anywhere
 *    under `app/`, no `/api/media/lore/**`, no `_lore-teaser` /
 *    `%5Flore-teaser` path segments; the proxy keeps `/lab/*` and the lore
 *    media prefix at a hard 404 while `/lore` (+ children) 308 → `/lab`.
 * 3. `queries/lab.ts` imports no DB layer (`server/db`, `getDatabase`,
 *    `client.execute`) and derives its view only from `SITE_COPY` +
 *    `LAB_CATALOG_IDS` / `LAB_CATALOG_STATUS_BY_ID`.
 * 4. The `site_settings` registry never re-registers `lore.mode` (nor any
 *    `lore.*` key), and `MIGRATION_PHASES` no longer contains `events`.
 * 5. Event capabilities keep only the 3 active axes + 5 explicit V6
 *    sentinels (`none`/`standard`/null); every deferred experimental
 *    dimension (bracket/swap/relay/map/bp/pawlkmon…) is rejected on save,
 *    and the only server writer of `capabilities_config_json` gates through
 *    `validateEventCapabilities` before opening its write transaction.
 *
 * The SQL scan is AST-based (`typescript`): string/template literals are
 * matched after comment stripping, so prose comments never create hits and
 * identifier references are detected separately. A small self-test proves the
 * scanner actually fires on synthetic SQL.
 *
 * Source files are scanned read-only; this audit never mutates them.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import {
  DORMANT_TABLE_NAMES,
  MIGRATION_PHASES,
  SITE_SETTING_KEYS,
  eventCapabilitiesConfigSchema,
  validateEventCapabilities,
} from "@powlshaw/contracts";

import {
  isRetiredLabSubpath,
  isRetiredLoreMediaPath,
  resolveV6StaticRedirect,
} from "../apps/web/src/server/proxy/v6-redirects";

// ---------------------------------------------------------------------------
// scan infrastructure
// ---------------------------------------------------------------------------

const REPO_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const WEB_SRC = path.join(REPO_ROOT, "apps/web/src");
const CONTRACTS_SRC = path.join(REPO_ROOT, "packages/contracts/src");
const APP_DIR = path.join(WEB_SRC, "app");

const DORMANT_TABLE_OBJECT_NAMES = new Set([
  "loreUniverses",
  "loreEntries",
  "loreRevisions",
  "workLoreLinks",
  "eventParticipations",
  "ruleSnapshots",
  "eventMatchGroups",
  "eventMatchVotes",
]);

const EXPECTED_DORMANT_TABLES = [
  "event_match_groups",
  "event_match_votes",
  "event_participations",
  "lore_entries",
  "lore_revisions",
  "lore_universes",
  "rule_snapshots",
  "work_lore_links",
] as const;

interface ParsedSource {
  readonly absPath: string;
  readonly relPath: string;
  readonly text: string;
  readonly source: ts.SourceFile;
}

interface LocatedText {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

const toPosix = (value: string): string => value.split(path.sep).join("/");

function scriptKindFor(fileName: string): ts.ScriptKind {
  if (fileName.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (fileName.endsWith(".jsx")) return ts.ScriptKind.JSX;
  return ts.ScriptKind.TS;
}

function parseText(fileName: string, text: string): ParsedSource {
  return {
    absPath: fileName,
    relPath: fileName,
    text,
    source: ts.createSourceFile(
      fileName,
      text,
      ts.ScriptTarget.Latest,
      true,
      scriptKindFor(fileName),
    ),
  };
}

function listTsFiles(root: string): string[] {
  const files: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".next" || entry.name === "tests") {
          continue;
        }
        visit(path.join(dir, entry.name));
      } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
        files.push(path.join(dir, entry.name));
      }
    }
  };
  visit(root);
  return files.sort();
}

function listAllFiles(root: string): string[] {
  const files: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".next") continue;
        visit(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        files.push(path.join(dir, entry.name));
      }
    }
  };
  visit(root);
  return files.sort();
}

function parseSources(root: string): ParsedSource[] {
  return listTsFiles(root).map((absPath) => {
    const text = readFileSync(absPath, "utf8");
    return {
      absPath,
      relPath: toPosix(path.relative(REPO_ROOT, absPath)),
      text,
      source: ts.createSourceFile(
        absPath,
        text,
        ts.ScriptTarget.Latest,
        true,
        scriptKindFor(absPath),
      ),
    };
  });
}

let appSourceCache: ParsedSource[] | null = null;
let contractSourceCache: ParsedSource[] | null = null;

const appSources = (): ParsedSource[] => (appSourceCache ??= parseSources(WEB_SRC));
const contractSources = (): ParsedSource[] => (contractSourceCache ??= parseSources(CONTRACTS_SRC));

const appRouteFiles = (): string[] =>
  listAllFiles(APP_DIR).map((absPath) => toPosix(path.relative(APP_DIR, absPath)));

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}

function lineOf(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function stringLiterals(parsed: ParsedSource, textFilter?: RegExp): LocatedText[] {
  const out: LocatedText[] = [];
  walk(parsed.source, (node) => {
    const kind = node.kind;
    const isStringish =
      kind === ts.SyntaxKind.StringLiteral ||
      kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral ||
      kind === ts.SyntaxKind.TemplateHead ||
      kind === ts.SyntaxKind.TemplateMiddle ||
      kind === ts.SyntaxKind.TemplateTail;
    if (!isStringish) return;
    const text = (node as unknown as { text?: unknown }).text;
    if (typeof text !== "string") return;
    if (textFilter && !textFilter.test(text)) return;
    out.push({ file: parsed.relPath, line: lineOf(parsed.source, node), text });
  });
  return out;
}

function identifiers(parsed: ParsedSource): LocatedText[] {
  const out: LocatedText[] = [];
  walk(parsed.source, (node) => {
    if (!ts.isIdentifier(node)) return;
    out.push({ file: parsed.relPath, line: lineOf(parsed.source, node), text: node.text });
  });
  return out;
}

function importSpecifiers(parsed: ParsedSource): string[] {
  const specifiers: string[] = [];
  walk(parsed.source, (node) => {
    if (!ts.isImportDeclaration(node)) return;
    if (!ts.isStringLiteral(node.moduleSpecifier)) return;
    specifiers.push(node.moduleSpecifier.text);
  });
  return specifiers;
}

/** `FROM/JOIN/INSERT…INTO/UPDATE/DELETE FROM <dormant>` — the SQL reference detector. */
function findDormantSql(text: string): string[] {
  const pattern = new RegExp(
    `\\b(?:FROM|JOIN|INSERT\\s+(?:OR\\s+(?:IGNORE|REPLACE)\\s+)?INTO|REPLACE\\s+INTO|UPDATE|DELETE\\s+FROM)\\s+["']?(${DORMANT_TABLE_NAMES.join("|")})\\b`,
    "gi",
  );
  const found: string[] = [];
  for (const match of text.matchAll(pattern)) {
    const table = match[1];
    if (typeof table === "string") found.push(table);
  }
  return found;
}

function describeHit(hit: LocatedText): string {
  return `${hit.file}:${hit.line}  ${hit.text.replace(/\s+/g, " ").trim().slice(0, 160)}`;
}

// ---------------------------------------------------------------------------
// 01 · eight D73 dormant tables — zero read/write entries
// ---------------------------------------------------------------------------

describe("01 · D73 八张休眠表零读写入口（apps/web/src 静态扫描）", () => {
  it("契约休眠清单恰为 8 张表，与审计目标逐项一致", () => {
    expect([...DORMANT_TABLE_NAMES].sort()).toEqual([...EXPECTED_DORMANT_TABLES].sort());
    expect(DORMANT_TABLE_NAMES).toHaveLength(8);
  });

  it("扫描器自检：合成 SQL 命中休眠表，普通 SQL 不误报", () => {
    expect(findDormantSql("SELECT id FROM lore_entries WHERE universe_id = ?")).toEqual([
      "lore_entries",
    ]);
    expect(findDormantSql("DELETE FROM event_match_votes WHERE id = ?")).toEqual([
      "event_match_votes",
    ]);
    expect(findDormantSql("INSERT OR IGNORE INTO event_participations (id) VALUES (?)")).toEqual([
      "event_participations",
    ]);
    expect(findDormantSql("UPDATE work_lore_links SET deleted_at = ? WHERE id = ?")).toEqual([
      "work_lore_links",
    ]);
    expect(findDormantSql("SELECT rowid FROM works WHERE id = ?")).toEqual([]);
    // Comment prose is not a string literal, so it can never create a hit.
    expect(
      findDormantSql("-- the eight D73 tables (event_participations, ...) stay dormant"),
    ).toEqual([]);
  });

  it("零 SQL 命中：apps/web/src 全部 TS/TSX 字符串字面量中无休眠表 FROM/JOIN/INTO/UPDATE/DELETE", () => {
    const hits: LocatedText[] = [];
    for (const parsed of appSources()) {
      for (const literal of stringLiterals(parsed)) {
        const tables = findDormantSql(literal.text);
        if (tables.length === 0) continue;
        hits.push({
          ...literal,
          text: `[${[...new Set(tables)].join(",")}] ${literal.text}`,
        });
      }
    }
    expect(hits.map(describeHit)).toEqual([]);
  });

  it("零表对象引用：apps/web/src 中无 loreUniverses/loreEntries/…/eventMatchVotes 标识符", () => {
    const hits: LocatedText[] = [];
    for (const parsed of appSources()) {
      for (const identifier of identifiers(parsed)) {
        if (DORMANT_TABLE_OBJECT_NAMES.has(identifier.text)) hits.push(identifier);
      }
    }
    expect(hits.map(describeHit)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 02 · /lab route boundary + retired lore surfaces
// ---------------------------------------------------------------------------

describe("02 · /lab 路由边界与 D73 退役路径", () => {
  it("app 路由树无 /lab/* 子路由；若 (editorial)/lab/page.tsx 存在则目录内仅此一个文件", () => {
    const files = appRouteFiles();
    const labEntries = files.filter((file) => file.split("/").includes("lab"));
    const allowedPage = "(editorial)/lab/page.tsx";
    const unexpected = labEntries.filter((file) => file !== allowedPage);
    expect(unexpected, `发现未登记的 /lab 路由文件: ${unexpected.join(", ")}`).toEqual([]);
    if (labEntries.includes(allowedPage)) {
      const labDirFiles = files.filter((file) => file.startsWith("(editorial)/lab/"));
      expect(labDirFiles).toEqual([allowedPage]);
    }
  });

  it("不存在 /api/media/lore 端点（含任意子文件）", () => {
    const hits = appRouteFiles().filter(
      (file) => file === "api/media/lore" || file.startsWith("api/media/lore/"),
    );
    expect(hits).toEqual([]);
  });

  it("apps/web/src 全树无 _lore-teaser / %5Flore-teaser 路径段（大小写不敏感）", () => {
    const banned = new Set(["lore-teaser", "_lore-teaser", "%5flore-teaser"]);
    const hits = listAllFiles(WEB_SRC)
      .map((absPath) => toPosix(path.relative(REPO_ROOT, absPath)))
      .filter((relPath) =>
        relPath
          .split("/")
          .map((segment) => segment.toLowerCase())
          .some((segment) => banned.has(segment)),
      );
    expect(hits).toEqual([]);
  });

  it("代理层硬边界：/lab/* 与 /api/media/lore 保持 404，/lore(:path*) 308 → /lab", () => {
    const proxyText = readFileSync(path.join(REPO_ROOT, "apps/web/src/proxy.ts"), "utf8");
    expect(proxyText).toMatch(
      /isRetiredLabSubpath\(pathname\) \|\| isRetiredLoreMediaPath\(pathname\)/,
    );
    expect(proxyText).toMatch(/pathname === "\/_lore-teaser"/);
    expect(proxyText).toMatch(/pathname\.startsWith\("\/_lore-teaser\/"\)/);
    expect(proxyText).toMatch(/plain\(404/);

    expect(isRetiredLabSubpath("/lab/notes")).toBe(true);
    expect(isRetiredLabSubpath("/lab")).toBe(false);
    expect(isRetiredLabSubpath("/laboratory")).toBe(false);

    expect(isRetiredLoreMediaPath("/api/media/lore")).toBe(true);
    expect(isRetiredLoreMediaPath("/api/media/lore/asset")).toBe(true);
    expect(isRetiredLoreMediaPath("/api/media/lorex")).toBe(false);

    expect(resolveV6StaticRedirect("/lore", "")).toBe("/lab");
    expect(resolveV6StaticRedirect("/lore/anything", "?a=1")).toBe("/lab?a=1");
    expect(resolveV6StaticRedirect("/lab", "")).toBeNull();
    expect(resolveV6StaticRedirect("/archive", "")).toBe("/search");
    expect(resolveV6StaticRedirect("/archive/print", "")).toBe("/bindery/print");
    expect(resolveV6StaticRedirect("/events/summer/reviews", "")).toBe("/reviews/summer");
    expect(resolveV6StaticRedirect("/events/summer/reviews/", "?x=2")).toBe("/reviews/summer?x=2");
  });
});

// ---------------------------------------------------------------------------
// 03 · /lab data source is pure (no DB layer)
// ---------------------------------------------------------------------------

describe("03 · /lab 数据源零 DB", () => {
  const labQueryPath = path.join(REPO_ROOT, "apps/web/src/server/queries/lab.ts");

  it("queries/lab.ts 不 import DB、不执行 client.execute，仅依赖 SITE_COPY + LAB_CATALOG_IDS", () => {
    const text = readFileSync(labQueryPath, "utf8");
    expect(text).not.toMatch(/server\/db/);
    expect(text).not.toMatch(/\bgetDatabase\b/);
    expect(text).not.toMatch(/client\.execute/);
    expect(text).not.toMatch(/\.execute\s*\(/);

    const parsed = parseText("queries/lab.ts", text);
    const forbiddenLiteral = /next\/headers|Math\.random|randomUUID|cookies\(|headers\(/;
    expect(stringLiterals(parsed, forbiddenLiteral).map(describeHit)).toEqual([]);
    expect(importSpecifiers(parsed).sort()).toEqual([
      "../../config/site-copy",
      "@powlshaw/contracts",
      "next/cache",
    ]);
    for (const token of [
      "SITE_COPY",
      "LAB_CATALOG_IDS",
      "LAB_CATALOG_STATUS_BY_ID",
      '"use cache"',
      "CACHE_TAGS.lab()",
    ]) {
      expect(text, `缺失数据源 token: ${token}`).toContain(token);
    }
  });

  it("若 /lab 页面已存在：只调用 queries/lab 的静态入口，不直连 DB", () => {
    const labPage = path.join(APP_DIR, "(editorial)/lab/page.tsx");
    if (!appRouteFiles().includes("(editorial)/lab/page.tsx")) {
      expect(appRouteFiles().filter((file) => file.split("/").includes("lab"))).toEqual([]);
      return;
    }
    const pageText = readFileSync(labPage, "utf8");
    expect(pageText).not.toMatch(/server\/db|\bgetDatabase\b|client\.execute|\.execute\s*\(/);
    expect(pageText).toContain("getLabHallViewCached");
  });
});

// ---------------------------------------------------------------------------
// 04 · lore.mode never re-registered
// ---------------------------------------------------------------------------

describe("04 · lore.mode 未注册（site_settings / features）", () => {
  it("SITE_SETTING_KEYS 不含 lore.mode 或任何 lore.* 键", () => {
    expect(SITE_SETTING_KEYS).not.toContain("lore.mode");
    expect(SITE_SETTING_KEYS.filter((key) => key.startsWith("lore."))).toEqual([]);
    expect(SITE_SETTING_KEYS.length).toBeGreaterThan(0);
    expect(MIGRATION_PHASES).toEqual(["works", "reviews"]);
  });

  it("apps/web/src + contracts 字符串字面量零 lore.mode 注册（注释不算）", () => {
    const hits: LocatedText[] = [];
    for (const parsed of [...appSources(), ...contractSources()]) {
      for (const literal of stringLiterals(parsed, /lore\.mode/i)) hits.push(literal);
    }
    expect(hits.map(describeHit)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 05 · events capabilities gate (D73 deferred dimensions)
// ---------------------------------------------------------------------------

const ACTIVE_CAPABILITY_KEYS = [
  "allowOfflineKeywordsDisplay",
  "talkSummaryThreadId",
  "visibilityMode",
] as const;

const SENTINEL_CAPABILITY_KEYS = [
  "credentialMode",
  "interactionMode",
  "pairingMode",
  "readingMode",
  "ruleSnapshotKind",
] as const;

const DEFERRED_CAPABILITY_KEYS = [
  "bracket",
  "swap",
  "relay",
  "map",
  "bp",
  "pawlkmon",
  "onlineKeywordDraw",
  "offlineKeywordDraw",
  "blindDrawPairing",
  "cowritePairing",
  "bpBattle",
  "ruleSnapshots",
  "parallelReading",
  "treeReading",
  "mapReading",
  "matchVoting",
  "teamBracket",
  "swapMode",
  "relayMode",
  "mapMode",
  "bpMode",
  "pawlkmonMode",
] as const;

describe("05 · events capabilities 仅保留活跃轴 + V6 哨兵，延后维度全拒", () => {
  it("schema 键集合 = 3 个活跃键 + 5 个哨兵键，且不含任何延后维度键", () => {
    const shapeKeys = Object.keys(eventCapabilitiesConfigSchema.shape);
    expect(shapeKeys.sort()).toEqual(
      [...ACTIVE_CAPABILITY_KEYS, ...SENTINEL_CAPABILITY_KEYS].sort(),
    );
    const deferred = new Set<string>(DEFERRED_CAPABILITY_KEYS);
    expect(shapeKeys.filter((key) => deferred.has(key))).toEqual([]);
  });

  it("合法组合通过：最小配置 / 活跃能力 / 显式 none 哨兵", () => {
    expect(validateEventCapabilities({ visibilityMode: "public_signed" })).toEqual({ ok: true });
    expect(
      validateEventCapabilities({
        visibilityMode: "stage_anonymous",
        allowOfflineKeywordsDisplay: true,
        talkSummaryThreadId: "salon-thread-1",
      }),
    ).toEqual({ ok: true });
    expect(
      validateEventCapabilities({ visibilityMode: "public_signed", pairingMode: "none" }),
    ).toEqual({ ok: true });
    expect(
      validateEventCapabilities({
        visibilityMode: "public_signed",
        credentialMode: "none",
        interactionMode: "none",
        readingMode: "standard",
        ruleSnapshotKind: null,
      }),
    ).toEqual({ ok: true });
  });

  it("延后实验维度一律拒绝（bracket/swap/relay/map/bp/pawlkmon 等 22 个键）", () => {
    for (const key of DEFERRED_CAPABILITY_KEYS) {
      const result = validateEventCapabilities({
        visibilityMode: "public_signed",
        [key]: true,
      } as unknown);
      expect(result.ok, `延后维度键 ${key} 不应通过校验`).toBe(false);
    }
  });

  it("哨兵键仅接受 none/standard/null，其他取值与未知 visibilityMode 全部拒绝", () => {
    for (const extra of [
      { pairingMode: "random" },
      { credentialMode: "required" },
      { readingMode: "map" },
      { interactionMode: "vote" },
      { ruleSnapshotKind: "v1" },
      { visibilityMode: "bracket" },
      { unknownAxis: "on" },
    ]) {
      const result = validateEventCapabilities(
        Object.assign({ visibilityMode: "public_signed" }, extra) as unknown,
      );
      expect(result.ok).toBe(false);
    }
  });

  it("服务端唯一 capabilities 写入者在事务前强制校验（state.ts assertCapabilities × 2）", () => {
    const stateText = readFileSync(
      path.join(REPO_ROOT, "apps/web/src/server/events/state.ts"),
      "utf8",
    );
    expect(stateText).toContain("validateEventCapabilities");
    expect(stateText).toMatch(/function assertCapabilities\(/);
    const gateCalls = stateText.match(/assertCapabilities\(capabilitiesJson\)/g) ?? [];
    expect(gateCalls.length).toBeGreaterThanOrEqual(2);
    expect(stateText).toContain("JSON.stringify(input.capabilities ?? {})");
    expect(stateText).not.toMatch(/\.\.\.\s*input\.capabilities/);

    const writers = appSources()
      .filter(
        (parsed) =>
          /capabilities_config_json/.test(parsed.text) &&
          /(?:INSERT\s+INTO|UPDATE)\s+events\b/i.test(parsed.text),
      )
      .map((parsed) => parsed.relPath);
    expect(writers).toEqual(["apps/web/src/server/events/state.ts"]);
  });
});

// ---------------------------------------------------------------------------
// 06 · audit statistics (PASS summary)
// ---------------------------------------------------------------------------

describe("06 · 审计规模与 PASS 汇总", () => {
  it("扫描规模可验证（文件数 > 0，非空扫描）", () => {
    const app = appSources();
    const contracts = contractSources();
    const routes = appRouteFiles();
    const sqlHits = app.reduce(
      (count, parsed) =>
        count +
        stringLiterals(parsed).reduce(
          (inner, literal) => inner + (findDormantSql(literal.text).length > 0 ? 1 : 0),
          0,
        ),
      0,
    );
    const labHits = routes.filter((file) => file.split("/").includes("lab")).length;
    console.log(
      `[D73 static audit] apps/web/src=${app.length} TS files, packages/contracts/src=${contracts.length} TS files, app=${routes.length} files, dormant SQL hits=${sqlHits}, lab route files=${labHits}`,
    );
    expect(app.length).toBeGreaterThan(200);
    expect(contracts.length).toBeGreaterThan(20);
    expect(routes.length).toBeGreaterThan(50);
    expect(sqlHits).toBe(0);
  });
});
