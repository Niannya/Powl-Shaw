import { createHash } from "node:crypto";
import {
  cacheTag,
  DISALLOWED_NAME_CHAR_RE,
  isValidDisplayName,
  z,
} from "@powlshaw/contracts";
import type { PublicAccountProfileDto } from "@powlshaw/contracts";
import { mergePendingTagsInTransaction } from "../cache/pending-tags.ts";
import {
  AVATAR_SIZES,
  hiddenIds,
  invalidatePublicProfiles,
  PROFILE_SLUG as PUBLIC_SLUG,
  publicAvatarUrl,
  variantKey,
} from "./profile-shared";
import sharp, { type Metadata } from "sharp";
import type { LibsqlClient } from "../db/index.ts";
import { withWriteTransaction } from "./identity";

import {
  assertSafeKey,
  getStorageProvider,
  randomMediaFileName,
  type StorageProvider,
} from "../storage";

export const ACCOUNT_NICKNAME_MAX_LENGTH = 24;
export const ACCOUNT_SIGNATURE_MAX_LENGTH = 60;
export const AVATAR_SIZE = 512;
export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
export const MAX_AVATAR_SIDE = 4096;
export const MAX_AVATAR_PIXELS = 16_000_000;
export const MAX_AVATAR_OUTPUT_BYTES = 512 * 1024;

const ACTIVE_ACCOUNT = "status = 'active' AND is_active = 1";
export type AccountProfileDTO = PublicAccountProfileDto;
export interface OwnerAccountProfile {
  readonly profile: AccountProfileDTO | null;
  readonly version: number;
}

const boundedText = (max: number, multiline = false) =>
  z
    .string()
    .trim()
    .refine(
      (s) =>
        Array.from(s).length <= max &&
        !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(s) &&
        (multiline || (!/[\r\n\t]/u.test(s) && !DISALLOWED_NAME_CHAR_RE.test(s))),
    );
const accountInput = z.strictObject({
  nickname: z
    .string()
    .trim()
    .refine((value) => isValidDisplayName(value, ACCOUNT_NICKNAME_MAX_LENGTH)),
  signature: boundedText(ACCOUNT_SIGNATURE_MAX_LENGTH),
  expectedVersion: z.number().int().nonnegative(),
  bio: boundedText(800, true).optional(),
  defaultMarkPublic: z.boolean().optional(),
  hiddenPenSlugs: z.array(z.string().min(1).max(200)).max(200).optional(),
  askbox: z
    .strictObject({
      penSlug: z.string().min(1).max(200).nullable(),
      enabled: z.boolean(),
      allowAnonymous: z.boolean(),
    })
    .optional(),
});
export type AccountProfileInput = z.infer<typeof accountInput>;
export function parseAccountProfileInput(value: unknown): AccountProfileInput | null {
  const parsed = accountInput.safeParse(value);
  return parsed.success ? parsed.data : null;
}
export type AccountProfileWriteResult =
  | { readonly ok: true; readonly profile: AccountProfileDTO; readonly version: number }
  | {
      readonly ok: false;
      readonly code: "not_found" | "inactive" | "version_conflict" | "invalid_input";
      readonly status: number;
    };

export type AvatarWriteResult =
  | { readonly ok: true; readonly profile: AccountProfileDTO; readonly version: number }
  | {
      readonly ok: false;
      readonly code: "not_found" | "inactive" | "profile_not_published" | "version_conflict";
      readonly status: number;
    };

export class AccountAvatarValidationError extends Error {
  readonly code: "avatar_invalid" | "avatar_too_large" | "avatar_unsupported";
  readonly status: 400 | 413;

  constructor(code: AccountAvatarValidationError["code"], status: 400 | 413) {
    super(code);
    this.name = "AccountAvatarValidationError";
    this.code = code;
    this.status = status;
  }
}

type ProfileRow = Record<string, unknown>;

const OWNER_COLUMNS = `public_profile_slug, profile_nickname, profile_signature,
  profile_avatar_key, profile_version`;

function text(row: ProfileRow, column: string): string {
  const value = row[column];
  return typeof value === "string" ? value : "";
}

