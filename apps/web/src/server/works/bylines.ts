import { randomUUID } from "node:crypto";
import { isValidDisplayName, PEN_NAME_MAX_CHARS } from "@powlshaw/contracts";
import {
  readNumber,
  readString,
  worksWriteFailure,
  type Executor,
  type WorksWriteFailure,
} from "./drafts.ts";
import type { PublishWorkPayload } from "./publish.ts";

interface Pen {
  id: string;
  slug: string;
  name: string;
  claimedBy: string | null;
}

interface Credit extends Pen {
  hidden: boolean;
  owner: boolean;
  sort: number;
  postscript: string;
}

interface BylinePlan {
  create: Pen[];
  remove: Credit[];
  credits: Credit[];
  historicalNameMatches: string[];
}

function readPen(row: Record<string, unknown>): Pen {
  return {
    id: readString(row["id"]),
    slug: readString(row["slug"]),
    name: readString(row["display_name"]),
    claimedBy: row["claimed_by_user_id"] === null ? null : readString(row["claimed_by_user_id"]),
  };
}

export async function loadExistingCredits(tx: Executor, workId: string): Promise<Credit[]> {
  const result = await tx.execute({
    sql: `SELECT a.id, a.slug, a.display_name, a.claimed_by_user_id, wa.sort_order, wa.role,
               wa.coauthor_postscript_md, wa.is_revealed
          FROM work_authors wa JOIN authors a ON a.id = wa.author_id
          WHERE wa.work_id = ? ORDER BY wa.sort_order, wa.id`,
    args: [workId],
  });
  return result.rows.map((row) => ({
    ...readPen(row),
    hidden: readNumber(row["is_revealed"]) !== 1,
    owner: row["role"] === "owner",
    sort: readNumber(row["sort_order"]),
    postscript: readString(row["coauthor_postscript_md"]),
  }));
}

/** Only public, claimable work can justify a same-name hint. Never disclose
 * a sealed, hidden or privately held manuscript through autocomplete. */
export async function historicalPenMatches(
  tx: Executor,
  names: readonly string[],
): Promise<string[]> {
  if (!names.length) return [];
  const result = await tx.execute({
    sql: `SELECT DISTINCT a.display_name FROM authors a
          JOIN work_authors wa ON wa.author_id = a.id AND wa.is_revealed = 1
          JOIN works w ON w.id = wa.work_id AND w.visibility = 'published'
          WHERE a.claimed_by_user_id IS NULL AND a.is_claimable = 1
            AND a.display_name IN (${names.map(() => "?").join(",")})
            AND NOT EXISTS (SELECT 1 FROM work_authors h WHERE h.work_id = w.id AND h.is_revealed = 0)`,
    args: [...names],
  });
  return result.rows.map((row) => readString(row["display_name"]));
}

/** D79. Resolve free text only against the caller's own names. A legacy slug
 * can additionally identify a retained credit, never add another author. */
