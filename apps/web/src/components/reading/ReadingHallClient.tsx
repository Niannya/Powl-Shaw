"use client";

import { useSiteCopy, useExtraCopy } from "@/lib/ui/site-copy-context";
import type { SiteCopyCatalog } from "@powlshaw/contracts";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArictiaButton,
  PaperButton,
  EmptyState,
  RouteHeadingFocus,
  SectionRule,
  Stamp,
} from "@/components/primitives";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { formatSiteCopy } from "@/config/site-copy";
import { syncClientAccountScope } from "@/lib/ui/auth-cookie";
import {
  parseLocalReadingResumeMap,
  pickFresherResume,
  readLocalReadingResumeRaw,
  subscribeLocalReadingResume,
} from "@/lib/ui/reading-progress-beacon";
import type { PublicReadingBookListItemDto } from "@/server/reading/queries";
import type { ReadingHallPrivateContext } from "@/app/(editorial)/reading/_data";
import { EnrollDialog } from "./EnrollDialog";

export interface ReadingHallClientProps {
  readonly books: readonly PublicReadingBookListItemDto[];
  readonly privateContext: ReadingHallPrivateContext;
}

function statusLabel(
  catalog: SiteCopyCatalog,
  status: PublicReadingBookListItemDto["status"],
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

function ReadingSummaryMeta({
  members,
  bubbles,
  essays,
  template,
}: Readonly<{ members: number; bubbles: number; essays: number; template: string }>) {
  const parts = template.split(/(\{members\}|\{bubbles\}|\{essays\})/g);

  return (
    <>
      {parts.map((part, idx) => {
        const count =
          part === "{members}"
            ? members
            : part === "{bubbles}"
              ? bubbles
              : part === "{essays}"
                ? essays
                : null;
        if (count !== null) {
          return (
            <span
              key={`${part}-${idx}`}
              className="font-[family-name:var(--font-mono)] font-semibold text-[var(--ink-stat-emphasis)] tabular-nums"
            >
              {count}
            </span>
          );
        }
        return <span key={`part-${idx}`}>{part}</span>;
      })}
    </>
  );
}

/**
 * Refactoring UI Constraint Brief (`07 §3.2`, `impeccable` Persuade/Read balance):
 * - Primary focus: Current featured co-reading book typographic folio (zero cover image) + single primary `ArictiaButton`.
 * - Secondary focus: 4-cell weekly schedule strip + anonymized counts.
 * - Tertiary focus: Frameless catalog of past/other co-reading books.
 * - Tokens: `--bg-sheet`, `--bg-whisper`, `--ink-primary/secondary/muted`, `--accent-vermilion`, `--accent-vermilion-ink`.
 */
export function ReadingHallClient({ books, privateContext }: Readonly<ReadingHallClientProps>) {
  const catalog = useSiteCopy();

  const router = useRouter();
  const readingCopy = catalog.pages.reading;
  const p5 = useExtraCopy("p5").reading;

  const [enrolledMap, setEnrolledMap] = useState(privateContext.enrolledBySlug);
  const [enrollBook, setEnrollBook] = useState<PublicReadingBookListItemDto | null>(null);
  const localResumesRaw = useSyncExternalStore(
    subscribeLocalReadingResume,
    () => readLocalReadingResumeRaw(privateContext.actorAccountScope),
    () => "",
  );
  const localResumes = useMemo(
    () => parseLocalReadingResumeMap(localResumesRaw),
    [localResumesRaw],
  );

  useEffect(() => {
    if (privateContext.actorAccountScope) {
      syncClientAccountScope(privateContext.actorAccountScope);
    }
  }, [privateContext.actorAccountScope]);

  const resolveResumeChapter = (book: PublicReadingBookListItemDto) => {
    const enrollment = enrolledMap[book.slug] ?? null;
    const local = localResumes[book.slug] ?? null;
    const maxChapter =
      enrollment?.spoilerLockEnabled && book.totalChapters > 0
        ? Math.min(enrollment.lastChapterIndex, book.totalChapters)
        : book.totalChapters > 0
          ? book.totalChapters
          : undefined;
    const server = enrollment
      ? {
          chapterIndex: enrollment.currentChapterIndex ?? enrollment.lastChapterIndex,
          scrollParagraph: 0,
          scrollRatio: 0,
          savedAt: enrollment.lastReadAt ?? "",
        }
      : null;
    const picked = pickFresherResume(server, local, { maxChapter });
    return picked ? picked.chapterIndex : 1;
  };

  // `books` arrives ordered newest-first (`created_at DESC, id DESC`); reversing first
  // keeps same-day books in ascending chronological order for NO. 01, NO. 02, ...
  const chronologicalOrder = [...books]
    .reverse()
    .sort((a, b) => a.createdDateLabel.localeCompare(b.createdDateLabel));
  const issueNumberBySlug = new Map(
    chronologicalOrder.map((book, index) => [book.slug, index + 1]),
  );

  const activeBooks = [
    ...books.filter((book) => book.status === "active"),
    ...books.filter((book) => book.status === "recruiting"),
  ];
  const pastBooks = books.filter((book) => book.status === "concluded");

  return (
    <div className="flex flex-col gap-6">
      <RouteHeadingFocus targetId="reading-hall-heading" />
      <BreadcrumbBar items={[{ label: "首页", href: "/home" }, { label: readingCopy.title }]} />
      <header className="border-b border-[var(--border-hair)] pb-5">
        <p className="m-0 mb-1 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.14em] text-[var(--accent-vermilion-ink)]">
          {p5.hallEyebrow}
        </p>
        <h1
          id="reading-hall-heading"
          tabIndex={-1}
          className="m-0 font-[family-name:var(--font-display-serif)] text-[clamp(1.7rem,3vw,2.25rem)] leading-[1.28] outline-none font-normal tracking-[0.04em] text-[var(--ink-primary)]"
        >
          {readingCopy.title}
        </h1>
        <p className="m-0 mt-2 max-w-[46em] font-[family-name:var(--font-marginalia)] text-[0.96rem] leading-[1.8] text-[var(--ink-secondary)]">
          {readingCopy.lead}
        </p>
      </header>

      {books.length === 0 ? (
        <EmptyState message={catalog.empty.readingBooks} />
      ) : (
        <>
          {/* All Active & Recruiting Co-Reading Books in the Main Column */}
          {activeBooks.length > 0 ? (
            <section aria-label={p5.featuredEyebrow} className="flex flex-col gap-5">
              {activeBooks.length > 1 ? (
                <SectionRule
                  eyebrow={`${p5.featuredEyebrow} (${activeBooks.length})`}
                  spacingTop="none"
                />
              ) : null}
              {activeBooks.map((book) => {
                const enrollment = enrolledMap[book.slug] ?? null;
                return (
                  <article
                    key={book.slug}
                    className="border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-6 py-7 shadow-[var(--shadow-sheet-subtle)] sm:px-9 sm:py-9"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="font-[family-name:var(--font-mono)] text-[12px] tracking-[0.1em] text-[var(--accent-vermilion-ink)] tabular-nums">
                          {formatSiteCopy(p5.issueNumberTemplate, {
                            num: String(issueNumberBySlug.get(book.slug) ?? 1).padStart(2, "0"),
                          })}
                        </span>
                        <Stamp variant={book.status === "active" ? "vermilion-ink" : "ink"}>
                          {statusLabel(catalog, book.status)}
                        </Stamp>
                        <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                          {formatSiteCopy(p5.chaptersCountTemplate, { count: book.totalChapters })}
                        </span>
                      </div>
                      <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                        {book.createdDateLabel}
                      </span>
                    </div>

                    <div className="mt-5 grid grid-cols-1 gap-7 lg:grid-cols-12 lg:items-end">
                      <div className="lg:col-span-8">
                        <h2 className="m-0 font-[family-name:var(--font-display-serif)] text-[clamp(1.65rem,3vw,2.35rem)] font-normal leading-[1.3] tracking-[0.03em] text-[var(--ink-primary)]">
                          <Link
                            href={`/reading/${encodeURIComponent(book.slug)}`}
                            className="ps-tap-44 inline-flex items-center max-w-full text-[var(--ink-primary)] no-underline hover:text-[var(--accent-vermilion-ink)]"
                          >
                            {book.title}
                          </Link>
                        </h2>
                        <p className="m-0 mt-2 font-[family-name:var(--font-marginalia)] text-[0.98rem] text-[var(--ink-secondary)]">
                          {book.bookAuthor}
                        </p>
                        {book.introMarkdown.trim().length > 0 ? (
                          <p className="m-0 mt-4 max-w-[42em] font-[family-name:var(--font-body-serif)] text-[0.96rem] leading-[1.88] whitespace-pre-wrap text-[var(--ink-secondary)]">
                            {book.introMarkdown}
                          </p>
                        ) : null}

                        <p className="m-0 mt-5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-muted)] tabular-nums">
                          <ReadingSummaryMeta
                            members={book.enrolledMemberCount}
                            bubbles={book.totalSharedBubblesCount}
                            essays={book.totalEssaysCount}
                            template={p5.summaryMetaTemplate}
                          />
                        </p>
                      </div>

                      <div className="flex flex-col items-start gap-4 lg:col-span-4 lg:items-end">
                        {enrollment ? (
                          book.totalChapters > 0 ? (
                            (() => {
                              const targetCh = resolveResumeChapter(book);
                              return (
                                <ArictiaButton
                                  href={`/reading/${encodeURIComponent(book.slug)}/${targetCh}`}
                                  tone="zone"
                                >
                                  {formatSiteCopy(p5.continueChapterTemplate, {
                                    chapter: targetCh,
                                  })}
                                </ArictiaButton>
                              );
                            })()
                          ) : (
                            <span className="border border-dashed border-[var(--border-control)] bg-[var(--bg-whisper)] px-3.5 py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                              {p5.bookPendingUploadNotice}
                            </span>
                          )
                        ) : privateContext.isLoggedIn ? (
                          <ArictiaButton tone="zone" onClick={() => setEnrollBook(book)}>
                            {readingCopy.enrollAction}
                          </ArictiaButton>
                        ) : (
                          <ArictiaButton href="/login?next=/reading" tone="ink">
                            {catalog.chrome.nav.login}
                          </ArictiaButton>
                        )}

                        <Link
                          href={`/reading/${encodeURIComponent(book.slug)}`}
                          className="ps-spine-action"
                        >
                          <span>
                            {readingCopy.progressMatrixTitle} &amp; {readingCopy.essaysHeading}
                          </span>
                          <span aria-hidden="true" className="ps-spine-action__arrow">
                            →
                          </span>
                        </Link>
                      </div>
                    </div>

                    {/* 4-Cell Weekly Co-Reading Schedule Strip */}
                    {book.scheduleWeeks.length > 0 ? (
                      <div className="mt-7 border-t border-[var(--border-hair)] pt-5">
                        <h3 className="m-0 mb-3 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.1em] text-[var(--ink-muted)]">
                          {readingCopy.scheduleHeading}
                        </h3>
                        <ol className="m-0 grid list-none grid-cols-1 gap-px bg-[var(--border-hair)] p-0 sm:grid-cols-2 lg:grid-cols-4">
                          {book.scheduleWeeks.map((week) => (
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
                  </article>
                );
              })}
            </section>
          ) : (
            <EmptyState message={p5.noActiveBooksNotice} />
          )}

          {/* Past Concluded Books Frameless Catalog */}
          {pastBooks.length > 0 ? (
            <section aria-label={p5.catalogEyebrow} className="flex flex-col">
              <SectionRule eyebrow={p5.catalogEyebrow} spacingTop="none" />
              <ol className="m-0 list-none divide-y divide-[var(--border-hair)] border-y border-[var(--border-hair)] bg-[var(--bg-panel)] p-0">
                {pastBooks.map((book) => {
                  const enrollment = enrolledMap[book.slug] ?? null;
                  const issueNum = issueNumberBySlug.get(book.slug) ?? 1;
                  return (
                    <li key={book.slug} className="ps-work-row relative px-5 py-4 sm:px-7">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-baseline sm:justify-between">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline gap-2.5">
                            <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                              {formatSiteCopy(p5.issueNumberTemplate, {
                                num: String(issueNum).padStart(2, "0"),
                              })}
                            </span>
                            <Link
                              href={`/reading/${encodeURIComponent(book.slug)}`}
                              className="ps-tap-44 inline-flex items-center max-w-full font-[family-name:var(--font-display-serif)] text-[1.12rem] text-[var(--ink-primary)] no-underline hover:text-[var(--accent-vermilion-ink)]"
                            >
                              <span className="ps-work-row-title">{book.title}</span>
                            </Link>
                            <span className="font-[family-name:var(--font-marginalia)] text-[0.88rem] text-[var(--ink-muted)]">
                              {book.bookAuthor}
                            </span>
                          </div>
                          <p className="m-0 mt-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] tabular-nums">
                            {statusLabel(catalog, book.status)} ·{" "}
                            <ReadingSummaryMeta
                              members={book.enrolledMemberCount}
                              bubbles={book.totalSharedBubblesCount}
                              essays={book.totalEssaysCount}
                              template={p5.summaryMetaTemplate}
                            />
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-3">
                          {enrollment && book.totalChapters > 0 ? (
                            (() => {
                              const targetCh = resolveResumeChapter(book);
                              return (
                                <Link
                                  href={`/reading/${encodeURIComponent(book.slug)}/${targetCh}`}
                                  className="inline-flex min-h-[44px] items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--accent-vermilion-ink)] no-underline hover:underline"
                                >
                                  {formatSiteCopy(p5.continueChapterTemplate, {
                                    chapter: targetCh,
                                  })}
                                </Link>
                              );
                            })()
                          ) : book.accessMode === "concluded_members_readonly" &&
                            privateContext.isLoggedIn &&
                            book.totalChapters > 0 ? (
                            (() => {
                              const targetCh = resolveResumeChapter(book);
                              return (
                                <Link
                                  href={`/reading/${encodeURIComponent(book.slug)}/${targetCh}`}
                                  className="inline-flex min-h-[44px] items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)] hover:underline"
                                >
                                  {localResumes[book.slug] && targetCh > 1
                                    ? formatSiteCopy(p5.continueChapterTemplate, {
                                        chapter: targetCh,
                                      })
                                    : p5.enterReadonlyRoomAction}
                                </Link>
                              );
                            })()
                          ) : !privateContext.isLoggedIn || enrollment ? (
                            <Link
                              href={`/reading/${encodeURIComponent(book.slug)}`}
                              className="inline-flex min-h-[44px] items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)] hover:underline"
                            >
                              {readingCopy.continueReadingAction}
                            </Link>
                          ) : null}
                          {privateContext.isLoggedIn && !enrollment ? (
                            <PaperButton variant="secondary" onClick={() => setEnrollBook(book)}>
                              {readingCopy.enrollAction}
                            </PaperButton>
                          ) : null}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </section>
          ) : null}
        </>
      )}

      {enrollBook ? (
        <EnrollDialog
          open={true}
          onClose={() => setEnrollBook(null)}
          bookSlug={enrollBook.slug}
          bookTitle={enrollBook.title}
          bookAuthor={enrollBook.bookAuthor}
          totalChapters={enrollBook.totalChapters}
          ownAuthors={privateContext.ownAuthors}
          onEnrolled={({ spoilerLockEnabled }) => {
            setEnrolledMap((prev) => ({
              ...prev,
              [enrollBook.slug]: {
                lastChapterIndex: 1,
                currentChapterIndex: 1,
                lastReadAt: "",
                spoilerLockEnabled,
              },
            }));
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}
