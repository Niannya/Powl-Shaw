import { cacheTag, PEN_NAME_MAX_PER_ACCOUNT } from "@powlshaw/contracts";
import { hiddenIds, invalidatePublicProfiles } from "./profile-shared";
import { mergePendingTagsInTransaction } from "../cache/pending-tags.ts";
import type { LibsqlClient } from "../db/index.ts";
import { withWriteTransaction } from "./identity";
import { loadAccountWorkRows } from "./author-profile";

export const SHOWCASE_PEN_MAX = PEN_NAME_MAX_PER_ACCOUNT;
export const SHOWCASE_WORK_MAX = 200;
const WORK_ID_MAX_LENGTH = 64;
const SLUG_MAX_LENGTH = 128;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;

const ACTIVE_ACCOUNT = "status = 'active' AND is_active = 1";

export interface ShowcasePenOption {
  readonly slug: string;
  readonly displayName: string;
}

export interface ShowcaseWorkOption {
  readonly slug: string;
  readonly title: string;
}

export interface OwnerShowcaseSnapshot {
  readonly version: number;
  /** False before the first account-profile save (no public slug yet). */
  readonly published: boolean;
  readonly pens: ReadonlyArray<ShowcasePenOption & { readonly shown: boolean }>;
  readonly works: ReadonlyArray<ShowcaseWorkOption & { readonly shown: boolean }>;
}

export interface ShowcaseInput {
  readonly expectedVersion: number;
  readonly penSlugs: readonly string[];
  readonly workSlugs: readonly string[];
}

export type ShowcaseWriteResult =
  | { readonly ok: true; readonly snapshot: OwnerShowcaseSnapshot }
  | {
      readonly ok: false;
      readonly code: "not_found" | "inactive" | "version_conflict" | "invalid_selection";
      readonly status: number;
    };

export type StoredWorkSelection =
  | { readonly kind: "legacy" }
  | { readonly kind: "curated"; readonly workIds: readonly string[] }
  /** A value we cannot trust: show nothing rather than the public set. */
  | { readonly kind: "invalid" };

interface RowRecord {
  readonly [key: string]: unknown;
}

function text(row: RowRecord, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSlugLike(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= SLUG_MAX_LENGTH &&
    !CONTROL_CHARACTERS.test(value) &&
    !/\s/u.test(value)
  );
}

function normalizeList(value: unknown, max: number): string[] | null {
  if (!Array.isArray(value) || value.length > max) return null;
  const seen = new Set<string>();
  const list: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !isSlugLike(item)) return null;
    if (seen.has(item)) continue;
    seen.add(item);
    list.push(item);
  }
  return list;
}

/**
 * Strict body validation. The route and the service share it so a hand-written
 * request cannot smuggle extra keys or a non-integer version.
 */
export function parseShowcaseInput(value: unknown): ShowcaseInput | null {
  if (!isPlainObject(value)) return null;
  if (Object.keys(value).sort().join(",") !== "expectedVersion,penSlugs,workSlugs") return null;
  const rawVersion = value["expectedVersion"];
  if (typeof rawVersion !== "number" || !Number.isSafeInteger(rawVersion) || rawVersion < 0) {
    return null;
  }
  const penSlugs = normalizeList(value["penSlugs"], SHOWCASE_PEN_MAX);
  const workSlugs = normalizeList(value["workSlugs"], SHOWCASE_WORK_MAX);
  if (penSlugs === null || workSlugs === null) return null;
  return { expectedVersion: rawVersion, penSlugs, workSlugs };
}

/**
 * Reads the stored work selection. Structural corruption (bad JSON, wrong
 * shape, absurd ids) resolves to `invalid`, which the public read treats as an
 * empty list — never as the legacy public set.
 */
export function parseStoredWorkSelection(raw: unknown): StoredWorkSelection {
  if (raw === null || raw === undefined) return { kind: "legacy" };
  if (typeof raw !== "string") return { kind: "invalid" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "invalid" };
  }
  if (!Array.isArray(parsed) || parsed.length > SHOWCASE_WORK_MAX) return { kind: "invalid" };
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    if (typeof item !== "string" || item.length === 0 || item.length > WORK_ID_MAX_LENGTH) {
      return { kind: "invalid" };
    }
    if (CONTROL_CHARACTERS.test(item)) return { kind: "invalid" };
    if (seen.has(item)) continue;
    seen.add(item);
    ids.push(item);
  }
  return { kind: "curated", workIds: ids };
}

