import Link from "next/link";

import { PublicSignature, projectedProfileSlug } from "@/components/editorial/PublicSignature";
import { formatSiteCopy } from "@/config/site-copy";
import { getResolvedExtraCopyCached, getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import type {
  SalonFolioEntry as SalonFolioEntryDto,
  SalonFolioStatus,
} from "@/server/salon/folios";
import { SalonPinButton } from "./SalonPinButton";

/** `2026-12-11T…` → `2026·12·11`；非法值原样回落，不抛错。 */
function folioDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return match === null ? iso : `${match[1]}·${match[2]}·${match[3]}`;
}

function statusLabelFor(
  status: SalonFolioStatus,
  foliosCopy: { readonly modeSerializing: string; readonly modeWip: string },
): string {
  if (status === "serializing") return foliosCopy.modeSerializing;
  if (status === "wip") return foliosCopy.modeWip;
  return "";
}

interface BylineProps {
  readonly entry: SalonFolioEntryDto;
}

/**
 * 眉行署名：每位合著者各自解析账号主页，只有服务端投影出合法 `profileSlug` 才链到
 * `/authors/[slug]`；没有归属就保持纯文本。合著超 2 人折叠为「甲、乙 等 N 人」，
 * 折叠态不把整段指向首位作者（那会制造“第二个人主页”）。
 */
export async function FolioByline({ entry }: Readonly<BylineProps>) {
  const authors = entry.byline;
  if (authors.length === 0) return null;

  const foliosCopy = await getResolvedExtraCopyCached("folios");
  const prefix = formatSiteCopy(foliosCopy.authoredByTemplate, { names: "" }).trimEnd();
  const rowClass =
    "inline-flex min-h-[32px] flex-wrap items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px]";

  return (
    <span className={rowClass}>
      <span className="sr-only">{prefix}</span>
      {authors.slice(0, 2).map((author, idx) => (
        <span key={author.slug} className="inline-flex items-center">
          {idx > 0 ? <span aria-hidden="true">、</span> : null}
          <PublicSignature
            avatarSize={32}
            name={author.displayName}
            profileSlug={projectedProfileSlug(author)}
            avatarUrl={author.avatarUrl}
            nameClassName="text-[var(--ink-primary)]"
            linkClassName="text-[var(--ink-primary)] no-underline transition-colors duration-[120ms] hover:text-[var(--zone-accent-ink)] hover:underline"
          />
        </span>
      ))}
      {authors.length > 2 ? (
        <span className="ml-1">
          {formatSiteCopy(foliosCopy.coauthorFoldTemplate, {
            names: "",
            total: authors.length,
          }).trim()}
        </span>
      ) : null}
    </span>
  );
}

interface BadgeRowProps {
  readonly entry: SalonFolioEntryDto;
}

/** 右置克制的细线标：形态 / 主题词 / 兼发朱砂 / 仅成员。 */
export async function FolioBadges({ entry }: Readonly<BadgeRowProps>) {
  const foliosCopy = await getResolvedExtraCopyCached("folios");
  const statusLabel = statusLabelFor(entry.status, foliosCopy);
  const motifTag = entry.motifTag.trim();
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
      {statusLabel.length > 0 ? (
        <span>
          {entry.status === "serializing" && entry.chapter !== null
            ? formatSiteCopy(foliosCopy.serialTemplate, { chapter: entry.chapter.index })
            : statusLabel}
        </span>
      ) : null}
      {motifTag.length > 0 && motifTag !== entry.title ? <span>{motifTag}</span> : null}
      {entry.coEvent !== null ? (
        <span className="border-l border-[var(--border-hair)] pl-2.5 text-[var(--zone-accent-ink)]">
          {formatSiteCopy(foliosCopy.coEventTemplate, { title: entry.coEvent.title })}
        </span>
      ) : null}
      {entry.membersOnly ? (
        <span className="rounded bg-[var(--surface-salon-cite)] px-1.5 py-0.5">
          {foliosCopy.membersOnlyBadge}
        </span>
      ) : null}
    </div>
  );
}

export async function FolioDates({ entry }: Readonly<{ entry: SalonFolioEntryDto }>) {
  const foliosCopy = await getResolvedExtraCopyCached("folios");
  const revised =
    entry.updatedAt !== null && entry.updatedAt.slice(0, 10) !== entry.publishedAt.slice(0, 10);
  return (
    <span className="font-[family-name:var(--font-mono)] text-[12px] tabular-nums">
      {formatSiteCopy(foliosCopy.firstPublishedTemplate, {
        date: folioDate(entry.publishedAt),
      })}
      {revised
        ? ` · ${formatSiteCopy(foliosCopy.revisedTemplate, { date: folioDate(entry.updatedAt ?? "") })}`
        : null}
    </span>
  );
}

