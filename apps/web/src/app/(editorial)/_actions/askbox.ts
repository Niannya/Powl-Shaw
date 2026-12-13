"use server";

import { cookies } from "next/headers";
import {
  answerAskboxItemInputSchema,
  cacheTag,
  submitAskboxQuestionInputSchema,
  type ActionResult,
  type AnswerAskboxItemInput,
  type SubmitAskboxQuestionInput,
} from "@powlshaw/contracts";
import { P4_UI_COPY } from "@/config/site-copy";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { formatRetryAfterMessage } from "@/lib/ui/rate-limit-notice";
import { getSessionActor, SESSION_COOKIE } from "@/server/auth/session";
import { withWriteTransaction } from "@/server/auth/identity";
import { mergePendingTagsInTransaction } from "@/server/cache/pending-tags";
import { getDatabase } from "@/server/db";
import {
  getAskboxInbox,
  VISIBLE_TO_ASKBOX_RECIPIENT,
  type AskboxInboxView,
} from "@/server/askbox/queries";
import { answerAskboxItem, submitAskboxQuestion } from "@/server/askbox/write";

async function revalidateBestEffort(tags: readonly string[]): Promise<void> {
  try {
    const nextCache = await import("next/cache");
    for (const tag of tags) {
      nextCache.revalidateTag(tag, { expire: 0 });
    }
  } catch {
    // Ignore revalidateTag errors outside active request cache scope.
  }
}

async function resolveSessionActor() {
  const cookieStore = await cookies();
  const rawToken = cookieStore.get(SESSION_COOKIE)?.value;
  const token = typeof rawToken === "string" && rawToken.length > 0 ? rawToken : null;
  if (!token) return null;
  const handle = await getDatabase();
  const actor = await getSessionActor(handle.client, token);
  return actor ? { actor, client: handle.client } : null;
}

export interface ViewerAskboxContextDto {
  readonly loggedIn: boolean;
  readonly username: string | null;
  readonly ownAuthors: readonly {
    readonly slug: string;
    readonly displayName: string;
    readonly askboxEnabled: boolean;
  }[];
}

/**
 * On-demand private lookup for logged-in members' pen names (strictly called only when `ps_logged_in=1` cookie is set).
 */
export async function loadViewerAskboxContextAction(): Promise<
  ActionResult<ViewerAskboxContextDto>
> {
  try {
    const resolved = await resolveSessionActor();
    if (!resolved) {
      return { ok: true, data: { loggedIn: false, username: null, ownAuthors: [] } };
    }
    const res = await resolved.client.execute({
      sql: `SELECT slug, display_name, askbox_enabled
              FROM authors
             WHERE claimed_by_user_id = ?
             ORDER BY created_at ASC, id ASC`,
      args: [resolved.actor.id],
    });
    return {
      ok: true,
      data: {
        loggedIn: true,
        username: String(
          (
            await resolved.client.execute({
              sql: "SELECT profile_nickname FROM users WHERE id=?",
              args: [resolved.actor.id],
            })
          ).rows[0]?.["profile_nickname"] ?? "",
        ),
        ownAuthors: res.rows.map((row) => ({
          slug: String(row["slug"] ?? ""),
          displayName: String(row["display_name"] ?? ""),
          askboxEnabled: Number(row["askbox_enabled"] ?? 0) === 1,
        })),
      },
    };
  } catch {
    return {
      ok: false,
      error: {
        code: "server_error",
        message: (await getResolvedSiteCopyCached()).errors.unexpectedErrorDescription,
      },
    };
  }
}

export type AskboxActionResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly error: {
        readonly code: string;
        readonly message: string;
        readonly fieldErrors?: Readonly<Record<string, readonly string[]>>;
        readonly retryAfterSeconds?: number;
      };
    };

