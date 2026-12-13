"use client";

import { useSiteCopy } from "@/lib/ui/site-copy-context";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AskboxManageDrawer,
  type AskboxManageAuthorOption,
} from "@/components/askbox/AskboxManageDrawer";
import { DeskAdminShell } from "@/components/desk/DeskAdminShell";
import {
  ArictiaButton,
  EmptyState,
  Hairline,
  HairlineInput,
  HairlineSelect,
  Icon,
  IndexTab,
  PaperButton,
  RouteHeadingFocus,
  SectionRule,
  StatusNotice,
} from "@/components/primitives";
import { formatSiteCopy, P2_UI_COPY, P5_UI_COPY } from "@/config/site-copy";
import type { PrivateDrawerBubble, PrivateDrawerView } from "@/server/reading/drawer";

export interface PrivateDrawerWorkDraft {
  readonly id: string;
  readonly title: string;
  readonly motifTag: string;
  readonly wordCount: number;
  readonly visibility: "draft" | "pending_review";
  readonly updatedAt: string;
}

export interface PrivateDrawerSourceMeta {
  readonly title: string;
  readonly href: string | null;
}

export interface PrivateDrawerClientProps {
  readonly workDrafts: readonly PrivateDrawerWorkDraft[];
  readonly drawer: PrivateDrawerView;
  readonly authors: readonly AskboxManageAuthorOption[];
  readonly bubbleSources: Readonly<Record<string, PrivateDrawerSourceMeta>>;
  readonly actor: {
    readonly role: "member" | "curator" | "admin";
    readonly username: string;
  };
}

type DrawerTabKey = "drafts" | "highlights" | "askbox";
type HighlightSourceFilter = "all" | "book" | "work";

function sourceBadgeLabel(targetType: PrivateDrawerBubble["targetType"]): string {
  switch (targetType) {
    case "book_chapter":
      return P5_UI_COPY.drawer.sourceBookBadge;
    case "work_chapter":
      return P5_UI_COPY.drawer.sourceWorkChapterBadge;
    case "work":
      return P5_UI_COPY.drawer.sourceWorkBadge;
  }
}

