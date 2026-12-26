import { randomUUID } from "node:crypto";
import {
  boxActionSchema,
  cacheTag,
  type BoxAction,
  type BoxResult,
  type CacheTag,
  type NotificationRow,
} from "@powlshaw/contracts";
import { renderReviewBodyHtml } from "../../lib/server/review-body-html.ts";
import { withWriteTransaction } from "../auth/identity.ts";
import { enforceNamedAction } from "../auth/rate-limit.ts";
import { mergePendingTagsInTransaction } from "../cache/pending-tags.ts";
import type { LibsqlClient } from "../db/index.ts";
import { account, eventTarget, pens, works, type Address } from "./targets";
import {
  ACTIVE,
  FIELDS,
  FROM_ITEMS,
  operations,
  readable,
  teamMember,
  TEAM,
  UNMUTED,
  VIEWER_CTE,
  type DeliveryRow,
  type Reader,
} from "./policy";

type Failure = Extract<BoxResult, { ok: false }>["code"];
class Rejected extends Error {
  readonly code: Failure;
  constructor(code: Failure) {
    super(code);
    this.code = code;
  }
}
function reject(code: Failure): never {
  throw new Rejected(code);
}
type Send = Extract<BoxAction, { op: "send" }>;
type Change =
  | Exclude<BoxAction, { op: "send" | "settings" | "archive" }>
  | { op: "archive"; ref: string; version: number };
type Account = NonNullable<Awaited<ReturnType<typeof account>>>;