function versionOf(row: ProfileRow): number {
  const value = Number(row["profile_version"] ?? 0);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function toDto(row: ProfileRow): AccountProfileDTO | null {
  const slug = text(row, "public_profile_slug");
  if (!PUBLIC_SLUG.test(slug)) return null;
  const avatarKey = text(row, "profile_avatar_key");
  return {
    slug,
    nickname: text(row, "profile_nickname"),
    signature: text(row, "profile_signature"),
    avatarUrl: publicAvatarUrl(slug, avatarKey),
  };
}

async function readOwnerRow(client: LibsqlClient, userId: string): Promise<ProfileRow | null> {
  const result = await client.execute({
    sql: `SELECT ${OWNER_COLUMNS} FROM users
           WHERE id = ? AND ${ACTIVE_ACCOUNT} LIMIT 1`,
    args: [userId],
  });
  return (result.rows[0] as ProfileRow | undefined) ?? null;
}

/** Owner view: the active account and its optimistic concurrency version. */
export async function getOwnerAccountProfile(
  client: LibsqlClient,
  userId: string,
): Promise<OwnerAccountProfile> {
  const row = await readOwnerRow(client, userId);
  if (!row) return { profile: null, version: 0 };
  return { profile: toDto(row), version: versionOf(row) };
}

/** Public view: only active accounts with a published profile slug. */
export async function getPublicAccountProfile(
  client: LibsqlClient,
  slug: string,
): Promise<AccountProfileDTO | null> {
  if (!PUBLIC_SLUG.test(slug)) return null;
  const result = await client.execute({
    sql: `SELECT public_profile_slug, profile_nickname, profile_signature,
                 profile_avatar_key, profile_version
            FROM users
           WHERE public_profile_slug = ? AND ${ACTIVE_ACCOUNT}
           LIMIT 1`,
    args: [slug],
  });
  const row = (result.rows[0] as ProfileRow | undefined) ?? null;
  return row === null ? null : toDto(row);
}

/**
 * Resolves the current active account's avatar key. The caller passes only the
 * public slug; a stale/foreign key can never be requested directly.
 */
export async function getPublicAccountAvatarKey(
  client: LibsqlClient,
  slug: string,
): Promise<string | null> {
  if (!PUBLIC_SLUG.test(slug)) return null;
  const result = await client.execute({
    sql: `SELECT profile_avatar_key FROM users
           WHERE public_profile_slug = ? AND ${ACTIVE_ACCOUNT} LIMIT 1`,
    args: [slug],
  });
  const raw = result.rows[0]?.["profile_avatar_key"];
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    return assertSafeKey(raw);
  } catch {
    return null;
  }
}

