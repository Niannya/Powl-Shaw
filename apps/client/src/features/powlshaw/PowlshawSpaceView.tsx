import { useMemo, useState, type CSSProperties } from "react";
import {
  ArictiaButton,
  EmptyPlate,
  Icon,
  MoonWindowAvatar,
  OfflineBanner,
  PaperCard,
  Stamp,
  WarmDialog,
  WarmDrawer,
} from "@/components/primitives";
import { getReadingSurfaceCssVars, resolveReadingPaperPalette } from "@/lib/v3-tokens";
import { useBackHandler } from "@/ports/client-port";
import type {
  LibraryEventEdition,
  LibraryWorkContent,
  LibraryWorkSummary,
  PowlshawBulletinItem,
  ReaderTypographyPrefs,
  SalonPostItem,
} from "@/ports/types";

export interface PowlshawSpaceViewProps {
  readonly isLoggedIn: boolean;
  readonly isOffline: boolean;
  readonly isDark: boolean;
  readonly readerPrefs: ReaderTypographyPrefs;
  readonly bulletins: readonly PowlshawBulletinItem[];
  readonly salonPosts: readonly SalonPostItem[];
  readonly libraryEditions: readonly LibraryEventEdition[];
  readonly libraryWorks: readonly LibraryWorkSummary[];
  readonly onRequireLogin: () => void;
  readonly onSelectSalonKind: (kind: "folio" | "note" | "thread") => void;
  readonly onPublishSalonNote: (input: {
    title: string;
    body: string;
    categoryLabel: string;
  }) => Promise<void>;
  readonly onReplySalonPost: (postId: string, body: string) => Promise<void>;
  readonly onSelectLibraryEdition: (editionSlug?: string, query?: string) => void;
  readonly onLoadLibraryWork: (workSlug: string) => Promise<LibraryWorkContent | null>;
  readonly onRefresh: () => Promise<void>;
  readonly initialNoteDraft?: string | null;
  readonly onClearInitialNoteDraft?: () => void;
}

/**
 * Tab 3 · `破晓` (`D5`):
 * Completely separated from Bookshelf / Co-Reading!
 * - Native pinned bulletin strip + paginated archive
 * - Native Salon (`展厅`, Celadon zone: FOLIOS / NOTES / THREADS + offline Outbox)
 * - Native Read-Only Library (`文库`): opens in an isolated in-Library reader, NEVER added to bookshelf!
 * - Strictly excludes creative desk, submission, review admin, askbox, time machine & lab.
 */
