import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { PublicSignature, projectedProfileSlug } from "@/components/editorial/PublicSignature";
import { ArictiaButton, EmptyState, Icon, RouteHeadingFocus, Stamp } from "@/components/primitives";
import { PaperSchemePopover } from "@/components/primitives/PaperSchemePopover";
import { ProseExcerptShareWrapper } from "@/components/reading/ProseExcerptShareWrapper";
import { formatSiteCopy } from "@/config/site-copy";
import { getResolvedExtraCopyCached, getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { getOptionalServerActor } from "@/app/(editorial)/desk/_data";
import { getDatabase } from "@/server/db";
import { loadReadingEssayDetail } from "@/server/reading/essays";

export const instant = false;

export async function generateMetadata(props: {
  params: Promise<{ slug: string; essayId: string }>;
}): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  const { slug, essayId } = await props.params;
  const handle = await getDatabase();
  const detail = await loadReadingEssayDetail(handle.client, null, slug, essayId);
  return {
    title:
      detail.kind === "ok"
        ? `${detail.essay.title} · ${detail.bookTitle} · ${catalog.pages.reading.title}`
        : catalog.pages.reading.title,
    robots: { index: false, follow: false },
  };
}

export default async function ReadingEssayDetailPage(props: {
  params: Promise<{ slug: string; essayId: string }>;
}) {
  await connection();
  const { slug, essayId } = await props.params;
  const [catalog, p5Copy, actor, handle] = await Promise.all([
    getResolvedSiteCopyCached(),
    getResolvedExtraCopyCached("p5"),
    getOptionalServerActor(),
    getDatabase(),
  ]);
  const detail = await loadReadingEssayDetail(handle.client, actor?.id ?? null, slug, essayId);

  if (detail.kind === "not_found") {
    notFound();
  }

  const readingCopy = catalog.pages.reading;
  const p5 = p5Copy.reading;

  if (detail.kind === "login_required") {
    return (
      <div className="flex flex-col gap-6">
        <BreadcrumbBar
          items={[
            { label: readingCopy.title, href: "/reading" },
            { label: detail.bookTitle, href: `/reading/${encodeURIComponent(detail.bookSlug)}` },
            { label: readingCopy.essaysHeading },
          ]}
        />
        <RouteHeadingFocus targetId="reading-essay-detail-heading" />
        <h1
          id="reading-essay-detail-heading"
          tabIndex={-1}
          className="m-0 font-[family-name:var(--font-display-serif)] text-[1.5rem] font-normal text-[var(--ink-primary)]"
        >
          {readingCopy.essaysHeading}
        </h1>
        <EmptyState
          message={p5.essayMembersOnlyLoginHint}
          action={
            <ArictiaButton
              href={`/login?next=${encodeURIComponent(`/reading/${detail.bookSlug}/essays/${essayId}`)}`}
              tone="ink"
            >
              {catalog.chrome.nav.login}
            </ArictiaButton>
          }
        />
      </div>
    );
  }

  const { essay, bookSlug, bookTitle, bookAuthor } = detail;
  const needsSpoilerFold = essay.hasSpoilerWarning || essay.maxSpoilerChapterIndex !== null;

  return (
    <div className="flex flex-col gap-6">
      <BreadcrumbBar
        items={[
          { label: readingCopy.title, href: "/reading" },
          { label: bookTitle, href: `/reading/${encodeURIComponent(bookSlug)}` },
          { label: essay.title },
        ]}
      />

      <article
        data-reading-surface="true"
        className="border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-6 py-7 shadow-[var(--shadow-sheet-subtle)] sm:px-9 sm:py-9"
      >
        <RouteHeadingFocus targetId="reading-essay-detail-heading" />
        <div className="flex flex-wrap items-center gap-2.5">
          <Stamp>
            {essay.visibility === "members_only"
              ? p5.essayVisibilityMembers.slice(0, 7)
              : readingCopy.essaysHeading}
          </Stamp>
          {essay.maxSpoilerChapterIndex !== null ? (
            <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
              {formatSiteCopy(p5.matrixChapterColTemplate, {
                chapter: essay.maxSpoilerChapterIndex,
              })}
            </span>
          ) : null}
          <div className="ml-auto flex items-center gap-2">
            <PaperSchemePopover variant="eyebrow" showReadingPaper />
            <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
              {essay.publishedDateLabel}
            </span>
          </div>
        </div>

        <h1
          id="reading-essay-detail-heading"
          tabIndex={-1}
          className="m-0 mt-4 font-[family-name:var(--font-display-serif)] text-[clamp(1.55rem,2.8vw,2.15rem)] font-normal leading-[1.35] tracking-[0.03em] text-[var(--ink-primary)]"
        >
          {essay.title}
        </h1>

        <div className="mt-2.5 flex flex-wrap items-center gap-3 border-b border-[var(--border-hair)] pb-5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-muted)]">
          <PublicSignature
            name={essay.author.displayName}
            profileSlug={projectedProfileSlug(essay.author)}
            nameClassName="text-[var(--ink-secondary)]"
            linkClassName="text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)] hover:underline"
          />
          <span>
            《{bookTitle}》 · {bookAuthor}
          </span>
        </div>

        {needsSpoilerFold ? (
          <details className="mt-6 border border-dashed border-[var(--border-control)] bg-[var(--bg-whisper)] p-4">
            <summary className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)]">
              <span className="inline-flex items-center gap-2">
                <Icon
                  name="lock"
                  size={13}
                  className="shrink-0 text-[var(--accent-vermilion-ink)]"
                />
                <span>
                  {essay.maxSpoilerChapterIndex !== null
                    ? formatSiteCopy(readingCopy.essaySpoilerFoldTemplate, {
                        chapter: essay.maxSpoilerChapterIndex,
                      })
                    : p5.essayGenericSpoilerPrompt}
                </span>
              </span>
              <span className="shrink-0 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2.5 py-1 text-[12px] text-[var(--ink-primary)]">
                {p5.essayExpandAction}
              </span>
            </summary>
            <ProseExcerptShareWrapper
              html={essay.contentHtml}
              className="ps-prose mt-5 max-w-[var(--measure-book)] border-t border-[var(--border-hair)] pt-5 text-[0.98rem] leading-[1.9] text-[var(--ink-primary)]"
              sourceTitle={essay.title}
              sourceAuthor={essay.author.displayName}
              chapterTitle={`《${bookTitle}》 · ${bookAuthor}`}
              sourceKind="work"
              brandBadgeKey="shareCardSourceEssayBadge"
              publicUrlPath={
                essay.visibility === "members_only"
                  ? null
                  : `/reading/${encodeURIComponent(bookSlug)}/essays/${encodeURIComponent(essayId)}`
              }
              dateLabel={essay.publishedDateLabel}
            />
          </details>
        ) : (
          <ProseExcerptShareWrapper
            html={essay.contentHtml}
            className="ps-prose mt-6 max-w-[var(--measure-book)] text-[0.98rem] leading-[1.9] text-[var(--ink-primary)]"
            sourceTitle={essay.title}
            sourceAuthor={essay.author.displayName}
            chapterTitle={`《${bookTitle}》 · ${bookAuthor}`}
            sourceKind="work"
            brandBadgeKey="shareCardSourceEssayBadge"
            publicUrlPath={
              essay.visibility === "members_only"
                ? null
                : `/reading/${encodeURIComponent(bookSlug)}/essays/${encodeURIComponent(essayId)}`
            }
            dateLabel={essay.publishedDateLabel}
          />
        )}

        <div className="mt-8 border-t border-[var(--border-hair)] pt-4">
          <Link
            href={`/reading/${encodeURIComponent(bookSlug)}`}
            className="inline-flex min-h-[44px] items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)] hover:underline"
          >
            {p5.essayDetailBackLink}
          </Link>
        </div>
      </article>
    </div>
  );
}
