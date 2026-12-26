import type { Metadata } from "next";
import Link from "next/link";
import Form from "next/form";
import { connection } from "next/server";
import { getDatabase } from "@/server/db";
import { countFolioCollections, folioCollections } from "@/server/salon/collections";
import { loadSalonViewerContext } from "@/app/(editorial)/salon/_data";
import { getResolvedExtraCopyCached, getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import {
  ArictiaButton,
  EmptyState,
  HairlineInput,
  PaperButton,
  RouteHeadingFocus,
} from "@/components/primitives";
import { FolioCollectionCard } from "@/components/salon/FolioCollectionCard";

export const instant = false;

const COLLECTIONS_PAGE_SIZE = 24;

export async function generateMetadata(): Promise<Metadata> {
  const [copy, c] = await Promise.all([
    getResolvedSiteCopyCached(),
    getResolvedExtraCopyCached("collections"),
  ]);
  return {
    title: `${c.allHeading} · ${copy.pages.salon.foliosHeading}`,
    description: c.personalHelp,
    robots: { index: false, follow: false },
  };
}

function firstParam(value: string | string[] | undefined): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value) && typeof value[0] === "string") return value[0].trim();
  return "";
}

function collectionsHref(page: number, query: string): string {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (page > 1) params.set("page", String(page));
  const qs = params.toString();
  return qs ? `/salon/folios/collections?${qs}` : "/salon/folios/collections";
}

export default async function FolioCollectionsDirectoryPage({
  searchParams,
}: Readonly<{
  searchParams: Promise<{ q?: string | string[]; page?: string | string[] }>;
}>) {
  await connection();
  const [sp, viewer, siteCopy, c] = await Promise.all([
    searchParams,
    loadSalonViewerContext(),
    getResolvedSiteCopyCached(),
    getResolvedExtraCopyCached("collections"),
  ]);
  const query = firstParam(sp.q).slice(0, 80);
  const rawPage = Number(firstParam(sp.page) || "1");
  const isMember = Boolean(viewer.actor);

  const { client } = await getDatabase();
  const total = await countFolioCollections(client, isMember, query);
  const totalPages = Math.max(1, Math.ceil(total / COLLECTIONS_PAGE_SIZE));
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? Math.min(rawPage, totalPages) : 1;
  const items = await folioCollections(client, isMember, {
    limit: COLLECTIONS_PAGE_SIZE,
    offset: (page - 1) * COLLECTIONS_PAGE_SIZE,
    query,
  });

  const { pages } = siteCopy;

  return (
    <div data-zone="salon" className="flex flex-col gap-6">
      <RouteHeadingFocus targetId="folio-collections-heading" />

      <BreadcrumbBar
        backHref="/salon/folios"
        items={[
          { label: "首页", href: "/home" },
          { label: pages.salon.title, href: "/salon" },
          { label: pages.salon.foliosHeading, href: "/salon/folios" },
          { label: c.allHeading },
        ]}
      />

      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-hair)] pb-4">
        <div>
          <h1
            id="folio-collections-heading"
            tabIndex={-1}
            className="m-0 font-[family-name:var(--font-display-serif)] text-[clamp(1.5rem,2.6vw,2rem)] leading-[1.3] font-normal tracking-[0.04em] text-[var(--ink-primary)] outline-none"
          >
            {c.allHeading}
          </h1>
          <p className="m-0 mt-1.5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)]">
            共 {total} 个合集{query ? `（按「${query}」筛选）` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <ArictiaButton href="/salon/folios/new" tone="ink">
            {c.personal}
          </ArictiaButton>
        </div>
      </header>

      <Form
        role="search"
        action="/salon/folios/collections"
        className="flex flex-wrap items-end gap-3 border-y border-[var(--border-hair)] bg-[var(--bg-whisper)] px-4 py-3"
      >
        <HairlineInput
          key={query}
          type="search"
          name="q"
          maxLength={80}
          label="查找合集"
          placeholder="输入合集标题、前言或作者名"
          defaultValue={query}
          containerClassName="min-w-0 flex-1"
        />
        <PaperButton type="submit" variant="primary">
          查找
        </PaperButton>
        {query ? (
          <Link
            href="/salon/folios/collections"
            className="inline-flex min-h-[44px] items-center px-2 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)] underline underline-offset-4 hover:text-[var(--ink-primary)]"
          >
            清除筛选
          </Link>
        ) : null}
      </Form>

      {items.length === 0 ? (
        <EmptyState
          message={
            query ? "没有找到匹配的个人合集，可以换个关键词试试。" : "暂时还没有公开的个人合集。"
          }
          action={
            query ? (
              <Link
                href="/salon/folios/collections"
                className="ps-btn-editorial-rule inline-flex items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium"
                data-tone="salon"
              >
                查看全部合集
              </Link>
            ) : undefined
          }
        />
      ) : (
        <ul className="m-0 grid list-none grid-cols-1 gap-3.5 p-0 sm:grid-cols-2">
          {items.map((item) => (
            <li key={item.id} className="min-w-0">
              <FolioCollectionCard item={item} canPin={viewer.canPin} />
            </li>
          ))}
        </ul>
      )}

      {totalPages > 1 ? (
        <nav
          aria-label="合集分页"
          className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hair)] pt-4 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)]"
        >
          {page > 1 ? (
            <Link
              href={collectionsHref(page - 1, query)}
              className="inline-flex min-h-[44px] items-center text-[var(--ink-primary)] no-underline hover:text-[var(--zone-accent-ink)] hover:underline"
            >
              ← 上一页
            </Link>
          ) : (
            <span aria-hidden="true" />
          )}
          <span className="font-[family-name:var(--font-mono)] text-[12px] tabular-nums">
            第 {page} / {totalPages} 页
          </span>
          {page < totalPages ? (
            <Link
              href={collectionsHref(page + 1, query)}
              className="inline-flex min-h-[44px] items-center text-[var(--zone-accent-ink)] no-underline hover:underline"
            >
              下一页 →
            </Link>
          ) : (
            <span aria-hidden="true" />
          )}
        </nav>
      ) : null}
    </div>
  );
}