export interface ClaimedPenRow {
  readonly id: string;
  readonly slug: string;
  readonly displayName: string;
  readonly linkVisibility: "public_grouped" | "strictly_isolated";
}

export interface DisplayableWorkRow {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
}

/** Every pen this account actually claimed, isolated ones included. */
export async function loadClaimedPens(
  client: Pick<LibsqlClient, "execute">,
  accountId: string,
): Promise<ClaimedPenRow[]> {
  const result = await client.execute({
    sql: `SELECT id, slug, display_name, link_visibility FROM authors
           WHERE claimed_by_user_id = ?
           ORDER BY display_name ASC, id ASC`,
    args: [accountId],
  });
  return result.rows.map((row) => {
    const record = row as RowRecord;
    return {
      id: text(record, "id"),
      slug: text(record, "slug"),
      displayName: text(record, "display_name"),
      linkVisibility:
        text(record, "link_visibility") === "strictly_isolated"
          ? ("strictly_isolated" as const)
          : ("public_grouped" as const),
    };
  });
}

/**
 * Works this account may list on its own homepage: published, credited to one
 * of the account's pens through a revealed byline, and free of unrevealed
 * credits. `submitted_sealed`, `draft` and `members_only` never qualify.
 *
 * Passing `workIds` narrows the result to the owner's explicit selection; the
 * same predicate backs both the checklist and the public read, so a work can
 * never be listed publicly while the owner's checklist says it is not.
 */
export async function loadDisplayableAccountWorks(
  client: Pick<LibsqlClient, "execute">,
  accountId: string,
  workIds: readonly string[] | null = null,
  penIds: readonly string[] | null = null,
): Promise<DisplayableWorkRow[]> {
  const rows = await loadAccountWorkRows(client, accountId, workIds, penIds);
  return rows.map((work) => ({ id: work.id, slug: work.slug, title: work.title }));
}

interface OwnerRow {
  readonly slug: string;
  readonly version: number;
  readonly hiddenPens: Set<string> | null;
  readonly hiddenWorks: Set<string> | null;
}

