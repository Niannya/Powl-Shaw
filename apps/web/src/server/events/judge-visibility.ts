/**
 * 05 §5.3 `event_judges` rows double as the FK target for `review_seconds`
 * (`review_seconds.judge_id -> event_judges.id`). When any member writes a
 * review with time-on-task or seconds another review, `loadBoundJudgeId` in
 * `reviews/write.ts` materialises a sentinel row with an empty
 * `judge_persona_alias` and no `author_id`; that row exists only so the
 * seconds row has a parent and is not a judging appointment.
 *
 * Only alias-bearing rows are real judge identities. Every authorization
 * check that reads “an `event_judges` row exists for this user” must use this
 * predicate, otherwise writing or seconding a review grants judge-only access.
 */
/** `EXISTS` statement for a real judge row bound by `(event_id, user_id)`. */
export function realJudgeExistsSql(alias = "event_judges"): string {
  return `SELECT 1 FROM ${alias}
           WHERE ${alias}.event_id = ? AND ${alias}.user_id = ?
             AND ${alias}.judge_persona_alias IS NOT NULL
             AND ${alias}.judge_persona_alias <> ''
           LIMIT 1`;
}
