"use client";

import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { useSiteCopy, useExtraCopy } from "@/lib/ui/site-copy-context";
import type { SiteCopyCatalog } from "@powlshaw/contracts";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReadingBookOverviewDto, ReadingProgressMatrixPrivateDto } from "@powlshaw/contracts";
import {
  ArictiaButton,
  EmptyState,
  Icon,
  PaperButton,
  RouteHeadingFocus,
  SectionRule,
  Stamp,
  StatusNotice,
} from "@/components/primitives";
import { formatSiteCopy } from "@/config/site-copy";
import { syncClientAccountScope } from "@/lib/ui/auth-cookie";
import {
  parseLocalReadingResumeMap,
  pickFresherResume,
  readLocalReadingResumeRaw,
  subscribeLocalReadingResume,
} from "@/lib/ui/reading-progress-beacon";
import type { ReadingBookPrivateContext } from "@/app/(editorial)/reading/_data";
import { PublicSignature, projectedProfileSlug } from "@/components/editorial/PublicSignature";
import { EnrollDialog } from "./EnrollDialog";
import { ExcerptShareDialog, type ExcerptShareSeed } from "./ExcerptShareDialog";
import { ProgressMatrixSection } from "./ProgressMatrixSection";

export interface ReadingBookClientProps {
  readonly overview: ReadingBookOverviewDto;
  readonly accessMode: "enrolled_only" | "concluded_members_readonly";
  readonly privateContext: ReadingBookPrivateContext;
}

function statusLabel(
  catalog: SiteCopyCatalog,
  status: ReadingBookOverviewDto["book"]["status"],
): string {
  switch (status) {
    case "recruiting":
      return catalog.pages.reading.statusRecruiting;
    case "active":
      return catalog.pages.reading.statusActive;
    case "concluded":
      return catalog.pages.reading.statusConcluded;
  }
}

/**
 * Refactoring UI Constraint Brief (`07 §3.2`):
 * - Primary focus: Book typographic header + single primary enrollment/reading room CTA.
 * - Secondary focus: 4-cell schedule strip + private collapsible weekly progress matrix.
 * - Tertiary focus: Spoiler-guarded long-form essay stream with on-demand expand.
 */