function versionOf(row: RowRecord): number {
  const value = Number(row["profile_version"] ?? 0);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

async function readOwnerRow(
  client: Pick<LibsqlClient, "execute">,
  userId: string,
): Promise<{ readonly row: OwnerRow | null; readonly active: boolean }> {
  const result = await client.execute({
    sql: `SELECT public_profile_slug, profile_version,profile_hidden_author_ids_json,profile_hidden_work_ids_json,
                 status, is_active
            FROM users WHERE id = ? LIMIT 1`,
    args: [userId],
  });
  const record = result.rows[0] as RowRecord | undefined;
  if (record === undefined) return { row: null, active: false };
  const active = text(record, "status") === "active" && Number(record["is_active"] ?? 0) === 1;
  return {
    row: {
      slug: text(record, "public_profile_slug"),
      version: versionOf(record),
      hiddenPens: hiddenIds(record["profile_hidden_author_ids_json"]),
      hiddenWorks: hiddenIds(record["profile_hidden_work_ids_json"]),
    },
    active,
  };
}

function buildSnapshot(
  version: number,
  published: boolean,
  pens: readonly ClaimedPenRow[],
  works: readonly DisplayableWorkRow[],
  shownPenSlugs: ReadonlySet<string>,
  shownWorkIds: ReadonlySet<string>,
): OwnerShowcaseSnapshot {
  return {
    version,
    published,
    // `pens` is every claimed pen the owner may check; `shown` is what the guest
    // page really renders in the signature column today.
    pens: pens.map((pen) => ({
      slug: pen.slug,
      displayName: pen.displayName,
      shown: shownPenSlugs.has(pen.slug),
    })),
    // `works` is every work the owner may list; `shown` is exactly what a guest
    // reads today, so an unchecked box always means "not on the homepage".
    works: works.map((work) => ({
      slug: work.slug,
      title: work.title,
      shown: shownWorkIds.has(work.id),
    })),
  };
}

export async function getOwnerShowcase(
  client: LibsqlClient,
  userId: string,
): Promise<OwnerShowcaseSnapshot | null> {
  const { row, active } = await readOwnerRow(client, userId);
  if (!row || !active) return null;
  const [pens, works] = await Promise.all([
    loadClaimedPens(client, userId),
    loadDisplayableAccountWorks(client, userId),
  ]);
  const shownPens = new Set(
    pens.filter((p) => row.hiddenPens && !row.hiddenPens.has(p.id)).map((p) => p.slug),
  );
  const shownWorks = new Set(
    works.filter((w) => row.hiddenWorks && !row.hiddenWorks.has(w.id)).map((w) => w.id),
  );
  return buildSnapshot(row.version, !!row.slug, pens, works, shownPens, shownWorks);
}
export async function updateOwnerShowcase(
  client: LibsqlClient,
  userId: string,
  input: ShowcaseInput,
): Promise<ShowcaseWriteResult> {
  const parsed = parseShowcaseInput(input);
  if (parsed === null) return { ok: false, code: "invalid_selection", status: 400 };
  const { expectedVersion, penSlugs, workSlugs } = parsed;

  const result = await withWriteTransaction(client, async (tx) => {
    const { row, active } = await readOwnerRow(tx, userId);
    if (row === null) return { ok: false, code: "not_found", status: 404 } as const;
    if (!active) return { ok: false, code: "inactive", status: 403 } as const;
    if (expectedVersion !== row.version) {
      return { ok: false, code: "version_conflict", status: 409 } as const;
    }

    const pens = await loadClaimedPens(tx, userId);

    const penBySlug = new Map(pens.map((pen) => [pen.slug, pen]));
    for (const slug of penSlugs) {
      if (!penBySlug.has(slug))
        return { ok: false, code: "invalid_selection", status: 400 } as const;
    }
    const works = await loadDisplayableAccountWorks(tx, userId);
    const workBySlug = new Map(works.map((work) => [work.slug, work]));
    for (const slug of workSlugs) {
      if (!workBySlug.has(slug)) {
        return { ok: false, code: "invalid_selection", status: 400 } as const;
      }
    }

    const selectedPenSlugs = new Set(penSlugs);
    const selectedWorkIds = new Set(workSlugs.map((slug) => workBySlug.get(slug)!.id));
    const storedIds = works.filter((work) => selectedWorkIds.has(work.id)).map((work) => work.id);

    const published = row.slug.length > 0;
    const updated = await tx.execute({
      sql: `UPDATE users
               SET profile_work_ids_json = ?, profile_hidden_author_ids_json=?,profile_hidden_work_ids_json=?,profile_version = profile_version + 1
             WHERE id = ? AND profile_version = ? AND ${ACTIVE_ACCOUNT}
             RETURNING profile_version`,
      args: [
        JSON.stringify(storedIds),
        JSON.stringify(pens.filter((p) => !selectedPenSlugs.has(p.slug)).map((p) => p.id)),
        JSON.stringify(
          [...new Set([...(row.hiddenWorks ?? []), ...works.map((w) => w.id)])].filter(
            (id) => !selectedWorkIds.has(id),
          ),
        ),
        userId,
        row.version,
      ],
    });
    const updatedRow = updated.rows[0] as RowRecord | undefined;
    if (updatedRow === undefined) {
      return { ok: false, code: "version_conflict", status: 409 } as const;
    }
    const version = versionOf(updatedRow);
    await mergePendingTagsInTransaction(tx, [
      cacheTag.publicProfiles(),
      cacheTag.user(userId),
      cacheTag.salon("folios"),
    ]);

    return {
      ok: true,
      snapshot: buildSnapshot(version, published, pens, works, selectedPenSlugs, selectedWorkIds),
    } as const;
  });

  if (result.ok) await invalidatePublicProfiles(userId);
  return result;
}