export function PowlshawSpaceView({
  isLoggedIn,
  isOffline,
  isDark,
  readerPrefs,
  bulletins,
  salonPosts,
  libraryEditions,
  libraryWorks,
  onRequireLogin,
  onSelectSalonKind,
  onPublishSalonNote,
  onReplySalonPost,
  onSelectLibraryEdition,
  onLoadLibraryWork,
  onRefresh,
  initialNoteDraft,
  onClearInitialNoteDraft,
}: PowlshawSpaceViewProps) {
  const [channel, setChannel] = useState<"salon" | "library">("salon");
  const [salonKind, setSalonKind] = useState<"folio" | "note" | "thread">("folio");
  const [bulletinDrawerOpen, setBulletinDrawerOpen] = useState(false);
  const [noteComposerOpen, setNoteComposerOpen] = useState(Boolean(initialNoteDraft));
  const [noteTitle, setNoteTitle] = useState("");
  const [noteBody, setNoteBody] = useState(initialNoteDraft ?? "");
  const [noteCategory, setNoteCategory] = useState("随笔");

  const [activePost, setActivePost] = useState<SalonPostItem | null>(null);
  const [replyDraft, setReplyDraft] = useState("");

  // Library catalog & standalone read-only reader (NEVER writes to bookshelf!)
  const [selectedEdition, setSelectedEdition] = useState<string>("all");
  const [libraryQuery, setLibraryQuery] = useState("");
  const [readingWork, setReadingWork] = useState<LibraryWorkContent | null>(null);
  const [revealedHeimu, setRevealedHeimu] = useState<ReadonlySet<string>>(new Set());

  useBackHandler(
    Boolean(readingWork || activePost || bulletinDrawerOpen || noteComposerOpen),
    () => {
      if (readingWork) setReadingWork(null);
      else if (activePost) setActivePost(null);
      else if (bulletinDrawerOpen) setBulletinDrawerOpen(false);
      else if (noteComposerOpen) {
        setNoteComposerOpen(false);
        onClearInitialNoteDraft?.();
      }
    },
  );

  const pinnedBulletin = bulletins.find((b) => b.pinned) ?? bulletins[0] ?? null;
  const pendingOutboxCount = salonPosts.filter((p) => p.pendingSync).length;

  const filteredSalon = salonPosts.filter((p) => p.kind === salonKind);

  const activeEditionObj = useMemo(
    () => libraryEditions.find((ed) => ed.slug === selectedEdition) ?? libraryEditions[0] ?? null,
    [libraryEditions, selectedEdition],
  );

  const visibleWorks = useMemo(() => {
    const q = libraryQuery.trim().toLowerCase();
    return libraryWorks.filter((w) => {
      if (selectedEdition !== "all" && w.editionSlug !== selectedEdition) return false;
      if (!q) return true;
      return (
        w.title.toLowerCase().includes(q) ||
        w.penName.toLowerCase().includes(q) ||
        w.trackLabel.toLowerCase().includes(q)
      );
    });
  }, [libraryQuery, libraryWorks, selectedEdition]);

  // Library standalone reader palette (reuses user's 10 reading papers!)
  const libPalette = useMemo(
    () =>
      resolveReadingPaperPalette({
        isDark,
        dayPaper: readerPrefs.dayPaper,
        nightPaper: readerPrefs.nightPaper,
        extraDim: isDark ? readerPrefs.extraDim : 0,
      }),
    [isDark, readerPrefs.dayPaper, readerPrefs.nightPaper, readerPrefs.extraDim],
  );

  // Standalone Read-Only Library Work Reader (strictly inside Library stack, ZERO "add to bookshelf"!)
  if (readingWork) {
    const vars = getReadingSurfaceCssVars(libPalette);
    return (
      <div
        data-reading-surface="true"
        className="fixed inset-0 z-50 flex flex-col bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
        style={vars as CSSProperties}
      >
        <header
          className="ps-surface-mist flex shrink-0 items-center justify-between border-b border-[var(--border-hair)]"
          style={{
            paddingTop: "var(--ps-safe-top)",
            paddingLeft: "calc(12px + var(--ps-safe-left))",
            paddingRight: "calc(12px + var(--ps-safe-right))",
            height: "calc(52px + var(--ps-safe-top))",
          }}
        >
          <button
            type="button"
            onClick={() => setReadingWork(null)}
            className="ps-ui-label ps-pressable inline-flex min-h-[44px] items-center gap-1.5 border-0 bg-transparent px-2 text-[13.5px] text-[var(--ink-primary)] cursor-pointer"
          >
            <Icon name="arrow-left" size={18} />
            返回文库
          </button>
          <span className="ps-ui-label truncate px-2 text-[12px] text-[var(--ink-muted)]">
            破晓文库 · 站内只读
          </span>
          {readingWork.wordCount > 0 ? (
            <span className="ps-tabular px-2 text-[11.5px] text-[var(--ink-muted)]">
              {readingWork.wordCount} 字
            </span>
          ) : (
            <span className="w-8" />
          )}
        </header>

        <article
          className="ps-drawer-scroll mx-auto w-full max-w-[700px] flex-1 py-8"
          style={{
            fontSize: `${readerPrefs.fontSizePx}px`,
            lineHeight: readerPrefs.lineHeight,
            paddingLeft: "calc(24px + var(--ps-safe-left))",
            paddingRight: "calc(24px + var(--ps-safe-right))",
            paddingBottom: "calc(48px + var(--ps-safe-bottom))",
          }}
        >
          <div className="mb-8 border-b border-[var(--border-hair)] pb-6">
            {readingWork.ordinal || readingWork.trackLabel ? (
              <div className="mb-2 flex items-center gap-2">
                {readingWork.ordinal ? (
                  <span className="ps-tabular text-[12px] text-[var(--ink-muted)]">
                    NO. {readingWork.ordinal}
                  </span>
                ) : null}
                {readingWork.trackLabel ? (
                  <Stamp tone="neutral">{readingWork.trackLabel}</Stamp>
                ) : null}
              </div>
            ) : null}
            <h1 className="ps-display-title m-0 text-[1.6em] leading-snug text-[var(--ink-primary)]">
              {readingWork.title}
            </h1>
            {readingWork.subtitle ? (
              <p className="ps-marginalia mt-2 mb-0 text-[0.95em] text-[var(--ink-secondary)]">
                {readingWork.subtitle}
              </p>
            ) : null}
            <div className="ps-ui-label mt-3 text-[13px] text-[var(--ink-muted)]">
              {readingWork.penName}
            </div>
          </div>

          {readingWork.paragraphs.map((p) => (
            <p key={p.id} className="ps-prose mb-[1em] indent-[2em]">
              {p.hasHeimu ? (
                <span
                  data-revealed={revealedHeimu.has(p.id) ? "true" : "false"}
                  onClick={() =>
                    setRevealedHeimu((prev) => {
                      const next = new Set(prev);
                      if (next.has(p.id)) next.delete(p.id);
                      else next.add(p.id);
                      return next;
                    })
                  }
                  className="ps-heimu"
                >
                  {p.text}
                </span>
              ) : (
                p.text
              )}
            </p>
          ))}
        </article>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-[980px] px-4 pt-3 pb-8 sm:px-7">
      {/* Masthead */}
      <header className="mb-3 flex h-[52px] items-center justify-between gap-2">
        <div className="flex items-baseline gap-2.5">
          <h1 className="ps-display-title m-0 text-[24px] text-[var(--ink-primary)]">破晓</h1>
          <span className="ps-latin-eyebrow hidden text-[var(--ink-muted)] sm:inline">
            POWLSHAW · EST. 2017
          </span>
        </div>

        <div className="inline-flex rounded-full border border-[var(--ps-border-card)] bg-[var(--bg-whisper)] p-1">
          <button
            type="button"
            onClick={() => setChannel("salon")}
            className={`ps-ui-label rounded-full border-0 px-4 py-1.5 text-[13px] cursor-pointer ${
              channel === "salon"
                ? "bg-[var(--bg-sheet)] text-[var(--zone-salon-ink)] shadow-xs"
                : "bg-transparent text-[var(--ink-muted)]"
            }`}
          >
            展厅
          </button>
          <button
            type="button"
            onClick={() => setChannel("library")}
            className={`ps-ui-label rounded-full border-0 px-4 py-1.5 text-[13px] cursor-pointer ${
              channel === "library"
                ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                : "bg-transparent text-[var(--ink-muted)]"
            }`}
          >
            文库
          </button>
        </div>

        <button
          type="button"
          aria-label="刷新破晓内容"
          onClick={() => void onRefresh()}
          className="ps-touch-btn flex items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
        >
          <Icon name="refresh" size={18} />
        </button>
      </header>

      {/* Single-Line Native Pinned Bulletin Bar */}
      {pinnedBulletin ? (
        <button
          type="button"
          onClick={() => setBulletinDrawerOpen(true)}
          className="mb-4 flex w-full items-center justify-between gap-3 rounded-[12px] border border-[var(--ps-border-card)] bg-[var(--bg-sheet)] px-3.5 py-2.5 text-left cursor-pointer hover:border-[var(--ps-border-card-strong)]"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <span className="h-4 w-[2.5px] shrink-0 rounded-full bg-[var(--accent-vermilion)]" />
            <span className="ps-ui-label truncate text-[13px] text-[var(--ink-primary)]">
              {pinnedBulletin.title}
            </span>
          </span>
          <Icon name="chevron-right" size={16} className="shrink-0 text-[var(--ink-muted)]" />
        </button>
      ) : null}

      {isOffline ? (
        <div className="mb-4">
          <OfflineBanner pendingCount={pendingOutboxCount} />
        </div>
      ) : null}

      {channel === "salon" ? (
        /* Channel A: Celadon-Accented Native Salon (`FOLIOS / NOTES / THREADS`) */
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {(
                [
                  { key: "folio", label: "合集", en: "FOLIOS" },
                  { key: "note", label: "随笔", en: "NOTES" },
                  { key: "thread", label: "讨论", en: "THREADS" },
                ] as const
              ).map((tab) => {
                const active = salonKind === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => {
                      setSalonKind(tab.key);
                      onSelectSalonKind(tab.key);
                    }}
                    className={`ps-ui-label ps-pressable inline-flex min-h-[36px] items-baseline gap-1.5 rounded-full border px-3.5 py-1.5 text-[13px] cursor-pointer ${
                      active
                        ? "border-[color-mix(in_oklab,var(--zone-salon-accent)_42%,transparent)] bg-[var(--bg-sheet)] text-[var(--zone-salon-ink)] shadow-xs"
                        : "border-[var(--ps-border-card)] bg-[var(--bg-whisper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span className="ps-latin-eyebrow hidden text-[10px] opacity-70 sm:inline">
                      {tab.en}
                    </span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setNoteComposerOpen(true)}
              className="ps-ui-label inline-flex items-center gap-1.5 rounded-full border border-[color-mix(in_oklab,var(--zone-salon-accent)_45%,transparent)] bg-[color-mix(in_oklab,var(--zone-salon-accent)_9%,var(--bg-sheet))] px-3.5 py-1.5 text-[12.5px] text-[var(--zone-salon-ink)] cursor-pointer"
            >
              <Icon name="pen-line" size={14} />
              写随笔
            </button>
          </div>

          {pendingOutboxCount > 0 ? (
            <div className="rounded-[10px] border border-dashed border-[var(--zone-salon-accent)] bg-[color-mix(in_oklab,var(--zone-salon-accent)_7%,var(--bg-sheet))] px-3.5 py-2 text-[12.5px] text-[var(--zone-salon-ink)]">
              {pendingOutboxCount} 条随笔已保存至本地队列，联网后自动发送
            </div>
          ) : null}

          {filteredSalon.length === 0 ? (
            <EmptyPlate
              icon="compass"
              title="破晓展厅"
              description="这里收束破晓站内合集（FOLIOS）、随笔（NOTES）与讨论（THREADS）。离线撰写的随笔会安全留在本地队列中，联网自动投递。"
              primaryAction={
                <ArictiaButton onClick={() => setNoteComposerOpen(true)}>写一篇随笔</ArictiaButton>
              }
            />
          ) : (
            <div className="flex flex-col gap-3">
              {filteredSalon.map((post) => (
                <PaperCard key={post.id} className="p-4 sm:p-5">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <MoonWindowAvatar
                        src={post.authorAvatarUrl}
                        name={post.authorName}
                        size={30}
                      />
                      <span className="ps-ui-label text-[13px] text-[var(--ink-primary)]">
                        {post.authorName}
                      </span>
                      <span className="ps-ui-label text-[11px] text-[var(--ink-muted)]">
                        {post.createdAt.slice(0, 10)}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {post.pendingSync ? <Stamp tone="celadon">待联网发送</Stamp> : null}
                      {post.pinned ? <Stamp tone="vermilion">置顶</Stamp> : null}
                      {post.categoryLabel ? (
                        <Stamp tone="celadon">{post.categoryLabel}</Stamp>
                      ) : null}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setActivePost(post)}
                    className="block w-full border-0 bg-transparent p-0 text-left cursor-pointer"
                  >
                    <h2 className="ps-display-title m-0 text-[18px] leading-snug text-[var(--ink-primary)]">
                      {post.title}
                    </h2>
                    <p className="ps-prose mt-2 mb-0 line-clamp-3 border-l-[2px] border-[color-mix(in_oklab,var(--zone-salon-accent)_45%,transparent)] pl-3 text-[14px] leading-relaxed text-[var(--ink-secondary)]">
                      {post.summary || post.body}
                    </p>
                  </button>

                  <div className="mt-3 flex items-center justify-between border-t border-[var(--border-hair)] pt-2.5 text-[12px] text-[var(--ink-muted)]">
                    <span className="ps-ui-label">
                      {post.entryCount ? `收录 ${post.entryCount} 篇 · ` : ""}
                      {post.replyCount} 条回应
                    </span>
                    <button
                      type="button"
                      onClick={() => setActivePost(post)}
                      className="ps-ui-label border-0 bg-transparent p-0 text-[12.5px] text-[var(--zone-salon-ink)] cursor-pointer"
                    >
                      阅读全文与回应 →
                    </button>
                  </div>
                </PaperCard>
              ))}
            </div>
          )}
        </div>
      ) : (
        /* Channel B: Native Read-Only Library (`文库` — STRICTLY NEVER ADDED TO BOOKSHELF!) */
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="ps-no-scrollbar flex items-center gap-1.5 overflow-x-auto">
              <button
                type="button"
                onClick={() => {
                  setSelectedEdition("all");
                  onSelectLibraryEdition(undefined, libraryQuery);
                }}
                className={`ps-ui-label shrink-0 rounded-full border px-3.5 py-1.5 text-[12.5px] cursor-pointer ${
                  selectedEdition === "all"
                    ? "border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                    : "border-transparent bg-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-whisper)]"
                }`}
              >
                全部届次
              </button>
              {libraryEditions.map((ed) => (
                <button
                  key={ed.id}
                  type="button"
                  onClick={() => {
                    setSelectedEdition(ed.slug);
                    onSelectLibraryEdition(ed.slug, libraryQuery);
                  }}
                  className={`ps-ui-label shrink-0 rounded-full border px-3.5 py-1.5 text-[12.5px] cursor-pointer ${
                    selectedEdition === ed.slug
                      ? "border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                      : "border-transparent bg-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-whisper)]"
                  }`}
                >
                  {ed.title}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 rounded-[10px] border border-[var(--ps-border-card)] bg-[var(--bg-sheet)] px-3 py-1.5">
              <Icon name="search" size={15} className="text-[var(--ink-muted)]" />
              <input
                type="search"
                value={libraryQuery}
                onChange={(e) => setLibraryQuery(e.target.value)}
                placeholder="检索篇名、笔名、赛道…"
                className="min-w-0 flex-1 border-0 bg-transparent text-[13px] text-[var(--ink-primary)] outline-none"
              />
            </div>
          </div>

          {activeEditionObj ? (
            <PaperCard className="flex items-center justify-between p-4 sm:p-5">
              <div>
                <span className="ps-latin-eyebrow text-[var(--accent-vermilion-ink)]">
                  POWLSHAW ARCHIVE · 仅站内阅读，不入个人书架
                </span>
                <h2 className="ps-display-title mt-1 mb-0.5 text-[20px] text-[var(--ink-primary)]">
                  {activeEditionObj.title}
                </h2>
                <p className="ps-ui-label m-0 text-[12.5px] text-[var(--ink-secondary)]">
                  {activeEditionObj.theme} · 收录 {activeEditionObj.workCount} 篇
                </p>
              </div>
              <span
                className="select-none text-[42px] leading-none text-[var(--ink-primary)] opacity-15"
                style={{ fontFamily: "var(--font-edition-numeral)" }}
              >
                {activeEditionObj.editionNumber}
              </span>
            </PaperCard>
          ) : null}

          {visibleWorks.length === 0 ? (
            <EmptyPlate
              icon="library"
              title="破晓历届正赛与活动文库"
              description="文库作品仅在破晓站内只读编目阅读，绝不会进入你的个人书架。联网刷新即可浏览历届正赛与常规活动作品。"
              primaryAction={
                <ArictiaButton onClick={() => void onRefresh()}>加载文库目录</ArictiaButton>
              }
            />
          ) : (
            <PaperCard className="divide-y divide-[var(--border-hair)] overflow-hidden">
              {visibleWorks.map((work, idx) => {
                const ordinal = work.ordinal || String(idx + 1).padStart(2, "0");
                const subMeta = [work.penName, work.trackLabel].filter(Boolean).join(" · ");
                return (
                  <button
                    key={work.id}
                    type="button"
                    onClick={async () => {
                      const full = await onLoadLibraryWork(work.slug);
                      if (full) setReadingWork(full);
                    }}
                    className="ps-pressable flex w-full items-center gap-3.5 border-0 bg-transparent px-4 py-3.5 text-left cursor-pointer hover:bg-[var(--bg-whisper)]"
                  >
                    <span className="ps-tabular w-7 shrink-0 text-[12px] text-[var(--ink-muted)]">
                      {ordinal}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="ps-display-title truncate text-[15.5px] text-[var(--ink-primary)]">
                        {work.title}
                      </div>
                      {subMeta ? (
                        <div className="ps-ui-label mt-0.5 text-[12px] text-[var(--ink-muted)]">
                          {subMeta}
                        </div>
                      ) : null}
                    </div>
                    {work.wordCount > 0 ? (
                      <span className="ps-tabular shrink-0 text-[11.5px] text-[var(--ink-muted)]">
                        {work.wordCount} 字
                      </span>
                    ) : (
                      <Icon
                        name="chevron-right"
                        size={16}
                        className="shrink-0 text-[var(--ink-muted)]"
                      />
                    )}
                  </button>
                );
              })}
            </PaperCard>
          )}
        </div>
      )}

      {/* Bulletins Archive Drawer */}
      <WarmDrawer
        open={bulletinDrawerOpen}
        onClose={() => setBulletinDrawerOpen(false)}
        title="站务公告与更新日志"
      >
        <div className="flex flex-col gap-3">
          {bulletins.map((b) => (
            <article
              key={b.id}
              className="rounded-[12px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-3.5"
            >
              <div className="mb-1 flex items-center justify-between gap-2">
                <h3 className="ps-display-title m-0 text-[15.5px] text-[var(--ink-primary)]">
                  {b.title}
                </h3>
                {b.pinned ? <Stamp tone="vermilion">置顶</Stamp> : null}
              </div>
              <div className="ps-ui-label mb-2 text-[11px] text-[var(--ink-muted)]">
                {b.publishedAt.slice(0, 10)}
              </div>
              <p className="ps-prose m-0 whitespace-pre-wrap text-[13.5px] leading-relaxed text-[var(--ink-secondary)]">
                {b.body}
              </p>
            </article>
          ))}
        </div>
      </WarmDrawer>

      {/* Salon Post Detail & Reply Drawer */}
      <WarmDrawer
        open={Boolean(activePost)}
        onClose={() => setActivePost(null)}
        title={activePost?.title ?? "展厅详情"}
        maxHeightClass="max-h-[86dvh]"
      >
        {activePost ? (
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-2 text-[12.5px] text-[var(--ink-muted)]">
              <MoonWindowAvatar
                src={activePost.authorAvatarUrl}
                name={activePost.authorName}
                size={28}
              />
              <span>{activePost.authorName}</span>
              <span>·</span>
              <span>{activePost.createdAt.slice(0, 10)}</span>
            </div>
            <p className="ps-prose m-0 whitespace-pre-wrap text-[15px] leading-[1.85] text-[var(--ink-primary)]">
              {activePost.body}
            </p>
            <div className="border-t border-[var(--border-hair)] pt-3">
              <div className="ps-ui-label mb-2 text-[12px] text-[var(--ink-muted)]">
                回应（{activePost.replies.length}）
              </div>
              <div className="flex flex-col gap-2">
                {activePost.replies.map((r) => (
                  <div
                    key={r.id}
                    className="rounded-[10px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-3"
                  >
                    <div className="ps-ui-label text-[12px] text-[var(--ink-primary)]">
                      {r.authorName}
                    </div>
                    <p className="ps-prose mt-1 mb-0 text-[13.5px] text-[var(--ink-secondary)]">
                      {r.body}
                    </p>
                  </div>
                ))}
              </div>

              <form
                className="mt-3 flex gap-2"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!replyDraft.trim()) return;
                  if (!isLoggedIn) {
                    onRequireLogin();
                    return;
                  }
                  await onReplySalonPost(activePost.id, replyDraft.trim());
                  setReplyDraft("");
                  setActivePost(null);
                }}
              >
                <input
                  type="text"
                  value={replyDraft}
                  onChange={(e) => setReplyDraft(e.target.value)}
                  placeholder="写下你的回应…"
                  className="min-w-0 flex-1 rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2 text-[13.5px]"
                />
                <button
                  type="submit"
                  className="ps-ui-label shrink-0 rounded-[10px] border border-[var(--zone-salon-accent)] bg-[var(--zone-salon-accent)] px-3.5 py-2 text-[13px] text-white cursor-pointer"
                >
                  发送
                </button>
              </form>
            </div>
          </div>
        ) : null}
      </WarmDrawer>

      {/* Salon Note Composer (Offline Outbox supported!) */}
      <WarmDialog
        open={noteComposerOpen}
        onClose={() => {
          setNoteComposerOpen(false);
          onClearInitialNoteDraft?.();
        }}
        title="写展厅随笔"
        subtitle="支持离线保存，联网后自动提交至破晓展厅"
      >
        <form
          className="flex flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!noteTitle.trim() || !noteBody.trim()) return;
            await onPublishSalonNote({
              title: noteTitle.trim(),
              body: noteBody.trim(),
              categoryLabel: noteCategory,
            });
            setNoteTitle("");
            setNoteBody("");
            setNoteComposerOpen(false);
            onClearInitialNoteDraft?.();
          }}
        >
          <input
            type="text"
            required
            value={noteTitle}
            onChange={(e) => setNoteTitle(e.target.value)}
            placeholder="随笔标题"
            className="rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2 text-[14px]"
          />
          <select
            value={noteCategory}
            onChange={(e) => setNoteCategory(e.target.value)}
            className="rounded-[10px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] px-3 py-2 text-[13px]"
          >
            <option value="随笔">随笔</option>
            <option value="札记">读书札记</option>
            <option value="书话">书话漫谈</option>
          </select>
          <textarea
            rows={6}
            required
            value={noteBody}
            onChange={(e) => setNoteBody(e.target.value)}
            placeholder="写下你的阅读札记或思绪…"
            className="ps-prose rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] p-3 text-[14px] leading-relaxed"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setNoteComposerOpen(false)}
              className="ps-ui-label rounded-[10px] border border-[var(--ps-border-card)] bg-transparent px-4 py-2 text-[13px] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              className="ps-ui-label rounded-[10px] border border-[var(--zone-salon-accent)] bg-[var(--zone-salon-accent)] px-4 py-2 text-[13px] text-white cursor-pointer"
            >
              {isOffline ? "暂存至待发队列" : "发布随笔"}
            </button>
          </div>
        </form>
      </WarmDialog>
    </div>
  );
}
