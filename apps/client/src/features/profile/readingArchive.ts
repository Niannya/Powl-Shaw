import type { ReadingStatsSummary, ShelfBook } from "@/ports/types";

export type Period = "month" | "year" | "all";
export interface ArchivePeriod {
  scope: Period;
  year: number;
  month: number;
}
export const twoDigits = (n: number) => String(n).padStart(2, "0");

export function localMonth(now = new Date()): ArchivePeriod {
  return { scope: "month", year: now.getFullYear(), month: now.getMonth() + 1 };
}

export function stepPeriod(period: ArchivePeriod, step: number): ArchivePeriod {
  if (period.scope === "all") return period;
  if (period.scope === "year") return { ...period, year: period.year + step };
  const date = new Date(period.year, period.month - 1 + step, 1);
  return localMonth(date);
}

export function periodKey({ scope, year, month }: ArchivePeriod) {
  return scope === "all" ? "" : scope === "year" ? String(year) : `${year}-${twoDigits(month)}`;
}

export function periodTitle({ scope, year, month }: ArchivePeriod) {
  return scope === "all"
    ? "全部阅读记录"
    : scope === "year"
      ? `${year} 年`
      : `${year} 年 ${month} 月`;
}

export function duration(minutes: number) {
  if (minutes < 60) return `${minutes} 分钟`;
  return `${Math.floor(minutes / 60)} 小时${minutes % 60 ? ` ${minutes % 60} 分钟` : ""}`;
}

export const sealTier = (minutes: number) =>
  minutes >= 60 ? 3 : minutes >= 20 ? 2 : minutes > 0 ? 1 : 0;

function groupDays(stats: ReadingStatsSummary, key: string) {
  const byDate = new Map<string, { minutes: number; books: Set<string> }>();
  // The native store identifies books by ID. The browser store records the title.
  for (const day of stats.days) {
    if (!day.date.startsWith(key)) continue;
    const entry = byDate.get(day.date) ?? { minutes: 0, books: new Set<string>() };
    entry.minutes += day.minutes;
    for (const book of day.booksRead) if (book) entry.books.add(book);
    byDate.set(day.date, entry);
  }
  return byDate;
}

function plainTitle(value: string) {
  return /^(?:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|[a-f0-9]{32,}|[0-9A-HJKMNP-TV-Z]{26})$/i.test(
    value,
  )
    ? "未命名书籍"
    : value;
}

function localCover(url: ShelfBook["coverUrl"], native: boolean) {
  if (!url) return undefined;
  if (/^(?:blob:|data:image\/(?:png|jpe?g|webp|gif|avif);base64,)/i.test(url)) return url;
  // The reader host serves these paths from the device on the native clients only.
  const localPath =
    /^(?:http:\/\/psreader\.localhost|psreader:\/\/localhost)\/v3\/[a-f0-9]{32}\/cover$/;
  return native && localPath.test(url) ? url : undefined;
}

export function booksForDay(
  stats: ReadingStatsSummary,
  books: readonly ShelfBook[],
  date: string,
  source: "id" | "title",
) {
  const refs = groupDays(stats, date).get(date)?.books;
  if (!refs?.size) return [];

  const matches = new Map<string, ShelfBook | null>();
  for (const book of books) {
    const key = book[source];
    // Count withdrawn copies too. A shared title must never identify another edition.
    if (refs.has(key)) matches.set(key, matches.has(key) ? null : book);
  }
  return Array.from(refs, (key) => {
    const book = matches.get(key);
    const fallback = source === "title" ? plainTitle(key.trim()) : "";
    const title = book?.title.trim() || fallback || "未命名书籍";
    if (!book || book.coReadingTakenDown) return { key, title };
    return {
      key,
      title,
      author: book.author.trim(),
      coverUrl: localCover(book.coverUrl, source === "id"),
      isFinished: book.isFinished,
    };
  });
}

export function buildArchive(
  stats: ReadingStatsSummary,
  books: readonly ShelfBook[],
  period: ArchivePeriod,
) {
  const { scope, year, month } = period;
  const key = periodKey(period);
  const titles = new Map(books.map((b) => [b.id, b.title]));
  const byDate = groupDays(stats, key);
  const titleOf = (book: string) => titles.get(book) ?? plainTitle(book);
  const bookDays = new Map<string, number>();
  const byYear = new Map<number, { minutes: number; days: number }>();
  const months = Array.from({ length: 12 }, (_, i) => ({ number: i + 1, minutes: 0, days: 0 }));
  let minutes = 0,
    activeDays = 0;
  for (const [date, day] of byDate) {
    if (day.minutes <= 0) continue;
    minutes += day.minutes;
    activeDays++;
    const yearNumber = Number(date.slice(0, 4));
    const y = byYear.get(yearNumber) ?? { minutes: 0, days: 0 };
    y.minutes += day.minutes;
    y.days++;
    byYear.set(yearNumber, y);
    const m = months[Number(date.slice(5, 7)) - 1];
    if (m) {
      m.minutes += day.minutes;
      m.days++;
    }
    for (const book of day.books) bookDays.set(book, (bookDays.get(book) ?? 0) + 1);
  }
  const ranking = Array.from(bookDays, ([id, days]) => ({ id, title: titleOf(id), days })).sort(
    (a, b) => b.days - a.days || a.title.localeCompare(b.title, "zh-CN"),
  );
  const firstWeekday = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  const cells =
    scope === "month"
      ? Array.from({ length: new Date(year, month, 0).getDate() }, (_, index) => {
          const day = index + 1;
          const date = `${key}-${twoDigits(day)}`;
          const entry = byDate.get(date);
          const value = entry?.minutes ?? 0;
          return {
            day,
            date,
            minutes: value,
            tier: sealTier(value),
            books: entry ? Array.from(entry.books, titleOf) : [],
          };
        })
      : [];
  const years = Array.from(byYear, ([number, entry]) => ({ number, ...entry })).sort(
    (a, b) => b.number - a.number,
  );
  return {
    key,
    period,
    title: periodTitle(period),
    minutes: scope === "all" ? stats.totalMinutes : minutes,
    activeDays,
    ranking,
    firstWeekday,
    cells,
    months,
    years,
  };
}

export type ReadingArchive = ReturnType<typeof buildArchive>;