export function PrivateDrawerClient({
  workDrafts,
  drawer,
  authors,
  bubbleSources,
  actor,
}: Readonly<PrivateDrawerClientProps>) {
  const catalog = useSiteCopy();

  const router = useRouter();
  const drawerCopy = catalog.desk.drawer;
  const p5Copy = P5_UI_COPY.drawer;
  const emptyCopy = catalog.empty;

  const [activeTab, setActiveTab] = useState<DrawerTabKey>("drafts");
  const [highlightQuery, setHighlightQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<HighlightSourceFilter>("all");
  const [askboxOpen, setAskboxOpen] = useState(false);

  const totalDraftsCount = workDrafts.length + drawer.drafts.length;

  const filteredBubbles = useMemo(() => {
    const normalizedQuery = highlightQuery.trim().toLowerCase();
    return drawer.myBubbles.filter((item) => {
      if (sourceFilter === "book" && item.targetType !== "book_chapter") {
        return false;
      }
      if (sourceFilter === "work" && item.targetType === "book_chapter") {
        return false;
      }
      if (!normalizedQuery) {
        return true;
      }
      const inNote = item.noteText.toLowerCase().includes(normalizedQuery);
      const inBookSlug = (item.bookSlug ?? "").toLowerCase().includes(normalizedQuery);
      const inSourceTitle = (bubbleSources[item.bubbleRef]?.title ?? "")
        .toLowerCase()
        .includes(normalizedQuery);
      return inNote || inBookSlug || inSourceTitle;
    });
  }, [bubbleSources, drawer.myBubbles, highlightQuery, sourceFilter]);

  return (
    <DeskAdminShell
      activeSection="drawer"
      role={actor.role}
      username={actor.username}
      title="私密抽屉"
    >
      <RouteHeadingFocus targetId="desk-shell-heading" />

      <div className="border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] p-5 shadow-[var(--shadow-sheet-subtle)] sm:p-6">
        <div
          role="tablist"
          aria-label="私密抽屉"
          className="flex flex-wrap items-center gap-1 border-b border-[var(--border-hair)]"
        >
          <IndexTab
            active={activeTab === "drafts"}
            count={totalDraftsCount}
            onClick={() => setActiveTab("drafts")}
          >
            {drawerCopy.tabDrafts}
          </IndexTab>
          <IndexTab
            active={activeTab === "highlights"}
            count={drawer.myBubbles.length}
            onClick={() => setActiveTab("highlights")}
          >
            {drawerCopy.tabHighlights}
          </IndexTab>
          <IndexTab
            active={activeTab === "askbox"}
            count={drawer.pendingAskboxCount}
            onClick={() => setActiveTab("askbox")}
          >
            {drawerCopy.tabAskboxQueue}
          </IndexTab>
        </div>

        {activeTab === "drafts" ? (
          <section role="tabpanel" aria-label={drawerCopy.tabDrafts} className="mt-6">
            {totalDraftsCount === 0 ? (
              <EmptyState
                message={emptyCopy.drawerDrafts}
                action={
                  <ArictiaButton href="/desk/editor">{catalog.desk.navNewWork}</ArictiaButton>
                }
              />
            ) : (
              <div className="space-y-8">
                {workDrafts.length > 0 ? (
                  <div>
                    <SectionRule
                      eyebrow={p5Copy.workDraftsHeading}
                      spacingTop="none"
                      trailing={
                        <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                          {workDrafts.length}
                        </span>
                      }
                    />
                    <ul className="m-0 mt-3 list-none p-0">
                      {workDrafts.map((work, index) => {
                        const visLabel =
                          work.visibility === "pending_review"
                            ? P2_UI_COPY.desk.visibilityPendingReview
                            : P2_UI_COPY.desk.visibilityDraft;
                        const updatedDate = work.updatedAt.slice(0, 10);

                        return (
                          <li key={work.id}>
                            <div className="flex flex-col justify-between gap-3 py-3.5 transition-colors duration-[120ms] hover:bg-[var(--bg-whisper)] sm:flex-row sm:items-center sm:px-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-baseline gap-2.5">
                                  <span className="font-[family-name:var(--font-display-serif)] text-[1.06rem] leading-[1.45] tracking-[0.02em] text-[var(--ink-primary)]">
                                    {work.title || P2_UI_COPY.studio.newWorkTitle}
                                  </span>
                                  {work.motifTag ? (
                                    <span className="font-[family-name:var(--font-marginalia)] text-[0.85rem] text-[var(--ink-muted)]">
                                      {work.motifTag}
                                    </span>
                                  ) : null}
                                </div>

                                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                                  <span className="inline-flex items-center border border-[var(--border-control)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-none text-[var(--ink-secondary)]">
                                    {visLabel}
                                  </span>
                                  <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] tabular-nums">
                                    {formatSiteCopy(catalog.pages.work.wordCountTemplate, {
                                      count: work.wordCount.toLocaleString("en-US"),
                                    })}
                                  </span>
                                  {updatedDate ? (
                                    <time
                                      dateTime={work.updatedAt}
                                      className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums"
                                    >
                                      {updatedDate}
                                    </time>
                                  ) : null}
                                </div>
                              </div>

                              <Link
                                href={`/desk/editor/${encodeURIComponent(work.id)}`}
                                data-tone="core"
                                className="ps-action-btn min-h-[44px] shrink-0 px-3.5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium no-underline"
                              >
                                {p5Copy.openEditorAction}
                              </Link>
                            </div>
                            {workDrafts.length > 8 && index < workDrafts.length - 1 ? (
                              <Hairline tier="l3" />
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}

                {drawer.drafts.length > 0 ? (
                  <div>
                    <SectionRule
                      eyebrow={p5Copy.essayDraftsHeading}
                      spacingTop={workDrafts.length > 0 ? "default" : "none"}
                      trailing={
                        <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                          {drawer.drafts.length}
                        </span>
                      }
                    />
                    <ul className="m-0 mt-3 list-none p-0">
                      {drawer.drafts.map((draft, index) => (
                        <li key={draft.essayRef}>
                          <div className="flex flex-col justify-between gap-3 py-3.5 transition-colors duration-[120ms] hover:bg-[var(--bg-whisper)] sm:flex-row sm:items-center sm:px-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-baseline gap-2.5">
                                <span className="font-[family-name:var(--font-display-serif)] text-[1.06rem] leading-[1.45] tracking-[0.02em] text-[var(--ink-primary)]">
                                  {draft.title || P2_UI_COPY.studio.newWorkTitle}
                                </span>
                                <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                                  {draft.bookTitle}
                                </span>
                              </div>

                              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                                {draft.maxSpoilerChapterIndex !== null ? (
                                  <span className="inline-flex items-center border border-dashed border-[var(--border-control)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-none text-[var(--ink-secondary)]">
                                    {`${P2_UI_COPY.authorProfile.readingEssaySpoilerBadge} · ${formatSiteCopy(
                                      P5_UI_COPY.reading.matrixChapterColTemplate,
                                      { chapter: draft.maxSpoilerChapterIndex },
                                    )}`}
                                  </span>
                                ) : draft.hasSpoilerWarning ? (
                                  <span className="inline-flex items-center border border-dashed border-[var(--border-control)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-none text-[var(--ink-secondary)]">
                                    {P2_UI_COPY.authorProfile.readingEssaySpoilerBadge}
                                  </span>
                                ) : null}

                                {draft.updatedDateLabel ? (
                                  <time
                                    dateTime={draft.updatedDateLabel}
                                    className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums"
                                  >
                                    {draft.updatedDateLabel}
                                  </time>
                                ) : null}
                              </div>
                            </div>

                            <Link
                              href={`/reading/${encodeURIComponent(draft.bookSlug)}/essays/new`}
                              data-tone="core"
                              className="ps-action-btn min-h-[44px] shrink-0 px-3.5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium no-underline"
                            >
                              {p5Copy.openEditorAction}
                            </Link>
                          </div>
                          {drawer.drafts.length > 8 && index < drawer.drafts.length - 1 ? (
                            <Hairline tier="l3" />
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            )}
          </section>
        ) : null}

        {activeTab === "highlights" ? (
          <section role="tabpanel" aria-label={drawerCopy.tabHighlights} className="mt-6">
            {drawer.myBubbles.length === 0 ? (
              <EmptyState message={emptyCopy.drawerHighlights} />
            ) : (
              <div className="space-y-5">
                <div className="grid grid-cols-1 gap-4 border-b border-[var(--border-hair)] pb-5 sm:grid-cols-3">
                  <HairlineInput
                    label={catalog.chrome.nav.search}
                    placeholder={p5Copy.highlightsSearchPlaceholder}
                    value={highlightQuery}
                    onChange={(e) => setHighlightQuery(e.target.value)}
                    containerClassName="sm:col-span-2"
                  />
                  <HairlineSelect
                    label={p5Copy.highlightsFilterAll}
                    value={sourceFilter}
                    onChange={(e) => setSourceFilter(e.target.value as HighlightSourceFilter)}
                  >
                    <option value="all">{p5Copy.highlightsFilterAll}</option>
                    <option value="book">{p5Copy.highlightsFilterBooks}</option>
                    <option value="work">{p5Copy.highlightsFilterWorks}</option>
                  </HairlineSelect>
                </div>

                <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] tabular-nums">
                  {formatSiteCopy(p5Copy.highlightsCountTemplate, {
                    count: filteredBubbles.length,
                  })}
                </p>

                {filteredBubbles.length === 0 ? (
                  <EmptyState
                    message={emptyCopy.searchFiltered}
                    showWatermark={false}
                    action={
                      <PaperButton
                        variant="secondary"
                        onClick={() => {
                          setHighlightQuery("");
                          setSourceFilter("all");
                        }}
                      >
                        {catalog.pages.search.resetFilters}
                      </PaperButton>
                    }
                  />
                ) : (
                  <ul className="m-0 list-none space-y-3 p-0">
                    {filteredBubbles.map((item) => {
                      const meta = bubbleSources[item.bubbleRef];
                      const jumpHref = meta?.href ?? null;
                      const jumpLabel =
                        item.targetType === "book_chapter"
                          ? p5Copy.jumpToChapterAction
                          : "回到原作品 ↗";
                      return (
                        <li
                          key={item.bubbleRef}
                          className="border border-[var(--border-hair)] bg-[var(--bg-panel)] p-4"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="inline-flex items-center gap-1 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-none text-[var(--ink-secondary)]">
                                <Icon name="lock" size={12} />
                                <span>{sourceBadgeLabel(item.targetType)}</span>
                              </span>
                              {item.createdDateLabel ? (
                                <time
                                  dateTime={item.createdDateLabel}
                                  className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums"
                                >
                                  {item.createdDateLabel}
                                </time>
                              ) : null}
                            </div>

                            {jumpHref ? (
                              <Link
                                href={jumpHref}
                                className="inline-flex min-h-[44px] items-center font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] no-underline underline-offset-[0.2em] hover:underline"
                              >
                                {jumpLabel}
                              </Link>
                            ) : null}
                          </div>

                          {meta?.title ? (
                            <p className="m-0 mt-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                              {meta.title}
                            </p>
                          ) : null}

                          <p
                            className={`m-0 mt-2 whitespace-pre-wrap break-words font-[family-name:var(--font-body-serif)] text-[0.95rem] leading-[1.8] ${
                              item.isWithdrawnPlaceholder
                                ? "italic text-[var(--ink-muted)]"
                                : "text-[var(--ink-primary)]"
                            }`}
                          >
                            {item.noteText}
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </section>
        ) : null}

        {activeTab === "askbox" ? (
          <section role="tabpanel" aria-label={drawerCopy.tabAskboxQueue} className="mt-6">
            {authors.length === 0 ? (
              <EmptyState message={emptyCopy.drawerAskboxQueue} />
            ) : (
              <div className="space-y-4">
                <div className="flex flex-col justify-between gap-4 border border-[var(--border-hair)] bg-[var(--bg-panel)] p-5 sm:flex-row sm:items-center">
                  <p className="m-0 font-[family-name:var(--font-body-serif)] text-[0.98rem] leading-[1.75] text-[var(--ink-primary)]">
                    {formatSiteCopy(p5Copy.askboxPendingSummaryTemplate, {
                      count: drawer.pendingAskboxCount,
                    })}
                  </p>
                  <PaperButton
                    variant="primary"
                    onClick={() => setAskboxOpen(true)}
                    className="shrink-0 font-[family-name:var(--font-ui)] text-[12.5px] font-medium"
                  >
                    <Icon name="inbox" size={14} />
                    <span>{p5Copy.openAskboxManagerAction}</span>
                  </PaperButton>
                </div>

                <StatusNotice variant="info">{drawerCopy.coauthorMuteNotice}</StatusNotice>
              </div>
            )}
          </section>
        ) : null}
      </div>

      {authors.length > 0 ? (
        <AskboxManageDrawer
          open={askboxOpen}
          onClose={() => setAskboxOpen(false)}
          authors={authors}
          onChanged={() => router.refresh()}
        />
      ) : null}
    </DeskAdminShell>
  );
}