export async function planBylines(
  tx: Executor,
  actorId: string,
  payload: PublishWorkPayload,
  existing: Credit[],
  editor: boolean,
  sealed: boolean,
): Promise<BylinePlan | WorksWriteFailure> {
  const slugs = new Set(payload.authorSlugs);
  const names = (payload.bylines ?? []).map((b) => b.penName.trim());
  if (payload.newPenName !== undefined) names.unshift(payload.newPenName.trim());
  const unchanged = { create: [], remove: [], credits: existing, historicalNameMatches: [] };
  if (sealed && !editor) {
    for (const credit of existing) if (credit.claimedBy !== actorId) slugs.add(credit.slug);
  }
  if (editor || sealed) {
    if (
      names.length ||
      slugs.size !== existing.length ||
      existing.some((c) => !slugs.has(c.slug))
    ) {
      return editor
        ? worksWriteFailure("forbidden", 403)
        : worksWriteFailure("authors_immutable", 409);
    }
    return unchanged;
  }
  if (!slugs.size && !names.length && payload.visibility === "draft") return unchanged;
  if (
    names.some((name) => !isValidDisplayName(name, PEN_NAME_MAX_CHARS)) ||
    names.length + payload.authorSlugs.length > 12
  ) {
    return worksWriteFailure("invalid_input", 400);
  }
  const previousOwner = existing.find((c) => c.owner && c.claimedBy === actorId);
  const foreign = existing.filter((c) => c.claimedBy !== actorId);
  for (const credit of foreign) slugs.delete(credit.slug);
  if (payload.newPenName && previousOwner) slugs.delete(previousOwner.slug);
  const own = await tx.execute({
    sql: `SELECT id, slug, display_name, claimed_by_user_id FROM authors WHERE claimed_by_user_id = ?
          AND (slug IN (SELECT value FROM json_each(?)) OR display_name IN (SELECT value FROM json_each(?)))
          ORDER BY created_at,id`,
    args: [actorId, JSON.stringify([...slugs]), JSON.stringify(names)],
  });
  const known = own.rows.map(readPen);
  const pens: Pen[] = [];
  const create: Pen[] = [];
  for (const slug of slugs) {
    const pen = known.find((p) => p.slug === slug);
    if (!pen) return worksWriteFailure("author_not_owned", 403);
    pens.push(pen);
  }
  for (const name of new Set(names)) {
    let pen = known.find((p) => p.name === name);
    if (!pen) {
      pen = { id: randomUUID(), slug: `pen-${randomUUID()}`, name, claimedBy: actorId };
      create.push(pen);
    }
    if (!pens.some((p) => p.id === pen.id)) {
      if (payload.newPenName?.trim() === name) pens.unshift(pen);
      else pens.push(pen);
    }
  }
  if (!pens.length || pens.length + foreign.length > 12)
    return worksWriteFailure("invalid_input", 400);
  const ownerId = pens.find((p) => p.id === previousOwner?.id)?.id ?? pens[0]!.id;
  const removed = existing.filter(
    (c) => c.claimedBy === actorId && !pens.some((p) => p.id === c.id),
  );
  const hidden = existing.some((c) => c.hidden);
  if (
    hidden &&
    (removed.some((c) => c.hidden) || pens.length !== existing.length - foreign.length)
  ) {
    return worksWriteFailure("authors_immutable", 409);
  }
  let nextSort = Math.max(-1, ...existing.map((c) => c.sort)) + 1;
  const credits: Credit[] = pens.map((pen) => {
    const prior = existing.find((c) => c.id === pen.id);
    const owner = pen.id === ownerId;
    return {
      ...pen,
      owner,
      hidden: prior?.hidden ?? false,
      sort: prior?.sort ?? (owner && previousOwner ? previousOwner.sort : nextSort++),
      postscript:
        prior?.postscript ?? (owner && payload.newPenName ? (previousOwner?.postscript ?? "") : ""),
    };
  });
  return {
    create,
    remove: removed,
    credits: [...credits, ...foreign],
    historicalNameMatches: await historicalPenMatches(tx, names),
  };
}

export async function applyBylines(
  tx: Executor,
  workId: string,
  existing: Credit[],
  plan: BylinePlan,
  nowIso: string,
) {
  for (const pen of plan.create) {
    await tx.execute({
      sql: `INSERT INTO authors (id, slug, display_name, claimed_by_user_id, is_claimable, created_at)
                          VALUES (?, ?, ?, ?, 0, ?)`,
      args: [pen.id, pen.slug, pen.name, pen.claimedBy, nowIso],
    });
  }
  for (const removed of plan.remove) {
    await tx.execute({
      sql: "DELETE FROM work_authors WHERE work_id = ? AND author_id = ?",
      args: [workId, removed.id],
    });
  }
  for (const credit of plan.credits) {
    const prior = existing.find((c) => c.id === credit.id);
    if (prior) {
      if (prior.owner !== credit.owner) {
        await tx.execute({
          sql: "UPDATE work_authors SET role = ? WHERE work_id = ? AND author_id = ?",
          args: [credit.owner ? "owner" : "coauthor", workId, credit.id],
        });
      }
      continue;
    }
    await tx.execute({
      sql: `INSERT INTO work_authors (id, work_id, author_id, sort_order, role,
            coauthor_postscript_md, stage_alias_code, is_revealed)
            VALUES (?, ?, ?, ?, ?, ?, NULL, 1)`,
      args: [
        randomUUID(),
        workId,
        credit.id,
        credit.sort,
        credit.owner ? "owner" : "coauthor",
        credit.postscript,
      ],
    });
  }
}