export async function submitAskboxQuestionAction(
  input: SubmitAskboxQuestionInput,
): Promise<AskboxActionResult<{ readonly itemRef: string; readonly status: "pending_private" }>> {
  const siteCopy = await getResolvedSiteCopyCached();
  try {
    const resolved = await resolveSessionActor();
    if (!resolved) {
      return { ok: false, error: { code: "unauthorized", message: siteCopy.errors.unauthorized } };
    }
    const parsed = submitAskboxQuestionInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          code: "invalid_input",
          message: parsed.error.issues[0]?.message ?? siteCopy.errors.unexpectedErrorDescription,
        },
      };
    }

    const outcome = await submitAskboxQuestion(resolved.client, resolved.actor.id, parsed.data);
    if (!outcome.ok) {
      let message: string = siteCopy.errors.unexpectedErrorDescription;
      if (outcome.code === "rate_limited") {
        message = formatRetryAfterMessage(outcome.retryAfterSeconds);
      } else if (outcome.code === "askbox_disabled")
        message = siteCopy.pages.reviews.askboxClosedNotice;
      else if (outcome.code === "anonymous_not_allowed") {
        message = "该作者提问箱未开启匿名投递，请选择署名提问。";
      } else if (outcome.code === "not_found") {
        message = "目标提问箱或关联作品不存在或暂不可投递。";
      } else if (outcome.code === "forbidden") {
        message = siteCopy.errors.unauthorized;
      }
      return {
        ok: false,
        error: {
          code: outcome.code,
          message,
          ...(outcome.retryAfterSeconds !== undefined
            ? { retryAfterSeconds: outcome.retryAfterSeconds }
            : {}),
        },
      };
    }

    await revalidateBestEffort(outcome.cacheTags);
    return { ok: true, data: { itemRef: outcome.itemRef, status: outcome.status } };
  } catch {
    return {
      ok: false,
      error: { code: "server_error", message: siteCopy.errors.unexpectedErrorDescription },
    };
  }
}

export interface OwnAskboxInboxPayload extends AskboxInboxView {
  readonly askboxEnabled: boolean;
  readonly askboxAllowAnonymous: boolean;
  readonly mutedCount: number;
}

export async function loadOwnAskboxInboxAction(
  authorSlug: string,
): Promise<ActionResult<OwnAskboxInboxPayload>> {
  const siteCopy = await getResolvedSiteCopyCached();
  try {
    const resolved = await resolveSessionActor();
    if (!resolved) {
      return { ok: false, error: { code: "unauthorized", message: siteCopy.errors.unauthorized } };
    }
    const inbox = await getAskboxInbox(resolved.client, {
      authorSlug,
      actorId: resolved.actor.id,
    });
    if (!inbox.ok) {
      return {
        ok: false,
        error: {
          code: inbox.code,
          message:
            inbox.code === "forbidden"
              ? siteCopy.errors.unauthorized
              : siteCopy.errors.unexpectedErrorDescription,
        },
      };
    }

    const metaRes = await resolved.client.execute({
      sql: `SELECT a.id, a.askbox_enabled, a.askbox_allow_anonymous,
                   (SELECT COUNT(*) FROM askbox_mutes m WHERE m.author_id = a.id) AS muted_count
              FROM authors a
             WHERE a.slug = ? AND a.claimed_by_user_id = ?
             LIMIT 1`,
      args: [authorSlug, resolved.actor.id],
    });
    const meta = metaRes.rows[0];
    return {
      ok: true,
      data: {
        ...inbox.view,
        askboxEnabled: Number(meta?.["askbox_enabled"] ?? 1) === 1,
        askboxAllowAnonymous: Number(meta?.["askbox_allow_anonymous"] ?? 1) === 1,
        mutedCount: Number(meta?.["muted_count"] ?? 0),
      },
    };
  } catch {
    return {
      ok: false,
      error: { code: "server_error", message: siteCopy.errors.unexpectedErrorDescription },
    };
  }
}

export async function answerAskboxItemAction(input: AnswerAskboxItemInput): Promise<
  ActionResult<{
    readonly itemRef: string;
    readonly status: "answered_held" | "answered_public";
    readonly version: number;
  }>
