import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon, TopProgressThread, WarmDialog } from "@/components/primitives";
import { useBackHandler } from "@/ports/client-port";
import type { SalonPostItem } from "@/ports/types";
import {
  control,
  Feedback,
  field,
  OlderEntries,
  usePendingAction,
} from "../coreading/CommunityControls";
import type { NoteHandoff, PowlshawSpaceViewProps, SalonSort } from "./PowlshawSpaceView";

import { SalonDetailDrawer, type SalonTarget } from "./SalonDetailDrawer";
import { SalonEntry, type LikeState, deniedSalonSource, folioType } from "./SalonEntry";
import { EditorialMediaOverlay, type EditorialMedia } from "./RichEditorialHtml";
import type { WorkTarget } from "./libraryHistory";
type Kind = SalonPostItem["kind"];
type PublishKind = Exclude<Kind, "folio">;
const sections = [
  ["folio", "合集"],
  ["note", "随笔"],
  ["thread", "讨论"],
] as const;
const folioFilters = [
  ["", "全部"],
  ["official_work", "个人发布"],
  ["personal_collection", "个人合集"],
] as const;
// Keep row identity for optimistic updates without retaining withdrawn quotes.
type LikeUpdate = LikeState & { source: WeakRef<SalonPostItem> | undefined };
function serverLike(post: SalonPostItem): LikeState {
  return { liked: post.viewerLiked, count: post.likeCount };
}
type SalonProps = {
  active: SalonTarget | null;
  onActive: (target: SalonTarget | null) => void;
  onRead: (work: WorkTarget) => void;
  view: PowlshawSpaceViewProps;
  kind: Kind;
  onKind: (k: Kind) => void;
  month: string;
  onMonthChange: (month: string) => void;
  handoff: NoteHandoff | null;
  onReceived: (id: number) => void;
  sort: SalonSort;
  onSortChange: (sort: SalonSort) => void;
  onPublished: (kind?: PublishKind) => void;
  busy: boolean;
  error: string;
  searchQuery: string;
};
const salonTab =
  "ps-ui-label ps-focus-inset min-h-11 min-w-11 shrink-0 cursor-pointer border-b-2 border-transparent bg-transparent px-1.5 whitespace-nowrap text-[var(--ink-secondary)] aria-pressed:border-[var(--zone-salon-accent)] aria-pressed:text-[var(--zone-salon-ink)]";

const salonSelect = "rounded-[5px]! border-b-0! hover:bg-[var(--bg-whisper)]";

function describeSalonFailure(message: string) {
  if (/离线|offline/i.test(message)) return "当前离线，请检查网络连接";
  if (/超时|timeout|timed out|504/i.test(message)) return "连接主站超时，请稍后重试";
  if (/维护|maintenance/i.test(message)) return "主站维护中，请稍后重试";
  if (/登录已过期|session_expired|401/i.test(message)) return "登录已过期，请重新登录";
  if (/服务器|主站|502|503|server|unavailable/i.test(message)) return "主站暂时不可用，请稍后重试";
  if (/网络|network|dns|connection/i.test(message)) return "网络不稳定，请检查连接后重试";
  return "展厅暂时无法更新，请稍后重试";
}

