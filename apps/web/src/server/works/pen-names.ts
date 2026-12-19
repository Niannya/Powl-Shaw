import { randomUUID } from "node:crypto";
import {
  cacheTag,
  isCacheTag,
  PEN_NAME_MAX_PER_ACCOUNT,
  penNameSchema,
  z,
  type CacheTag,
} from "@powlshaw/contracts";
import type { LibsqlClient } from "../db";
import { withWriteTransaction } from "../auth/identity";
import { hiddenIds } from "../auth/profile-shared";
import { historicalPenMatches } from "./bylines";
import { mergePendingTagsInTransaction } from "../cache/pending-tags";
import { scheduleSearchReindex } from "../events/reveal-drain";
import { buildWorkWriteTags, revalidateWorkTags } from "./write-cache";

type Executor = Pick<LibsqlClient, "execute">;
const name = penNameSchema;
const slug = z.string().min(1).max(200);
const version = z.number().int().nonnegative();
export const penAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("create"), version, name }),
  z.strictObject({ action: z.literal("rename"), version, pen: slug, name }),
  z.strictObject({ action: z.literal("showPen"), version, pen: slug, shown: z.boolean() }),
  z.strictObject({
    action: z.literal("showWork"),
    version,
    pen: slug,
    work: slug,
    shown: z.boolean(),
  }),
  z.strictObject({
    action: z.literal("folio"),
    version,
    pen: slug,
    work: slug,
    shown: z.boolean(),
  }),
  z.strictObject({ action: z.literal("merge"), version, pen: slug, target: slug }),
  z.strictObject({ action: z.literal("delete"), version, pen: slug }),
  z.strictObject({ action: z.literal("replace"), version, pen: slug, work: slug, target: slug }),
  z.strictObject({ action: z.literal("replaceNew"), version, pen: slug, work: slug, name }),
]);

const PEN_IN_USE_EXPR = `(
  EXISTS(SELECT 1 FROM work_authors WHERE author_id = a.id)
  OR EXISTS(SELECT 1 FROM reading_essays WHERE author_id = a.id)
  OR EXISTS(SELECT 1 FROM pen_name_claims WHERE author_id = a.id)
  OR EXISTS(SELECT 1 FROM comments WHERE author_id = a.id)
  OR EXISTS(SELECT 1 FROM salon_posts WHERE author_id = a.id)
  OR EXISTS(SELECT 1 FROM salon_replies WHERE author_id = a.id)
  OR EXISTS(SELECT 1 FROM margin_bubbles WHERE author_id = a.id)
  OR EXISTS(SELECT 1 FROM margin_bubble_replies WHERE author_id = a.id)
  OR EXISTS(SELECT 1 FROM event_judges WHERE author_id = a.id)
  OR EXISTS(SELECT 1 FROM review_postscripts WHERE author_id = a.id)
  OR EXISTS(SELECT 1 FROM askbox_items WHERE target_author_id = a.id OR sender_author_id = a.id)
)`;

