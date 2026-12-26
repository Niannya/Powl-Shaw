import { Activity, useMemo, useState } from "react";
import {
  ArictiaButton,
  EmptyPlate,
  Icon,
  LiteraryIllustration,
  PaperCard,
  Stamp,
  TopProgressThread,
} from "@/components/primitives";
import type { WorkTarget } from "./libraryHistory";
import {
  control,
  Feedback,
  pill,
  quiet,
  selected,
  usePendingAction,
} from "../coreading/CommunityControls";
import type { PowlshawSpaceViewProps } from "./PowlshawSpaceView";
import {
  editionNumber,
  LibraryEditionPicker,
  orderEditions,
  type LibraryCategory,
} from "./LibraryEditionPicker";
type CatalogProps = {
  recent: readonly string[];
  onRead: (work: WorkTarget) => void;
  view: PowlshawSpaceViewProps;
  refresh: () => void;
  loading: boolean;
  edition: string;
  onEdition: (slug: string) => void;
};

export function LibraryCatalogView({
  visible = true,
  ...props
}: CatalogProps & { visible?: boolean }) {
  // Keep the request alive while Activity disconnects the catalog's effects.
  const selection = usePendingAction();
  return (
    <Activity mode={visible ? "visible" : "hidden"}>
      <LibraryCatalogContent {...props} selection={selection} />
    </Activity>
  );
}