> {
  const siteCopy = await getResolvedSiteCopyCached();
  try {
    const resolved = await resolveSessionActor();
    if (!resolved) {
      return { ok: false, error: { code: "unauthorized", message: siteCopy.errors.unauthorized } };
    }
    const parsed = answerAskboxItemInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          code: "invalid_input",
          message: parsed.error.issues[0]?.message ?? siteCopy.errors.unexpectedErrorDescription,
        },
      };
    }
    const outcome = await answerAskboxItem(resolved.client, resolved.actor.id, parsed.data);
    if (!outcome.ok) {
      let message: string = siteCopy.errors.unexpectedErrorDescription;
      if (outcome.code === "version_conflict") message = siteCopy.errors.versionConflict;
      else if (outcome.code === "forbidden") message = siteCopy.errors.unauthorized;
      else if (outcome.code === "askbox_disabled")
        message = siteCopy.pages.reviews.askboxClosedNotice;
      return { ok: false, error: { code: outcome.code, message } };
    }
    await revalidateBestEffort(outcome.cacheTags);
    return {
      ok: true,
      data: {
        itemRef: outcome.itemRef,
        status: outcome.status,
        version: outcome.version,
      },
    };
  } catch {
    return {
      ok: false,
      error: { code: "server_error", message: siteCopy.errors.unexpectedErrorDescription },
    };
  }
}

export async function toggleAuthorAskboxAction(
  authorSlug: string,
  enabled: boolean,
): Promise<ActionResult<{ readonly askboxEnabled: boolean }>> {
  const siteCopy = await getResolvedSiteCopyCached();
  try {
    const resolved = await resolveSessionActor();
    if (!resolved) {
      return { ok: false, error: { code: "unauthorized", message: siteCopy.errors.unauthorized } };
    }
    const now = new Date();
    const outcome = await withWriteTransaction(resolved.client, async (tx) => {
      const authorRes = await tx.execute({
        sql: "SELECT id, slug FROM authors WHERE slug = ? AND claimed_by_user_id = ? LIMIT 1",
        args: [authorSlug, resolved.actor.id],
      });
      const row = authorRes.rows[0];
      if (!row) return null;
      await tx.execute({
        sql: "UPDATE authors SET askbox_enabled = ? WHERE id = ?",
        args: [enabled ? 1 : 0, String(row["id"])],
      });
      const tags = [cacheTag.author(String(row["slug"])), cacheTag.feed()];
      const merge = await mergePendingTagsInTransaction(tx, tags, now);
      return { cacheTags: merge.requested };
    });

    if (!outcome) {
      return { ok: false, error: { code: "forbidden", message: siteCopy.errors.unauthorized } };
    }
    await revalidateBestEffort(outcome.cacheTags);
    return { ok: true, data: { askboxEnabled: enabled } };
  } catch {
    return {
      ok: false,
      error: { code: "server_error", message: siteCopy.errors.unexpectedErrorDescription },
    };
  }
}

