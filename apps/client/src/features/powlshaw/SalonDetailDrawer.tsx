import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon, MoonWindowAvatar, TopProgressThread, WarmDrawer } from "@/components/primitives";
import { useBackHandler } from "@/ports/client-port";
import type { SalonPostItem } from "@/ports/types";
import { control, Feedback, ReplyForm } from "../coreading/CommunityControls";
import type { PowlshawSpaceViewProps, SalonReplyCursor, SalonSort } from "./PowlshawSpaceView";
import { deniedSalonSource, isOfficialWork, SalonEntry, type SalonActions } from "./SalonEntry";
import { canShareSalonSource, SalonQuoteActions } from "./SalonQuoteActions";

export type SalonTarget = {
  id: string;
  kind: SalonPostItem["kind"];
  post?: SalonPostItem;
  fromList?: boolean;
};
type Reply = SalonPostItem["replies"][number];
type Branch = { item: Reply; children: Branch[] };
const drawerControl = control.replace("rounded-[2px]", "rounded-[5px]");

function mergeReplies(current: readonly Reply[], older: readonly Reply[]) {
  const merged = new Map(current.map((item) => [item.id, item]));
  for (const item of older) if (!merged.has(item.id)) merged.set(item.id, item);
  return [...merged.values()];
}

function cursorKey(cursor: SalonReplyCursor) {
  return typeof cursor === "string" ? cursor : JSON.stringify([cursor.sortKey, cursor.id]);
}

// Index first so a reply can precede its parent. Missing parents and cycle roots
// stay readable at the top level even when only part of a discussion was loaded.
function threadTree(replies: readonly Reply[]) {
  const entries = new Map<string, Branch>();
  for (const item of replies) entries.set(item.id, { item, children: [] });
  const roots: Branch[] = [];
  for (const branch of entries.values()) {
    const ref = branch.item.parentRef;
    const parent = ref ? entries.get(ref) : undefined;
    let cursor = parent;
    const seen = new Set([branch.item.id]);
    while (cursor && !seen.has(cursor.item.id)) {
      seen.add(cursor.item.id);
      cursor = entries.get(cursor.item.parentRef ?? "");
    }
    if (parent && cursor !== branch) parent.children.push(branch);
    else roots.push(branch);
  }
  return roots;
}
function ReplyBranch({ branch, reply }: { branch: Branch; reply: (r: Reply) => void }) {
  const { item, children } = branch;
  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <div className="ps-ui-label flex items-center gap-2">
        <MoonWindowAvatar name={item.authorName} src={item.authorAvatarUrl ?? null} size={26} />
        <span className="min-w-0 flex-1 truncate">{item.authorName}</span>
        <time className="ps-tabular" dateTime={item.createdAt}>
          {item.createdAt.slice(0, 10)}
        </time>
        <button type="button" className={drawerControl} onClick={() => reply(item)}>
          回复
        </button>
      </div>
      <p className="ps-prose">{item.body}</p>
      {!!children.length && (
        <ol className="mt-3 border-l border-[var(--border-hair)] pl-3">
          {children.map((child) => (
            <ReplyBranch key={child.item.id} branch={child} reply={reply} />
          ))}
        </ol>
      )}
    </li>
  );
}

