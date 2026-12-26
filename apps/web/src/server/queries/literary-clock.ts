/**
 * 09 §3 R1 — literary clock (`/api/literary-clock`).
 *
 * Query contract: optional `hhmm` (`^[01]\d[0-5]\d$|^2[0-3][0-5]\d$`); when it
 * is missing the server's Asia/Shanghai wall clock decides. The corpus lives in
 * `apps/web/src/lib/server/literary-clock.json` (curated by the editorial side);
 * entries are filtered against `site_settings["clock.excluded_work_ids"]` and
 * must resolve to a `works` row with `visibility='published'` (09 §3 R1).
 *
 * A cold start, a missing corpus file or an empty visible corpus must never
 * fail the API: three built-in static quotes are returned instead.
 */
import { cacheLife, cacheTag } from "next/cache";
import { getDatabase } from "../db/index.ts";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CACHE_TAGS, type LiteraryClockQuoteDto } from "@powlshaw/contracts";

import type { LibsqlClient } from "../../../../../packages/db/src/client";

export const CLOCK_EXCLUDED_WORK_IDS_KEY = "clock.excluded_work_ids";

/** Asia/Shanghai has no DST; UTC+8 is fixed since 1991. */
export const SHANGHAI_OFFSET_MINUTES = 480;

const CLOCK_HHMM_PATTERN = /^(?:[01]\d|2[0-3])[0-5]\d$/;
const QUOTE_COUNT = 3;
export const MATCH_WINDOW_MINUTES = 15;
const SHICHEN_NAMES = [
  "子时",
  "丑时",
  "寅时",
  "卯时",
  "辰时",
  "巳时",
  "午时",
  "未时",
  "申时",
  "酉时",
  "戌时",
  "亥时",
] as const;

export type LiteraryClockPrecision = "exact" | "shichen" | "period";

export type LiteraryClockPeriod =
  "late_night" | "dawn" | "morning" | "late_morning" | "noon" | "afternoon" | "dusk" | "evening";

export interface LiteraryClockCorpusEntry {
  readonly id: string;
  /** Alias used by the curated JSON (`workId` / `work_id`). */
  readonly workId: string | null;
  readonly workSlug: string | null;
  readonly workTitle: string;
  readonly authorDisplayText: string | null;
  /** Minutes after local midnight of the phrase inside the work. */
  readonly minutes: number;
  readonly timeLabel: string;
  readonly quoteBefore: string;
  readonly matchedTimePhrase: string;
  readonly quoteAfter: string;
  readonly precision?: LiteraryClockPrecision;
  readonly period?: LiteraryClockPeriod;
  readonly twelveHour?: boolean;
}

type Row = Record<string, unknown>;