async function ownerState(client: Executor, userId: string) {
  const row = (
    await client.execute({
      sql: `SELECT profile_version, profile_hidden_work_ids_json, profile_hidden_author_ids_json
 FROM users WHERE id=? AND is_active=1 AND status='active'`,
      args: [userId],
    })
  ).rows[0];
  if (!row) return null;
  const hiddenPens = hiddenIds(row["profile_hidden_author_ids_json"]);
  const hiddenWorks = hiddenIds(row["profile_hidden_work_ids_json"]);
  if (!hiddenWorks || !hiddenPens) return null;
  const pens = (
    await client.execute({
      sql: `SELECT a.id,a.slug,a.display_name, ${PEN_IN_USE_EXPR} AS in_use FROM authors a
 WHERE a.claimed_by_user_id=? ORDER BY a.created_at,a.id`,
      args: [userId],
    })
  ).rows.map((p) => ({
    id: String(p["id"]),
    slug: String(p["slug"]),
    name: String(p["display_name"]),
    inUse: Number(p["in_use"] ?? 0) === 1,
  }));
  return { version: Number(row["profile_version"]), hiddenPens, hiddenWorks, pens };
}
export async function listPenNames(client: Executor, userId: string) {
  const data = await ownerState(client, userId);
  if (!data) return null;
  const credits = await client.execute({
    sql: `SELECT a.id AS pen_id,w.id,w.slug,w.title,w.folio_listed,w.visibility,wa.is_revealed,wa.role,
 EXISTS(SELECT 1 FROM work_authors other WHERE other.work_id=w.id AND other.is_revealed=0) AS has_hidden
 FROM works w JOIN work_authors wa ON w.id=wa.work_id JOIN authors a ON a.id=wa.author_id
 WHERE a.claimed_by_user_id=? ORDER BY w.created_at DESC,w.id`,
    args: [userId],
  });
  return {
    version: data.version,
    pens: data.pens.map((p) => ({
      slug: p.slug,
      name: p.name,
      shown: !data.hiddenPens.has(p.id),
      canDelete: !p.inUse,
      works: credits.rows
        .filter((w) => w["pen_id"] === p.id)
        .map((w) => ({
          slug: String(w["slug"]),
          title: String(w["title"]),
          shown: !data.hiddenWorks.has(String(w["id"])),
          folio: w["folio_listed"] === 1,
          locked:
            w["visibility"] === "submitted_sealed" ||
            w["is_revealed"] !== 1 ||
            w["has_hidden"] === 1,
          owner: w["role"] === "owner",
        })),
    })),
  };
}
export type PenList = NonNullable<Awaited<ReturnType<typeof listPenNames>>>;

async function createPen(tx: Executor, userId: string, name: string) {
  const id = randomUUID();
  await tx.execute({
    sql: `INSERT INTO authors(id,slug,display_name,claimed_by_user_id,is_claimable,created_at)
 VALUES(?,?,?,?,0,?)`,
    args: [id, `pen-${randomUUID()}`, name, userId, new Date().toISOString()],
  });
  return id;
}