export async function getProfileSettings(client: LibsqlClient, userId: string) {
  const user = (
    await client.execute({
      sql: `SELECT ${OWNER_COLUMNS},profile_bio_markdown,profile_hidden_author_ids_json,
 default_mark_public,askbox_author_id,askbox_enabled,askbox_anonymous FROM users WHERE id=? AND ${ACTIVE_ACCOUNT}`,
      args: [userId],
    })
  ).rows[0];
  if (!user) return null;
  const profile = toDto(user);
  if (!profile) return null;
  const rows = (
    await client.execute({
      sql: `SELECT id,slug,display_name,askbox_enabled,askbox_allow_anonymous
 FROM authors WHERE claimed_by_user_id=? ORDER BY created_at,id`,
      args: [userId],
    })
  ).rows;
  const hidden = hiddenIds(user["profile_hidden_author_ids_json"]);
  const selected = rows.find((r) => r["id"] === user["askbox_author_id"]) ?? rows[0];
  return {
    profile,
    version: versionOf(user),
    bio: text(user, "profile_bio_markdown"),
    defaultMarkPublic: user["default_mark_public"] === 1,
    pens: rows.map((r) => ({
      slug: text(r, "slug"),
      name: text(r, "display_name"),
      shown: hidden !== null && !hidden.has(text(r, "id")),
    })),
    askbox: {
      penSlug: selected ? text(selected, "slug") : null,
      enabled: user["askbox_enabled"] === 1,
      allowAnonymous: user["askbox_anonymous"] === 1,
    },
  };
}
export async function updateOwnerAccountProfile(
  client: LibsqlClient,
  userId: string,
  input: AccountProfileInput,
): Promise<AccountProfileWriteResult> {
  const parsed = parseAccountProfileInput(input);
  const invalid = { ok: false, code: "invalid_input", status: 400 } as const;
  if (!parsed) return invalid;
  const result = await withWriteTransaction(client, async (tx) => {
    const row = (
      await tx.execute({
        sql: `SELECT ${OWNER_COLUMNS},status,is_active FROM users WHERE id=?`,
        args: [userId],
      })
    ).rows[0];
    if (!row) return { ok: false, code: "not_found", status: 404 } as const;
    if (row["status"] !== "active" || row["is_active"] !== 1)
      return { ok: false, code: "inactive", status: 403 } as const;
    if (versionOf(row) !== parsed.expectedVersion)
      return { ok: false, code: "version_conflict", status: 409 } as const;
    const pens = (
      await tx.execute({
        sql: "SELECT id,slug FROM authors WHERE claimed_by_user_id=?",
        args: [userId],
      })
    ).rows;
    const ids = new Map(pens.map((pen) => [text(pen, "slug"), text(pen, "id")]));
    const mappedHidden = parsed.hiddenPenSlugs?.map((pen) => ids.get(pen));
    if (mappedHidden?.includes(undefined)) return invalid;
    const hidden = mappedHidden ? [...new Set(mappedHidden as string[])] : undefined;
    const box = parsed.askbox;
    const target = box?.penSlug ? ids.get(box.penSlug) : null;
    if (box && !target && (box.enabled || pens.length > 0 || box.penSlug !== null)) return invalid;
    const updated = (
      await tx.execute({
        sql: `UPDATE users SET profile_nickname=?,profile_signature=?,
 profile_bio_markdown=coalesce(?,profile_bio_markdown),profile_hidden_author_ids_json=coalesce(?,profile_hidden_author_ids_json),
 default_mark_public=coalesce(?,default_mark_public),askbox_author_id=coalesce(?,askbox_author_id),askbox_enabled=coalesce(?,askbox_enabled),askbox_anonymous=coalesce(?,askbox_anonymous),
 profile_version=profile_version+1 WHERE id=? AND profile_version=? AND ${ACTIVE_ACCOUNT}
 RETURNING ${OWNER_COLUMNS}`,
        args: [
          parsed.nickname,
          parsed.signature,
          parsed.bio ?? null,
          hidden ? JSON.stringify(hidden) : null,
          parsed.defaultMarkPublic === undefined ? null : Number(parsed.defaultMarkPublic),
          target ?? null,
          box ? Number(box.enabled) : null,
          box ? Number(box.allowAnonymous) : null,
          userId,
          parsed.expectedVersion,
        ],
      })
    ).rows[0];
    if (!updated) return { ok: false, code: "version_conflict", status: 409 } as const;
    if (box && target)
      await tx.execute({
        sql: `UPDATE authors SET askbox_enabled=?,askbox_allow_anonymous=?
 WHERE claimed_by_user_id=?`,
        args: [Number(box.enabled), Number(box.allowAnonymous), userId],
      });
    const dto = toDto(updated);
    if (!dto) return { ok: false, code: "not_found", status: 404 } as const;
    await mergePendingTagsInTransaction(tx, [
      cacheTag.publicProfiles(),
      cacheTag.user(userId),
      cacheTag.salon("folios"),
    ]);
    return { ok: true, profile: dto, version: versionOf(updated) } as const;
  });
  if (result.ok) await invalidatePublicProfiles(userId);
  return result;
}

function detectAvatarFormat(bytes: Uint8Array): "jpeg" | "png" | "webp" | "gif" | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "webp";
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "gif";
  }
  return null;
}

/**
 * Fully decodes a bounded JPEG/PNG/WebP, rejects extra frames and unsafe pixel
 * counts, then produces a 512×512 WebP. Sharp's metadata is not copied, so EXIF,
 * XMP and textual chunks do not reach storage.
 */
export async function processAvatarImage(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.length === 0) throw new AccountAvatarValidationError("avatar_invalid", 400);
  if (bytes.length > MAX_AVATAR_BYTES) {
    throw new AccountAvatarValidationError("avatar_too_large", 413);
  }
  const format = detectAvatarFormat(bytes);
  if (format === null) throw new AccountAvatarValidationError("avatar_unsupported", 400);
  if (format === "gif") throw new AccountAvatarValidationError("avatar_unsupported", 400);

  let meta: Metadata;
  try {
    // Metadata reads the header only; the manual dimension check below turns an
    // oversized image into the documented 413 instead of an opaque decode error.
    meta = await sharp(Buffer.from(bytes), {
      limitInputPixels: false,
      failOn: "error",
    }).metadata();
  } catch {
    throw new AccountAvatarValidationError("avatar_invalid", 400);
  }
  if (meta.format !== format) throw new AccountAvatarValidationError("avatar_invalid", 400);
  if ((meta.pages ?? 1) > 1) {
    throw new AccountAvatarValidationError("avatar_unsupported", 400);
  }
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (
    width <= 0 ||
    height <= 0 ||
    width > MAX_AVATAR_SIDE ||
    height > MAX_AVATAR_SIDE ||
    width * height > MAX_AVATAR_PIXELS
  ) {
    throw new AccountAvatarValidationError("avatar_too_large", 413);
  }

  let output: Buffer;
  try {
    output = await sharp(Buffer.from(bytes), {
      limitInputPixels: MAX_AVATAR_PIXELS,
      failOn: "error",
    })
      .rotate()
      .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: "cover", position: "centre" })
      .toColourspace("srgb")
      .webp({ quality: 82, effort: 4 })
      .toBuffer();
  } catch {
    throw new AccountAvatarValidationError("avatar_invalid", 400);
  }
  if (output.length === 0 || output.length > MAX_AVATAR_OUTPUT_BYTES) {
    throw new AccountAvatarValidationError("avatar_too_large", 413);
  }
  return new Uint8Array(output);
}