function readString(row: Row, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

function readNullableString(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function isValidClockValue(value: string): boolean {
  return CLOCK_HHMM_PATTERN.test(value);
}

/** Local Asia/Shanghai wall clock as `HH:MM`. */
export function formatShanghaiClock(now: Date): string {
  const shifted = new Date(now.getTime() + SHANGHAI_OFFSET_MINUTES * 60_000);
  return `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}`;
}

export function parseClockMinutes(hhmm: string): number | null {
  if (!isValidClockValue(hhmm)) return null;
  const hours = Number(hhmm.slice(0, 2));
  const minutes = Number(hhmm.slice(2, 4));
  return hours * 60 + minutes;
}

export function formatClockMinutes(totalMinutes: number): string {
  const normalized = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(normalized / 60))}:${pad2(normalized % 60)}`;
}

/** 子时 23:00–00:59 … 亥时 21:00–22:59 (`巳时` for 09:00–10:59). */
export function formatShichen(totalMinutes: number): string {
  const normalized = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const index = Math.floor(((normalized + 60) % 1440) / 120);
  return SHICHEN_NAMES[index] ?? SHICHEN_NAMES[0];
}

/** Maps local minutes after midnight to one of 8 natural diurnal periods covering all 24h. */
export function resolveClockPeriod(totalMinutes: number): LiteraryClockPeriod {
  const m = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  if (m >= 240 && m < 390) return "dawn"; // 04:00–06:29
  if (m >= 390 && m < 540) return "morning"; // 06:30–08:59
  if (m >= 540 && m < 690) return "late_morning"; // 09:00–11:29
  if (m >= 690 && m < 810) return "noon"; // 11:30–13:29
  if (m >= 810 && m < 1020) return "afternoon"; // 13:30–16:59
  if (m >= 1020 && m < 1170) return "dusk"; // 17:00–19:29
  if (m >= 1170 && m < 1380) return "evening"; // 19:30–22:59
  return "late_night"; // 23:00–03:59
}

const VALID_PRECISIONS = new Set<LiteraryClockPrecision>(["exact", "shichen", "period"]);
const VALID_PERIODS = new Set<LiteraryClockPeriod>([
  "late_night",
  "dawn",
  "morning",
  "late_morning",
  "noon",
  "afternoon",
  "dusk",
  "evening",
]);

function clockDistance(left: number, right: number): number {
  const diff = Math.abs(left - right) % 1440;
  return Math.min(diff, 1440 - diff);
}

function resolveEntryMinutes(entry: LiteraryClockCorpusEntry): number {
  if (isLiteralClockLabel(entry.timeLabel)) {
    const parsed = literalLabelMinutes(entry.timeLabel);
    if (parsed !== null) return parsed;
  }
  return entry.minutes;
}

function entryClockDistance(entry: LiteraryClockCorpusEntry, targetMinutes: number): number {
  const entryMinutes = resolveEntryMinutes(entry);
  const direct = clockDistance(entryMinutes, targetMinutes);
  if (entry.twelveHour !== true) return direct;
  const shifted = clockDistance((entryMinutes + 720) % 1440, targetMinutes);
  return Math.min(direct, shifted);
}

function isLiteralClockLabel(label: string): boolean {
  return isValidClockValue(label) || /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(label);
}

function literalLabelMinutes(label: string): number | null {
  const compact = label.replace(/[^\d]/gu, "");
  if (compact.length < 3 || compact.length > 4) return null;
  const padded = compact.padStart(4, "0");
  return parseClockMinutes(padded);
}

/** `0930` / `9:30` → `09:30`; anything unparseable is kept verbatim. */
function normalizeClockLabel(label: string): string {
  const minutes = literalLabelMinutes(label);
  return minutes === null ? label : formatClockMinutes(minutes);
}

const STATIC_QUOTES: readonly {
  readonly quoteBefore: string;
  readonly matchedTimePhrase: string;
  readonly quoteAfter: string;
}[] = [
  {
    quoteBefore: "晨光尚未落笔，",
    matchedTimePhrase: "纸页先醒",
    quoteAfter: "。",
  },
  {
    quoteBefore: "钟声走过廊下，",
    matchedTimePhrase: "句子在等一个名字",
    quoteAfter: "。",
  },
  {
    quoteBefore: "夜色把字句收拢，",
    matchedTimePhrase: "明天再读",
    quoteAfter: "。",
  },
];

export interface SelectClockOptions {
  /** Minutes after midnight the visitor asked for. */
  readonly minutes: number;
  /** `HH:MM` label the visitor asked for (and the fallback `timeLabel`). */
  readonly requestedLabel: string;
  /** Optional RNG injection for deterministic tests (defaults to `Math.random`). */
  readonly random?: () => number;
}

function pickRandomDistinctEntries(
  entries: readonly LiteraryClockCorpusEntry[],
  limit: number,
  random: () => number,
): LiteraryClockCorpusEntry[] {
  const byWork = new Map<string, LiteraryClockCorpusEntry[]>();
  for (const entry of entries) {
    const key = entry.workSlug ?? `${entry.workTitle}\u0000${entry.matchedTimePhrase}`;
    const list = byWork.get(key);
    if (list) list.push(entry);
    else byWork.set(key, [entry]);
  }
  const pool = [...byWork.values()].map((list) => {
    const idx = Math.floor(random() * list.length);
    return list[Math.min(Math.max(idx, 0), list.length - 1)]!;
  });
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const tmp = pool[i]!;
    pool[i] = pool[j]!;
    pool[j] = tmp;
  }
  return pool.slice(0, limit);
}

/**
 * Pure three-tier selection over curated entries (zero cross-time contradiction).
 * 1. Exact / Shichen entries within ±15 min (`kind: "matched"`, 12h bare hours match both AM/PM).
 * 2. Current Shichen (`precision: "shichen"`) and current diurnal period imagery (`precision: "period"`,
 *    `kind: "fallback"`), strictly matching the active time of day — never pulling mismatched clock hours.
 * 3. Built-in timeless static quotes only when both Tier 1 and Tier 2 have no eligible site works.
 */
export function selectClockQuotes(
  entries: readonly LiteraryClockCorpusEntry[],
  options: SelectClockOptions,
): LiteraryClockQuoteDto[] {
  const { minutes, requestedLabel, random = Math.random } = options;
  if (entries.length === 0) {
    return staticFallbackQuotes(requestedLabel);
  }

  const currentShichen = formatShichen(minutes);
  const currentPeriod = resolveClockPeriod(minutes);

  const matchedEntries = entries
    .filter((entry) => entry.precision !== "period")
    .map((entry) => ({
      entry,
      distance: entryClockDistance(entry, minutes),
    }))
    .filter((item) => item.distance <= MATCH_WINDOW_MINUTES);

  // Tier 2 pool: same Shichen (e.g. `镜[子时]` in 23:00–00:59) + same diurnal period imagery
  const sameShichenEntries = entries.filter(
    (entry) =>
      entry.precision === "shichen" && formatShichen(resolveEntryMinutes(entry)) === currentShichen,
  );
  const samePeriodEntries = entries.filter(
    (entry) =>
      entry.precision === "period" &&
      (entry.period ?? resolveClockPeriod(resolveEntryMinutes(entry))) === currentPeriod,
  );
  const tier2Pool = [...sameShichenEntries, ...samePeriodEntries];

  if (matchedEntries.length > 0) {
    const minDistance = matchedEntries.reduce(
      (best, item) => Math.min(best, item.distance),
      Number.POSITIVE_INFINITY,
    );
    const closest = matchedEntries
      .filter((item) => item.distance === minDistance)
      .map((item) => item.entry);
    const wider = matchedEntries
      .filter((item) => item.distance > minDistance)
      .map((item) => item.entry);
    const exactPicked = [
      ...pickRandomDistinctEntries(closest, QUOTE_COUNT, random),
      ...pickRandomDistinctEntries(wider, QUOTE_COUNT, random),
    ];
    const quotes: LiteraryClockQuoteDto[] = exactPicked.map((entry) =>
      entryToQuote(entry, "matched", requestedLabel),
    );
    if (quotes.length < QUOTE_COUNT && tier2Pool.length > 0) {
      const periodPad = pickRandomDistinctEntries(tier2Pool, QUOTE_COUNT, random);
      quotes.push(...periodPad.map((entry) => entryToQuote(entry, "fallback", requestedLabel)));
    }
    return padQuotes(quotes, requestedLabel);
  }

  if (tier2Pool.length > 0) {
    // Mix current Shichen entries naturally with current diurnal period imagery while preserving diversity.
    const shichenPicked =
      sameShichenEntries.length > 0 ? pickRandomDistinctEntries(sameShichenEntries, 1, random) : [];
    const periodPicked = pickRandomDistinctEntries(samePeriodEntries, QUOTE_COUNT, random);
    const combined = pickRandomDistinctEntries(
      [...shichenPicked, ...periodPicked, ...sameShichenEntries],
      QUOTE_COUNT,
      random,
    );
    return padQuotes(
      combined.map((entry) => entryToQuote(entry, "fallback", requestedLabel)),
      requestedLabel,
    );
  }

  return staticFallbackQuotes(requestedLabel);
}

function entryToQuote(
  entry: LiteraryClockCorpusEntry,
  kind: "matched" | "fallback",
  requestedLabel: string,
): LiteraryClockQuoteDto {
  return {
    kind,
    timeLabel: entry.timeLabel.length > 0 ? normalizeClockLabel(entry.timeLabel) : requestedLabel,
    quoteBefore: entry.quoteBefore,
    matchedTimePhrase: entry.matchedTimePhrase,
    quoteAfter: entry.quoteAfter,
    workTitle: entry.workTitle.length > 0 ? entry.workTitle : null,
    workSlug: entry.workSlug,
    authorDisplayText: entry.authorDisplayText,
  };
}

function padQuotes(
  quotes: readonly LiteraryClockQuoteDto[],
  requestedLabel: string,
): LiteraryClockQuoteDto[] {
  const seen = new Set<string>();
  const result: LiteraryClockQuoteDto[] = [];
  for (const quote of quotes) {
    const key = quote.workSlug ?? `${quote.quoteBefore}\u0000${quote.matchedTimePhrase}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(quote);
    if (result.length === QUOTE_COUNT) return result;
  }
  return [...result, ...staticFallbackQuotes(requestedLabel, QUOTE_COUNT - result.length)];
}

