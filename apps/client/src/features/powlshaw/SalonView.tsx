import { useEffect, useMemo, useState } from "react";
import { Icon, TopProgressThread, WarmDialog } from "@/components/primitives";
import { useBackHandler } from "@/ports/client-port";
import type { SalonPostItem } from "@/ports/types";
import { control, Feedback, field, quiet, usePendingAction } from "../coreading/CommunityControls";
import type { PowlshawSpaceViewProps } from "./PowlshawSpaceView";

import { SalonDetailDrawer, type SalonTarget } from "./SalonDetailDrawer";
import { SalonEntry, type LikeState, folioType } from "./SalonEntry";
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
type LikeUpdate = LikeState & { source: SalonPostItem | undefined };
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
  onPublished: (kind?: PublishKind) => void;
  busy: boolean;
  error: string;
};
const celadon =
  "border-[color-mix(in_oklab,var(--zone-salon-accent)_48%,transparent)] bg-[color-mix(in_oklab,var(--zone-salon-accent)_8%,var(--bg-sheet))] text-[var(--zone-salon-ink)]";
function latest(post: SalonPostItem) {
  return (post.replies ?? []).reduce(
    (last, r) => (r.createdAt > last ? r.createdAt : last),
    post.createdAt,
  );
}

export function SalonView({
  active,
  onActive,
  onRead,
  view,
  kind,
  onKind,
  onPublished,
  busy,
  error,
}: SalonProps) {
  const [writing, setWriting] = useState<PublishKind | null>(null);
  // Wait for the parent to select 随笔 before registering the dialog's back handler.
  const draft = kind === "note" ? view.initialNoteDraft : null;
  useEffect(() => {
    if (draft) setWriting("note");
  }, [draft]);
  const [media, setMedia] = useState<EditorialMedia | null>(null);
  const [scope, setScope] = useState("");
  const [month, setMonth] = useState("");
  const [likes, setLikes] = useState<Record<string, LikeUpdate>>({});
  const loading = busy || !!view.salonLoadingByKind?.[kind];
  const failed = !!error || view.salonErrorByKind?.[kind] != null;
  // App retains each channel's last successful response during refresh and on error.
  const channelPosts = view.salonByKind[kind];
  const posts = useMemo(
    () =>
      [...(channelPosts ?? [])].sort(
        (a, b) =>
          Number(!!b.pinned) - Number(!!a.pinned) ||
          (kind === "thread" ? latest(b).localeCompare(latest(a)) : 0),
      ),
    [channelPosts, kind],
  );
  const months = [...new Set(posts.flatMap((p) => (p.publishedMonth ? [p.publishedMonth] : [])))]
    .sort()
    .reverse();
  const showMonths = kind === "note" && months.length > 1;
  const showTypes = kind === "folio";
  const filter = showTypes ? scope : showMonths && months.includes(month) ? month : "";
  const visible = filter
    ? posts.filter((post) => (showTypes ? folioType(post) : post.publishedMonth) === filter)
    : posts;
  const summary = active ? (posts.find((post) => post.id === active.id) ?? active.post) : undefined;
  // A settled change is valid only for the list row it was made against.
  // A subsequent list response wins even when only other readers' counts changed.
  function likeFor(id: string, row: SalonPostItem | undefined) {
    const update = likes[id];
    return update && (update.busy || update.source === row) ? update : row && serverLike(row);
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
            [post.id]: { ...serverLike(post), source: summary },
          },
    );
  }
  async function toggleLike(post: SalonPostItem) {
    if (!view.isLoggedIn) {
      view.onRequireLogin();
      return;
    }
    if (!view.onToggleSalonLike || likes[post.id]?.busy) return;
    const source = posts.find((row) => row.id === post.id) ?? summary;
    const previous = likeFor(post.id, source) ?? serverLike(post);
    const next = {
      liked: !previous.liked,
      count: Math.max(0, previous.count + (previous.liked ? -1 : 1)),
    };
    const apply = (state: LikeState) =>
      setLikes((values) => ({ ...values, [post.id]: { ...state, source } }));
    apply({ ...next, busy: true });
    try {
      await view.onToggleSalonLike(post.id);
      apply(next);
    } catch {
      apply({ ...previous, busy: false, failed: true });
    }
  }
  const actions = {
    onRead,
    onMedia: setMedia,
    onLike: view.onToggleSalonLike ? toggleLike : undefined,
  };
  const thread = kind === "thread";
  const compose = () => {
    if (kind === "folio") return;
    if (!view.isLoggedIn) view.onRequireLogin();
    else setWriting(kind);
  };
  function closeNote() {
    setWriting(null);
    if (draft) view.onClearInitialNoteDraft?.();
  }
  return (
    <div className="flex min-w-0 flex-col gap-3.5">
      <TopProgressThread active={loading} />
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)]">
        <div role="group" aria-label="展厅分类" className="ps-salon-sections">
          {sections.map(([key, label]) => (
            <button key={key} type="button" aria-pressed={kind === key} onClick={() => onKind(key)}>
              {label}
            </button>
          ))}
        </div>
        {kind !== "folio" && (
          <button
            type="button"
            className="ps-ui-label inline-flex min-h-11 min-w-11 cursor-pointer items-center gap-1.5 px-2 text-[var(--zone-salon-ink)] hover:bg-[var(--surface-salon-cite)]"
            onClick={compose}
          >
            <Icon name={thread ? "message-square" : "pen-line"} size={15} />
            {thread ? "发起讨论" : "写随笔"}
          </button>
        )}
      </div>
      {(showTypes || showMonths) && (
        <div
          role="group"
          aria-label={showTypes ? "筛选合集" : "筛选月份"}
          className="ps-no-scrollbar flex min-w-0 gap-1.5 overflow-x-auto"
        >
          {(showTypes
            ? folioFilters
            : ["", ...months].map((value) => [value, value || "全部月份"] as const)
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              className={"ps-editorial-chip " + (filter === value ? celadon : quiet)}
              onClick={() => (showTypes ? setScope(value) : setMonth(value))}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {failed ? (
        <div className="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-3">
          <Feedback error={posts.length ? "更新失败，已保留上次的内容。" : "加载失败。"} />
          <button type="button" disabled={loading} className={control} onClick={() => onKind(kind)}>
            重试
          </button>
        </div>
      ) : null}
      {!visible.length && !failed && !loading && (
        <p role="status" className="ps-ui-label my-8 text-center text-[var(--ink-secondary)]">
          {showTypes
            ? filter
              ? "此分类暂无内容"
              : "暂无作品或合集"
            : thread
              ? "暂无讨论"
              : "暂无随笔"}
        </p>
      )}
      {visible.length > 0 && (
        <div className={thread ? "ps-salon-threads" : "ps-salon-grid"}>
          {visible.map((post) => (
            <SalonEntry
              key={post.id}
              post={post}
              view={view}
              {...actions}
              like={likeFor(post.id, post)}
              updated={latest(post)}
              onOpen={() => onActive({ id: post.id, kind, post })}
            />
          ))}
        </div>
      )}
      {active && (
        <SalonDetailDrawer
          key={active.id}
          target={active}
          view={view}
          summary={summary}
          onLoaded={acceptDetail}
          {...actions}
          like={likeFor(active.id, summary)}
          onClose={() => onActive(null)}
        />
      )}
      {media && <EditorialMediaOverlay media={media} onClose={() => setMedia(null)} />}
      {writing && (
        <SalonComposer
          key={draft}
          initialChannel={draft ? "note" : writing}
          initialBody={draft ?? ""}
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
  onClose,
  onPublished,
}: {
  view: PowlshawSpaceViewProps;
  initialChannel: PublishKind;
  initialBody: string;
  onClose: () => void;
  onPublished: (kind: PublishKind) => void;
}) {
  const [channel, setChannel] = useState<PublishKind>(initialChannel);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState(initialBody);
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
            className="grid grid-cols-2 rounded-[2px] bg-[var(--bg-whisper)] p-1"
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
                className={"ps-editorial-chip " + (channel === key ? celadon : quiet)}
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
              className={"ps-editorial-chip " + celadon}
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
