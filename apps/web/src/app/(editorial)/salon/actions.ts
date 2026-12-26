"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import { cookies } from "next/headers";
import { cacheTag, type SalonChannel } from "@powlshaw/contracts";
import { getDatabase } from "@/server/db";
import { mergePendingTags } from "@/server/cache/pending-tags";
import type { LibsqlClient } from "@/server/db";
import { getSessionActor, SESSION_COOKIE } from "@/server/auth/session";
import {
  createSalonPost,
  createSalonReply,
  deleteSalonPost,
  deleteSalonReply,
  SALON_EDIT_WINDOW_MS,
  updateSalonPost,
} from "@/server/salon";
import { toggleFolioWorkPin, toggleSalonPostPin } from "@/server/salon/write";

async function requireSessionActor() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value ?? null;
  const handle = await getDatabase();
  const actor = await getSessionActor(handle.client, token);
  return { handle, actor };
}

async function isPublicPost(client: LibsqlClient, postId: string) {
  const result = await client.execute({
    sql: "SELECT 1 FROM salon_posts WHERE id=? AND visibility='public' AND deleted_at IS NULL",
    args: [postId],
  });
  return result.rows.length > 0;
}

async function invalidateFeed(client: LibsqlClient) {
  const tag = cacheTag.feed();
  try {
    await mergePendingTags(client, [tag]);
  } catch {
    // The post has already committed. Still expire it on this request.
  }
  revalidateTag(tag, { expire: 0 });
}

function invalidateSalonCaches(
  channel?: SalonChannel,
  postId?: string,
  includeFolios = false,
  includeHome = false,
): void {
  revalidateTag(cacheTag.salon(), { expire: 0 });
  if (!channel || channel === "notes") revalidateTag(cacheTag.salon("notes"), { expire: 0 });
  if (!channel || channel === "threads") revalidateTag(cacheTag.salon("threads"), { expire: 0 });
  if (includeFolios || !channel) revalidateTag(cacheTag.salon("folios"), { expire: 0 });
  if (includeHome) revalidateTag(cacheTag.home(), { expire: 0 });
  revalidatePath("/salon/folios");
  revalidatePath("/salon/folios/collections");
  revalidatePath("/salon");
  revalidatePath("/salon/notes");
  revalidatePath("/salon/threads");
  if (postId) {
    revalidatePath(`/salon/threads/${encodeURIComponent(postId)}`);
  }
}

export type SalonActionResult<T = object> =
  | ({ readonly ok: true } & T)
  | { readonly ok: false; readonly code: string; readonly retryAfterSeconds?: number | null };

export interface SalonQuoteSourceActionInput {
  readonly targetType: "work" | "work_chapter" | "book_chapter";
  readonly slug: string;
  readonly chapterIndex?: number;
  readonly quoteText: string;
}

export async function createSalonPostAction(input: {
  readonly channel: SalonChannel;
  readonly title?: string | null;
  readonly bodyMarkdown: string;
  readonly visibility?: "public" | "members_only";
  readonly authorSlug?: string | null;
  readonly quoteSource?: SalonQuoteSourceActionInput | null;
}): Promise<SalonActionResult<{ readonly postRef: string }>> {
  const { handle, actor } = await requireSessionActor();
  if (!actor) return { ok: false, code: "unauthorized" };

  const result = await createSalonPost(handle.client, {
    actor,
    rawInput: {
      channel: input.channel,
      title: input.title ?? null,
      bodyMarkdown: input.bodyMarkdown,
      visibility: input.visibility ?? "public",
      authorSlug: input.authorSlug ?? null,
      ...(input.quoteSource !== undefined ? { quoteSource: input.quoteSource } : {}),
    },
  });
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      retryAfterSeconds: result.retryAfterSeconds,
    };
  }
  if (input.visibility !== "members_only") await invalidateFeed(handle.client);
  invalidateSalonCaches(input.channel, result.postRef);
  return { ok: true, postRef: result.postRef };
}

export interface EditableSalonPostDraft {
  readonly postId: string;
  readonly channel: SalonChannel;
  readonly title: string;
  readonly bodyMarkdown: string;
  readonly visibility: "public" | "members_only";
  readonly authorSlug: string;
  readonly remainingMinutes: number;
}