export function SalonView({
  active,
  onActive,
  onRead,
  view,
  kind,
  onKind,
  month,
  onMonthChange,
  handoff,
  onReceived,
  sort,
  onSortChange,
  onPublished,
  busy,
  error,
  searchQuery,
}: SalonProps) {
  const [writing, setWriting] = useState<{ channel: PublishKind; id?: number } | null>(null);
  const incoming = kind === "note" ? handoff : null;
  const composer = incoming ? { channel: "note" as const, id: incoming.id } : writing;
  const [media, setMedia] = useState<{ item: EditorialMedia; owner: SalonTarget } | null>(null);
  const [scope, setScope] = useState("");
  const [likes, setLikes] = useState<Record<string, LikeUpdate>>({});
  const loading = busy || !!view.salonLoadingByKind?.[kind];
  const failed = !!error || view.salonErrorByKind?.[kind] != null;
  // Filtering by month and ordering must happen before the server pages the results.
  const posts = (view.salonByKind[kind] ?? []).filter(
    (post) => !deniedSalonSource(post, view.isDeniedWork),
  );
  const showMonths = kind === "note";
  const months = [
    ...new Set(
      [month, ...posts.map((post) => post.publishedMonth)].filter(
        (value): value is string => !!value,
      ),
    ),
  ]
    .sort()
    .reverse();
  const showTypes = kind === "folio";
  const search = searchQuery.trim().toLowerCase();
  const searched = search
    ? posts.filter((post) =>
        [post.title, post.body, post.summary, post.authorName, post.sourceWork?.title]
          .filter(Boolean)
          .some((value) => value!.toLowerCase().includes(search)),
      )
    : posts;
  const visible =
    showTypes && scope ? searched.filter((post) => folioType(post) === scope) : searched;
  const summary = posts.find((post) => post.id === active?.id && post.kind === active.kind);
  // App prunes affected rows synchronously on D94. Don't retain an opening snapshot.
  const removed = !!active?.fromList && !summary;
  const mediaRemoved = !!media?.owner.fromList && !posts.some((post) => post.id === media.owner.id);
  useLayoutEffect(() => {
    if (removed) onActive(null);
    if (mediaRemoved) setMedia(null);
  }, [removed, mediaRemoved, onActive]);
  // A settled change is valid only for the list row it was made against.
  // A subsequent list response wins even when only other readers' counts changed.
  function likeFor(id: string, row: SalonPostItem | undefined) {
    const update = likes[id];
    if (update?.busy) return update;
    const sameRow = update?.source ? !!row && update.source.deref() === row : !row;
    return sameRow ? update : row && serverLike(row);
  }
  function acceptDetail(post: SalonPostItem) {
    if (post.kind !== "note" || likes[post.id]?.busy) return;
    // This callback belongs to the start of the read. Don't overwrite a
    // newer toggle with a late detail response.
    setLikes((values) =>
      values[post.id] !== likes[post.id]
        ? values
        : {
            ...values,
            [post.id]: { ...serverLike(post), source: summary && new WeakRef(summary) },
          },
    );
  }
  async function toggleLike(post: SalonPostItem) {
    if (!view.isLoggedIn) {
      view.onRequireLogin();
      return;
    }
    if (!view.onToggleSalonLike || likes[post.id]?.busy) return;
    const id = post.id;
    const row = posts.find((item) => item.id === id) ?? summary;
    const source = row && new WeakRef(row);
    const previous = likeFor(id, row) ?? serverLike(post);
    const next = {
      liked: !previous.liked,
      count: Math.max(0, previous.count + (previous.liked ? -1 : 1)),
    };
    const apply = (state: LikeState) =>
      setLikes((values) => ({ ...values, [id]: { ...state, source } }));
    apply({ ...next, busy: true });
    try {
      await view.onToggleSalonLike(id);
      apply(next);
    } catch {
      apply({ ...previous, busy: false, failed: true });
    }
  }
  const actions = {
    onRead,
    onLike: view.onToggleSalonLike ? toggleLike : undefined,
  };
  const thread = kind === "thread";
  const compose = () => {
    if (kind === "folio") return;
    if (!view.isLoggedIn) view.onRequireLogin();
    else setWriting({ channel: kind });
  };
  function closeNote() {
    setWriting(null);
  }
  // PowlshawSpaceView owns the offline / snapshot strip and its refresh action.
  const cached = !!view.listCache?.salon?.stale;
  const showFailure = failed && !view.isOffline && !cached;
  const failure = describeSalonFailure(error || view.salonErrorByKind?.[kind] || "");
  const emptyMessage = search
    ? "没有匹配的展厅内容"
    : showTypes
      ? scope
        ? "此分类暂无内容"
        : "暂无作品或合集"
      : thread
        ? "暂无讨论"
        : "暂无随笔";
  return (
    <div className="flex min-w-0 flex-col">
      <TopProgressThread active={loading} />
      <div className="ps-salon-toolbar flex-col! items-stretch! gap-0!">
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <div role="group" aria-label="展厅分类" className="ps-salon-sections">
            {sections.map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={kind === key}
                onClick={() => onKind(key)}
              >
                {label}
              </button>
            ))}
          </div>
          {kind !== "folio" && (
            <button
              type="button"
              className="ps-ui-label ms-auto inline-flex min-h-11 min-w-11 cursor-pointer items-center gap-1.5 rounded-[5px] px-2 text-[var(--zone-salon-ink)] hover:bg-[var(--surface-salon-cite)]"
              onClick={compose}
            >
              <Icon name={thread ? "message-square" : "pen-line"} size={15} />
              {thread ? "发起讨论" : "写随笔"}
            </button>
          )}
        </div>
        <div className="ps-salon-tools">
          {showTypes && (
            <label className="ps-salon-select">
              <span className="sr-only">筛选合集</span>
              <select
                className={salonSelect}
                aria-label="筛选合集"
                value={scope}
                onChange={(event) => setScope(event.target.value)}
              >
                {folioFilters.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <Icon name="chevron-down" size={14} />
            </label>
          )}
          {showMonths && (
            <label className="ps-salon-select">
              <span className="sr-only">筛选月份</span>
              <select
                className={salonSelect}
                aria-label="筛选月份"
                value={month}
                onChange={(event) => onMonthChange(event.target.value)}
              >
                <option value="">全部月份</option>
                {months.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
              <Icon name="chevron-down" size={14} />
            </label>
          )}
          <label className="ps-salon-select">
            <span className="sr-only">排序</span>
            <select
              className={salonSelect}
              aria-label="排序"
              value={sort}
              onChange={(event) => onSortChange(event.target.value as SalonSort)}
            >
              <option value="recent">最新发布</option>
              <option value="reply">最近回应</option>
            </select>
            <Icon name="chevron-down" size={14} />
          </label>
        </div>
      </div>
      {showFailure && (
        <div className="ps-salon-status" role={posts.length ? "status" : "alert"}>
          <Icon name="cloud-off" size={16} className="shrink-0" />
          <span className="min-w-0 flex-1">
            {failure}
            {posts.length > 0 && "，仍显示上次的内容"}
          </span>
          <button
            type="button"
            disabled={loading}
            className={control + " rounded-[5px]!"}
            onClick={() => onKind(kind)}
          >
            重试
          </button>
        </div>
      )}
      {!visible.length && !showFailure && !loading && (
        <p role="status" className="ps-ui-label my-8 text-center text-[var(--ink-secondary)]">
          {!posts.length && view.isOffline && !cached ? "本机暂无展厅缓存" : emptyMessage}
        </p>
      )}
      {visible.length > 0 && (
        <div className={thread ? "ps-salon-threads" : "ps-salon-grid"}>
          {visible.map((post) => (
            <SalonEntry
              key={post.id}
              post={post}
              listed={post}
              view={view}
              {...actions}
              like={likeFor(post.id, post)}
              sort={sort}
              onMedia={(item) => setMedia({ item, owner: { id: post.id, kind, fromList: true } })}
              onOpen={() => onActive({ id: post.id, kind, fromList: true })}
            />
          ))}
        </div>
      )}
      <OlderEntries
        key={`${kind}:${month}:${sort}`}
        hasMore={!loading && !failed && view.salonHasMore?.[kind]}
        onLoad={view.onLoadOlderSalon && (() => view.onLoadOlderSalon!(kind, sort))}
      />
      {active && !removed && (
        <SalonDetailDrawer
          key={active.id}
          target={active}
          view={view}
          summary={summary}
          sort={sort}
          onMedia={(item) => setMedia({ item, owner: active })}
          onLoaded={acceptDetail}
          {...actions}
          like={likeFor(active.id, summary)}
          onClose={() => {
            setMedia(null);
            onActive(null);
          }}
        />
      )}
      {media && !mediaRemoved && (
        <EditorialMediaOverlay media={media.item} onClose={() => setMedia(null)} />
      )}
      {composer && kind !== "folio" && (
        <SalonComposer
          key={composer.id ?? "manual"}
          initialChannel={composer.channel}
          initialBody={incoming?.text ?? ""}
          handoffId={incoming?.id}
          onReceived={(id) => {
            setWriting({ channel: "note", id });
            onReceived(id);
          }}
          view={view}
          onClose={closeNote}
          onPublished={(channel) => {
            onPublished(channel);
            closeNote();
          }}
        />
      )}
    </div>
  );
}