function LibraryCatalogContent({
  selection,
  view,
  refresh,
  loading,
  edition,
  onEdition,
  recent,
  onRead,
}: CatalogProps & { selection: ReturnType<typeof usePendingAction> }) {
  const { libraryWorks, libraryEditions } = view;
  const [query, setQuery] = useState("");
  const [requested, setRequested] = useState<{ category: LibraryCategory; slug: string } | null>(
    null,
  );
  const busy = loading || selection.pending;
  const hasCatalog = !!(libraryWorks.length || libraryEditions.length);
  const [requestedCategory, setCategory] = useState<LibraryCategory>("all");
  const [track, setTrack] = useState("");
  const editions = useMemo(() => orderEditions(libraryEditions), [libraryEditions]);
  const category = editions.some((ed) => ed.kind === requestedCategory) ? requestedCategory : "all";
  const active = editions.find(
    (ed) => ed.slug === edition && (category === "all" || ed.kind === category),
  );
  const scopedWorks = useMemo(() => {
    if (active) return libraryWorks.filter((work) => work.editionSlug === active.slug);
    if (category === "all") return libraryWorks;
    const slugs = new Set(editions.filter((ed) => ed.kind === category).map((ed) => ed.slug));
    return libraryWorks.filter((work) => slugs.has(work.editionSlug));
  }, [active, category, editions, libraryWorks]);
  const tracks = useMemo(() => {
    const counts = new Map<string, number>();
    for (const work of scopedWorks) {
      const name = work.trackLabel?.trim();
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return counts;
  }, [scopedWorks]);
  const selectedTrack = tracks.size > 1 && tracks.has(track) ? track : "";
  const search = query.trim().toLowerCase();
  const works = useMemo(
    () =>
      scopedWorks.filter(
        (work) =>
          (!selectedTrack || work.trackLabel?.trim() === selectedTrack) &&
          (!search ||
            [work.title, work.penName].some((value) => value.toLowerCase().includes(search))),
      ),
    [scopedWorks, selectedTrack, search],
  );
  const recentWorks = recent.flatMap((slug) => works.filter((w) => w.slug === slug));
  function choose(next: LibraryCategory, slug: string) {
    if (busy) return;
    function commit() {
      setCategory(next);
      setTrack("");
      onEdition(slug);
      setRequested(null);
    }
    // The parent may replace the catalog with a single edition. Reload all
    // works when leaving it, then filter categories and tracks locally.
    if (slug === edition && !selection.error) return commit();
    setRequested({ category: next, slug });
    void selection.run(
      () => view.onSelectLibraryEdition(slug || undefined),
      "目录加载失败，请重试。",
      commit,
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <TopProgressThread active={busy} />
      {hasCatalog && (
        <>
          {editions.length ? (
            <LibraryEditionPicker
              editions={editions}
              category={category}
              current={active?.slug ?? ""}
              busy={busy}
              onChoose={choose}
            />
          ) : (
            <h2 className="ps-display-title m-0 text-[21px]">全部收录作品</h2>
          )}
          {tracks.size > 1 && (
            <div
              role="group"
              aria-label="筛选赛道"
              className="ps-no-scrollbar flex min-w-0 flex-nowrap gap-1 overflow-x-auto whitespace-nowrap"
            >
              {[["", scopedWorks.length] as const, ...tracks].map(([name, count]) => (
                <button
                  key={name}
                  type="button"
                  aria-pressed={selectedTrack === name}
                  className={pill + " " + (selectedTrack === name ? selected : quiet)}
                  onClick={() => setTrack(name)}
                >
                  {name || "全部赛道"}
                  <span className="ps-tabular ml-1 text-[12px]">{count}</span>
                </button>
              ))}
            </div>
          )}
          <label className="flex min-h-11 min-w-0 items-center gap-2 rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] px-3 text-[var(--ink-muted)] focus-within:border-[var(--border-control)]">
            <Icon name="search" size={16} />
            <span className="sr-only">搜索篇名或笔名</span>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索篇名或笔名"
              className="min-w-0 flex-1 border-0 bg-transparent text-base text-[var(--ink-primary)]"
            />
          </label>
        </>
      )}
      {recentWorks.length > 0 && !search && (
        <section className="flex min-w-0 flex-col gap-2">
          <h2 className="ps-ui-label m-0 flex items-center gap-1.5 text-[13px] text-[var(--ink-secondary)]">
            <Icon name="history" size={15} />
            最近文库阅读
          </h2>
          <div className="ps-no-scrollbar flex gap-2 overflow-x-auto">
            {recentWorks.map((work) => (
              <button
                type="button"
                key={work.slug}
                className={pill + " " + selected + " max-w-[82%]"}
                onClick={() => onRead(work)}
              >
                <span className="truncate">{work.title}</span>
                <Icon name="arrow-right" size={14} className="shrink-0" />
              </button>
            ))}
          </div>
        </section>
      )}
      {active && !search && (
        <PaperCard className="relative flex min-w-0 items-center gap-4 p-5 sm:gap-6 sm:p-7">
          {active.kind === "contest" && editionNumber(active) && (
            <div
              className="ps-display-title max-w-[36%] border-r border-[var(--border-hair)] pr-4 text-[clamp(2.6rem,9vw,5rem)] leading-none text-[var(--accent-vermilion-ink)] tabular-nums sm:pr-6"
              style={{ fontFamily: "var(--font-edition-numeral, var(--font-display-serif))" }}
            >
              {editionNumber(active)}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <span className="ps-ui-label text-[12px] text-[var(--ink-muted)]">
              {active.kind === "contest" ? "破晓杯正赛" : "常规活动"} · 收录 {active.workCount} 篇
            </span>
            <h2 className="ps-display-title my-1.5 text-[22px] leading-snug sm:text-[28px]">
              {active.title}
            </h2>
            {active.theme && (
              <p className="ps-marginalia my-1 text-[16px] text-[var(--ink-secondary)]">
                {active.theme}
              </p>
            )}
            {tracks.size === 1 && (
              <p className="ps-ui-label mt-2 mb-0 text-[var(--ink-muted)]">
                {[...tracks.keys()][0]}
              </p>
            )}
          </div>
          <div className="hidden sm:block">
            <LiteraryIllustration variant="library" />
          </div>
        </PaperCard>
      )}
      {selection.error && requested && (
        <div className="flex items-center justify-between gap-3">
          <Feedback error={selection.error} />
          <button
            type="button"
            className={control}
            disabled={busy}
            onClick={() => choose(requested.category, requested.slug)}
          >
            重试
          </button>
        </div>
      )}
      {busy && !works.length ? (
        <Feedback>正在加载文库…</Feedback>
      ) : !hasCatalog ? (
        <EmptyPlate
          illustration="library"
          title="破晓文库"
          description="历届破晓杯正赛与活动作品收录于此，点开即可安静阅读。"
          primaryAction={<ArictiaButton onClick={refresh}>刷新目录</ArictiaButton>}
        />
      ) : !works.length ? (
        <EmptyPlate
          illustration="library"
          title={search ? "没有匹配的作品" : "暂无收录作品"}
          description={search ? "换一个篇名或笔名试试。" : "稍后再来，或看看其他届次。"}
          primaryAction={
            <ArictiaButton onClick={() => (search ? setQuery("") : choose("all", ""))}>
              {search ? "清除搜索" : "查看全部届次"}
            </ArictiaButton>
          }
        />
      ) : (
        <section>
          <div className="ps-ui-label mb-2 flex justify-between text-[13px] text-[var(--ink-muted)]">
            <span>
              {search
                ? "搜索结果"
                : selectedTrack ||
                  (active
                    ? active.kind === "event"
                      ? "活动作品"
                      : "本届作品"
                    : category === "contest"
                      ? "正赛作品"
                      : category === "event"
                        ? "活动作品"
                        : "全部作品")}
            </span>
            <span>{works.length} 篇</span>
          </div>
          <PaperCard className="divide-y divide-[var(--border-hair)]">
            {works.map((work, index) => (
              <button
                type="button"
                key={work.id}
                className="ps-pressable flex min-h-[76px] w-full cursor-pointer items-center gap-3 border-0 bg-transparent p-4 text-left text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)] sm:gap-5 sm:px-6"
                onClick={() => onRead(work)}
              >
                <span className="ps-tabular max-w-[18%] min-w-6 text-[14px] text-[var(--ink-muted)] [overflow-wrap:anywhere]">
                  {(work.ordinal || String(index + 1)).padStart(2, "0")}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="ps-display-title block text-[18px] leading-snug sm:text-[20px]">
                    {work.title}
                  </span>
                  <span className="ps-ui-label mt-1.5 flex flex-wrap items-center gap-2 text-[13px] text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
                    {work.penName}
                    {work.trackLabel && (
                      <Stamp tone="neutral" className="text-[12px]">
                        {work.trackLabel}
                      </Stamp>
                    )}
                  </span>
                </span>
                {work.wordCount > 0 && (
                  <span className="ps-tabular shrink-0 text-[12px] text-[var(--ink-muted)]">
                    {work.wordCount.toLocaleString("zh-CN")} 字
                  </span>
                )}
                <Icon name="chevron-right" size={15} className="shrink-0 text-[var(--ink-muted)]" />
              </button>
            ))}
          </PaperCard>
        </section>
      )}
    </div>
  );
}