/**
 * Loads the owner's original markdown draft strictly within the 30-minute edit window (`08 §4 R1`).
 * Always re-authenticates via DB-backed `getSessionActor()` and enforces `user_id === actor.id`.
 */
export async function loadEditableSalonPostDraftAction(
  postId: string,
): Promise<SalonActionResult<{ readonly draft: EditableSalonPostDraft }>> {
  const { handle, actor } = await requireSessionActor();
  if (!actor) return { ok: false, code: "unauthorized" };
  if (typeof postId !== "string" || postId.trim().length === 0) {
    return { ok: false, code: "invalid_input" };
  }

  const found = await handle.client.execute({
    sql: `SELECT p.id, p.user_id, p.channel, p.title, p.body_markdown, p.visibility,
                 p.created_at, p.deleted_at, a.slug AS author_slug
            FROM salon_posts p
            LEFT JOIN authors a ON a.id = p.author_id AND a.claimed_by_user_id = p.user_id
           WHERE p.id = ?
           LIMIT 1`,
    args: [postId.trim()],
  });
  const row = found.rows[0];
  if (!row || row["deleted_at"] !== null) {
    return { ok: false, code: "post_not_found" };
  }
  if (String(row["user_id"] ?? "") !== actor.id) {
    return { ok: false, code: "forbidden" };
  }

  const createdAtMs = Date.parse(String(row["created_at"] ?? ""));
  const elapsedMs = Number.isFinite(createdAtMs) ? Date.now() - createdAtMs : Infinity;
  if (elapsedMs > SALON_EDIT_WINDOW_MS) {
    return { ok: false, code: "edit_window_expired" };
  }
  const remainingMinutes = Math.max(1, Math.ceil((SALON_EDIT_WINDOW_MS - elapsedMs) / 60_000));

  return {
    ok: true,
    draft: {
      postId: String(row["id"] ?? ""),
      channel: String(row["channel"] ?? "") === "notes" ? "notes" : "threads",
      title: typeof row["title"] === "string" ? row["title"] : "",
      bodyMarkdown: typeof row["body_markdown"] === "string" ? row["body_markdown"] : "",
      visibility: String(row["visibility"] ?? "") === "members_only" ? "members_only" : "public",
      authorSlug: typeof row["author_slug"] === "string" ? row["author_slug"] : "",
      remainingMinutes,
    },
  };
}

export async function updateSalonPostAction(input: {
  readonly postId: string;
  readonly channel: SalonChannel;
  readonly title?: string | null;
  readonly bodyMarkdown: string;
  readonly visibility: "public" | "members_only";
  readonly authorSlug?: string | null;
}): Promise<SalonActionResult<{ readonly postId: string }>> {
  const { handle, actor } = await requireSessionActor();
  if (!actor) return { ok: false, code: "unauthorized" };

  const touchesFeed =
    input.visibility === "public" || (await isPublicPost(handle.client, input.postId));
  const result = await updateSalonPost(handle.client, {
    actor,
    postId: input.postId,
    rawInput: {
      channel: input.channel,
      title: input.title ?? null,
      bodyMarkdown: input.bodyMarkdown,
      visibility: input.visibility,
      authorSlug: input.authorSlug ?? null,
    },
  });
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      retryAfterSeconds: result.retryAfterSeconds,
    };
  }
  if (touchesFeed) await invalidateFeed(handle.client);
  invalidateSalonCaches(input.channel, result.postId, false, true);
  return { ok: true, postId: result.postId };
}

export async function deleteSalonPostAction(input: {
  readonly postId: string;
  readonly channel?: SalonChannel;
}): Promise<SalonActionResult<{ readonly mode: "soft" | "hard" }>> {
  const { handle, actor } = await requireSessionActor();
  if (!actor) return { ok: false, code: "unauthorized" };

  const touchesFeed = await isPublicPost(handle.client, input.postId);
  const result = await deleteSalonPost(handle.client, {
    actor,
    postId: input.postId,
  });
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      retryAfterSeconds: result.retryAfterSeconds,
    };
  }
  if (touchesFeed) await invalidateFeed(handle.client);
  invalidateSalonCaches(input.channel, input.postId, false, true);
  return { ok: true, mode: result.mode };
}