/** Migrate references by ID. Leave snapshot strings unchanged on old posts. */
async function mergePens(tx: Executor, from: string, to: string) {
  // Security (P0): before migrating `pen_name_claims.author_id` from `from` -> `to`, convert any
  // approved legacy whole-pen claims referencing `from` into scoped work-level records so a later
  // `rollback_legacy` can never strip ownership of `to`'s original works!
  const legacyClaims = await tx.execute({
    sql: `SELECT id, target_work_ids_json, proof_note FROM pen_name_claims
           WHERE author_id = ? AND status = 'approved'`,
    args: [from],
  });
  if (legacyClaims.rows.length > 0) {
    const fromWorksRes = await tx.execute({
      sql: "SELECT work_id FROM work_authors WHERE author_id = ?",
      args: [from],
    });
    const fromWorkIds = fromWorksRes.rows.map((r) => String(r["work_id"]));
    for (const lc of legacyClaims.rows) {
      let existingIds: string[] = [];
      try {
        const parsed = JSON.parse(String(lc["target_work_ids_json"] ?? "[]"));
        if (Array.isArray(parsed)) existingIds = parsed.map(String);
      } catch {
        existingIds = [];
      }
      const mergedIds = [...new Set([...existingIds, ...fromWorkIds])];
      const rawNote = String(lc["proof_note"] ?? "");
      const nextNote = /^\[PS_CLAIM_V1:legacy:([^\]\n]*)\]/u.test(rawNote)
        ? rawNote.replace(/^\[PS_CLAIM_V1:legacy:([^\]\n]*)\]/u, "[PS_CLAIM_V1:work_first:$1]")
        : /^\[PS_CLAIM_V1:work_first:/u.test(rawNote)
          ? rawNote
          : `[PS_CLAIM_V1:work_first:]\n${rawNote}`;
      await tx.execute({
        sql: `UPDATE pen_name_claims
                 SET target_work_ids_json = ?, proof_note = ?
               WHERE id = ?`,
        args: [
          JSON.stringify(mergedIds),
          nextNote,
          String(lc["id"]),
        ],
      });
    }
  }

  await tx.execute({
    sql: `DELETE FROM work_authors WHERE author_id=? AND work_id IN
 (SELECT work_id FROM work_authors WHERE author_id=? AND role='owner')`,
    args: [to, from],
  });
  await tx.execute({
    sql: `DELETE FROM work_authors WHERE author_id=? AND work_id IN
 (SELECT work_id FROM work_authors WHERE author_id=?)`,
    args: [from, to],
  });
  await tx.execute({
    sql: `INSERT OR IGNORE INTO askbox_mutes(author_id,muted_user_id,created_at,owner_user_id)
 SELECT ?,muted_user_id,created_at,owner_user_id FROM askbox_mutes WHERE author_id=?`,
    args: [to, from],
  });
  const references = [
    ["users", "askbox_author_id"],
    ["notifications", "recipient_author_id"],
    ["askbox_items", "target_author_id"],
    ["askbox_items", "sender_author_id"],
    ...[
      "pen_name_claims",
      "comments",
      "work_authors",
      "work_marks",
      "event_judges",
      "review_postscripts",
      "margin_bubble_replies",
      "margin_bubbles",
      "reading_enrollments",
      "reading_essays",
      "salon_posts",
      "salon_replies",
    ].map((table) => [table, "author_id"]),
  ];
  for (const [table, column] of references) {
    await tx.execute({
      sql: `UPDATE ${table} SET ${column}=? WHERE ${column}=?`,
      args: [to, from],
    });
  }
  await tx.execute({ sql: "DELETE FROM authors WHERE id=?", args: [from] });
}
export async function editPenNames(client: LibsqlClient, userId: string, raw: unknown) {
  const parsed = penAction.safeParse(raw);
  const fail = (error: string, status: number) => ({ ok: false as const, error, status });
  if (!parsed.success) return fail("invalid_input", 400);
  const op = parsed.data;
  const tags = new Set<CacheTag>([
    cacheTag.publicProfiles(),
    cacheTag.user(userId),
    cacheTag.salon("folios"),
  ]);
  const result = await withWriteTransaction(client, async (tx) => {
    const data = await ownerState(tx, userId);
    if (!data) return fail("forbidden", 403);
    if (data.version !== op.version) return fail("version_conflict", 409);
    const { pens, hiddenPens, hiddenWorks } = data;
    const source = "pen" in op ? pens.find((p) => p.slug === op.pen) : null;
    if ("pen" in op && !source) return fail("forbidden", 403);
    const target = "target" in op ? pens.find((p) => p.slug === op.target) : null;
    if ("target" in op && (!target || source?.id === target.id)) return fail("invalid_target", 400);
    if ("name" in op && pens.some((p) => p.name === op.name)) return fail("duplicate", 409);
    if (
      (op.action === "create" || op.action === "replaceNew") &&
      pens.length >= PEN_NAME_MAX_PER_ACCOUNT
    ) {
      return fail("pen_limit_reached", 400);
    }
    const affected = source
      ? (
          await tx.execute({
            sql: `SELECT w.id,w.slug,w.visibility,wa.is_revealed,wa.role,
 EXISTS(SELECT 1 FROM work_authors other WHERE other.work_id=w.id AND other.is_revealed=0) AS has_hidden
 FROM work_authors wa JOIN works w ON w.id=wa.work_id WHERE wa.author_id=? AND (? IS NULL OR w.slug=?)`,
            args: [source.id, "work" in op ? op.work : null, "work" in op ? op.work : null],
          })
        ).rows
      : [];
    const work = affected[0];
    if ("work" in op && !work) return fail("forbidden", 403);
    const changesCredit =
      op.action === "replace" ||
      op.action === "replaceNew" ||
      op.action === "merge" ||
      op.action === "rename";
    if (
      changesCredit &&
      affected.some(
        (w) =>
          w["is_revealed"] !== 1 || w["has_hidden"] === 1 || w["visibility"] === "submitted_sealed",
      )
    )
      return fail("locked", 409);
    if (op.action === "replace" && target && target.id && work) {
      const dup = await tx.execute({
        sql: "SELECT 1 FROM work_authors WHERE work_id=? AND author_id=?",
        args: [String(work["id"]), target.id],
      });
      if (dup.rows.length) return fail("duplicate", 409);
    }
    if (op.action === "delete" && source!.inUse) return fail("in_use", 409);
    const historical = "name" in op && (await historicalPenMatches(tx, [op.name])).length > 0;
    switch (op.action) {
      case "create":
        await createPen(tx, userId, op.name);
        break;
      case "rename":
        await tx.execute({
          sql: "UPDATE authors SET display_name=? WHERE id=?",
          args: [op.name, source!.id],
        });
        break;
      case "merge":
        await tx.execute({
          sql: `UPDATE users SET profile_merged_slugs_json=json_insert(profile_merged_slugs_json,'$[#]',?) WHERE id=?`,
          args: [source!.slug, userId],
        });
        await mergePens(tx, source!.id, target!.id);
        hiddenPens.delete(source!.id);
        break;
      case "delete": {
        const fallbackPen = pens.find((p) => p.id !== source!.id)?.id ?? null;
        await tx.execute({
          sql: `INSERT OR IGNORE INTO askbox_mutes(owner_user_id,author_id,muted_user_id,created_at)
 SELECT COALESCE(owner_user_id,?),NULL,muted_user_id,created_at FROM askbox_mutes WHERE author_id=?`,
          args: [userId, source!.id],
        });
        await tx.execute({
          sql: "UPDATE users SET askbox_author_id=? WHERE id=? AND askbox_author_id=?",
          args: [fallbackPen, userId, source!.id],
        });
        await tx.execute({
          sql: "DELETE FROM authors WHERE id=? AND claimed_by_user_id=?",
          args: [source!.id, userId],
        });
        hiddenPens.delete(source!.id);
        break;
      }
      case "replace":
      case "replaceNew": {
        const id = op.action === "replace" ? target!.id : await createPen(tx, userId, op.name);
        await tx.execute({
          sql: "UPDATE work_authors SET author_id=? WHERE author_id=? AND work_id=?",
          args: [id, source!.id, String(work!["id"])],
        });
        break;
      }
      case "showPen":
        if (op.shown) hiddenPens.delete(source!.id);
        else hiddenPens.add(source!.id);
        break;
      case "showWork":
        if (op.shown) hiddenWorks.delete(String(work!["id"]));
        else hiddenWorks.add(String(work!["id"]));
        break;
      case "folio":
        if (work?.["role"] !== "owner") return fail("forbidden", 403);
        await tx.execute({
          sql: "UPDATE works SET folio_listed=?,version=version+1 WHERE id=?",
          args: [Number(op.shown), String(work["id"])],
        });
        break;
    }
    if (changesCredit && affected.length) {
      const ids = JSON.stringify(affected.map((w) => w["id"]));
      await tx.execute({
        sql: "UPDATE works SET version=version+1,needs_search_reindex=1 WHERE id IN (SELECT value FROM json_each(?))",
        args: [ids],
      });
      const events = await tx.execute({
        sql: `SELECT DISTINCT e.slug,e.id FROM events e JOIN event_submissions s ON s.event_id=e.id
 WHERE s.work_id IN (SELECT value FROM json_each(?))`,
        args: [ids],
      });
      for (const event of events.rows) {
        tags.add(cacheTag.event(String(event["slug"])));
        tags.add(cacheTag.reviews(String(event["id"])));
      }
    }
    if (changesCredit || op.action === "folio") {
      for (const w of affected)
        for (const tag of buildWorkWriteTags({
          workSlug: String(w["slug"]),
          includeSalon: true,
          includeEventsIndex: true,
        }))
          tags.add(tag);
    }
    if (source && isCacheTag(`author:${source.slug}`)) tags.add(cacheTag.author(source.slug));
    if (target && isCacheTag(`author:${target.slug}`)) tags.add(cacheTag.author(target.slug));
    await tx.execute({
      sql: `UPDATE users SET profile_version=profile_version+1,profile_hidden_author_ids_json=?,profile_hidden_work_ids_json=? WHERE id=?`,
      args: [JSON.stringify([...hiddenPens]), JSON.stringify([...hiddenWorks]), userId],
    });
    await mergePendingTagsInTransaction(tx, [...tags], new Date());
    return { ok: true as const, historical, changesCredit };
  });
  if (!result.ok) return result;
  await revalidateWorkTags([...tags]);
  if (result.changesCredit) scheduleSearchReindex(client);
  return {
    ok: true as const,
    historical: result.historical,
    list: await listPenNames(client, userId),
  };
}
