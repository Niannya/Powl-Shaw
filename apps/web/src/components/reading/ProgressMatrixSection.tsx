"use client";

import { useSiteCopy, useExtraCopy } from "@/lib/ui/site-copy-context";
import { useMemo, useState } from "react";
import type { ReadingProgressMatrixPrivateDto } from "@powlshaw/contracts";
import { Icon, PaperButton, PaperDialog, StatusNotice } from "@/components/primitives";
import { formatSiteCopy } from "@/config/site-copy";
import { getClientAccountScope } from "@/lib/ui/auth-cookie";

function formatReadingDurationCompact(seconds: number | undefined, emptyLabel: string): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
    return emptyLabel;
  }
  const rounded = Math.floor(seconds);
  if (rounded < 60) return "< 1m";
  const totalMinutes = Math.floor(rounded / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

function formatReadingDurationVerbose(seconds: number | undefined): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  const rounded = Math.floor(seconds);
  if (rounded < 60) return "不足 1 分钟";
  const totalMinutes = Math.floor(rounded / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `${minutes} 分钟`;
  if (minutes === 0) return `${hours} 小时`;
  return `${hours} 小时 ${minutes} 分钟`;
}

export interface ProgressMatrixSectionProps {
  readonly bookSlug: string;
  readonly totalChapters: number;
  readonly enrolledMemberCount: number;
  readonly isLoggedIn: boolean;
  readonly actorUsername: string | null;
  readonly accountScope?: string | null;
  readonly myEnrolledAuthorSlug: string | null;
  readonly matrix: ReadingProgressMatrixPrivateDto | null;
  readonly onMatrixUpdated: (next: ReadingProgressMatrixPrivateDto) => void;
  readonly onOpenEnroll: () => void;
}

/**
 * Private Collapsible Weekly Reading Progress Matrix (`07 §3.2`, `D75`).
 * - Strictly isolated in private `<Suspense>` — zero member rows exposed to un-enrolled or anonymous viewers.
 * - Uses soft `28×28px` ink/vermilion cells (`--surface-mark-done/reading/want`, zero black bricks)
 *   inside transparent `>= 44×44px` touch hit targets.
 * - Viewers can toggle individual chapters in their own row. With spoiler lock on, marking
 *   a chapter more than one ahead of the current chapter requires confirmation.
 */
export function ProgressMatrixSection({
  bookSlug,
  totalChapters,
  enrolledMemberCount,
  isLoggedIn,
  actorUsername,
  accountScope = null,
  myEnrolledAuthorSlug,
  matrix,
  onMatrixUpdated,
  onOpenEnroll,
}: Readonly<ProgressMatrixSectionProps>) {
  const catalog = useSiteCopy();

  const readingCopy = catalog.pages.reading;
  const p5 = useExtraCopy("p5").reading;

  const [expanded, setExpanded] = useState<boolean>(false);
  const [pendingConfirmChapter, setPendingConfirmChapter] = useState<number | null>(null);
  const [saving, setSaving] = useState<boolean>(false);
  const [notice, setNotice] = useState<{
    readonly variant: "success" | "error";
    readonly text: string;
  } | null>(null);

  const chapterIndices = useMemo(
    () => Array.from({ length: Math.max(0, totalChapters) }, (_, idx) => idx + 1),
    [totalChapters],
  );

  const myEnrollment = matrix?.myEnrollment ?? null;
  const isEnrolled = myEnrollment !== null;

  const toggleChapter = async (targetChapter: number, forwardFill = false) => {
    if (!myEnrollment || !matrix || saving) return;
    setSaving(true);
    setNotice(null);
    const doneSet = new Set(myEnrollment.completedChapterIndices);
    const wasDone = doneSet.has(targetChapter);
    let nextCompleted: number[];
    if (wasDone) {
      nextCompleted = [...doneSet].filter((chapter) => chapter !== targetChapter);
    } else if (forwardFill) {
      for (let ch = 1; ch <= targetChapter; ch += 1) doneSet.add(ch);
      nextCompleted = [...doneSet].sort((a, b) => a - b);
    } else {
      nextCompleted = [...doneSet, targetChapter].sort((a, b) => a - b);
    }
    // Checking / forward-filling uses monotonic incremental merge (`replaceCompleted: false`) so
    // an older tab can never rewind another device's further progress; unchecking uses explicit replace
    // guarded by `recorded_at >= updated_at` on the server.
    const maxCompleted = nextCompleted.length > 0 ? Math.max(...nextCompleted) : 1;
    const nextLastChapter = wasDone
      ? targetChapter === myEnrollment.lastChapterIndex
        ? maxCompleted
        : myEnrollment.lastChapterIndex
      : Math.max(myEnrollment.lastChapterIndex, maxCompleted, 1);

    try {
      const effectiveAccountScope = accountScope ?? getClientAccountScope();
      const response = await fetch(`/api/reading/${encodeURIComponent(bookSlug)}/progress`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          bookSlug,
          ...(effectiveAccountScope ? { accountScope: effectiveAccountScope } : {}),
          lastChapterIndex: nextLastChapter,
          lastScrollParagraph:
            nextLastChapter === myEnrollment.lastChapterIndex
              ? myEnrollment.lastScrollParagraph
              : 0,
          completedChapterIndices: nextCompleted,
          replaceCompleted: wasDone,
          clientRecordedAt: new Date().toISOString(),
        }),
      });
      if (!response.ok) {
        setNotice({ variant: "error", text: catalog.errors.unexpectedErrorDescription });
        return;
      }
      const updated = (await response.json()) as {
        lastChapterIndex: number;
        lastScrollParagraph: number;
        completedChapterIndices: number[];
        spoilerLockEnabled: boolean;
        readingSeconds?: number;
      };

      const refreshedMatrixRes = await fetch(
        `/api/reading/${encodeURIComponent(bookSlug)}/matrix`,
        {
          cache: "no-store",
        },
      );
      if (refreshedMatrixRes.ok) {
        const refreshed = (await refreshedMatrixRes.json()) as ReadingProgressMatrixPrivateDto;
        onMatrixUpdated(refreshed);
      } else {
        onMatrixUpdated({
          ...matrix,
          myEnrollment: {
            lastChapterIndex: updated.lastChapterIndex,
            lastScrollParagraph: updated.lastScrollParagraph,
            readingSeconds: updated.readingSeconds ?? myEnrollment.readingSeconds ?? 0,
            completedChapterIndices: updated.completedChapterIndices,
            spoilerLockEnabled: updated.spoilerLockEnabled,
          },
        });
      }
      setNotice({
        variant: "success",
        text: wasDone
          ? `已取消第 ${targetChapter} 章已读标记。`
          : `已标记第 ${targetChapter} 章为已读。`,
      });
    } catch {
      setNotice({ variant: "error", text: catalog.errors.serviceUnavailableDescription });
    } finally {
      setSaving(false);
      setPendingConfirmChapter(null);
    }
  };

  const handleSelfCellClick = (chapter: number) => {
    if (!myEnrollment || saving) return;
    const frontier = myEnrollment.lastChapterIndex;
    if (
      myEnrollment.spoilerLockEnabled &&
      !myEnrollment.completedChapterIndices.includes(chapter) &&
      chapter > frontier + 1
    ) {
      setPendingConfirmChapter(chapter);
      return;
    }
    void toggleChapter(chapter);
  };

  if (!isEnrolled) {
    return (
      <section
        aria-label={readingCopy.progressMatrixTitle}
        className="border border-dashed border-[var(--border-control)] bg-[var(--bg-whisper)] px-5 py-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h2 className="m-0 flex items-center gap-2 font-[family-name:var(--font-display-serif)] text-[1.02rem] font-normal text-[var(--ink-primary)]">
              <Icon name="grid-3x3" size={15} className="text-[var(--ink-muted)]" />
              <span>{readingCopy.progressMatrixTitle}</span>
            </h2>
            <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
              {formatSiteCopy(readingCopy.publicEnrolledCountTemplate, {
                count: enrolledMemberCount,
              })}
              {" · "}
              {p5.matrixPrivateNotice}
            </p>
          </div>
          {isLoggedIn ? (
            <PaperButton variant="secondary" onClick={onOpenEnroll}>
              {readingCopy.enrollAction}
            </PaperButton>
          ) : null}
        </div>
      </section>
    );
  }

  const myReadingSeconds = myEnrollment?.readingSeconds ?? 0;
  const myReadingCompact = formatReadingDurationCompact(myReadingSeconds, p5.matrixTimeEmpty);
  const myReadingVerbose = formatReadingDurationVerbose(myReadingSeconds);

  return (
    <section
      aria-label={readingCopy.progressMatrixTitle}
      className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] shadow-[var(--shadow-sheet-subtle)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 flex items-center gap-2 font-[family-name:var(--font-display-serif)] text-[1.05rem] font-normal text-[var(--ink-primary)]">
              <Icon name="grid-3x3" size={15} className="text-[var(--accent-vermilion-ink)]" />
              <span>{readingCopy.progressMatrixTitle}</span>
            </h2>
            {myReadingSeconds > 0 ? (
              <span
                title={
                  myReadingVerbose
                    ? formatSiteCopy(p5.matrixTimeAriaTemplate, { time: myReadingVerbose })
                    : undefined
                }
                className="border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-2 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] tabular-nums"
              >
                {formatSiteCopy(p5.matrixMyTimeTemplate, { time: myReadingCompact })}
              </span>
            ) : null}
          </div>
          <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
            {p5.matrixEnrolledHint} · {p5.matrixTimeHint}
          </p>
        </div>

        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border border-[var(--border-control)] bg-transparent px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] hover:border-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
        >
          <span>{expanded ? p5.matrixCollapseLabel : p5.matrixExpandLabel}</span>
          <Icon name={expanded ? "chevron-up" : "chevron-down"} size={14} />
        </button>
      </div>

      {expanded && matrix ? (
        <div className="border-t border-[var(--border-hair)] px-5 py-4">
          {notice ? (
            <div className="mb-3">
              <StatusNotice variant={notice.variant}>{notice.text}</StatusNotice>
            </div>
          ) : null}

          <div className="mb-3 flex flex-wrap items-center gap-4 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="inline-block h-3.5 w-3.5 border-2 border-[var(--border-mark-done)] bg-[var(--surface-mark-done)]"
              />
              <span>{p5.matrixLegendDone}</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="inline-block h-3.5 w-3.5 rounded-full border-2 border-[var(--border-mark-reading)] bg-[var(--surface-mark-reading)]"
              />
              <span>{p5.matrixLegendCurrent}</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="inline-block h-3.5 w-3.5 border border-dashed border-[var(--border-mark-want)] bg-[var(--surface-mark-want)]"
              />
              <span>{p5.matrixLegendUnread}</span>
            </span>
          </div>

          {chapterIndices.length > 0 ? (
            <div
              tabIndex={0}
              role="region"
              aria-label={readingCopy.progressMatrixTitle}
              className="ps-matrix-wrap ps-thin-scroll"
            >
              <table className="ps-matrix-table">
                <thead>
                  <tr>
                    <th
                      scope="col"
                      className="min-w-[120px] px-3 py-2 text-left font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]"
                    >
                      {readingCopy.eyebrow}
                    </th>
                    <th
                      scope="col"
                      className="ps-matrix-time-col min-w-[76px] px-2.5 py-2 text-right font-[family-name:var(--font-ui)] text-[12px] font-medium whitespace-nowrap text-[var(--ink-secondary)]"
                    >
                      {p5.matrixTimeColumnLabel}
                    </th>
                    {chapterIndices.map((chapter) => (
                      <th
                        key={chapter}
                        scope="col"
                        className="px-1 py-2 text-center font-[family-name:var(--font-en)] text-[12px] font-normal text-[var(--ink-muted)] tabular-nums"
                      >
                        {String(chapter).padStart(2, "0")}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {matrix.memberProgressRows.map((row, rowIndex) => {
                    const isSelf =
                      typeof row.isSelf === "boolean"
                        ? row.isSelf
                        : (myEnrolledAuthorSlug !== null &&
                            row.authorSlug === myEnrolledAuthorSlug) ||
                          (myEnrolledAuthorSlug === null &&
                            row.authorSlug === null &&
                            actorUsername !== null &&
                            row.displayName === actorUsername);
                    const doneSet = new Set(
                      isSelf ? myEnrollment.completedChapterIndices : row.completedChapterIndices,
                    );
                    const frontier = isSelf ? myEnrollment.lastChapterIndex : row.lastChapterIndex;
                    const rowReadingSeconds = isSelf
                      ? (myEnrollment.readingSeconds ?? row.readingSeconds ?? 0)
                      : (row.readingSeconds ?? 0);
                    const rowTimeCompact = formatReadingDurationCompact(
                      rowReadingSeconds,
                      p5.matrixTimeEmpty,
                    );
                    const rowTimeVerbose = formatReadingDurationVerbose(rowReadingSeconds);
                    const rowTimeAria = rowTimeVerbose
                      ? formatSiteCopy(p5.matrixTimeAriaTemplate, { time: rowTimeVerbose })
                      : p5.matrixTimeEmptyAria;

                    return (
                      <tr
                        key={`${row.authorSlug ?? row.displayName}-${rowIndex}`}
                        className="border-t border-[var(--border-hair)]"
                      >
                        <th
                          scope="row"
                          className="px-3 py-1.5 text-left font-[family-name:var(--font-ui)] text-[12px] font-medium whitespace-nowrap text-[var(--ink-primary)]"
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <span>{row.displayName}</span>
                            {isSelf ? (
                              <span className="border border-[var(--accent-vermilion)] px-1 py-0.5 font-[family-name:var(--font-ui)] text-[12px] leading-none font-medium text-[var(--accent-vermilion-ink)]">
                                {p5.matrixSelfBadge}
                              </span>
                            ) : null}
                          </span>
                        </th>
                        <td
                          title={rowTimeAria}
                          aria-label={rowTimeAria}
                          className={`ps-matrix-time-col px-2.5 py-1.5 text-right font-[family-name:var(--font-mono)] text-[12px] whitespace-nowrap tabular-nums ${
                            rowReadingSeconds <= 0
                              ? "text-[var(--ink-muted)]"
                              : isSelf
                                ? "font-medium text-[var(--accent-vermilion-ink)]"
                                : "text-[var(--ink-secondary)]"
                          }`}
                        >
                          {rowTimeCompact}
                        </td>
                        {chapterIndices.map((chapter) => {
                          const isDone = doneSet.has(chapter);
                          const isCurrent = !isDone && chapter === frontier;
                          const stateLabel = isDone
                            ? p5.matrixStateDone
                            : isCurrent
                              ? p5.matrixStateCurrent
                              : p5.matrixStateUnread;
                          const cellBoxClass = isDone
                            ? "border-2 border-[var(--border-mark-done)] bg-[var(--surface-mark-done)] text-[var(--ink-primary)]"
                            : isCurrent
                              ? "rounded-full border-2 border-[var(--border-mark-reading)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                              : "border border-dashed border-[var(--border-mark-want)] bg-[var(--surface-mark-want)] text-[var(--ink-secondary)]";

                          return (
                            <td key={chapter} className="p-0 text-center">
                              {isSelf ? (
                                <button
                                  type="button"
                                  disabled={saving}
                                  onClick={() => handleSelfCellClick(chapter)}
                                  aria-pressed={isDone}
                                  aria-label={formatSiteCopy(p5.matrixCellAriaTemplate, {
                                    chapter,
                                    state: stateLabel,
                                  })}
                                  title={formatSiteCopy(p5.matrixCellAriaTemplate, {
                                    chapter,
                                    state: stateLabel,
                                  })}
                                  className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center border-0 bg-transparent p-1.5 hover:bg-[var(--bg-whisper)] focus-visible:outline-2 focus-visible:outline-[var(--accent-vermilion-ink)] disabled:cursor-not-allowed"
                                >
                                  <span
                                    className={`inline-flex h-[28px] w-[28px] items-center justify-center font-[family-name:var(--font-en)] text-[12px] leading-none tabular-nums transition-colors duration-[140ms] ${cellBoxClass}`}
                                  >
                                    {chapter}
                                  </span>
                                </button>
                              ) : (
                                <span
                                  aria-label={formatSiteCopy(p5.matrixCellAriaTemplate, {
                                    chapter,
                                    state: stateLabel,
                                  })}
                                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center p-1.5"
                                >
                                  <span
                                    className={`inline-flex h-[28px] w-[28px] items-center justify-center font-[family-name:var(--font-en)] text-[12px] leading-none tabular-nums ${cellBoxClass}`}
                                  >
                                    {chapter}
                                  </span>
                                </span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      ) : null}

      <PaperDialog
        open={pendingConfirmChapter !== null}
        onClose={() => setPendingConfirmChapter(null)}
        title={p5.matrixForwardDialogTitle}
        closedBy="closerequest"
        footer={
          <>
            <PaperButton
              variant="secondary"
              data-dialog-autofocus=""
              onClick={() => setPendingConfirmChapter(null)}
            >
              {p5.matrixForwardCancelAction}
            </PaperButton>
            <PaperButton
              variant="primary"
              disabled={saving}
              onClick={() => {
                if (pendingConfirmChapter !== null) {
                  void toggleChapter(pendingConfirmChapter, true);
                }
              }}
            >
              {p5.matrixForwardConfirmAction}
            </PaperButton>
          </>
        }
      >
        <p className="m-0 font-[family-name:var(--font-body-serif)] leading-[1.85] text-[var(--ink-primary)]">
          {pendingConfirmChapter !== null
            ? formatSiteCopy(readingCopy.forwardMarkConfirmTemplate, {
                chapter: pendingConfirmChapter,
              })
            : ""}
        </p>
      </PaperDialog>
    </section>
  );
}
