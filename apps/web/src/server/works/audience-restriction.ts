import { cacheTag, isCacheTag, type CacheTag } from "@powlshaw/contracts";

import type { LibsqlClient } from "../db/index.ts";

export const CLOCK_EXCLUDED_KEY = "clock.excluded_work_ids";
export const SALON_D22_RESTRICTION_FIELD = "d22AudienceRestricted";
const AFFECTED_WORKS = "WITH affected_works(id) AS (SELECT value FROM json_each(?))";
const WORK_IDS = "SELECT id FROM affected_works";
const AFFECTED_SALON_POST = `(
  source_work_id IN (${WORK_IDS}) OR EXISTS (
    SELECT 1 FROM affected_works
    WHERE instr(salon_posts.referenced_work_ids_json, '"' || affected_works.id || '"') > 0
  )
)`;

type Executor = Pick<LibsqlClient, "execute">;

export interface TakeDownAffected {
  readonly chapters: number;
  readonly searchDocs: number;
  readonly salonPosts: number;
  readonly askboxItems: number;
}

async function appendClockExclusions(
  tx: Executor,
  actorId: string,
  workIds: readonly string[],
  nowIso: string,
): Promise<void> {
  const existing = await tx.execute({
    sql: "SELECT value_json FROM site_settings WHERE key = ? LIMIT 1",
    args: [CLOCK_EXCLUDED_KEY],
  });
  let ids: string[] = [];
  const raw = existing.rows[0]?.["value_json"];
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        ids = parsed.filter((value): value is string => typeof value === "string");
      }
    } catch {
      // Replace an invalid clock setting with the exclusions from this write.
    }
  }
  const seen = new Set(ids);
  const added = workIds.filter((id) => !seen.has(id));
  if (added.length === 0) return;
  await tx.execute({
    sql: `INSERT INTO site_settings (key, value_json, updated_by_id, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET
            value_json = excluded.value_json,
            updated_by_id = excluded.updated_by_id,
            updated_at = excluded.updated_at`,
    args: [CLOCK_EXCLUDED_KEY, JSON.stringify([...ids, ...added]), actorId, nowIso],
  });
}