export function SalonDetailDrawer({
  target,
  summary,
  sort = "recent",
  view,
  onClose,
  onLoaded,
  ...actions
}: SalonActions & {
  target: SalonTarget;
  summary?: SalonPostItem | undefined;
  sort?: SalonSort;
  view: PowlshawSpaceViewProps;
  onClose: () => void;
  onLoaded: (post: SalonPostItem) => void;
}) {
  const [detail, setDetail] = useState<SalonPostItem | null>(null);
  const [openedGeneration] = useState(view.revocationGeneration);
  const [failed, setFailed] = useState(false);
  const [request, setRequest] = useState<{ cursor?: SalonReplyCursor } | null>({});
  const [olderFailed, setOlderFailed] = useState(false);
  const consumed = useRef(new Set<string>());
  const [parent, setParent] = useState<Reply | null>(null);
  const form = useRef<HTMLDivElement>(null);
  const canLoad = !!view.onLoadSalonDetail;
  const listed = view.salonByKind[target.kind]?.find((item) => item.id === target.id);
  // Co-reading quotes have no sourceWork slug. Invalidate them even if React batches
  // pruning with a list refresh. An ordinary post's reply draft survives that change.
  // A wishlist or backlink may open an ordinary work without a corresponding list page.
  const revoked =
    ((target.fromList || !!target.post?.quoteText) && !listed) ||
    [listed, target.post, summary, detail].some(
      (item) =>
        item &&
        (deniedSalonSource(item, view.isDeniedWork) ||
          (item.quoteText &&
            !item.sourceWork &&
            (openedGeneration !== view.revocationGeneration ||
              listed?.quoteText !== item.quoteText)) ||
          (item.quoteText &&
            listed &&
            (listed.quoteText !== item.quoteText ||
              listed.sourceWork?.slug !== item.sourceWork?.slug ||
              listed.sourceWork?.chapterSlug !== item.sourceWork?.chapterSlug))),
    );
  useLayoutEffect(() => {
    if (!revoked) return;
    setDetail(null);
    setRequest(null);
    setParent(null);
    onClose();
  }, [revoked, onClose]);

  const load = useEffectEvent(
    async (id: string, cursor: SalonReplyCursor | undefined, isActive: () => boolean) => {
      try {
        const full =
          cursor == null
            ? await view.onLoadSalonDetail?.(id)
            : await view.onLoadSalonDetail?.(id, cursor);
        if (!isActive()) return;
        if (!full || full.id !== id || full.kind !== target.kind) {
          setDetail(null);
          setParent(null);
          setFailed(true);
          return;
        }
        const next = full.repliesNextCursor;
        if (cursor != null) {
          if (
            next != null &&
            (cursorKey(next) === cursorKey(cursor) || consumed.current.has(cursorKey(next)))
          ) {
            setOlderFailed(true);
            return;
          }
          consumed.current.add(cursorKey(cursor));
        }
        setDetail((previous) => ({
          ...full,
          replies:
            cursor != null && previous
              ? mergeReplies(previous.replies, full.replies)
              : full.replies,
        }));
        onLoaded(full);
      } catch {
        if (!isActive()) return;
        if (cursor != null) setOlderFailed(true);
        else setFailed(true);
      } finally {
        if (isActive()) setRequest(null);
      }
    },
  );
  useEffect(() => {
    if (!canLoad || !request || revoked) return;
    let active = true;
    void load(target.id, request.cursor, () => active);
    return () => {
      active = false;
    };
  }, [target.id, target.kind, request, canLoad, revoked]);

  const post = revoked || failed ? null : canLoad ? detail : listed;
  const official = isOfficialWork(post ?? target);
  const currentDetail =
    detail &&
    canLoad &&
    (!listed ||
      (canShareSalonSource(listed, view.isLoggedIn) &&
        listed.sourceWork?.title === detail.sourceWork?.title &&
        listed.sourceWork?.penName === detail.sourceWork?.penName));
  const roots = useMemo(() => threadTree(post?.replies ?? []), [post?.replies]);
  const loading = canLoad && request !== null;
  const cursor = detail?.repliesNextCursor;
  function close() {
    if (parent) setParent(null);
    else onClose();
  }
  useBackHandler(true, close);
  function reply(item: Reply) {
    if (!view.isLoggedIn) {
      view.onRequireLogin();
      return;
    }
    setParent(item);
    const input = form.current?.querySelector("textarea");
    input?.focus({ preventScroll: true });
    requestAnimationFrame(() => form.current?.scrollIntoView({ block: "nearest" }));
  }
  function refresh() {
    setParent(null);
    if (!canLoad) {
      onClose();
      return;
    }
    setFailed(false);
    setDetail(null);
    setOlderFailed(false);
    consumed.current.clear();
    setRequest({});
  }
  if (revoked) return null;
  return (
    <WarmDrawer
      open
      onClose={onClose}
      title="展厅详情"
      maxHeightClass="max-h-[90dvh] [--ps-radius-drawer:18px]"
    >
      <TopProgressThread active={loading} />
      {post && (
        <SalonEntry
          post={post}
          view={view}
          sort={sort}
          listed={listed}
          {...actions}
          quoteAction={
            currentDetail && (
              <SalonQuoteActions
                post={detail}
                isLoggedIn={view.isLoggedIn}
                onSavePng={view.onSavePng}
              />
            )
          }
        />
      )}
      {failed || (!canLoad && !post) ? (
        <div className="flex items-center justify-between gap-2">
          <Feedback error={official ? "全文加载失败。" : "全文和回应加载失败。"} />
          {canLoad && (
            <button type="button" className={drawerControl} onClick={refresh}>
              重试
            </button>
          )}
        </div>
      ) : loading && !post ? (
        <Feedback>{official ? "正在加载全文…" : "正在加载全文和回应…"}</Feedback>
      ) : null}
      {post && !official && !post.pendingSync && (
        <section className="ps-salon-replies border-t border-[var(--border-hair)] pt-4">
          <h3 className="ps-display-title">
            回应 <span className="ps-tabular text-[14px]">{post.replyCount}</span>
          </h3>
          <ol className="divide-y divide-[var(--border-hair)]">
            {roots.map((branch) => (
              <ReplyBranch key={branch.item.id} branch={branch} reply={reply} />
            ))}
          </ol>
          {cursor != null && (
            <>
              {olderFailed && <Feedback error="回应加载失败，请重试。" />}
              <button
                type="button"
                className={drawerControl}
                disabled={loading}
                onClick={() => {
                  setOlderFailed(false);
                  setRequest({ cursor });
                }}
              >
                {loading ? "正在加载回应…" : "加载更早的回应"}
              </button>
            </>
          )}
          {view.isLoggedIn ? (
            <div ref={form} className="ps-reply-form">
              {parent && (
                <button
                  type="button"
                  className={drawerControl}
                  onClick={() => setParent(null)}
                  aria-label={"取消回复 @" + parent.authorName}
                >
                  <span className="truncate">回复 @{parent.authorName}</span>
                  <Icon name="x" size={15} />
                </button>
              )}
              <ReplyForm
                limit={Infinity}
                onSend={(body) => view.onReplySalonPost(post.id, body, parent?.id)}
                onSent={refresh}
              />
            </div>
          ) : (
            <button type="button" className="ps-action-btn" onClick={view.onRequireLogin}>
              登录后回应
            </button>
          )}
        </section>
      )}
    </WarmDrawer>
  );
}