async function safeDelete(storage: StorageProvider, key: string): Promise<void> {
  try {
    await storage.deleteObject("media", key);
  } catch {
    // Best effort only: a stale orphan must never fail the user's active save.
  }
}

/**
 * Replaces the avatar through storage + CAS. Only the key stored by *this*
 * request is removed on failure; an old object is deleted only after the CAS
 * commit, so a failed upload can never blank a concurrent avatar.
 */
export async function updateAccountAvatar(
  client: LibsqlClient,
  userId: string,
  bytes: Uint8Array | null,
  expectedVersion: number,
  storage?: StorageProvider,
): Promise<AvatarWriteResult> {
  const current = await client.execute({
    sql: `SELECT public_profile_slug, profile_avatar_key, profile_version
            FROM users WHERE id = ? AND ${ACTIVE_ACCOUNT} LIMIT 1`,
    args: [userId],
  });
  const row = (current.rows[0] as ProfileRow | undefined) ?? null;
  if (!row) return { ok: false, code: "not_found", status: 404 };
  if (text(row, "public_profile_slug").length === 0) {
    return { ok: false, code: "profile_not_published", status: 400 };
  }
  if (versionOf(row) !== expectedVersion) {
    return { ok: false, code: "version_conflict", status: 409 };
  }

  const optimized = bytes === null ? null : await processAvatarImage(bytes);
  const provider = storage ?? getStorageProvider();
  const oldKey = text(row, "profile_avatar_key");
  const key = optimized
    ? `avatars/${createHash("sha256").update(optimized).digest("hex")}/512/${randomMediaFileName("webp")}`
    : null;
  const staged: string[] = [];
  try {
    if (optimized && key) {
      for (const size of AVATAR_SIZES) {
        const data =
          size === 512
            ? optimized
            : await sharp(optimized).resize(size, size).webp({ quality: 86 }).toBuffer();
        const stored = await provider.putObject("media", variantKey(key, size)!, data, {
          contentType: "image/webp",
          contentLength: data.byteLength,
        });
        staged.push(stored.key);
      }
    }
    const updated = await withWriteTransaction(client, async (tx) => {
      const row = (
        await tx.execute({
          sql: `UPDATE users SET profile_avatar_key=?,profile_version=profile_version+1
 WHERE id=? AND profile_version=? AND ${ACTIVE_ACCOUNT} AND public_profile_slug IS NOT NULL
 RETURNING ${OWNER_COLUMNS}`,
          args: [key, userId, expectedVersion],
        })
      ).rows[0];
      if (!row) return null;
      await mergePendingTagsInTransaction(tx, [
        cacheTag.publicProfiles(),
        cacheTag.user(userId),
        cacheTag.salon("folios"),
      ]);
      return row;
    });
    if (!updated) {
      await Promise.all(staged.map((k) => safeDelete(provider, k)));
      return { ok: false, code: "version_conflict", status: 409 };
    }
    const dto = toDto(updated);
    if (!dto) {
      await Promise.all(staged.map((k) => safeDelete(provider, k)));
      return { ok: false, code: "profile_not_published", status: 409 };
    }
    if (oldKey && oldKey !== key) {
      for (const size of AVATAR_SIZES) {
        const obsolete = variantKey(oldKey, size);
        if (obsolete) await safeDelete(provider, obsolete);
      }
    }
    await invalidatePublicProfiles(userId);
    return { ok: true, profile: dto, version: versionOf(updated) };
  } catch (error) {
    await Promise.all(staged.map((k) => safeDelete(provider, k)));
    throw error;
  }
}
