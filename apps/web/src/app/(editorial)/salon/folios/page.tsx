import { Suspense } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { loadSalonFoliosPageData } from "@/app/(editorial)/salon/_data";
import { SALON_FOLIOS_COPY } from "@/config/site-copy";
import { SalonFoliosBoard } from "@/components/salon/SalonFoliosBoard";
import { SalonLoadingFallback } from "@/components/salon/SalonLoadingFallback";
import type { SalonFoliosSearchParams } from "@/server/salon/folios";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const copy = await getResolvedSiteCopyCached();
  return {
    title: `${SALON_FOLIOS_COPY.foliosHeading} · ${copy.pages.salon.title}`,
    description: SALON_FOLIOS_COPY.foliosLead,
    robots: { index: false, follow: false },
  };
}

interface SalonFoliosPageProps {
  readonly searchParams: Promise<{
    readonly view?: string | string[];
    readonly scope?: string | string[];
    readonly mode?: string | string[];
    readonly motif?: string | string[];
    readonly sort?: string | string[];
    readonly cursor?: string | string[];
  }>;
}

function firstParam(value: string | string[] | undefined): string | undefined {
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  if (Array.isArray(value) && typeof value[0] === "string" && value[0].trim().length > 0) {
    return value[0].trim();
  }
  return undefined;
}

async function SalonFoliosStream({ searchParams }: Readonly<SalonFoliosPageProps>) {
  const sp = await searchParams;
  const raw: SalonFoliosSearchParams = {
    view: firstParam(sp.view),
    scope: firstParam(sp.scope),
    mode: firstParam(sp.mode),
    motif: firstParam(sp.motif),
    sort: firstParam(sp.sort),
    cursor: firstParam(sp.cursor),
  };
  const { view, query } = await loadSalonFoliosPageData(raw);
  return <SalonFoliosBoard view={view} query={query} />;
}

/**
 * `/salon/folios` 展厅 FOLIOS（设计稿 §2.1）。
 * 成员视图走 `<Suspense>` 动态边界；guest 视图的缓存与标签在 `getSalonFoliosView` 内声明。
 */
export default async function SalonFoliosPage({ searchParams }: Readonly<SalonFoliosPageProps>) {
  await connection();
  return (
    <Suspense fallback={<SalonLoadingFallback variant="folios" />}>
      <SalonFoliosStream searchParams={searchParams} />
    </Suspense>
  );
}