/** `count` static quotes; `timeLabel` follows the requested label. */
export function staticFallbackQuotes(
  requestedLabel: string,
  count = QUOTE_COUNT,
): LiteraryClockQuoteDto[] {
  return STATIC_QUOTES.slice(0, count).map((quote) => ({
    kind: "fallback" as const,
    timeLabel: normalizeClockLabel(requestedLabel),
    quoteBefore: quote.quoteBefore,
    matchedTimePhrase: quote.matchedTimePhrase,
    quoteAfter: quote.quoteAfter,
    workTitle: null,
    workSlug: null,
    authorDisplayText: null,
  }));
}

let corpusCache: readonly LiteraryClockCorpusEntry[] | null = null;

/** Test/ops escape hatch: point the loader at a curated corpus file. */
export const CLOCK_CORPUS_ENV = "POWLSHAW_LITERARY_CLOCK_CORPUS";

function corpusCandidatePaths(): string[] {
  const paths: string[] = [];
  const fromEnv = process.env[CLOCK_CORPUS_ENV];
  if (typeof fromEnv === "string" && fromEnv.length > 0) paths.push(fromEnv);
  const here = dirname(fileURLToPath(import.meta.url));
  paths.push(
    join(here, "..", "..", "lib", "server", "literary-clock.json"),
    join(process.cwd(), "apps", "web", "src", "lib", "server", "literary-clock.json"),
    join(process.cwd(), "src", "lib", "server", "literary-clock.json"),
  );
  return paths;
}