async function notify(
  tx: Reader,
  id: string,
  type: NotificationRow["type"],
  sent: boolean,
  now: string,
) {
  // Derive recipients from the stored row. No letter text or anonymous identity enters notifications.
  const result = await tx.execute({
    sql: `SELECT u.id FROM askbox_items i JOIN users u ON ${ACTIVE} AND ${
      sent
        ? "u.id=i.sender_user_id"
        : `u.id<>i.sender_user_id AND ${UNMUTED} AND
 (u.id=i.recipient_user_id OR (${TEAM} AND ${teamMember("i.target_event_id")}))`
    } WHERE i.id=?`,
    args: [id],
  });
  const url = `/askbox?tab=${sent ? "sent" : "received&filter=all"}&item=${encodeURIComponent(id)}`;
  for (const row of result.rows) {
    await tx.execute({
      sql: `INSERT INTO notifications(id,recipient_user_id,type,actor_display,target_type,target_id,target_url,created_at) VALUES(?,?,?,'提问箱','askbox',?,?,?)`,
      args: [randomUUID(), String(row["id"]), type, id, url, now],
    });
  }
}
async function resolveRecipients(tx: Reader, actor: string, input: Send) {
  const event = input.event ? await eventTarget(tx, input.event) : null;
  if (input.event && !event) reject("unavailable");
  const team = event && !input.work;
  if (team) {
    if (input.recipients.length || input.all) reject("invalid");
    const officers = await tx.execute({
      sql: `SELECT 1 FROM users u WHERE u.id<>? AND ${ACTIVE} AND ${teamMember("?")} LIMIT 1`,
      args: [actor, event.id],
    });
    if (!officers.rows.length) reject("unavailable");
    return { eventId: event.id, workId: null, addresses: [null] };
  }
  let targets: Address[] = [];
  let workId: string | null = null;
  if (input.work) {
    const target = (await works(tx, actor, { work: input.work }, event?.id))[0];
    if (!target || target.work.unavailable) reject("unavailable");
    targets = target.addresses;
    workId = target.id;
  } else {
    const slug = input.recipients[0];
    if (!slug || input.all) reject("invalid");
    const target = await account(tx, actor, slug);
    if (!target) reject("unavailable");
    targets = [{ id: target.id, person: target.person, author: null }];
  }
  const eligible = targets.filter(
    ({ person: p }) => p.enabled && !p.self && (input.identity !== "anonymous" || p.allowAnonymous),
  );
  const addresses = input.all
    ? eligible
    : eligible.filter((a) => a.person.slug === input.recipients[0]);
  if (
    !addresses.length ||
    addresses.length !== input.recipients.length ||
    addresses.some((a) => !input.recipients.includes(a.person.slug))
  )
    reject("changed");
  return { eventId: event?.id ?? null, workId, addresses };
}
async function send(tx: Reader, actor: Account, input: Send, now: string) {
  const previous = (
    await tx.execute({
      sql: "SELECT id FROM askbox_items WHERE sender_user_id=? AND send_key=?",
      args: [actor.id, input.key],
    })
  ).rows[0];
  if (previous) return;
  if ((input.identity === "pen") !== (input.pen !== null)) reject("invalid");
  const pen = input.pen ? (await pens(tx, actor.id)).find((p) => p.slug === input.pen) : null;
  if (input.pen && !pen) reject("forbidden");
  const anonymous = input.identity === "anonymous";
  const { eventId, workId, addresses } = await resolveRecipients(tx, actor.id, input);
  const group = randomUUID();
  for (const [index, address] of addresses.entries()) {
    const ref = randomUUID();
    await tx.execute({
      sql: `INSERT INTO askbox_items(id,scope_type,target_event_id,target_work_id,target_author_id,recipient_user_id,group_ref,send_key,sender_user_id,sender_author_id,sender_display_name,is_anonymous,question_text,allow_public,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      args: [
        ref,
        address ? "author_room" : "event_talk",
        eventId,
        workId,
        address?.author ?? null,
        address?.id ?? null,
        group,
        index === 0 ? input.key : null,
        actor.id,
        pen?.id ?? null,
        anonymous ? null : (pen?.name ?? actor.person.nickname),
        Number(anonymous),
        input.question,
        Number(input.allowPublic),
        now,
      ],
    });
    await notify(tx, ref, "askbox_question", false, now);
  }
}

async function change(tx: Reader, actor: Account, input: Change, now: string, tags: Set<CacheTag>) {
  const result = await tx.execute({
    sql: `WITH ${VIEWER_CTE} SELECT ${FIELDS} ${FROM_ITEMS} WHERE i.id=? AND ${readable(true)}`,
    args: [actor.id, input.ref],
  });
  const item = result.rows[0] as unknown as DeliveryRow | undefined;
  if (!item || (!item.is_recipient && !item.is_sender)) reject("forbidden");
  if (input.version !== item.version) reject("conflict");
  if (!operations(item, actor.id).includes(input.op)) reject("forbidden");
  const update = async (set: string, args: (string | number | null)[] = [], version = true) => {
    const changed = await tx.execute({
      sql: `UPDATE askbox_items SET ${set}${version ? ",version=version+1" : ""} WHERE id=? AND version=?`,
      args: [...args, item.id, item.version],
    });
    if (!changed.rowsAffected) reject("conflict");
  };
  if (input.op === "archive" || input.op === "restore") {
    // Archiving must not change the sender-visible version or invalidate consent.
    await update("archived_at=?", [input.op === "archive" ? now : null], false);
    return;
  }
  if (input.op === "withdraw") {
    await update("status='withdrawn'", []);
    return;
  }
  const alert = (type: NotificationRow["type"], sent: boolean) =>
    notify(tx, item.id, type, sent, now);
  switch (input.op) {
    case "mute":
      await tx.execute({
        sql: "INSERT OR IGNORE INTO askbox_mutes(owner_user_id,muted_user_id,created_at) VALUES(?,?,?)",
        args: [actor.id, item.sender_user_id, now],
      });
      break;
    case "reply": {
      const first = item.status === "pending_private";
      if (first && input.publish && !item.allow_public) reject("forbidden");
      if (!first && input.publish !== (item.status === "answered_public")) reject("forbidden");
      const credits = item.target_work_id ? await pens(tx, actor.id, item.target_work_id) : [];
      const pen = input.pen ? credits.find((p) => p.slug === input.pen) : null;
      if (input.pen && !pen) reject("forbidden");
      const byline =
        pen?.name ?? (first ? credits[0]?.name : item.answer_byline) ?? actor.person.nickname;
      const status = first ? (input.publish ? "answered_public" : "answered_private") : item.status;
      await update(
        `answer_markdown=?,answer_html=?,answered_by_id=?,answer_byline=?,answered_at=?,edited_at=?,status=?,request_version=NULL,is_listed=?`,
        [
          input.markdown,
          renderReviewBodyHtml(input.markdown),
          actor.id,
          byline,
          item.answered_at ?? now,
          first ? null : now,
          status,
          item.group_ref ? Number(status === "answered_public") : (item.is_listed ?? 0),
        ],
      );
      if (item.group_ref) await alert("askbox_answer", true);
      break;
    }
    case "list":
      await update("is_listed=1");
      break;
    case "unpublish":
      await update("status='answered_private',is_listed=0,request_version=NULL");
      if (item.group_ref) await alert("askbox_unpublish", !item.is_sender);
      break;
    case "request":
      await update("request_version=version+1");
      await alert("askbox_request", true);
      break;
    case "approve":
    case "reject":
      await update("request_version=NULL,status=?,is_listed=?", [
        input.op === "approve" ? "answered_public" : "answered_private",
        Number(input.op === "approve"),
      ]);
      await alert("askbox_decision", false);
      break;
  }
  if (
    item.status === "answered_public" ||
    input.op === "mute" ||
    input.op === "approve" ||
    (input.op === "reply" && input.publish)
  ) {
    tags.add(cacheTag.publicProfiles());
    tags.add(cacheTag.feed());
    tags.add(cacheTag.home());
    if (item.work_slug) tags.add(cacheTag.work(item.work_slug));
    if (item.event_slug) tags.add(cacheTag.event(item.event_slug));
    if (item.target_event_id) tags.add(cacheTag.reviews(item.target_event_id));
  }
}

export async function runAskboxAction(
  client: LibsqlClient,
  actorId: string,
  raw: unknown,
  expectedProfileSlug?: string,
): Promise<BoxResult> {
  const parsed = boxActionSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "invalid" };
  const input = parsed.data,
    now = new Date().toISOString(),
    tags = new Set<CacheTag>();
  // Rate-limit askbox send & reply actions to prevent inbox flooding/spam.
  if (input.op === "send") {
    const senderLimit = await enforceNamedAction(client, "askbox_submit", actorId);
    if (!senderLimit.allowed) return { ok: false, code: "rate_limited" };
    const targetKey = input.work
      ? `work:${input.work}`
      : input.event
        ? `event:${input.event}`
        : `person:${input.recipients[0] ?? "unknown"}`;
    const targetLimit = await enforceNamedAction(
      client,
      "askbox_submit_target",
      `${actorId}:${targetKey}`,
    );
    if (!targetLimit.allowed) return { ok: false, code: "rate_limited" };
  } else if (input.op === "reply") {
    const replyLimit = await enforceNamedAction(client, "askbox_reply", actorId);
    if (!replyLimit.allowed) return { ok: false, code: "rate_limited" };
  }
  try {
    await withWriteTransaction(client, async (tx) => {
      const actor = await account(tx, actorId);
      if (
        !actor ||
        (expectedProfileSlug !== undefined && actor.person.slug !== expectedProfileSlug)
      )
        reject("unauthorized");
      if (input.op === "send") await send(tx, actor, input, now);
      else if (input.op === "settings") {
        const flags = [Number(input.enabled), Number(input.allowAnonymous)];
        const result = await tx.execute({
          sql: "UPDATE users SET askbox_enabled=?,askbox_anonymous=?,askbox_intro=?,profile_version=profile_version+1 WHERE id=? AND profile_version=?",
          args: [...flags, input.intro, actor.id, input.version],
        });
        if (!result.rowsAffected) reject("conflict");
        await tx.execute({
          sql: "UPDATE authors SET askbox_enabled=?,askbox_allow_anonymous=? WHERE claimed_by_user_id=?",
          args: [...flags, actor.id],
        });
        tags.add(cacheTag.publicProfiles());
        tags.add(cacheTag.user(actor.id));
      } else if (input.op === "archive") {
        for (const item of input.items)
          await change(tx, actor, { ...item, op: "archive" }, now, tags);
      } else await change(tx, actor, input, now, tags);
      if (tags.size) await mergePendingTagsInTransaction(tx, [...tags]);
    });
  } catch (error) {
    if (error instanceof Rejected) return { ok: false, code: error.code };
    throw error;
  }
  if (tags.size) {
    try {
      const { revalidateTag } = await import("next/cache");
      for (const tag of tags) revalidateTag(tag, { expire: 0 });
    } catch {
      // Pending tags were recorded atomically. A background flush can retry.
    }
  }
  return { ok: true };
}