export async function createSalonReplyAction(input: {
  readonly postId: string;
  readonly parentReplyId?: string | null;
  readonly channel?: SalonChannel;
  readonly contentMarkdown: string;
}): Promise<SalonActionResult<{ readonly replyId: string }>> {
  const { handle, actor } = await requireSessionActor();
  if (!actor) return { ok: false, code: "unauthorized" };

  const result = await createSalonReply(handle.client, {
    actor,
    postId: input.postId,
    rawInput: {
      contentMarkdown: input.contentMarkdown,
      ...(input.parentReplyId !== undefined ? { parentReplyId: input.parentReplyId } : {}),
    },
  });
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      retryAfterSeconds: result.retryAfterSeconds,
    };
  }
  invalidateSalonCaches(input.channel, input.postId, false, true);
  return { ok: true, replyId: result.replyId };
}

export async function deleteSalonReplyAction(input: {
  readonly postId: string;
  readonly replyId: string;
  readonly channel?: SalonChannel;
}): Promise<SalonActionResult> {
  const { handle, actor } = await requireSessionActor();
  if (!actor) return { ok: false, code: "unauthorized" };

  const result = await deleteSalonReply(handle.client, {
    actor,
    postId: input.postId,
    replyId: input.replyId,
  });
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      retryAfterSeconds: result.retryAfterSeconds,
    };
  }
  invalidateSalonCaches(input.channel, input.postId, false, true);
  return { ok: true };
}

export async function saveCollectionAction(input: {
  postId?: string;
  title: string;
  intro: string;
  members: boolean;
  selection: import("@/server/salon/collections").Selection;
}): Promise<SalonActionResult<{ postId: string }>> {
  const { handle, actor } = await requireSessionActor();
  if (!actor) return { ok: false, code: "unauthorized" };
  if (!input?.selection || typeof input.intro !== "string" || typeof input.members !== "boolean")
    return { ok: false, code: "invalid_input" };
  const params = {
    actor,
    selection: input.selection,
    rawInput: {
      channel: "threads",
      title: input.title,
      bodyMarkdown: input.intro.trim(),
      visibility: input.members ? "members_only" : "public",
      authorSlug: null,
    },
  };
  const result = input.postId
    ? await updateSalonPost(handle.client, { ...params, postId: input.postId })
    : await createSalonPost(handle.client, params);
  if (!result.ok)
    return { ok: false, code: result.code, retryAfterSeconds: result.retryAfterSeconds };
  invalidateSalonCaches("threads", result.postId, true, true);
  return { ok: true, postId: result.postId };
}

export async function toggleSalonPostPinAction(input: {
  readonly postId: string;
  readonly pinned: boolean;
}): Promise<SalonActionResult<{ readonly postId: string; readonly isPinned: boolean }>> {
  const { handle, actor } = await requireSessionActor();
  if (!actor) return { ok: false, code: "unauthorized" };
  if (typeof input?.postId !== "string" || typeof input?.pinned !== "boolean") {
    return { ok: false, code: "invalid_input" };
  }
  const result = await toggleSalonPostPin(handle.client, {
    actor,
    postId: input.postId,
    pinned: input.pinned,
  });
  if (!result.ok) {
    return { ok: false, code: result.code, retryAfterSeconds: result.retryAfterSeconds };
  }
  invalidateSalonCaches(result.channel, result.postId, true);
  return { ok: true, postId: result.postId, isPinned: result.isPinned };
}

export async function toggleFolioWorkPinAction(input: {
  readonly workSlug: string;
  readonly pinned: boolean;
}): Promise<SalonActionResult<{ readonly workSlug: string; readonly isPinned: boolean }>> {
  const { handle, actor } = await requireSessionActor();
  if (!actor) return { ok: false, code: "unauthorized" };
  if (typeof input?.workSlug !== "string" || typeof input?.pinned !== "boolean") {
    return { ok: false, code: "invalid_input" };
  }
  const result = await toggleFolioWorkPin(handle.client, {
    actor,
    workSlug: input.workSlug,
    pinned: input.pinned,
  });
  if (!result.ok) {
    return { ok: false, code: result.code, retryAfterSeconds: result.retryAfterSeconds };
  }
  revalidateTag(cacheTag.salon("folios"), { expire: 0 });
  revalidateTag(cacheTag.salon(), { expire: 0 });
  revalidatePath("/salon");
  revalidatePath("/salon/folios");
  return { ok: true, workSlug: result.workSlug, isPinned: result.isPinned };
}
