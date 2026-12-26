import { useEffect, useMemo, useState } from "react";
import {
  ArictiaButton,
  EmptyPlate,
  Icon,
  SlidingSegmentedControl,
  TopProgressThread,
  WarmDialog,
} from "@/components/primitives";
import { useBackHandler } from "@/ports/client-port";
import type { SalonPostItem } from "@/ports/types";
import {
  control,
  Feedback,
  field,
  OlderEntries,
  pill,
  quiet,
  usePendingAction,
} from "../coreading/CommunityControls";
import type { PowlshawSpaceViewProps } from "./PowlshawSpaceView";

import { SalonDetailDrawer, type SalonTarget } from "./SalonDetailDrawer";
import { SalonEntry, type LikeState, folioType } from "./SalonEntry";
import { EditorialMediaOverlay, type EditorialMedia } from "./RichEditorialHtml";
import type { WorkTarget } from "./libraryHistory";
type Kind = SalonPostItem["kind"];
type PublishKind = Exclude<Kind, "folio">;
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
  // Register the draft above the tab in the native back stack.
  useEffect(() => {
    if (view.initialNoteDraft) setWriting("note");
  }, [view.initialNoteDraft]);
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
  const showTypes = kind === "folio" && new Set(posts.map(folioType)).size > 1;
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
    if (!view.isLoggedIn) view.onRequireLogin();
    else setWriting(thread ? "thread" : "note");
  };
  function closeNote() {
    setWriting(null);
    view.onClearInitialNoteDraft?.();
  }
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <TopProgressThread active={loading} />
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 max-w-[252px] flex-1">
          <SlidingSegmentedControl
            ariaLabel="展厅分类"
            options={[
              { value: "folio", label: "合集" },
              { value: "note", label: "随笔" },
              { value: "thread", label: "讨论" },
            ]}
            value={kind}
            onChange={onKind}
          />
        </div>
        <button
          type="button"
          className={pill + " " + (kind === "folio" ? quiet : celadon)}
          onClick={compose}
        >
          <Icon name={thread ? "message-square" : "pen-line"} size={15} />
          {thread ? "发起讨论" : "写随笔"}
        </button>
      </div>
      {(showTypes || showMonths) && (
        <div
          role="group"
          aria-label={showTypes ? "筛选合集" : "筛选月份"}
          className="ps-no-scrollbar flex min-w-0 gap-1 overflow-x-auto"
        >
          {(showTypes
            ? ([
                ["", "全部合集"],
                ["official_work", "官方精选"],
                ["personal_collection", "个人合集"],
              ] as const)
            : ["", ...months].map((value) => [value, value || "全部月份"] as const)
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              className={pill + " " + (filter === value ? celadon : quiet)}
              onClick={() => (showTypes ? setScope(value) : setMonth(value))}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {failed ? (
        <div className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--ps-border-card)] bg-[var(--bg-sheet)] px-3">
          <Feedback
            error={posts.length ? "暂时无法更新，仍可阅读上次的内容。" : "暂时无法加载，请重试。"}
          />
          <button type="button" disabled={loading} className={control} onClick={() => onKind(kind)}>
            重试
          </button>
        </div>
      ) : null}
      {!posts.length && !failed && !loading && (
        <EmptyPlate
          illustration="salon"
          title={thread ? "还没有讨论" : "破晓展厅"}
          description={
            thread
              ? "联网后可以发起讨论，邀请书友一起聊聊。"
              : "在这里阅读合集，联网后可以发布随笔、参与讨论。"
          }
          primaryAction={
            <ArictiaButton onClick={compose}>
              {thread ? "发起第一个讨论" : "写一篇随笔"}
            </ArictiaButton>
          }
        />
      )}
      {visible.length > 0 && (
        <div className={thread ? "ps-salon-threads" : "ps-salon-grid"}>
          {visible.map((post, index) => (
            <SalonEntry
              key={post.id}
              post={post}
              {...actions}
              featured={kind === "folio" && index === 0}
              like={likeFor(post.id, post)}
              updated={latest(post)}
              onOpen={() => onActive({ id: post.id, kind, post })}
            />
          ))}
        </div>
      )}
      <OlderEntries
        key={kind}
        hasMore={view.salonHasMore?.[kind]}
        onLoad={view.onLoadOlderSalon && (() => view.onLoadOlderSalon!(kind))}
      />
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
          initialChannel={writing}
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
  initialChannel = "note",
  onClose,
  onPublished,
}: {
  view: PowlshawSpaceViewProps;
  initialChannel?: PublishKind;
  onClose: () => void;
  onPublished: (kind: PublishKind) => void;
}) {
  const [channel, setChannel] = useState<PublishKind>(initialChannel);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState(view.initialNoteDraft ?? "");
  const thread = channel === "thread";
  const { pending, error, run } = usePendingAction();
  function dismiss() {
    if (!pending) onClose();
  }
  useBackHandler(true, dismiss);
  const valid = !view.isOffline && !!title.trim() && !!body.trim();
  return (
    <WarmDialog
      open
      onClose={dismiss}
      title={thread ? "发起讨论" : "写随笔"}
      subtitle={
        view.isOffline
          ? "当前离线，发布需要联网。关闭窗口会丢失未发布的内容。"
          : "公开发布到破晓展厅"
      }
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
          }, "暂时无法确认发布结果，请刷新展厅后再试。");
        }}
      >
        <fieldset
          disabled={pending}
          className="ps-ui-label m-0 grid min-w-0 gap-4 border-0 p-0 text-[13px]"
        >
          <div
            role="group"
            aria-label="发布到"
            className="grid grid-cols-2 rounded-full bg-[var(--bg-whisper)] p-1"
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
                className={pill + " " + (channel === key ? celadon : quiet)}
                onClick={() => setChannel(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <label>
            标题
            <input
              className={field}
              value={title}
              maxLength={160}
              required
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
            <button type="submit" className={pill + " " + celadon} disabled={pending || !valid}>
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
