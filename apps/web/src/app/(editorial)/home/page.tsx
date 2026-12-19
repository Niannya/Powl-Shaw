import { loadEventNavigation } from "@/app/(editorial)/_lib/events-data";
import type { Metadata } from "next";
import { cacheLife, cacheTag } from "next/cache";
import { CACHE_TAGS, EVENT_ACTIVITY_META, FOUNDED_YEAR } from "@powlshaw/contracts";
import {
  HomeEditorialExperience,
  type MainChronicleYearRow,
  type SpecialActivityYearRow,
} from "@/components/editorial/HomeEditorialExperience";
import { getResolvedExtraCopyCached, getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { getDatabase } from "@/server/db";
import { getHomePageData } from "@/server/queries/home";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const copy = await getResolvedSiteCopyCached();
  return {
    title: copy.pages.home.offseasonTitle,
    description: copy.chrome.siteDescription,
    robots: { index: true, follow: true },
  };
}

const CHINESE_EDITION_NUMERALS = [
  "零",
  "一",
  "二",
  "三",
  "四",
  "五",
  "六",
  "七",
  "八",
  "九",
  "十",
] as const;

const EDITION_PREFIX = /^第\s*(\d+|[一二三四五六七八九十])\s*届\s*破晓[\s·・:：]*/u;

function formatEditionOrdinal(editionNumber: number): string {
  return `第${CHINESE_EDITION_NUMERALS[editionNumber] ?? editionNumber}届`;
}

function readRoundNumber(value: string): number | null {
  const round =
    /(?:^|[-_\s])(?:round[-_\s]*|r[-_\s]*)?(10|[1-9])$/iu.exec(value)?.[1] ??
    /第?\s*(10|[1-9]|[一二三四五六七八九十])\s*轮/u.exec(value)?.[1];

  if (round === undefined) return null;
  return /^\d+$/u.test(round)
    ? Number(round)
    : CHINESE_EDITION_NUMERALS.findIndex((numeral) => numeral === round);
}

function formatActivityLabel(title: string, year: number): string {
  const activity = title
    .trim()
    .replace(
      /^(?:(?:19|20)\d{2}\s*年[\s·・:：]*|第\s*(?:\d+|[一二三四五六七八九十])\s*届\s*破晓[\s·・:：]*|破晓[\s·・:：]*)+/u,
      "",
    )
    .replace(/^夏季活动/u, "夏活")
    .replace(/^冬季活动/u, "冬活")
    .replace(/\s*[·・]\s*/gu, "·");

  return `${year}年${activity || title.trim()}`;
}

function resolveChronicleYear(input: {
  readonly category: string;
  readonly editionNumber: number | null;
  readonly title: string;
  readonly slug: string;
  readonly parsedYear: number;
  readonly currentYear: number;
}): number {
  // Activities whose real run year is known explicitly win over any heuristic
  // (folder names carry the season year, not the run year).
  const activityMeta = EVENT_ACTIVITY_META[input.slug];
  if (activityMeta !== undefined) return activityMeta.year;

  const edition =
    input.editionNumber !== null && input.editionNumber >= 1 && input.editionNumber <= 10
      ? input.editionNumber
      : null;

  // Canonical main-edition events map 1st..10th cleanly onto 2017..2026 even when
  // historical migration timestamps all share the import date.
  if (input.category === "powlshaw_main" && edition !== null) {
    return FOUNDED_YEAR + edition - 1;
  }

  // Special activities often carry the authoritative year in their title or slug
  // (e.g. `第4届破晓 · 2021年夏季活动`, `legacy-8-winter-2025`).
  const explicitYear =
    /(?:^|\D)((?:201[7-9]|202[0-9]))(?:\D|$)/u.exec(input.title) ??
    /(?:^|\D)((?:201[7-9]|202[0-9]))(?:\D|$)/u.exec(input.slug);
  if (explicitYear?.[1] !== undefined) {
    return Number.parseInt(explicitYear[1], 10);
  }

  // Activity titles without an explicit year still encode the edition
  // (e.g. `第5届破晓人月计划` -> 2021, `第7届破晓友谊赛` -> 2023).
  if (edition !== null) {
    return FOUNDED_YEAR + edition - 1;
  }

  return Number.isInteger(input.parsedYear) && input.parsedYear >= FOUNDED_YEAR
    ? input.parsedYear
    : input.currentYear;
}