/** Both audience-narrowing writers call this after changing works, before committing. */
export async function narrowWorkDependentsInTransaction(
  tx: Executor,
  works: readonly { id: string; slug: string }[],
  actorId: string,
  nowIso: string,
): Promise<{ affected: TakeDownAffected; cacheTags: CacheTag[] }> {
  if (works.length === 0) {
    return {
      affected: { chapters: 0, searchDocs: 0, salonPosts: 0, askboxItems: 0 },
      cacheTags: [],
    };
  }
  const workIds = [...new Set(works.map((work) => work.id))];
  // A single bind keeps every update batched even for a multi-pen-name account.
  const workIdsJson = JSON.stringify(workIds);
  const chapters = await tx.execute({
    sql: `${AFFECTED_WORKS}
          UPDATE work_chapters SET visibility = 'members_only', updated_at = ?
           WHERE visibility = 'published' AND work_id IN (${WORK_IDS})`,
    args: [workIdsJson, nowIso],
  });
  const searchDocs = await tx.execute({
    sql: `${AFFECTED_WORKS}
          UPDATE search_documents SET visibility_scope = 'members_only', updated_at = ?
           WHERE visibility_scope = 'public' AND (
             related_work_id IN (${WORK_IDS})
             OR (doc_type = 'work' AND entity_id IN (${WORK_IDS}))
             OR (doc_type = 'work_chapter' AND entity_id IN (
               SELECT id FROM work_chapters WHERE work_id IN (${WORK_IDS})
             ))
             OR (doc_type = 'review' AND entity_id IN (
               SELECT r.id FROM reviews r JOIN event_submissions es ON es.id = r.submission_id
               WHERE es.work_id IN (${WORK_IDS})
             ))
             OR (doc_type = 'salon' AND entity_id IN (
               SELECT id FROM salon_posts WHERE ${AFFECTED_SALON_POST}
             ))
           )`,
    args: [workIdsJson, nowIso],
  });
  // Persist the decision on the post, even if its citations are edited later.
  const salonPosts = await tx.execute({
    sql: `${AFFECTED_WORKS}
          UPDATE salon_posts
             SET visibility = 'members_only', updated_at = ?,
                 source_ref_json = json_patch(
                   CASE WHEN json_valid(source_ref_json) THEN source_ref_json ELSE '{}' END, ?
                 )
           WHERE visibility = 'public' AND ${AFFECTED_SALON_POST}`,
    args: [workIdsJson, nowIso, JSON.stringify({ [SALON_D22_RESTRICTION_FIELD]: true })],
  });
  const askboxItems = await tx.execute({
    sql: `${AFFECTED_WORKS}
          UPDATE askbox_items SET status = 'answered_held'
           WHERE group_ref IS NULL AND status = 'answered_public' AND target_work_id IN (${WORK_IDS})`,
    args: [workIdsJson],
  });
  await appendClockExclusions(tx, actorId, workIds, nowIso);

  // Credited pens, bound reviewers and public readers are enumerated for direct
  // invalidation. The queue enforces a hard bound; `takeDownWork`/`identity`
  // route overflow tags through the durable bulk sidecar instead of rejecting
  // the write, so a popular work never rolls back its own takedown.
  const labels = await tx.execute({
    sql: `${AFFECTED_WORKS}
          SELECT a.slug, NULL AS event_id FROM work_authors wa JOIN authors a ON a.id = wa.author_id
           WHERE wa.work_id IN (${WORK_IDS})
          UNION
          SELECT judge_author.slug, NULL AS event_id
            FROM event_submissions submission
            JOIN affected_works affected ON affected.id = submission.work_id
            JOIN reviews review ON review.submission_id = submission.id
            JOIN event_judges judge ON judge.id = review.judge_id
            JOIN authors judge_author ON judge_author.id = judge.author_id
           WHERE review.deleted_at IS NULL
          UNION
          SELECT reader_author.slug, NULL AS event_id
            FROM work_marks mark
            JOIN affected_works affected ON affected.id = mark.target_id
            JOIN authors reader_author ON reader_author.id = mark.author_id
           WHERE mark.target_type = 'work'
             AND mark.is_public = 1
             AND mark.read_status IN ('wish', 'reading', 'done')
          UNION
          SELECT e.slug, e.id AS event_id FROM event_submissions es JOIN events e ON e.id = es.event_id
           WHERE es.work_id IN (${WORK_IDS})`,
    args: [workIdsJson],
  });
  const cacheTags = new Set<CacheTag>([
    cacheTag.home(),
    cacheTag.prologue(),
    cacheTag.searchFacets(),
    cacheTag.wander(),
    cacheTag.feed(),
    cacheTag.reviewsIndex(),
    cacheTag.eventsIndex(),
    cacheTag.salon(),
    cacheTag.salon("folios"),
    cacheTag.salon("notes"),
    cacheTag.salon("threads"),
  ]);
  for (const work of works) cacheTags.add(cacheTag.work(work.slug));
  for (const row of labels.rows) {
    if (typeof row["slug"] !== "string") continue;
    if (typeof row["event_id"] === "string") {
      cacheTags.add(cacheTag.event(row["slug"]));
      cacheTags.add(cacheTag.reviews(row["event_id"]));
    } else {
      cacheTags.add(cacheTag.author(row["slug"]));
    }
  }
  return {
    affected: {
      chapters: chapters.rowsAffected,
      searchDocs: searchDocs.rowsAffected,
      salonPosts: salonPosts.rowsAffected,
      askboxItems: askboxItems.rowsAffected,
    },
    cacheTags: [...cacheTags].filter(isCacheTag),
  };
}