export function resetLiteraryClockCorpusCache(): void {
  corpusCache = null;
}

function parseCorpusEntry(raw: unknown): LiteraryClockCorpusEntry | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Row;
  const timeLabel =
    readString(row, "timeLabel") || readString(row, "time") || readString(row, "hhmm");
  const minutes =
    typeof row["minutes"] === "number" ? row["minutes"] : (literalLabelMinutes(timeLabel) ?? null);
  if (minutes === null) return null;
  const workTitle = readString(row, "workTitle") || readString(row, "title");
  const workSlug = readNullableString(row, "workSlug") ?? readNullableString(row, "slug");
  if (workTitle.length === 0 && workSlug === null) return null;
  const rawPrecision = readString(row, "precision") as LiteraryClockPrecision;
  const precision: LiteraryClockPrecision = VALID_PRECISIONS.has(rawPrecision)
    ? rawPrecision
    : "exact";
  const rawPeriod = readString(row, "period") as LiteraryClockPeriod;
  const period: LiteraryClockPeriod = VALID_PERIODS.has(rawPeriod)
    ? rawPeriod
    : resolveClockPeriod(minutes);
  const twelveHour = row["twelveHour"] === true;
  return {
    id: readString(row, "id") || `${workSlug ?? workTitle}-${minutes}`,
    workId: readNullableString(row, "workId") ?? readNullableString(row, "work_id"),
    workSlug,
    workTitle,
    authorDisplayText:
      readNullableString(row, "authorDisplayText") ?? readNullableString(row, "author"),
    minutes,
    timeLabel: formatClockMinutes(minutes),
    quoteBefore: readString(row, "quoteBefore") || readString(row, "preceding"),
    matchedTimePhrase: readString(row, "matchedTimePhrase") || readString(row, "matched"),
    quoteAfter: readString(row, "quoteAfter") || readString(row, "following"),
    precision,
    period,
    twelveHour,
  };
}

export function readLiteraryClockCorpus(): readonly LiteraryClockCorpusEntry[] {
  if (corpusCache !== null) return corpusCache;
  for (const candidate of corpusCandidatePaths()) {
    if (!existsSync(candidate)) continue;
    try {
      const parsed: unknown = JSON.parse(readFileSync(candidate, "utf8"));
      const rows = Array.isArray(parsed)
        ? parsed
        : typeof parsed === "object" && parsed !== null && Array.isArray((parsed as Row)["entries"])
          ? ((parsed as Row)["entries"] as unknown[])
          : [];
      const entries: LiteraryClockCorpusEntry[] = [];
      for (const row of rows) {
        const entry = parseCorpusEntry(row);
        if (entry !== null) entries.push(entry);
      }
      corpusCache = entries.sort(
        (left, right) => left.minutes - right.minutes || left.id.localeCompare(right.id),
      );
      return corpusCache;
    } catch {
      // A malformed curated file must not fail the clock; try the next path.
    }
  }
  corpusCache = [];
  return corpusCache;
}