async function getChronicleRowsCached(): Promise<{
  mainChronicleRows: MainChronicleYearRow[];
  specialActivityRows: SpecialActivityYearRow[];
}> {
  "use cache";
  cacheLife("minutes");
  cacheTag(CACHE_TAGS.home(), CACHE_TAGS.eventsIndex());

  const handle = await getDatabase();
  const res = await handle.client.execute({
    sql: `SELECT event.slug, event.title, event.category,
                 COALESCE(event.edition_number, parent.edition_number) AS edition_number,
                 event.round_code, event.parent_event_id,
                 COALESCE(event.writing_deadline_at, event.created_at) AS ref_date
            FROM events AS event
            LEFT JOIN events AS parent ON parent.id = event.parent_event_id AND parent.taken_down_at IS NULL
           WHERE event.taken_down_at IS NULL AND event.status='archived' AND event.category IN ('powlshaw_main', 'special_event')
           ORDER BY edition_number DESC, ref_date ASC, event.id ASC`,
    args: [],
  });

  const currentYear = 2026;
  const mainByYear = new Map<
    number,
    Array<{
      slug: string;
      editionNumber: number;
      isRound: boolean;
      roundNumber: number | null;
    }>
  >();
  const specialByYear = new Map<number, SpecialActivityYearRow["activities"][number][]>();

  for (const row of res.rows) {
    const rec = row as Record<string, unknown>;
    const slug = typeof rec["slug"] === "string" ? rec["slug"] : "";
    const title = typeof rec["title"] === "string" ? rec["title"] : "";
    if (!slug || !title.trim()) continue;

    const category = typeof rec["category"] === "string" ? rec["category"] : "";
    const editionRaw = rec["edition_number"];
    const titleEdition = EDITION_PREFIX.exec(title.trim())?.[1];
    const editionNumber =
      typeof editionRaw === "number" && Number.isInteger(editionRaw)
        ? editionRaw
        : titleEdition === undefined
          ? null
          : /^\d+$/u.test(titleEdition)
            ? Number(titleEdition)
            : CHINESE_EDITION_NUMERALS.findIndex((numeral) => numeral === titleEdition);
    const refDate = typeof rec["ref_date"] === "string" ? rec["ref_date"] : "";
    const year = resolveChronicleYear({
      category,
      editionNumber,
      title,
      slug,
      parsedYear: Number.parseInt(refDate.slice(0, 4), 10),
      currentYear,
    });

    if (category === "powlshaw_main") {
      const roundCode = rec["round_code"];
      const roundText =
        typeof roundCode === "string" || typeof roundCode === "number"
          ? String(roundCode).trim()
          : "";
      const isRound = roundText !== "" || rec["parent_event_id"] != null;
      const editions = mainByYear.get(year) ?? [];
      editions.push({
        slug,
        editionNumber: editionNumber ?? year - FOUNDED_YEAR + 1,
        isRound,
        roundNumber: isRound
          ? (readRoundNumber(roundText) ??
            readRoundNumber(EDITION_PREFIX[Symbol.replace](title.trim(), "")) ??
            readRoundNumber(/(?:^|[-_])(?:round[-_]*|r[-_]*)(?:10|[1-9])$/iu.exec(slug)?.[0] ?? ""))
          : null,
      });
      mainByYear.set(year, editions);
    } else if (category === "special_event") {
      // Archived friendship events and child rounds merged into an archived parent series
      // stay reachable by direct URL without creating duplicate entries in the home chronicle.
      if (/-friendship$/u.test(slug)) continue;
      if (rec["parent_event_id"] != null) continue;
      const activities = specialByYear.get(year) ?? [];
      activities.push({
        slug,
        label: formatActivityLabel(title, year),
        href: `/events/${encodeURIComponent(slug)}`,
      });
      specialByYear.set(year, activities);
    }
  }

  const mainChronicleRows = Array.from(
    { length: currentYear - FOUNDED_YEAR + 1 },
    (_, index): MainChronicleYearRow => {
      const year = currentYear - index;
      const editions = mainByYear.get(year) ?? [];
      const usedRounds = new Map<number, Set<number>>();
      for (const edition of editions) {
        if (edition.roundNumber === null) continue;
        const used = usedRounds.get(edition.editionNumber) ?? new Set<number>();
        used.add(edition.roundNumber);
        usedRounds.set(edition.editionNumber, used);
      }

      return {
        year,
        editions: editions
          .map((edition) => {
            let roundNumber = edition.roundNumber;
            if (edition.isRound && roundNumber === null) {
              const used = usedRounds.get(edition.editionNumber) ?? new Set<number>();
              roundNumber = 1;
              while (used.has(roundNumber)) roundNumber += 1;
              used.add(roundNumber);
              usedRounds.set(edition.editionNumber, used);
            }
            return { ...edition, roundNumber };
          })
          .sort(
            (a, b) =>
              b.editionNumber - a.editionNumber || (a.roundNumber ?? 0) - (b.roundNumber ?? 0),
          )
          .map(({ slug, editionNumber, roundNumber }) => ({
            slug,
            label: `${formatEditionOrdinal(editionNumber)}破晓${
              roundNumber === null
                ? ""
                : `${CHINESE_EDITION_NUMERALS[roundNumber] ?? roundNumber}轮`
            }`,
            href:
              roundNumber === null
                ? `/powlshaw/${editionNumber}`
                : `/powlshaw/${encodeURIComponent(slug)}`,
          })),
      };
    },
  );
  const specialActivityRows = [...specialByYear.entries()]
    .sort(([a], [b]) => b - a)
    .map(([year, activities]) => ({ year, activities }));

  return { mainChronicleRows, specialActivityRows };
}

export default async function HomePage() {
  const [data, { mainChronicleRows, specialActivityRows }, siteCopy, p3Copy, navigation] =
    await Promise.all([
      getHomePageData(),
      getChronicleRowsCached(),
      getResolvedSiteCopyCached(),
      getResolvedExtraCopyCached("p3"),
      loadEventNavigation(),
    ]);

  return (
    <HomeEditorialExperience
      data={data}
      navigation={navigation}
      mainChronicleRows={mainChronicleRows}
      specialActivityRows={specialActivityRows}
      initialClockQuote={null}
      siteCopy={siteCopy}
      p3Copy={p3Copy}
    />
  );
}
