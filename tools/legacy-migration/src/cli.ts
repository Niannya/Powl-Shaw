/**
 * legacy-migration CLI。
 *
 *   node --import ./scripts/ts-run.mjs tools/legacy-migration/src/cli.ts --stage=scan
 *   node --import ./scripts/ts-run.mjs tools/legacy-migration/src/cli.ts --stage=export --limit=20
 *
 * 阶段：scan（只读扫描）｜convert（内存转换、不落盘）｜export（落盘）｜all（默认）。
 */
import { resolve } from "node:path";
import { buildBundle } from "./bundle.js";
import { computeSourceRootHash, scanSource } from "./scan.js";

const DEFAULT_SOURCE = "E:/Tzimtzum/通向无地/破晓相关";
const DEFAULT_OUT = ".local-data/migration-bundle";
const DEFAULT_CLOCK = "apps/web/src/lib/server/literary-clock.json";

type Stage = "scan" | "convert" | "export" | "all";

interface CliOptions {
  readonly stage: Stage;
  readonly root: string;
  readonly out: string;
  readonly limit: number | undefined;
  readonly clockPath: string;
}

const STAGES: readonly Stage[] = ["scan", "convert", "export", "all"];

function parseArgs(argv: readonly string[]): CliOptions {
  let stage: Stage = "all";
  let root = process.env.POWLSHAW_LEGACY_SOURCE ?? DEFAULT_SOURCE;
  let out = DEFAULT_OUT;
  let limit: number | undefined;
  let clockPath = DEFAULT_CLOCK;

  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") {
      printUsage();
      process.exit(0);
    }
    const [key, ...rest] = arg.split("=");
    const value = rest.join("=");
    switch (key) {
      case "--stage": {
        if (!STAGES.includes(value as Stage)) {
          throw new Error(`--stage 必须是 ${STAGES.join("|")}，收到 ${value}`);
        }
        stage = value as Stage;
        break;
      }
      case "--root": {
        if (value.length === 0) throw new Error("--root 不能为空");
        root = value;
        break;
      }
      case "--out": {
        if (value.length === 0) throw new Error("--out 不能为空");
        out = value;
        break;
      }
      case "--limit": {
        const parsed = Number.parseInt(value, 10);
        if (!Number.isFinite(parsed) || parsed <= 0) {
          throw new Error(`--limit 必须是正整数，收到 ${value}`);
        }
        limit = parsed;
        break;
      }
      case "--clock": {
        if (value.length === 0) throw new Error("--clock 不能为空");
        clockPath = value;
        break;
      }
      default:
        throw new Error(`未知参数 ${arg}`);
    }
  }

  return { stage, root, out, limit, clockPath };
}

function printUsage(): void {
  process.stdout.write(
    [
      "用法: cli.ts [--stage=scan|convert|export|all] [--root=<源目录>] [--out=<输出目录>] [--limit=<n>] [--clock=<json 路径>]",
      "",
      `默认源目录: ${DEFAULT_SOURCE}（可被 POWLSHAW_LEGACY_SOURCE 覆盖）`,
      `默认输出目录: ${DEFAULT_OUT}`,
      `默认文学时钟: ${DEFAULT_CLOCK}`,
      "",
    ].join("\n"),
  );
}

function failure(error: unknown): { ok: false; error: string } {
  return { ok: false, error: error instanceof Error ? error.message : String(error) };
}

async function main(): Promise<number> {
  const options = parseArgs(process.argv.slice(2));
  const startedAt = Date.now();

  try {
    if (options.stage === "scan" || options.stage === "all") {
      const scanned = await scanSource({ root: options.root });
      const sourceRootHash = computeSourceRootHash(scanned.entries);
      process.stdout.write(
        `${JSON.stringify(
          {
            ok: true,
            stage: "scan",
            root: resolve(options.root),
            durationMs: Date.now() - startedAt,
            sourceRootHash,
            stats: scanned.stats,
          },
          null,
          2,
        )}\n`,
      );
      if (options.stage === "scan") return 0;
    }

    const built = await buildBundle({
      root: options.root,
      outDir: options.out,
      inventory: (await scanSource({ root: options.root })).entries,
      clockPath: resolve(options.clockPath),
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
      write: options.stage !== "convert",
    });

    const manifest = built.manifest;
    const stats = built.stats;
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          stage: options.stage,
          root: resolve(options.root),
          out: options.stage === "convert" ? null : resolve(options.out),
          durationMs: Date.now() - startedAt,
          generatedAt: manifest.generatedAt,
          sourceRootHash: manifest.sourceRootHash,
          inventory: stats.inventory,
          works: stats.works,
          events: stats.events,
          tracks: manifest.events.reduce((sum, event) => sum + event.tracks.length, 0),
          authors: stats.authors,
          workAuthors: stats.workAuthors,
          submissions: stats.submissions,
          comments: stats.comments,
          reviews: stats.reviews,
          salonPosts: stats.salonPosts,
          redirects: stats.redirects,
          media: stats.media,
          literaryClock: stats.literaryClock,
          skipped: stats.skipped,
          skipCounts: stats.skipCounts,
          workClasses: stats.workClasses,
          pii: {
            highRiskFindings: stats.pii.highRiskFindings,
            lowRiskMasked: stats.pii.lowRiskMasked,
            findings: stats.pii.findings.length,
          },
          bundleBytes: stats.bundleBytes,
          limitReached: stats.limitReached,
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  } catch (error) {
    process.stderr.write(`${JSON.stringify(failure(error), null, 2)}\n`);
    return 1;
  }
}

const exitCode = await main();
process.exitCode = exitCode;