function SalonComposer({
  view,
  initialChannel,
  initialBody,
  handoffId,
  onReceived,
  onClose,
  onPublished,
}: {
  view: PowlshawSpaceViewProps;
  initialChannel: PublishKind;
  initialBody: string;
  handoffId: number | undefined;
  onReceived: (id: number) => void;
  onClose: () => void;
  onPublished: (kind: PublishKind) => void;
}) {
  const [channel, setChannel] = useState<PublishKind>(initialChannel);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState(initialBody);
  const received = useRef<number | null>(null);
  useEffect(() => {
    if (handoffId === undefined || received.current === handoffId) return;
    received.current = handoffId;
    onReceived(handoffId);
  }, [handoffId, onReceived]);
  const thread = channel === "thread";
  const { pending, error, run } = usePendingAction();
  function dismiss() {
    if (!pending) onClose();
  }
  useBackHandler(true, dismiss);
  const valid = !view.isOffline && (!thread || !!title.trim()) && !!body.trim();
  return (
    <WarmDialog
      open
      onClose={dismiss}
      title={thread ? "发起讨论" : "写随笔"}
      subtitle={view.isOffline ? "离线时无法发布，关闭窗口会丢失草稿。" : "公开发布到展厅"}
    >
      <form
        aria-busy={pending}
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid || pending) return;
          if (!view.isLoggedIn) {
            view.onRequireLogin();
            return;
          }
          void run(async () => {
            const published = await view.onPublishSalonNote({
              title: title.trim(),
              body: body.trim(),
              categoryLabel: thread ? "讨论" : "随笔",
              kind: channel,
            });
            if (published !== false) onPublished(channel);
          }, "无法确认是否发布成功，请先刷新展厅。");
        }}
      >
        <fieldset
          disabled={pending}
          className="ps-ui-label m-0 grid min-w-0 gap-4 border-0 p-0 text-[13px]"
        >
          <div
            role="group"
            aria-label="发布到"
            className="grid grid-cols-2 border-b border-[var(--border-hair)]"
          >
            {(
              [
                ["note", "随笔"],
                ["thread", "讨论"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={channel === key}
                className={salonTab}
                onClick={() => setChannel(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <label>
            {thread ? "标题（必填）" : "标题（选填）"}
            <input
              className={field}
              value={title}
              maxLength={160}
              required={thread}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label>
            正文
            <textarea
              className={field + " ps-prose leading-relaxed"}
              rows={7}
              value={body}
              required
              onChange={(e) => setBody(e.target.value)}
            />
          </label>
          <Feedback error={error} />
          <div className="flex justify-end gap-2">
            <button type="button" className={control} onClick={dismiss}>
              取消
            </button>
            <button
              type="submit"
              className="ps-action-btn border-[var(--zone-salon-accent)]! text-[var(--zone-salon-ink)]!"
              disabled={pending || !valid}
            >
              {pending
                ? "发布中…"
                : view.isOffline
                  ? "离线，暂不能发布"
                  : !view.isLoggedIn
                    ? "登录后发布"
                    : thread
                      ? "发布讨论"
                      : "发布随笔"}
            </button>
          </div>
        </fieldset>
      </form>
    </WarmDialog>
  );
}
