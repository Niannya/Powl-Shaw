import type { Metadata } from "next";
import { getDatabase } from "@/server/db";
import { folioCollections } from "@/server/salon/collections";
import { connection } from "next/server";
import { loadSalonFoliosPageData } from "@/app/(editorial)/salon/_data";
import { SalonFoliosBoard } from "@/components/salon/SalonFoliosBoard";
import type { SalonFoliosSearchParams } from "@/server/salon/folios";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const copy = await getResolvedSiteCopyCached();
  return {
    title: `${copy.pages.salon.foliosHeading} · ${copy.pages.salon.title}`,
    description: copy.pages.salon.foliosLead,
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
  const { view, query, viewer } = await loadSalonFoliosPageData(raw);
  const collections = await folioCollections((await getDatabase()).client, !!viewer.actor);
  return <SalonFoliosBoard collections={collections} view={view} query={query} />;
}

/**
 * `/salon/folios` 展厅 FOLIOS（设计稿 §2.1）。
 * 成员视图走 `<Suspense>` 动态边界；guest 视图的缓存与标签在 `getSalonFoliosView` 内声明。
 */
export default async function SalonFoliosPage({ searchParams }: Readonly<SalonFoliosPageProps>) {
  await connection();
  return <SalonFoliosStream searchParams={searchParams} />;
}