export async function batchArchiveAskboxItemsAction(
  authorSlug: string,
  itemRefs: readonly string[],
): Promise<ActionResult<{ readonly archivedCount: number }>> {
  const siteCopy = await getResolvedSiteCopyCached();
  try {
    const resolved = await resolveSessionActor();
    if (!resolved) {
      return { ok: false, error: { code: "unauthorized", message: siteCopy.errors.unauthorized } };
    }
    const uniqueRefs = [...new Set(itemRefs.map((r) => r.trim()).filter(Boolean))].slice(0, 100);
    if (uniqueRefs.length === 0) {
      return { ok: true, data: { archivedCount: 0 } };
    }
    const now = new Date();
    const outcome = await withWriteTransaction(resolved.client, async (tx) => {
      const authorRes = await tx.execute({
        sql: "SELECT id, slug FROM authors WHERE slug = ? AND claimed_by_user_id = ? LIMIT 1",
        args: [authorSlug, resolved.actor.id],
      });
      const row = authorRes.rows[0];
      if (!row) return null;
      const authorId = String(row["id"]);
      const placeholders = uniqueRefs.map(() => "?").join(", ");
      const updated = await tx.execute({
        sql: `UPDATE askbox_items AS i
                 SET status = 'archived_hidden'
               WHERE i.id IN (${placeholders})
                 AND ${VISIBLE_TO_ASKBOX_RECIPIENT}
                 AND i.status IN ('pending_private', 'answered_held', 'answered_public')`,
        args: [...uniqueRefs, authorId, authorId, authorId],
      });
      const tags = [cacheTag.author(String(row["slug"])), cacheTag.feed()];
      const merge = await mergePendingTagsInTransaction(tx, tags, now);
      return { archivedCount: updated.rowsAffected, cacheTags: merge.requested };
    });

    if (!outcome) {
      return { ok: false, error: { code: "forbidden", message: siteCopy.errors.unauthorized } };
    }
    await revalidateBestEffort(outcome.cacheTags);
    return { ok: true, data: { archivedCount: outcome.archivedCount } };
  } catch {
    return {
      ok: false,
      error: { code: "server_error", message: siteCopy.errors.unexpectedErrorDescription },
    };
  }
}

/**
 * Strict Shadowban Mute (`06 §4 R3`, `I-06`):
 * Looks up `sender_user_id` strictly server-side from `itemRef` (never exposed to the browser)
 * and writes `(author_id, muted_user_id)` into `askbox_mutes`.
 */
export async function muteAskboxSenderAction(
  authorSlug: string,
  itemRef: string,
): Promise<ActionResult<{ readonly muted: true; readonly message: string }>> {
  const siteCopy = await getResolvedSiteCopyCached();
  try {
    const resolved = await resolveSessionActor();
    if (!resolved) {
      return { ok: false, error: { code: "unauthorized", message: siteCopy.errors.unauthorized } };
    }
    const now = new Date();
    const outcome = await withWriteTransaction(resolved.client, async (tx) => {
      const authorRes = await tx.execute({
        sql: "SELECT id, slug FROM authors WHERE slug = ? AND claimed_by_user_id = ? LIMIT 1",
        args: [authorSlug, resolved.actor.id],
      });
      const authorRow = authorRes.rows[0];
      if (!authorRow) return { ok: false as const, code: "forbidden" as const };
      const authorId = String(authorRow["id"]);

      const itemRes = await tx.execute({
        sql: `SELECT i.sender_user_id
                FROM askbox_items i
               WHERE i.id = ?
                 AND ${VISIBLE_TO_ASKBOX_RECIPIENT}
               LIMIT 1`,
        args: [itemRef, authorId, authorId, authorId],
      });
      const itemRow = itemRes.rows[0];
      if (!itemRow || typeof itemRow["sender_user_id"] !== "string") {
        return { ok: false as const, code: "not_found" as const };
      }

      await tx.execute({
        sql: `INSERT INTO askbox_mutes (author_id, muted_user_id, created_at)
              VALUES (?, ?, ?)
              ON CONFLICT(author_id, muted_user_id) DO NOTHING`,
        args: [authorId, itemRow["sender_user_id"], now.toISOString()],
      });

      const tags = [cacheTag.author(String(authorRow["slug"])), cacheTag.feed()];
      const merge = await mergePendingTagsInTransaction(tx, tags, now);
      return { ok: true as const, cacheTags: merge.requested };
    });

    if (!outcome.ok) {
      return {
        ok: false,
        error: {
          code: outcome.code,
          message:
            outcome.code === "forbidden"
              ? siteCopy.errors.unauthorized
              : siteCopy.errors.unexpectedErrorDescription,
        },
      };
    }
    await revalidateBestEffort(outcome.cacheTags);
    return {
      ok: true,
      data: { muted: true, message: P4_UI_COPY.askbox.manageMuteSuccess },
    };
  } catch {
    return {
      ok: false,
      error: { code: "server_error", message: siteCopy.errors.unexpectedErrorDescription },
    };
  }
}
