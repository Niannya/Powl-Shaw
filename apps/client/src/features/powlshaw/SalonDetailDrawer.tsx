import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
  ArictiaButton,
  Icon,
  MoonWindowAvatar,
  TopProgressThread,
  WarmDrawer,
} from "@/components/primitives";
import { useBackHandler } from "@/ports/client-port";
import type { SalonPostItem } from "@/ports/types";
import { control, Feedback, ReplyForm } from "../coreading/CommunityControls";
import type { PowlshawSpaceViewProps } from "./PowlshawSpaceView";
import { isOfficialWork, SalonEntry, type SalonActions } from "./SalonEntry";
import { canShareSalonSource, SalonQuoteActions } from "./SalonQuoteActions";

export type SalonTarget = { id: string; kind: SalonPostItem["kind"]; post?: SalonPostItem };
type Reply = SalonPostItem["replies"][number];
type Branch = { item: Reply; children: Branch[] };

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
    <li>
      <div className="ps-ui-label flex items-center gap-2">
        <MoonWindowAvatar name={item.authorName} src={item.authorAvatarUrl ?? null} size={26} />
        <span className="min-w-0 flex-1 truncate">{item.authorName}</span>
        <time className="ps-tabular" dateTime={item.createdAt}>
          {item.createdAt.slice(0, 10)}
        </time>
        <button type="button" className={control} onClick={() => reply(item)}>
          回复
        </button>
      </div>
      <p className="ps-prose">{item.body}</p>
      {!!children.length && (
        <ol>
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
  view,
  onClose,
  onLoaded,
  ...actions
}: SalonActions & {
  target: SalonTarget;
  summary?: SalonPostItem | undefined;
  view: PowlshawSpaceViewProps;
  onClose: () => void;
  onLoaded: (post: SalonPostItem) => void;
}) {
  const [detail, setDetail] = useState<SalonPostItem | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [parent, setParent] = useState<Reply | null>(null);
  const form = useRef<HTMLDivElement>(null);
  const canLoad = !!view.onLoadSalonDetail;
  const load = useEffectEvent(async (id: string, isActive: () => boolean) => {
    const full = await view.onLoadSalonDetail?.(id);
    if (!isActive()) return;
    if (!full || full.id !== id || full.kind !== target.kind) throw new Error();
    onLoaded(full);
    setDetail(full);
  });
  useEffect(() => {
    if (!canLoad) return;
    let active = true;
    void load(target.id, () => active).catch(() => {
      if (active) setFailed(true);
    });
    return () => {
      active = false;
    };
  }, [target.id, target.kind, attempt, canLoad]);
  const post = detail ?? summary;
  const official = isOfficialWork(post ?? target);
  // A drawer may retain its opening summary after the list has been refreshed.
  const listed = view.salonByKind[target.kind]?.find((item) => item.id === target.id);
  const stillListed =
    !target.post ||
    (listed &&
      (listed === target.post ||
        (canShareSalonSource(listed, view.isLoggedIn) &&
          listed.quoteText === detail?.quoteText &&
          listed.sourceWork?.slug === detail?.sourceWork?.slug &&
          listed.sourceWork?.chapterSlug === detail?.sourceWork?.chapterSlug &&
          listed.sourceWork?.title === detail?.sourceWork?.title &&
          listed.sourceWork?.penName === detail?.sourceWork?.penName)));
  const currentDetail = detail && stillListed && !failed && canLoad;
  const roots = useMemo(() => threadTree(post?.replies ?? []), [post?.replies]);
  const loading = canLoad && !detail && !failed;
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
    setAttempt((n) => n + 1);
  }
  return (
    <WarmDrawer
      open
      onClose={onClose}
      title="展厅详情"
      maxHeightClass="max-h-[90dvh] [--ps-radius-drawer:2px]"
    >
      <TopProgressThread active={loading} />
      {post && (
        <SalonEntry
          post={post}
          view={view}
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
            <button type="button" className={control} onClick={refresh}>
              重试
            </button>
          )}
        </div>
      ) : loading && !post ? (
        <Feedback>{official ? "正在加载全文…" : "正在加载全文和回应…"}</Feedback>
      ) : null}
      {post && !official && !post.pendingSync && (
        <section className="ps-salon-replies">
          <h3 className="ps-display-title">
            回应 <span className="ps-tabular text-[14px]">{post.replyCount}</span>
          </h3>
          <ol>
            {roots.map((branch) => (
              <ReplyBranch key={branch.item.id} branch={branch} reply={reply} />
            ))}
          </ol>
          {view.isLoggedIn ? (
            <div ref={form} className="ps-reply-form">
              {parent && (
                <button
                  type="button"
                  className={control}
                  onClick={() => setParent(null)}
                  aria-label={"取消回复 @" + parent.authorName}
                >
                  <span className="truncate">回复 @{parent.authorName}</span>
                  <Icon name="x" size={15} />
                </button>
              )}
              <ReplyForm
                key={attempt}
                limit={Infinity}
                onSend={(body) => view.onReplySalonPost(post.id, body, parent?.id)}
                onSent={refresh}
              />
            </div>
          ) : (
            <ArictiaButton onClick={view.onRequireLogin}>登录后回应</ArictiaButton>
          )}
        </section>
      )}
    </WarmDrawer>
  );
}