function readExcludedWorkIds(value: string | null): Set<string> {
  if (value === null) return new Set();
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string"));
  } catch {
    return new Set();
  }
}

export interface PublishedClockCatalog {
  readonly publishedSlugs: readonly string[];
  readonly excludedWorkIds: readonly string[];
}

async function publishedSlugs(client: LibsqlClient): Promise<Set<string>> {
  const works = await client.execute("SELECT slug FROM works WHERE visibility = 'published'");
  return new Set(works.rows.map((row) => readString(row, "slug")));
}

export async function getPublishedClockCatalog(): Promise<PublishedClockCatalog> {
  "use cache";
  cacheLife("hours");
  cacheTag(CACHE_TAGS.home(), CACHE_TAGS.siteCopy());
  const { client } = await getDatabase();
  const [works, settings] = await Promise.all([
    client.execute("SELECT slug FROM works WHERE visibility = 'published'"),
    client.execute({
      sql: "SELECT value_json FROM site_settings WHERE key = ? LIMIT 1",
      args: [CLOCK_EXCLUDED_WORK_IDS_KEY],
    }),
  ]);
  return {
    publishedSlugs: works.rows.map((row) => readString(row, "slug")),
    excludedWorkIds: [
      ...readExcludedWorkIds(readNullableString(settings.rows[0] ?? {}, "value_json")),
    ],
  };
}

export async function getPublishedClockSlugs(): Promise<Set<string>> {
  const catalog = await getPublishedClockCatalog();
  return new Set(catalog.publishedSlugs);
}

/**
 * Loads the clock quotes for `hhmm` (or the current Shanghai time). Never throws:
 * DB corruption, a missing corpus and an empty visible corpus all end in the
 * three static fallback quotes.
 */
export async function loadLiteraryClock(
  client: LibsqlClient | null,
  hhmm?: string | null,
  cached?: Set<string> | PublishedClockCatalog,
): Promise<readonly LiteraryClockQuoteDto[]> {
  const requested =
    typeof hhmm === "string" && isValidClockValue(hhmm) ? hhmm : formatShanghaiClock(new Date());
  const minutes = parseClockMinutes(requested) ?? 0;

  let excluded = new Set<string>();
  let visibleWorks = new Set<string>();
  let hasCatalog = false;

  if (cached !== undefined) {
    if (cached instanceof Set) {
      visibleWorks = cached;
      hasCatalog = true;
    } else {
      visibleWorks = new Set(cached.publishedSlugs);
      excluded = new Set(cached.excludedWorkIds);
      hasCatalog = true;
    }
  }

  if (client !== null && (!hasCatalog || cached instanceof Set)) {
    try {
      const settings = await client.execute({
        sql: "SELECT value_json FROM site_settings WHERE key = ? LIMIT 1",
        args: [CLOCK_EXCLUDED_WORK_IDS_KEY],
      });
      excluded = readExcludedWorkIds(readNullableString(settings.rows[0] ?? {}, "value_json"));

      if (!hasCatalog) {
        visibleWorks = await publishedSlugs(client);
        hasCatalog = true;
      }
    } catch {
      // Cold start / broken DB: fall through to the corpus-only view.
    }
  }

  const corpus = readLiteraryClockCorpus();
  const usable = !hasCatalog
    ? corpus
    : corpus.filter((entry) => {
        if (entry.workSlug === null) return false;
        return visibleWorks.has(entry.workSlug);
      });
  const filtered =
    excluded.size === 0
      ? usable
      : usable.filter((entry) => {
          if (entry.workId !== null && excluded.has(entry.workId)) return false;
          return entry.workSlug === null || !excluded.has(entry.workSlug);
        });

  if (filtered.length === 0) return staticFallbackQuotes(requested);
  return selectClockQuotes(filtered, { minutes, requestedLabel: requested });
}
