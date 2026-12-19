import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { RetroPostList } from "@/components/time-machine/RetroPostList";
import { RetroShell } from "@/components/time-machine/RetroShell";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";
import { getPastMonthlyArchive } from "@/server/queries/time-machine";

export const instant = false;

interface PastArchivePageProps {
  readonly params: Promise<{ readonly year: string; readonly month: string }>;
  readonly searchParams: Promise<{ readonly page?: string | string[] }>;
}

function parseIntStrict(value: string): number {
  return /^\d+$/.test(value) ? Number.parseInt(value, 10) : Number.NaN;
}

function readPage(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
}

export async function generateMetadata({ params }: PastArchivePageProps): Promise<Metadata> {
  const [{ year, month }, tmCopy] = await Promise.all([
    params,
    getResolvedExtraCopyCached("timeMachine"),
  ]);
  const y = parseIntStrict(year);
  const m = parseIntStrict(month);
  const label =
    Number.isInteger(y) && Number.isInteger(m) && m >= 1 && m <= 12 ? `${y}年${m}月` : "";
  return {
    title: label ? `${tmCopy.feed.archiveHeadingPrefix}${label}` : tmCopy.states.notFoundTitle,
    robots: { index: false, follow: false },
  };
}

export default async function PastArchivePage({ params, searchParams }: PastArchivePageProps) {
  const [{ year, month }, sp, tmCopy] = await Promise.all([
    params,
    searchParams,
    getResolvedExtraCopyCached("timeMachine"),
  ]);
  const y = parseIntStrict(year);
  const m = parseIntStrict(month);
  if (!Number.isInteger(y) || !Number.isInteger(m) || y < 2000 || y > 2100 || m < 1 || m > 12) {
    notFound();
  }

  const page = readPage(sp.page);
  const { sidebar, label, feed, valid } = await getPastMonthlyArchive(y, m, page);
  if (!valid) notFound();

  const feedCopy = tmCopy.feed;
  const paddedMonth = String(m).padStart(2, "0");

  return (
    <RetroShell sidebar={sidebar}>
      <RetroPostList
        heading={`${feedCopy.archiveHeadingPrefix}${label}`}
        feed={feed}
        baseHref={`/past/archive/${y}/${paddedMonth}`}
        emptyMessage={feedCopy.emptyArchive}
        showBackToHome
      />
    </RetroShell>
  );
}