export function ReadingBookClient({
  overview,
  accessMode,
  privateContext,
}: Readonly<ReadingBookClientProps>) {
  const catalog = useSiteCopy();

  const router = useRouter();
  const readingCopy = catalog.pages.reading;
  const p5 = useExtraCopy("p5").reading;

  const [matrix, setMatrix] = useState<ReadingProgressMatrixPrivateDto | null>(
    privateContext.matrix,
  );
  const localResumeRaw = useSyncExternalStore(
    subscribeLocalReadingResume,
    () => readLocalReadingResumeRaw(privateContext.actorAccountScope),
    () => "",
  );
  const localResume = useMemo(
    () => parseLocalReadingResumeMap(localResumeRaw)[overview.book.slug] ?? null,
    [localResumeRaw, overview.book.slug],
  );
  useEffect(() => {
    if (privateContext.actorAccountScope) {
      syncClientAccountScope(privateContext.actorAccountScope);
    }
  }, [privateContext.actorAccountScope]);
  const [myAuthorSlug, setMyAuthorSlug] = useState<string | null>(
    privateContext.myEnrolledAuthorSlug,
  );
  const [enrollOpen, setEnrollOpen] = useState<boolean>(false);
  const [expandedEssays, setExpandedEssays] = useState<Record<string, string>>({});
  const [loadingEssayRef, setLoadingEssayRef] = useState<string | null>(null);
  const [essayError, setEssayError] = useState<string | null>(null);
  const [revealedBubbles, setRevealedBubbles] = useState<
    Record<string, { readonly quoteExact: string; readonly noteText: string }>
  >({});
  const [loadingBubbleRef, setLoadingBubbleRef] = useState<string | null>(null);
  const [bubbleError, setBubbleError] = useState<string | null>(null);
  const [shareSeed, setShareSeed] = useState<ExcerptShareSeed | null>(null);

  const myEnrollment = matrix?.myEnrollment ?? null;
  const isEnrolled = myEnrollment !== null;
  const hasChapters = overview.totalChapters > 0;
  const rawFrontierIndex = myEnrollment?.lastChapterIndex ?? 1;
  const currentChapterIndex = hasChapters
    ? Math.min(Math.max(1, rawFrontierIndex), overview.totalChapters)
    : 1;
  const spoilerLockOn = myEnrollment?.spoilerLockEnabled ?? false;
  const resumeChapterIndex = (() => {
    if (!hasChapters) return 1;
    const maxAllowed = spoilerLockOn ? currentChapterIndex : overview.totalChapters;
    const serverResume = myEnrollment
      ? {
          chapterIndex: myEnrollment.currentChapterIndex ?? myEnrollment.lastChapterIndex,
          scrollParagraph: myEnrollment.currentScrollParagraph ?? myEnrollment.lastScrollParagraph,
          scrollRatio: myEnrollment.currentScrollRatio ?? 0,
          savedAt: myEnrollment.lastReadAt ?? "",
        }
      : null;
    const picked = pickFresherResume(serverResume, localResume, { maxChapter: maxAllowed });
    return picked ? picked.chapterIndex : 1;
  })();
  const canOpenReadingRoom =
    hasChapters &&
    (isEnrolled ||
      (privateContext.isLoggedIn &&
        overview.book.status === "concluded" &&
        accessMode === "concluded_members_readonly"));

  // Honor `/reading/[slug]#chapter-<N>` links emitted by `/search` (`07 §4`, redteam P3 contract).
  useEffect(() => {
    if (!canOpenReadingRoom || typeof window === "undefined") return;
    const match = /^#chapter-(\d+)$/.exec(window.location.hash);
    if (!match?.[1]) return;
    const targetChapter = Number(match[1]);
    if (!Number.isInteger(targetChapter) || targetChapter < 1) return;
    if (spoilerLockOn && targetChapter > currentChapterIndex) return;
    router.replace(`/reading/${encodeURIComponent(overview.book.slug)}/${targetChapter}`);
  }, [canOpenReadingRoom, currentChapterIndex, overview.book.slug, router, spoilerLockOn]);

  const handleExpandBubble = async (bubbleRef: string) => {
    if (loadingBubbleRef === bubbleRef) return;
    setLoadingBubbleRef(bubbleRef);
    setBubbleError(null);
    try {
      const res = await fetch(
        `/api/reading/${encodeURIComponent(overview.book.slug)}/recent-bubbles?bubbleRef=${encodeURIComponent(bubbleRef)}`,
        { cache: "no-store" },
      );
      if (!res.ok) {
        setBubbleError(
          res.status === 401
            ? catalog.errors.unauthorized
            : catalog.errors.unexpectedErrorDescription,
        );
        return;
      }
      const data = (await res.json()) as { quoteExact?: string; noteText?: string };
      setRevealedBubbles((prev) => ({
        ...prev,
        [bubbleRef]: {
          quoteExact: data.quoteExact ?? "",
          noteText: data.noteText ?? "",
        },
      }));
    } catch {
      setBubbleError(catalog.errors.serviceUnavailableDescription);
    } finally {
      setLoadingBubbleRef(null);
    }
  };

  const handleExpandEssay = async (essayRef: string, inlineHtml: string | null) => {
    if (inlineHtml !== null) {
      setExpandedEssays((prev) => ({ ...prev, [essayRef]: inlineHtml }));
      return;
    }
    if (loadingEssayRef === essayRef) return;
    setLoadingEssayRef(essayRef);
    setEssayError(null);
    try {
      const res = await fetch(
        `/api/reading/${encodeURIComponent(overview.book.slug)}/essays?essayRef=${encodeURIComponent(essayRef)}`,
        { cache: "no-store" },
      );
      if (!res.ok) {
        setEssayError(
          res.status === 401
            ? catalog.errors.unauthorized
            : catalog.errors.unexpectedErrorDescription,
        );
        return;
      }
      const data = (await res.json()) as { contentHtml?: string };
      setExpandedEssays((prev) => ({
        ...prev,
        [essayRef]: data.contentHtml ?? p5.essayNoContentFallback,
      }));
    } catch {
      setEssayError(catalog.errors.serviceUnavailableDescription);
    } finally {
      setLoadingEssayRef(null);
    }
  };

  return (
    <div className="flex flex-col gap-[var(--spacing-2)]">
      <BreadcrumbBar
        items={[{ label: readingCopy.title, href: "/reading" }, { label: overview.book.title }]}
      />

      {/* Book Typographic Folio Header */}
      <section className="border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-6 py-7 sm:px-9 sm:py-9">
        <div className="flex flex-wrap items-center gap-3">
          <Stamp>{statusLabel(catalog, overview.book.status)}</Stamp>
          <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
            {formatSiteCopy(p5.chaptersCountTemplate, { count: overview.totalChapters })}
          </span>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-7 lg:grid-cols-12 lg:items-end">
          <div className="lg:col-span-8">
            <RouteHeadingFocus targetId="reading-book-heading" />
            <h1
              id="reading-book-heading"
              tabIndex={-1}
              className="m-0 font-[family-name:var(--font-display-serif)] text-[clamp(1.75rem,3.2vw,2.45rem)] font-normal leading-[1.3] tracking-[0.03em] text-[var(--ink-primary)]"
            >
              {overview.book.title}
            </h1>
            <p className="m-0 mt-2 font-[family-name:var(--font-marginalia)] text-[1rem] text-[var(--ink-secondary)]">
              {overview.book.bookAuthor}
            </p>
            {overview.book.introMarkdown.trim().length > 0 ? (
              <p className="m-0 mt-4 max-w-[44em] font-[family-name:var(--font-body-serif)] text-[0.96rem] leading-[1.9] whitespace-pre-wrap text-[var(--ink-secondary)]">
                {overview.book.introMarkdown}
              </p>
            ) : null}
            <p className="m-0 mt-5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-muted)] tabular-nums">
              {formatSiteCopy(p5.summaryMetaTemplate, {
                members: overview.enrolledMemberCount,
                bubbles: overview.totalSharedBubblesCount,
                essays: overview.totalEssaysCount,
              })}
            </p>
          </div>

          <div className="flex flex-col items-start gap-4 lg:col-span-4 lg:items-end">
            {isEnrolled ? (
              hasChapters ? (
                <ArictiaButton
                  href={`/reading/${encodeURIComponent(overview.book.slug)}/${resumeChapterIndex}`}
                  tone="zone"
                >
                  {formatSiteCopy(p5.continueChapterTemplate, { chapter: resumeChapterIndex })}
                </ArictiaButton>
              ) : (
                <span className="border border-dashed border-[var(--border-control)] bg-[var(--bg-whisper)] px-3.5 py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                  {p5.bookPendingUploadNotice}
                </span>
              )
            ) : overview.book.status === "concluded" &&
              accessMode === "concluded_members_readonly" &&
              privateContext.isLoggedIn ? (
              hasChapters ? (
                <ArictiaButton
                  href={`/reading/${encodeURIComponent(overview.book.slug)}/${resumeChapterIndex}`}
                  tone="zone"
                >
                  {localResume && resumeChapterIndex > 1
                    ? formatSiteCopy(p5.continueChapterTemplate, { chapter: resumeChapterIndex })
                    : p5.enterReadonlyRoomAction}
                </ArictiaButton>
              ) : (
                <span className="border border-dashed border-[var(--border-control)] bg-[var(--bg-whisper)] px-3.5 py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                  {p5.bookPendingUploadNotice}
                </span>
              )
            ) : privateContext.isLoggedIn ? (
              <ArictiaButton tone="zone" onClick={() => setEnrollOpen(true)}>
                {readingCopy.enrollAction}
              </ArictiaButton>
            ) : (
              <ArictiaButton
                href={`/login?next=${encodeURIComponent(`/reading/${overview.book.slug}`)}`}
                tone="ink"
              >
                {catalog.chrome.nav.login}
              </ArictiaButton>
            )}

            {privateContext.isLoggedIn ? (
              <Link
                href={`/reading/${encodeURIComponent(overview.book.slug)}/essays/new`}
                className="ps-spine-action"
              >
                <span>{readingCopy.writeEssayAction}</span>
                <span aria-hidden="true" className="ps-spine-action__arrow">
                  →
                </span>
              </Link>
            ) : null}
          </div>
        </div>

        {/* 4-Cell Weekly Schedule Grid */}
        {overview.book.scheduleWeeks.length > 0 ? (
          <div className="mt-7 border-t border-[var(--border-hair)] pt-5">
            <h2 className="m-0 mb-3 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.1em] text-[var(--ink-muted)]">
              {readingCopy.scheduleHeading}
            </h2>
            <ol
              className={`m-0 grid list-none grid-cols-1 gap-px bg-[var(--border-hair)] p-0 sm:grid-cols-2 ${
                overview.book.scheduleWeeks.length === 3 ? "lg:grid-cols-3" : "lg:grid-cols-4"
              }`}
            >
              {overview.book.scheduleWeeks.map((week) => (
                <li
                  key={`${week.weekNumber}-${week.label}`}
                  className="flex flex-col justify-between gap-1.5 bg-[var(--bg-whisper)] px-4 py-3"
                >
                  <span className="font-[family-name:var(--font-mono)] text-[12px] tracking-[0.06em] text-[var(--ink-muted)] tabular-nums">
                    WEEK {String(week.weekNumber).padStart(2, "0")}
                  </span>
                  <span className="font-[family-name:var(--font-body-serif)] text-[0.92rem] text-[var(--ink-primary)]">
                    {week.label}
                  </span>
                  {week.targetChapterIndex > 0 ? (
                    <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                      {formatSiteCopy(p5.matrixChapterColTemplate, {
                        chapter: week.targetChapterIndex,
                      })}
                    </span>
                  ) : null}
                </li>
              ))}
            </ol>
          </div>
        ) : null}
      </section>

      {/* Private Collapsible Weekly Progress Matrix */}
      <ProgressMatrixSection
        bookSlug={overview.book.slug}
        totalChapters={overview.totalChapters}
        enrolledMemberCount={overview.enrolledMemberCount}
        isLoggedIn={privateContext.isLoggedIn}
        actorUsername={privateContext.actorUsername}
        accountScope={privateContext.actorAccountScope ?? null}
        myEnrolledAuthorSlug={myAuthorSlug}
        matrix={matrix}
        onMatrixUpdated={(nextMatrix) => {
          setMatrix(nextMatrix);
          setRevealedBubbles({});
          router.refresh();
        }}
        onOpenEnroll={() => setEnrollOpen(true)}
      />

      {/* Recent Shared Co-Reading Highlights & Notes (Spoiler-Guarded Per-Card Fold) */}
      <section aria-label={p5.recentBubblesHeading} className="flex flex-col gap-4">
        <SectionRule
          eyebrow={`${p5.recentBubblesHeading} (${overview.totalSharedBubblesCount})`}
          spacingTop="none"
          trailing={
            privateContext.recentBubbles !== null ? (
              <Link
                href={`/reading/${encodeURIComponent(overview.book.slug)}/annotations`}
                className="inline-flex min-h-[36px] items-center font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)] no-underline underline-offset-[0.22em] hover:underline max-sm:min-h-[44px]"
              >
                {p5.recentBubblesViewAllAction}
              </Link>
            ) : undefined
          }
        />

        {bubbleError ? <StatusNotice variant="error">{bubbleError}</StatusNotice> : null}

        {privateContext.recentBubbles === null ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border border-dashed border-[var(--border-control)] bg-[var(--bg-whisper)] px-5 py-4 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)]">
            <p className="m-0">
              {privateContext.isLoggedIn ? p5.recentBubblesLockedHint : p5.recentBubblesGuestHint}
            </p>
            {privateContext.isLoggedIn ? (
              <PaperButton variant="secondary" onClick={() => setEnrollOpen(true)}>
                {readingCopy.enrollAction}
              </PaperButton>
            ) : null}
          </div>
        ) : privateContext.recentBubbles.length === 0 ? (
          <EmptyState message={p5.recentBubblesEmpty} />
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {privateContext.recentBubbles.map((item) => {
              const revealed = revealedBubbles[item.bubbleRef] ?? null;
              const liveSpoilerFolded =
                item.isSpoilerFolded || (spoilerLockOn && item.chapterIndex > currentChapterIndex);
              const isFolded = liveSpoilerFolded && revealed === null;
              const quoteText = revealed ? revealed.quoteExact : (item.quoteExact ?? "");
              const noteText = revealed ? revealed.noteText : (item.noteText ?? "");
              const canJumpChapter = !liveSpoilerFolded || !spoilerLockOn;
              const chapterLabel = `第 ${item.chapterIndex} 章${item.chapterTitle ? ` · ${item.chapterTitle}` : ""}`;

              return (
                <article
                  key={item.bubbleRef}
                  id={`bubble-${item.bubbleRef}`}
                  className="flex flex-col justify-between gap-3 border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-5 py-4"
                >
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                      <PublicSignature
                        name={item.displayName}
                        publicProfile={item.publicProfile}
                        nameClassName="text-[var(--ink-primary)]"
                      />
                      <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                        {item.createdDateLabel}
                      </span>
                    </div>

                    <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                      {chapterLabel}
                      {item.isChapterNote ? ` · ${readingCopy.chapterNotesHeading}` : ""}
                    </p>

                    {isFolded ? (
                      <div className="flex flex-wrap items-center justify-between gap-3 border border-dashed border-[var(--border-control)] bg-[var(--bg-whisper)] px-3.5 py-3">
                        <p className="m-0 flex items-center gap-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                          <Icon
                            name="lock"
                            size={12}
                            className="shrink-0 text-[var(--accent-vermilion-ink)]"
                          />
                          <span>
                            {formatSiteCopy(p5.recentBubblesSpoilerFoldTemplate, {
                              chapter: item.chapterIndex,
                              title: item.chapterTitle || `第 ${item.chapterIndex} 章`,
                            })}
                          </span>
                        </p>
                        <PaperButton
                          variant="secondary"
                          disabled={loadingBubbleRef === item.bubbleRef}
                          onClick={() => void handleExpandBubble(item.bubbleRef)}
                        >
                          {loadingBubbleRef === item.bubbleRef
                            ? p5.essayExpanding
                            : p5.recentBubblesExpandAction}
                        </PaperButton>
                      </div>
                    ) : (
                      <>
                        {!item.isChapterNote && quoteText.trim().length > 0 ? (
                          <blockquote className="m-0 border-l-2 border-[var(--accent-vermilion)] pl-3 font-[family-name:var(--font-body-serif)] text-[0.9rem] leading-[1.75] text-[var(--ink-secondary)]">
                            {quoteText}
                          </blockquote>
                        ) : null}
                        {noteText.trim().length > 0 ? (
                          <p className="m-0 font-[family-name:var(--font-marginalia)] text-[0.92rem] leading-[1.75] whitespace-pre-wrap text-[var(--ink-primary)]">
                            {noteText}
                          </p>
                        ) : null}
                      </>
                    )}
                  </div>

                  {!isFolded ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hair)] pt-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                      <div className="flex flex-wrap items-center gap-3">
                        {!item.isChapterNote && quoteText.trim().length > 0 ? (
                          <button
                            type="button"
                            onClick={() =>
                              setShareSeed({
                                quoteText,
                                noteText: noteText || null,
                                noteAuthor: item.displayName,
                                sourceTitle: overview.book.title,
                                sourceAuthor: overview.book.bookAuthor,
                                chapterTitle: chapterLabel,
                                sourceKind: "reading_book",
                                dateLabel: item.createdDateLabel,
                              })
                            }
                            className="inline-flex min-h-[36px] cursor-pointer items-center gap-1 border-0 bg-transparent px-1 text-[var(--ink-secondary)] hover:text-[var(--accent-vermilion-ink)] hover:underline max-sm:min-h-[44px]"
                          >
                            <Icon name="image" size={12} />
                            <span>{p5.shareCardActionShort}</span>
                          </button>
                        ) : null}
                        {item.isSpoilerFolded ? (
                          <button
                            type="button"
                            onClick={() =>
                              setRevealedBubbles((prev) => {
                                const next = { ...prev };
                                delete next[item.bubbleRef];
                                return next;
                              })
                            }
                            className="inline-flex min-h-[36px] cursor-pointer items-center border-0 bg-transparent px-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:underline max-sm:min-h-[44px]"
                          >
                            [ {p5.recentBubblesCollapseAction} ]
                          </button>
                        ) : null}
                      </div>

                      {canJumpChapter ? (
                        <Link
                          href={`/reading/${encodeURIComponent(overview.book.slug)}/${item.chapterIndex}`}
                          className="inline-flex min-h-[36px] items-center text-[var(--accent-vermilion-ink)] no-underline hover:underline max-sm:min-h-[44px]"
                        >
                          {p5.recentBubblesJumpAction}
                        </Link>
                      ) : null}
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Spoiler-Guarded Long-Form Essays Stream */}
      <section aria-label={readingCopy.essaysHeading} className="flex flex-col gap-4">
        <SectionRule
          eyebrow={`${readingCopy.essaysHeading} (${overview.essays.length})`}
          spacingTop="none"
        />

        {essayError ? <StatusNotice variant="error">{essayError}</StatusNotice> : null}

        {overview.essays.length === 0 ? (
          <EmptyState
            message={catalog.empty.readingEssays}
            action={
              privateContext.isLoggedIn ? (
                <ArictiaButton
                  href={`/reading/${encodeURIComponent(overview.book.slug)}/essays/new`}
                  tone="ink"
                >
                  {readingCopy.writeEssayAction}
                </ArictiaButton>
              ) : undefined
            }
          />
        ) : (
          <div className="flex flex-col divide-y divide-[var(--border-hair)] border border-[var(--border-hair)] bg-[var(--bg-sheet)]">
            {overview.essays.map((item) => {
              const spoilerChapter = item.essay.maxSpoilerChapterIndex;
              const exceedsProgress =
                isEnrolled &&
                spoilerLockOn &&
                spoilerChapter !== null &&
                spoilerChapter > currentChapterIndex;
              const needsFold =
                exceedsProgress || item.essay.hasSpoilerWarning || item.essay.contentHtml === null;
              const revealedHtml = expandedEssays[item.essayRef] ?? null;
              const isExpanded = !needsFold || revealedHtml !== null;
              const htmlToShow = revealedHtml ?? item.essay.contentHtml;

              return (
                <article key={item.essayRef} className="px-6 py-6 sm:px-8">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="m-0 font-[family-name:var(--font-display-serif)] text-[1.22rem] font-normal text-[var(--ink-primary)]">
                      <Link
                        href={`/reading/${encodeURIComponent(overview.book.slug)}/essays/${encodeURIComponent(item.essayRef)}`}
                        className="text-inherit no-underline underline-offset-[0.2em] hover:text-[var(--accent-vermilion-ink)] hover:underline"
                      >
                        {item.essay.title}
                      </Link>
                    </h3>
                    <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                      {item.publishedDateLabel}
                    </span>
                  </div>

                  <div className="mt-1.5 flex flex-wrap items-center gap-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                    {/* 共读论文作者：仅服务端投影的合法 profileSlug 链到账号主页，否则纯文本 */}
                    <PublicSignature
                      name={item.author.displayName}
                      profileSlug={projectedProfileSlug(item.author)}
                      avatarUrl={
                        "avatarUrl" in item.author && typeof item.author.avatarUrl === "string"
                          ? item.author.avatarUrl
                          : null
                      }
                      nameClassName="text-[var(--ink-secondary)]"
                      linkClassName="text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)] hover:underline"
                    />
                    {spoilerChapter !== null ? (
                      <span>
                        {formatSiteCopy(p5.matrixChapterColTemplate, { chapter: spoilerChapter })}
                      </span>
                    ) : null}
                  </div>

                  {!isExpanded ? (
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border border-dashed border-[var(--border-control)] bg-[var(--bg-whisper)] px-4 py-3.5">
                      <p className="m-0 flex items-center gap-2 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)]">
                        <Icon
                          name="lock"
                          size={13}
                          className="shrink-0 text-[var(--accent-vermilion-ink)]"
                        />
                        <span>
                          {spoilerChapter !== null && isEnrolled
                            ? formatSiteCopy(p5.essayFoldPromptTemplate, {
                                current: currentChapterIndex,
                                spoiler: spoilerChapter,
                              })
                            : spoilerChapter !== null
                              ? formatSiteCopy(readingCopy.essaySpoilerFoldTemplate, {
                                  chapter: spoilerChapter,
                                })
                              : p5.essayGenericSpoilerPrompt}
                        </span>
                      </p>
                      <PaperButton
                        variant="secondary"
                        disabled={loadingEssayRef === item.essayRef}
                        onClick={() =>
                          void handleExpandEssay(item.essayRef, item.essay.contentHtml)
                        }
                      >
                        {loadingEssayRef === item.essayRef
                          ? p5.essayExpanding
                          : p5.essayExpandAction}
                      </PaperButton>
                    </div>
                  ) : (
                    <div className="mt-4">
                      {htmlToShow ? (
                        <div
                          className="ps-prose max-w-[var(--measure-book)] text-[0.96rem] leading-[1.9] text-[var(--ink-primary)]"
                          dangerouslySetInnerHTML={{ __html: htmlToShow }}
                        />
                      ) : (
                        <p className="m-0 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-muted)]">
                          {p5.essayNoContentFallback}
                        </p>
                      )}
                      {needsFold ? (
                        <div className="mt-3">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedEssays((prev) => {
                                const next = { ...prev };
                                delete next[item.essayRef];
                                return next;
                              })
                            }
                            className="inline-flex min-h-[44px] cursor-pointer items-center border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:underline"
                          >
                            [ {p5.essayCollapseAction} ]
                          </button>
                        </div>
                      ) : null}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <EnrollDialog
        open={enrollOpen}
        onClose={() => setEnrollOpen(false)}
        bookSlug={overview.book.slug}
        bookTitle={overview.book.title}
        bookAuthor={overview.book.bookAuthor}
        totalChapters={overview.totalChapters}
        ownAuthors={privateContext.ownAuthors}
        onEnrolled={async ({ spoilerLockEnabled, authorSlug }) => {
          setMyAuthorSlug(authorSlug);
          try {
            const refreshedRes = await fetch(
              `/api/reading/${encodeURIComponent(overview.book.slug)}/matrix`,
              { cache: "no-store" },
            );
            if (refreshedRes.ok) {
              setMatrix((await refreshedRes.json()) as ReadingProgressMatrixPrivateDto);
            } else {
              setMatrix({
                myEnrollment: {
                  lastChapterIndex: 1,
                  lastScrollParagraph: 0,
                  completedChapterIndices: [],
                  spoilerLockEnabled,
                },
                memberProgressRows: matrix?.memberProgressRows ?? [],
              });
            }
          } catch {
            // Keep optimistic enrollment state
          }
          router.refresh();
        }}
      />

      <ExcerptShareDialog seed={shareSeed} onClose={() => setShareSeed(null)} />
    </div>
  );
}