/**
 * 书卷摘录流条目（设计稿 §3.2）：眉行 → 题名 → 连载副行 → 朱雀仿宋摘录 → 落款尾行。
 * 全程零图片、零卡片套娃；条目之间只靠 `divide-y` 的 1px 细线与 28–32px 留白隔断。
 */
export async function SalonFolioEntry({
  entry,
  readAction,
  canPin = false,
}: Readonly<{ entry: SalonFolioEntryDto; readAction: string; canPin?: boolean }>) {
  const [foliosCopy, siteCopy] = await Promise.all([
    getResolvedExtraCopyCached("folios"),
    getResolvedSiteCopyCached(),
  ]);
  const headingId = `folio-entry-${entry.slug}`;
  return (
    <article aria-labelledby={headingId} className="py-6">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[var(--ink-muted)]">
          {entry.isPinned ? (
            <span className="rounded bg-[var(--surface-salon-cite)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--zone-accent-ink)]">
              {siteCopy.pages.salon.pinnedBadge}
            </span>
          ) : null}
          <FolioByline entry={entry} />

          <FolioDates entry={entry} />
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <FolioBadges entry={entry} />
          {canPin ? (
            <SalonPinButton
              targetType="folio_work"
              targetId={entry.slug}
              isPinned={entry.isPinned}
            />
          ) : null}
        </div>
      </div>

      <h3
        id={headingId}
        className="mt-2.5 mb-0 max-w-[42rem] font-[family-name:var(--font-display-serif)] text-[1.18rem] leading-[1.42] font-normal tracking-[0.03em] text-[var(--ink-primary)] sm:text-[1.35rem]"
      >
        <Link
          href={`/works/${encodeURIComponent(entry.slug)}`}
          className="ps-work-row ps-folio-title ps-tap-44 inline-flex max-w-full items-center"
        >
          <span className="ps-work-row-title">{entry.title}</span>
        </Link>
      </h3>

      {entry.chapter !== null ? (
        <p className="mt-1 mb-0 font-[family-name:var(--font-body-serif)] text-[0.82rem] leading-[1.6] text-[var(--ink-muted)]">
          {formatSiteCopy(foliosCopy.serialLatestTemplate, {
            title: entry.chapter.title,
          })}
        </p>
      ) : null}

      {entry.excerpt.length > 0 ? (
        <p className="mt-3 mb-0 line-clamp-2 max-w-[42rem] font-[family-name:var(--font-marginalia)] text-[0.94rem] leading-[1.82] tracking-[0.01em] text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
          {entry.excerpt}
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5">
        {entry.doneCount > 0 || entry.wishCount > 0 ? (
          <span className="font-[family-name:var(--font-mono)] text-[12px] tabular-nums text-[var(--ink-muted)]">
            {formatSiteCopy(foliosCopy.doneCountTemplate, { count: entry.doneCount })}
            <span aria-hidden="true"> · </span>
            {formatSiteCopy(foliosCopy.wishCountTemplate, { count: entry.wishCount })}
          </span>
        ) : null}
        <Link
          href={`/works/${encodeURIComponent(entry.slug)}`}
          aria-label={readAction + " · " + entry.title}
          className="ps-sweep-link ml-auto font-[family-name:var(--font-ui)] text-[12.5px] font-medium"
          data-tone="salon"
        >
          {readAction}
          <span aria-hidden="true">→</span>
        </Link>
      </div>
    </article>
  );
}

/**
 * 编目索引行（设计稿 §3.3 目录形态）：单行紧凑、等宽日期、同一套眉行语法。
 * 目录只压排印密度，不隐藏任何筛选语义。
 */
export async function SalonFolioCatalogRow({
  entry,
  canPin = false,
}: Readonly<{ entry: SalonFolioEntryDto; canPin?: boolean }>) {
  const siteCopy = await getResolvedSiteCopyCached();
  return (
    <li className="py-2.5 first:pt-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
          {entry.isPinned ? (
            <span className="rounded bg-[var(--surface-salon-cite)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--zone-accent-ink)]">
              {siteCopy.pages.salon.pinnedBadge}
            </span>
          ) : null}
          <Link
            href={`/works/${encodeURIComponent(entry.slug)}`}
            className="ps-work-row ps-folio-title ps-tap-44 inline-flex min-w-0 items-center font-[family-name:var(--font-display-serif)] text-[1rem] leading-[1.5] tracking-[0.02em]"
          >
            <span className="ps-work-row-title">《{entry.title}》</span>
          </Link>
          <FolioByline entry={entry} />
        </div>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <FolioBadges entry={entry} />
          <FolioDates entry={entry} />
          {canPin ? (
            <SalonPinButton
              targetType="folio_work"
              targetId={entry.slug}
              isPinned={entry.isPinned}
            />
          ) : null}
        </div>
      </div>
    </li>
  );
}
