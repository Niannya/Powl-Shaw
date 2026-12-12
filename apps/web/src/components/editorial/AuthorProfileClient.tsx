"use client";

/**
 * Refactoring UI Constraint Brief (`03 §3.2`, `D74`, `D75`):
 * - Primary content: Author Songti masthead + active stateless tab panel (works chronicle / reviews / 28px soft dot-grid reading wall / max-w-[560px] stationery askbox).
 * - Secondary content: On-demand `12×12` monochrome SVG lock private-drawer button (zero guest fetch), visible pen names, 6-tab bar, dot-grid light-card.
 * - Tertiary content: Counts, dates, atmosphere tags, empty-state placeholders (hiding inactive view toggles per `refactoring-ui §8.4`).
 * - Tokens: `--bg-sheet`, `--bg-whisper`, `--surface-mark-done/reading/want`, `--border-mark-done/reading/want`, `--accent-vermilion-ink`, `--ink-primary/secondary/muted`.
 */

import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Avatar } from "@/components/primitives/Avatar";
import { PROFILE_COPY as labels } from "@/config/profile-copy";
import { loadViewerAskboxContextAction } from "@/app/(editorial)/_actions/askbox";
import type { AccountHome } from "@/server/auth/author-profile";
import type { AuthorOwnershipDto } from "@powlshaw/contracts";
import { AskboxManageDrawer } from "@/components/askbox/AskboxManageDrawer";
import { WashiAskbox } from "@/components/askbox/WashiAskbox";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { P2_UI_COPY, SITE_COPY, formatSiteCopy } from "@/config/site-copy";
import {
  EmptyState,
  HairlineInput,
  HairlineTextarea,
  Icon,
  IndexTab,
  PaperButton,
  SectionRule,
  Stamp,
  StatusNotice,
} from "@/components/primitives";
import { useBinderyBasket } from "@/lib/ui/bindery-basket";
import { formatRetryAfterMessage, parseRetryAfterSeconds } from "@/lib/ui/rate-limit-notice";

type ProfileTabKey = "overview" | "works" | "reviews" | "reading" | "folios" | "askbox";
const TAB_ORDER: readonly ProfileTabKey[] = [
  "overview",
  "works",
  "reviews",
  "reading",
  "folios",
  "askbox",
];

function subscribeAuthCookie(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("focus", onStoreChange);
  window.addEventListener("ps-auth-change", onStoreChange);
  return () => {
    window.removeEventListener("focus", onStoreChange);
    window.removeEventListener("ps-auth-change", onStoreChange);
  };
}

function readLoggedInCookieClient(): boolean {
  if (typeof document === "undefined") return false;
  return /(?:^|;\s*)ps_logged_in=1(?:;|$)/.test(document.cookie);
}

/**
 * Monochrome `12×12` `1.3px` vector padlock SVG (`03 §3.2`, zero color emoji).
 */
function PadlockGlyph12() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect
        x="2"
        y="5.4"
        width="8"
        height="5.4"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="miter"
      />
      <path
        d="M3.8 5.4V3.7a2.2 2.2 0 0 1 4.4 0v1.7"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="square"
      />
    </svg>
  );
}

export interface AuthorProfileClientProps {
  profile: AccountHome;
}

