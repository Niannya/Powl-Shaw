"use server";

import { cookies } from "next/headers";
import { getDatabase } from "@/server/db";
import { getSessionActor, SESSION_COOKIE } from "@/server/auth/session";
import {
  listClaimableAuthors,
  listClaimableWorks,
  CLAIMABLE_WORKS_LIMIT,
  listOwnPenNames,
  type ClaimableAuthor,
  type ClaimableWork,
  type OwnPenName,
} from "@/server/auth/claims";

async function currentActor() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value ?? null;
  const handle = await getDatabase();
  const actor = await getSessionActor(handle.client, token);
  return actor === null ? null : { actor, client: handle.client };
}

export async function searchClaimableAuthorsAction(
  query: string,
): Promise<
  | { readonly ok: true; readonly authors: readonly ClaimableAuthor[] }
  | { readonly ok: false; readonly error: string }
> {
  const session = await currentActor();
  if (session === null) {
    return { ok: false, error: "unauthorized" };
  }
  const authors = await listClaimableAuthors(session.client, query);
  return { ok: true, authors };
}

export type ClaimPickerWork = ClaimableWork & { readonly intake: boolean; readonly byline: string };

export async function searchClaimableWorksAction(
  query: string,
  offset = 0,
): Promise<
  | { readonly ok: true; readonly works: readonly ClaimPickerWork[]; readonly more: boolean }
  | { readonly ok: false; readonly error: string }
> {
  const session = await currentActor();
  if (session === null) {
    return { ok: false, error: "unauthorized" };
  }
  if (typeof query !== "string" || !query.trim()) return { ok: true, works: [], more: false };
  const works = await listClaimableWorks(session.client, query, offset);
  if (!works.length) return { ok: true, works: [], more: false };
  const sources = await session.client.execute({
    sql: `SELECT wa.work_id,a.slug,a.display_name,
          EXISTS(SELECT 1 FROM event_submissions es WHERE es.work_id=wa.work_id AND es.intake_idempotency_key IS NOT NULL) AS intake
          FROM work_authors wa JOIN authors a ON a.id=wa.author_id
          WHERE wa.work_id IN (SELECT value FROM json_each(?)) AND wa.is_revealed=1
           AND a.claimed_by_user_id IS NULL AND a.is_claimable=1`,
    args: [JSON.stringify(works.map((work) => work.workId))],
  });
  return {
    ok: true,
    more: works.length === CLAIMABLE_WORKS_LIMIT,
    works: works.flatMap((work) => {
      const source = sources.rows.find(
        (row) => row["work_id"] === work.workId && row["slug"] === work.sourceAuthorSlug,
      );
      return source
        ? [{ ...work, intake: source["intake"] === 1, byline: String(source["display_name"]) }]
        : [];
    }),
  };
}

export async function listOwnPenNamesAction(): Promise<
  | { readonly ok: true; readonly penNames: readonly OwnPenName[] }
  | { readonly ok: false; readonly error: string }
> {
  const session = await currentActor();
  if (session === null) {
    return { ok: false, error: "unauthorized" };
  }
  const penNames = await listOwnPenNames(session.client, session.actor.id);
  return { ok: true, penNames };
}