export function AuthorProfileClient({ profile }: Readonly<AuthorProfileClientProps>) {
  const router = useRouter();
  const copy = SITE_COPY.pages.authorProfile;
  const p2Copy = P2_UI_COPY.authorProfile;
  const emptyCopy = SITE_COPY.empty;
  const basket = useBinderyBasket();

  const [activeTab, setActiveTab] = useState<ProfileTabKey>("overview");
  const [readingView, setReadingView] = useState<"grid" | "table">("grid");
  const [marks, setMarks] = useState(() => [...profile.readingMarks]);
  const [selectedMarkIndex, setSelectedMarkIndex] = useState<number | null>(
    profile.readingMarks.length > 0 ? 0 : null,
  );
  const [editingMemo, setEditingMemo] = useState<boolean>(false);
  const [memoDraft, setMemoDraft] = useState<string>("");
  const [tagsDraft, setTagsDraft] = useState<string>("");
  const [savingMemo, setSavingMemo] = useState<boolean>(false);
  const [memoNotice, setMemoNotice] = useState<{
    variant: "success" | "error";
    text: string;
  } | null>(null);
  const [askboxManageOpen, setAskboxManageOpen] = useState<boolean>(false);
  const [ownership, setOwnership] = useState<AuthorOwnershipDto | null>(null);

  const [inboxPens, setInboxPens] = useState<readonly { slug: string; displayName: string }[]>([]);
  const tabRefs = useRef<Partial<Record<ProfileTabKey, HTMLButtonElement | null>>>({});

  const isLoggedIn = useSyncExternalStore(
    subscribeAuthCookie,
    readLoggedInCookieClient,
    () => false,
  );

  // Strictly zero private requests for anonymous visitors (`03 §3.2`, `03 §6`)
  useEffect(() => {
    if (!isLoggedIn) return;
    const controller = new AbortController();
    void fetch(`/api/private/author-ownership/${encodeURIComponent(profile.author.slug)}`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as AuthorOwnershipDto;
      })
      .then((data) => {
        if (data && !controller.signal.aborted) {
          setOwnership(data);
          if (data.isOwner)
            void loadViewerAskboxContextAction()
              .then((result) => {
                if (result.ok && !controller.signal.aborted) setInboxPens(result.data.ownAuthors);
              })
              .catch(() => {});
        }
      })
      .catch(() => {
        // Ignore abort / network errors
      });
    return () => controller.abort();
  }, [isLoggedIn, profile.author.slug]);

  const effectiveOwnership = isLoggedIn ? ownership : null;

  const handleTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = TAB_ORDER.indexOf(activeTab);
    if (idx < 0) return;
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % TAB_ORDER.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = TAB_ORDER.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      const targetKey = TAB_ORDER[nextIdx];
      if (targetKey) {
        setActiveTab(targetKey);
        tabRefs.current[targetKey]?.focus();
      }
    }
  };

  const selectedMark = selectedMarkIndex !== null ? (marks[selectedMarkIndex] ?? null) : null;
  const hasAnyReadingData = marks.length > 0 || profile.readingEssays.length > 0;
  const startEditingMemo = () => {
    if (!selectedMark) return;
    setMemoDraft(selectedMark.shortMemo);
    setTagsDraft(selectedMark.tags.join(" "));
    setMemoNotice(null);
    setEditingMemo(true);
  };

  const saveOwnerMemo = async () => {
    if (!selectedMark || selectedMark.targetType !== "work" || selectedMarkIndex === null) return;
    const parsedTags = tagsDraft
      .split(/[\s,，、]+/u)
      .map((t) => t.trim())
      .filter((t) => t.length > 0)
      .slice(0, 5);

    setSavingMemo(true);
    setMemoNotice(null);
    try {
      const res = await fetch(`/api/works/${encodeURIComponent(selectedMark.slug)}/mark`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targetType: "work",
          targetSlug: selectedMark.slug,
          authorSlug: null,
          liked: false,
          readStatus: selectedMark.readStatus,
          tags: parsedTags,
          shortMemo: memoDraft.trim(),
          memoOnly: true,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        if (res.status === 429) {
          const seconds = parseRetryAfterSeconds(res, err);
          setMemoNotice({ variant: "error", text: formatRetryAfterMessage(seconds) });
        } else {
          setMemoNotice({ variant: "error", text: SITE_COPY.errors.unexpectedErrorTitle });
        }
        return;
      }
      setMarks((prev) =>
        prev.map((item, idx) =>
          idx === selectedMarkIndex
            ? { ...item, tags: parsedTags, shortMemo: memoDraft.trim() }
            : item,
        ),
      );
      setEditingMemo(false);
      setMemoNotice({ variant: "success", text: p2Copy.memoSavedNotice });
    } catch {
      setMemoNotice({ variant: "error", text: P2_UI_COPY.auth.errorNetwork });
    } finally {
      setSavingMemo(false);
    }
  };

  const statusLabel = (status: "wish" | "reading" | "done") => {
    if (status === "done") return p2Copy.statusDone;
    if (status === "reading") return p2Copy.statusReading;
    return p2Copy.statusWish;
  };

  const renderWorksSection = (limit?: number, folio = false) => {
    const list = folio ? profile.folios : profile.works;
    const group = (w: (typeof list)[number]) =>
      w.bylines.kind === "signed"
        ? (w.bylines.authors.find((a) => profile.relatedAuthors.some((p) => p.slug === a.slug))
            ?.displayName ?? "")
        : "";
    const items = limit
      ? list.slice(0, limit)
      : [...list].sort((a, b) => group(a).localeCompare(group(b), "zh"));
    if (items.length === 0) {
      return (
        <EmptyState
          message={folio ? labels.emptyFolios : emptyCopy.authorWorks}
          showWatermark={false}
        />
      );
    }

    return (
      <div className="flex flex-col">
        <div className="border-y border-[var(--border-hair)] bg-[var(--bg-panel)]">
          {items.map((item, idx) => {
            const inBasket = basket.has(item.slug);
            const signedAuthors = item.bylines.kind === "signed" ? item.bylines.authors : [];
            const signatureNames = signedAuthors
              .map((author) => author.displayName)
              .filter((name) => name !== profile.author.displayName);
            return (
              <div key={item.slug}>
                {!limit && group(item) && (!idx || group(item) !== group(items[idx - 1]!)) ? (
                  <h3 className="px-3 py-2 text-sm font-medium text-[var(--accent-vermilion-ink)]">
                    {group(item)}
                  </h3>
                ) : null}
                <div className="grid grid-cols-1 gap-1 border-b border-[var(--row-rule-l3)] px-3 py-2.5 transition-colors duration-[120ms] last:border-b-0 hover:bg-[var(--bg-panel-hover)] sm:grid-cols-[2.2rem_minmax(0,1fr)_5.5rem_6.5rem_6.5rem] sm:items-center sm:gap-3">
                  <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                    {item.indexLabel}
                  </span>

                  <div className="min-w-0">
                    <div className="flex flex-wrap items-baseline gap-2.5">
                      <Link
                        href={`/works/${encodeURIComponent(item.slug)}`}
                        className="ps-tap-44 [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:items-center ps-work-row-title font-[family-name:var(--font-display-serif)] text-[1.02rem] tracking-[0.02em] text-[var(--ink-primary)] no-underline hover:text-[var(--accent-vermilion-ink)]"
                      >
                        {item.title}
                      </Link>
                      {item.motifTag ? (
                        <span className="font-[family-name:var(--font-marginalia)] text-[0.84rem] text-[var(--ink-muted)]">
                          {item.motifTag}
                        </span>
                      ) : null}
                      {item.isFinalist ? <Stamp variant="finalist" /> : null}
                      {item.stampBadge === "new" ? <Stamp variant="new" /> : null}
                      {item.stampBadge === "updated" ? <Stamp variant="updated" /> : null}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-baseline gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                      {item.subtitleHook ? (
                        <span className="truncate font-[family-name:var(--font-marginalia)] font-normal text-[0.85rem]">
                          — {item.subtitleHook}
                        </span>
                      ) : null}
                      {signatureNames.length > 0 ? (
                        <span className="border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-1.5 py-0.5 text-[12px] text-[var(--ink-muted)]">
                          署：{signatureNames.join(" · ")}
                        </span>
                      ) : null}
                      {item.bylines.kind === "anonymous" ? (
                        <span className="font-[family-name:var(--font-mono)] text-[12px] font-normal text-[var(--ink-muted)]">
                          {item.bylines.stageAliasCode}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums sm:text-right">
                    {item.wordCount.toLocaleString("en-US")} 字
                  </span>
                  <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums sm:text-right">
                    {item.publishedDateLabel ?? "—"}
                  </span>

                  <div className="flex justify-start sm:justify-end">
                    <button
                      type="button"
                      aria-pressed={inBasket}
                      onClick={() => basket.toggle(item.slug)}
                      className={`inline-flex min-h-[44px] cursor-pointer items-center gap-1 border-0 bg-transparent px-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium ${
                        inBasket
                          ? "text-[var(--accent-vermilion-ink)] underline"
                          : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:underline"
                      }`}
                    >
                      <Icon name="bookmark" size={12} />
                      <span>
                        {inBasket
                          ? SITE_COPY.pages.search.removeFromBasket
                          : SITE_COPY.pages.work.addToBasketAction}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {limit && !folio && profile.works.length > limit ? (
          <div className="mt-4 flex justify-end">
            <button
              type="button"
              onClick={() => setActiveTab("works")}
              className="inline-flex min-h-[44px] cursor-pointer items-center border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--accent-vermilion-ink)] hover:underline"
            >
              {formatSiteCopy(copy.expandAllTemplate, { count: profile.works.length })}
            </button>
          </div>
        ) : null}
      </div>
    );
  };

  const renderReviewsSection = (limit?: number) => {
    const items = limit ? profile.reviews.slice(0, limit) : profile.reviews;
    if (items.length === 0) {
      return <EmptyState message={emptyCopy.authorReviews} showWatermark={false} />;
    }

    return (
      <div className="flex flex-col divide-y divide-[var(--border-hair)]">
        {items.map((rev, idx) => (
          <article key={`${rev.eventSlug}-${rev.workSlug ?? idx}`} className="py-4 first:pt-1">
            <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
              <div className="flex flex-wrap items-baseline gap-2">
                <Link
                  href={`/reviews/${encodeURIComponent(rev.eventSlug)}`}
                  className="ps-tap-44 [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:items-center text-[var(--ink-muted)] no-underline hover:text-[var(--ink-primary)] hover:underline"
                >
                  {rev.eventTitle}
                </Link>
                <span aria-hidden="true" className="text-[var(--ink-muted)]">
                  ·
                </span>
                {rev.workSlug ? (
                  <Link
                    href={`/works/${encodeURIComponent(rev.workSlug)}`}
                    className="ps-tap-44 [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:items-center font-[family-name:var(--font-display-serif)] text-[0.98rem] text-[var(--ink-primary)] no-underline hover:underline"
                  >
                    《{rev.workTitle}》
                  </Link>
                ) : (
                  <span className="font-[family-name:var(--font-display-serif)] text-[0.98rem] text-[var(--ink-primary)]">
                    《{rev.workTitle}》
                  </span>
                )}
                {rev.isLongReview ? (
                  <span className="border border-[var(--accent-vermilion)] px-1.5 py-0.5 text-[12px] text-[var(--accent-vermilion-ink)]">
                    {p2Copy.reviewLongBadge}
                  </span>
                ) : null}
              </div>
              <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                {rev.publishedYear}
              </span>
            </div>
            <p className="m-0 font-[family-name:var(--font-body-serif)] text-[0.94rem] leading-[1.82] text-[var(--ink-secondary)]">
              {rev.excerptText}
            </p>
          </article>
        ))}

        {limit && profile.reviews.length > limit ? (
          <div className="flex justify-end pt-3">
            <button
              type="button"
              onClick={() => setActiveTab("reviews")}
              className="inline-flex min-h-[44px] cursor-pointer items-center border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--accent-vermilion-ink)] hover:underline"
            >
              {formatSiteCopy(copy.expandAllTemplate, { count: profile.reviews.length })}
            </button>
          </div>
        ) : null}
      </div>
    );
  };

  const renderReadingWallSection = (isOverview = false) => {
    // Empty state hides view switchers & filters (`refactoring-ui §8.4`, `03 §3.2`)
    if (!hasAnyReadingData) {
      return <EmptyState message={labels.wallEmpty} showWatermark={false} />;
    }

    const displayedMarks = isOverview ? marks.slice(0, 12) : marks;

    return (
      <div className="flex flex-col gap-5">
        {/* View Switcher & Legend (ONLY rendered when marks non-empty!) */}
        {marks.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
              <span>
                {formatSiteCopy(p2Copy.readingWallTotalTemplate, { count: marks.length })}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block h-3 w-3 border border-[var(--border-mark-done)] bg-[var(--surface-mark-done)]"
                />
                {p2Copy.statusDone}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block h-3 w-3 border border-[var(--border-mark-reading)] bg-[var(--surface-mark-reading)]"
                />
                {p2Copy.statusReading}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block h-3 w-3 border border-[var(--border-mark-want)] bg-[var(--surface-mark-want)]"
                />
                {p2Copy.statusWish}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <button
                type="button"
                aria-pressed={readingView === "grid"}
                onClick={() => setReadingView("grid")}
                className="ps-spine-action ps-spine-action--compact cursor-pointer border-0 bg-transparent font-[family-name:var(--font-ui)] text-[12px] font-medium"
              >
                <Icon name="layout-grid" size={13} />
                <span>{copy.viewGridWall}</span>
              </button>
              <button
                type="button"
                aria-pressed={readingView === "table"}
                onClick={() => setReadingView("table")}
                className="ps-spine-action ps-spine-action--compact cursor-pointer border-0 bg-transparent font-[family-name:var(--font-ui)] text-[12px] font-medium"
              >
                <Icon name="list" size={13} />
                <span>{copy.viewTextList}</span>
              </button>
            </div>
          </div>
        ) : null}

        {/* Dot-Grid View (`28×28px` visual square + `>= 44×44px` transparent touch hit area, zero black bricks!) */}
        {marks.length > 0 && readingView === "grid" ? (
          <div className="flex flex-col gap-4">
            <div
              role="list"
              aria-label={copy.tabReading}
              className="flex flex-wrap items-center gap-0.5"
            >
              {displayedMarks.map((mark, idx) => {
                const isSelected = selectedMarkIndex === idx;
                const cellClass =
                  mark.readStatus === "done"
                    ? "border-[var(--border-mark-done)] bg-[var(--surface-mark-done)] text-[var(--ink-primary)]"
                    : mark.readStatus === "reading"
                      ? "border-[var(--border-mark-reading)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                      : "border-dashed border-[var(--border-mark-want)] bg-[var(--surface-mark-want)] text-[var(--ink-secondary)]";

                return (
                  <div key={`${mark.targetType}-${mark.slug}`} role="listitem">
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      aria-label={`${idx + 1}. ${mark.title}（${statusLabel(mark.readStatus)}）`}
                      title={`${mark.title} · ${statusLabel(mark.readStatus)}`}
                      onClick={() => {
                        setSelectedMarkIndex(idx);
                        setEditingMemo(false);
                        setMemoNotice(null);
                      }}
                      className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center border-0 bg-transparent p-2"
                    >
                      <span
                        className={`inline-flex h-[28px] w-[28px] items-center justify-center border font-[family-name:var(--font-en)] text-[12px] tabular-nums transition-transform duration-[120ms] ${cellClass} ${
                          isSelected
                            ? "outline-2 outline-offset-2 outline-[var(--ink-primary)]"
                            : ""
                        }`}
                      >
                        {idx + 1}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Soft Paper Light-Card for Selected Dot Cell (`max-w-xl border-l-2 border-vermilion`, `D75` owner memo edit) */}
            {selectedMark ? (
              <div className="max-w-xl border border-[var(--border-hair)] border-l-2 border-l-[var(--accent-vermilion)] bg-[var(--bg-whisper)] p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <Link
                    href={
                      selectedMark.targetType === "work"
                        ? `/works/${encodeURIComponent(selectedMark.slug)}`
                        : `/reading/${encodeURIComponent(selectedMark.slug)}`
                    }
                    className="ps-tap-44 [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:items-center font-[family-name:var(--font-display-serif)] text-[1.02rem] text-[var(--ink-primary)] no-underline hover:underline"
                  >
                    《{selectedMark.title}》
                  </Link>
                  <div className="flex items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                    <span
                      className={`border px-1.5 py-0.5 ${
                        selectedMark.readStatus === "done"
                          ? "border-[var(--border-mark-done)] bg-[var(--surface-mark-done)] text-[var(--ink-primary)]"
                          : selectedMark.readStatus === "reading"
                            ? "border-[var(--border-mark-reading)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                            : "border-dashed border-[var(--border-mark-want)] bg-[var(--surface-mark-want)] text-[var(--ink-secondary)]"
                      }`}
                    >
                      {statusLabel(selectedMark.readStatus)}
                    </span>
                    <span className="font-[family-name:var(--font-mono)] text-[11px] text-[var(--ink-muted)] tabular-nums">
                      {selectedMark.updatedDateLabel}
                    </span>
                  </div>
                </div>

                {selectedMark.tags.length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-2 font-[family-name:var(--font-marginalia)] text-[0.84rem] text-[var(--ink-secondary)]">
                    {selectedMark.tags.map((tag) => (
                      <span
                        key={tag}
                        className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-2 py-0.5"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                ) : null}

                {selectedMark.shortMemo ? (
                  <p className="m-0 mt-2.5 font-[family-name:var(--font-body-serif)] text-[0.92rem] leading-[1.78] text-[var(--ink-secondary)]">
                    {selectedMark.shortMemo}
                  </p>
                ) : null}

                {effectiveOwnership?.isOwner &&
                selectedMark.targetType === "work" &&
                !editingMemo ? (
                  <div className="mt-3 flex justify-end">
                    <button
                      type="button"
                      onClick={startEditingMemo}
                      className="inline-flex min-h-[38px] cursor-pointer items-center border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline"
                    >
                      [ {p2Copy.memoEditAction} ]
                    </button>
                  </div>
                ) : null}

                {editingMemo ? (
                  <div className="mt-3 flex flex-col gap-3 border-t border-[var(--border-hair)] pt-3">
                    <HairlineInput
                      label={p2Copy.memoTagsLabel}
                      value={tagsDraft}
                      onChange={(e) => setTagsDraft(e.target.value)}
                      placeholder={SITE_COPY.pages.work.markTagsPlaceholder}
                    />
                    <HairlineTextarea
                      label={p2Copy.memoTextLabel}
                      hint={p2Copy.memoGuideHint}
                      rows={2}
                      maxLength={140}
                      value={memoDraft}
                      onChange={(e) => setMemoDraft(e.target.value)}
                      placeholder={SITE_COPY.pages.work.markMemoPlaceholder}
                    />
                    <div className="flex items-center justify-end gap-2">
                      <PaperButton variant="secondary" onClick={() => setEditingMemo(false)}>
                        {p2Copy.memoCancelAction}
                      </PaperButton>
                      <PaperButton
                        variant="primary"
                        busy={savingMemo}
                        onClick={() => void saveOwnerMemo()}
                      >
                        {p2Copy.memoSaveAction}
                      </PaperButton>
                    </div>
                  </div>
                ) : null}

                {memoNotice ? (
                  <div className="mt-3">
                    <StatusNotice variant={memoNotice.variant}>{memoNotice.text}</StatusNotice>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Plain Text Table View */}
        {marks.length > 0 && readingView === "table" ? (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-[var(--border-hair)] font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  <th className="py-2 pr-4">{p2Copy.readingWallTableTitle}</th>
                  <th className="py-2 pr-4">{p2Copy.readingWallTableStatus}</th>
                  <th className="py-2 pr-4">{p2Copy.readingWallTableMemo}</th>
                  <th className="py-2 text-right">{p2Copy.readingWallTableDate}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hair)]">
                {displayedMarks.map((mark) => (
                  <tr key={`${mark.targetType}-${mark.slug}`}>
                    <td className="py-2.5 pr-4 font-[family-name:var(--font-display-serif)] text-[0.95rem]">
                      <Link
                        href={
                          mark.targetType === "work"
                            ? `/works/${encodeURIComponent(mark.slug)}`
                            : `/reading/${encodeURIComponent(mark.slug)}`
                        }
                        className="text-[var(--ink-primary)] no-underline hover:underline"
                      >
                        {mark.title}
                      </Link>
                    </td>
                    <td className="py-2.5 pr-4 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                      {statusLabel(mark.readStatus)}
                    </td>
                    <td className="py-2.5 pr-4 font-[family-name:var(--font-body-serif)] text-[0.88rem] text-[var(--ink-secondary)]">
                      {mark.tags.length > 0 ? (
                        <span className="mr-2 font-[family-name:var(--font-marginalia)] text-[var(--ink-muted)]">
                          {mark.tags.map((t) => `#${t}`).join(" ")}
                        </span>
                      ) : null}
                      {mark.shortMemo}
                    </td>
                    <td className="py-2.5 text-right font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                      {mark.updatedDateLabel}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        {/* Reading Essays Sub-list */}
        {profile.readingEssays.length > 0 ? (
          <div className="border-t border-[var(--border-hair)] pt-4">
            <h3 className="m-0 mb-3 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.12em] text-[var(--ink-muted)]">
              {p2Copy.readingEssaysHeading}
            </h3>
            <ul className="m-0 list-none divide-y divide-[var(--border-hair)] p-0">
              {profile.readingEssays.map((essay) => (
                <li
                  key={essay.essayRef}
                  className="flex flex-wrap items-baseline justify-between gap-2 py-2.5"
                >
                  <div className="flex flex-wrap items-baseline gap-2">
                    <Link
                      href={`/reading/${encodeURIComponent(essay.bookSlug)}`}
                      className="ps-tap-44 [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:items-center font-[family-name:var(--font-display-serif)] text-[0.96rem] text-[var(--ink-primary)] no-underline hover:underline"
                    >
                      {essay.title}
                    </Link>
                    <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                      评《{essay.bookTitle}》
                    </span>
                    {essay.hasSpoilerWarning ? (
                      <span className="border border-[var(--border-control)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                        {p2Copy.readingEssaySpoilerBadge}
                      </span>
                    ) : null}
                  </div>
                  <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                    {essay.publishedDateLabel}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {isOverview && marks.length > 12 ? (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setActiveTab("reading")}
              className="inline-flex min-h-[44px] cursor-pointer items-center border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--accent-vermilion-ink)] hover:underline"
            >
              {formatSiteCopy(copy.expandAllTemplate, { count: marks.length })}
            </button>
          </div>
        ) : null}
      </div>
    );
  };

  const renderAskboxSection = (limit?: number) => {
    const items = limit ? profile.askboxItems.slice(0, limit) : profile.askboxItems;

    return (
      /* Strictly constrained `max-w-[560px]` stationery letter measure (`03 §3.2`, `06 §3.2`) */
      <div className="mx-auto w-full max-w-[560px]">
        <WashiAskbox
          scopeType="author_room"
          targetAuthorSlug={profile.author.slug}
          targetAuthorDisplayName={profile.author.displayName}
          askboxEnabled={profile.author.askboxEnabled}
          askboxAllowAnonymous={profile.author.askboxAllowAnonymous}
          publicItems={items}
          onOpenManageDrawer={
            effectiveOwnership?.isOwner && inboxPens.length
              ? () => setAskboxManageOpen(true)
              : undefined
          }
        />

        {limit && profile.askboxItems.length > limit ? (
          <div className="mt-4 flex justify-end">
            <button
              type="button"
              onClick={() => setActiveTab("askbox")}
              className="inline-flex min-h-[44px] cursor-pointer items-center border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--accent-vermilion-ink)] hover:underline"
            >
              {formatSiteCopy(copy.expandAllTemplate, { count: profile.askboxItems.length })}
            </button>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className="w-full border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-5 py-7 sm:px-9 sm:py-10">
      <BreadcrumbBar
        items={[
          { label: "首页", href: "/home" },
          { label: labels.title },
          { label: profile.author.displayName },
        ]}
      />
      {/* Author Masthead + On-Demand Monochrome 12×12 Padlock Private Drawer Entry */}
      <header className="flex flex-col justify-between gap-4 border-b border-[var(--border-hair)] pb-6 sm:flex-row sm:items-start [&_button:has(svg)]:[border-width:0_0_1px] [&_button:has(svg)]:border-b-[var(--border-control)] [&_button:has(svg)]:bg-transparent [&_button:has(svg):hover]:border-b-[var(--accent-vermilion)] [&_button:has(svg):hover]:bg-transparent [@media(pointer:coarse)]:[&_button:has(svg)]:min-h-[44px]">
        {!profile.unclaimed ? (
          <Avatar
            nickname={profile.author.displayName}
            avatarUrl={profile.author.avatarUrl}
            size={96}
          />
        ) : null}
        <div className="min-w-0 flex-1">
          <p className="m-0 mb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.14em] text-[var(--ink-muted)]">
            {copy.eyebrow}
          </p>
          <h1
            tabIndex={-1}
            className="m-0 font-[family-name:var(--font-display-serif)] text-[clamp(1.75rem,3.2vw,2.35rem)] font-normal tracking-[0.04em] text-[var(--ink-primary)] outline-none"
          >
            {profile.author.displayName}
          </h1>

          {profile.signature ? (
            <p className="mt-2 break-words font-[family-name:var(--font-display-serif)] text-[var(--ink-secondary)]">
              「{profile.signature}」
            </p>
          ) : null}
          {profile.author.bioMarkdown.trim().length > 0 ? (
            <div className="mt-3 max-w-[40rem] space-y-2 font-[family-name:var(--font-marginalia)] text-[0.96rem] leading-[1.82] text-[var(--ink-secondary)]">
              {profile.author.bioMarkdown
                .trim()
                .split(/\n{2,}/)
                .map((para, idx) => (
                  <p key={idx} className="m-0 whitespace-pre-wrap">
                    {para}
                  </p>
                ))}
            </div>
          ) : null}

          {profile.relatedAuthors.length ? (
            <p className="mt-3 text-sm font-medium text-[var(--ink-muted)]">
              {labels.pens}　{profile.relatedAuthors.map((pen) => pen.displayName).join(" · ")}
            </p>
          ) : null}
        </div>
        {profile.unclaimed ? (
          <Link
            className="ps-spine-action"
            href={`/desk/claims?author=${encodeURIComponent(profile.author.slug)}`}
          >
            {labels.claim}
          </Link>
        ) : null}
        {/* Owner-Only Frameless Bottom-Line Private Drawer Button (`12×12` Monochrome SVG Lock) */}
        {effectiveOwnership?.isOwner ? (
          <div className="flex shrink-0 flex-wrap items-center gap-4">
            <Link
              href="/authors/me/profile"
              className="ps-tap-44 [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:items-center inline-flex min-h-[44px] items-center gap-1.5 border-b border-[var(--border-hair)] px-1 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)] no-underline transition-colors duration-[140ms] hover:border-[var(--accent-vermilion)] hover:text-[var(--accent-vermilion-ink)]"
            >
              {labels.edit}
            </Link>
            {effectiveOwnership.drawerHref ? (
              <Link
                href={effectiveOwnership.drawerHref}
                aria-label={p2Copy.privateDrawerAria}
                className="inline-flex min-h-[44px] items-center gap-1.5 border-b border-[var(--border-control)] px-1 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)] no-underline transition-colors duration-[140ms] hover:border-[var(--accent-vermilion)] hover:text-[var(--accent-vermilion-ink)]"
              >
                <PadlockGlyph12 />
                <span>{copy.privateDrawerEntry}</span>
              </Link>
            ) : null}
          </div>
        ) : null}
      </header>

      {profile.unclaimed ? (
        renderWorksSection()
      ) : (
        <>
          {/* Stateless Six-Tab `IndexTab` Navigation Bar (`modern-web-guidance` `tabs` single-row scroll) */}
          <div
            role="tablist"
            aria-label={copy.eyebrow}
            onKeyDown={handleTabKeyDown}
            className="mb-8 flex flex-nowrap items-center gap-1 overflow-x-auto border-b border-[var(--border-hair)]"
          >
            <div
              ref={(el) => {
                tabRefs.current.overview = el?.querySelector("button") ?? null;
              }}
              className="shrink-0"
            >
              <IndexTab active={activeTab === "overview"} onClick={() => setActiveTab("overview")}>
                {copy.tabOverview}
              </IndexTab>
            </div>
            <div
              ref={(el) => {
                tabRefs.current.works = el?.querySelector("button") ?? null;
              }}
              className="shrink-0"
            >
              <IndexTab
                active={activeTab === "works"}
                count={profile.works.length}
                onClick={() => setActiveTab("works")}
              >
                {copy.tabWorks}
              </IndexTab>
            </div>
            <div
              ref={(el) => {
                tabRefs.current.reviews = el?.querySelector("button") ?? null;
              }}
              className="shrink-0"
            >
              <IndexTab
                active={activeTab === "reviews"}
                count={profile.reviews.length}
                onClick={() => setActiveTab("reviews")}
              >
                {copy.tabReviews}
              </IndexTab>
            </div>
            <div
              ref={(el) => {
                tabRefs.current.reading = el?.querySelector("button") ?? null;
              }}
              className="shrink-0"
            >
              <IndexTab active={activeTab === "reading"} onClick={() => setActiveTab("reading")}>
                {labels.wall}
              </IndexTab>
            </div>
            <div
              ref={(el) => {
                tabRefs.current.folios = el?.querySelector("button") ?? null;
              }}
              className="shrink-0"
            >
              <IndexTab
                active={activeTab === "folios"}
                count={profile.folios.length}
                onClick={() => setActiveTab("folios")}
              >
                {labels.folios}
              </IndexTab>
            </div>
            <div
              ref={(el) => {
                tabRefs.current.askbox = el?.querySelector("button") ?? null;
              }}
              className="shrink-0"
            >
              <IndexTab
                active={activeTab === "askbox"}
                count={profile.askboxItems.length}
                onClick={() => setActiveTab("askbox")}
              >
                {copy.tabAskbox}
              </IndexTab>
            </div>
          </div>

          {/* Tab Panels */}
          <div role="tabpanel">
            {activeTab === "overview" ? (
              <div className="flex flex-col gap-10">
                {profile.works.length > 0 ? (
                  <section>
                    <SectionRule eyebrow={copy.tabWorks} spacingTop="none" className="mb-4" />
                    {renderWorksSection(6)}
                  </section>
                ) : null}

                {profile.reviews.length > 0 ? (
                  <section>
                    <SectionRule eyebrow={copy.tabReviews} spacingTop="none" className="mb-4" />
                    {renderReviewsSection(6)}
                  </section>
                ) : null}

                <section>
                  <SectionRule eyebrow={labels.wall} spacingTop="none" className="mb-4" />
                  {renderReadingWallSection(true)}
                </section>
                {profile.folios.length ? (
                  <section>
                    <SectionRule eyebrow={labels.folios} spacingTop="none" className="mb-4" />
                    {renderWorksSection(3, true)}
                  </section>
                ) : null}
                {profile.askboxItems.length > 0 || profile.author.askboxEnabled ? (
                  <section>
                    <SectionRule eyebrow={copy.tabAskbox} spacingTop="none" className="mb-5" />
                    {renderAskboxSection(6)}
                  </section>
                ) : null}
              </div>
            ) : null}

            {activeTab === "works" ? renderWorksSection() : null}
            {activeTab === "reviews" ? renderReviewsSection() : null}
            {activeTab === "reading" ? renderReadingWallSection(false) : null}
            {activeTab === "folios" ? renderWorksSection(undefined, true) : null}
            {activeTab === "askbox" ? renderAskboxSection() : null}
          </div>

          {/* Owner-Only Askbox Management Drawer (strictly gated on verified owner state) */}
          {effectiveOwnership?.isOwner ? (
            <AskboxManageDrawer
              open={askboxManageOpen}
              onClose={() => setAskboxManageOpen(false)}
              authors={inboxPens}
              onChanged={() => router.refresh()}
            />
          ) : null}
        </>
      )}
    </div>
  );
}
