import { z } from "zod";

/**
 * Stateless `#room=<base64url>` codec for `/wander` pure-text white-cube Empty Room (`09 §2.3`, `09 §3 R1`, `D74`).
 * - Encodes site quotes exclusively by public reference (`workSlug` + optional `sourceKind`/`chapterSlug`/`refId` + offsets);
 * - Encodes user handwritten notes as bounded plain text (never HTML, escaped on render);
 * - Strictly enforces `<= 2000` characters total `#room=...` hash length and rejects ULIDs / private IDs / Bidi & control chars.
 */

export const EMPTY_ROOM_HASH_PREFIX = "#room=" as const;
export const EMPTY_ROOM_MAX_HASH_LENGTH = 2000 as const;
export const EMPTY_ROOM_MAX_BLOCKS = 24 as const;
export const EMPTY_ROOM_MAX_LINKS = 32 as const;
export const EMPTY_ROOM_MAX_USER_NOTE_CHARS = 140 as const;

export const EMPTY_ROOM_MATERIALS = ["bare", "sheet", "frame"] as const;
export type EmptyRoomMaterial = (typeof EMPTY_ROOM_MATERIALS)[number];

export const EMPTY_ROOM_TEXT_SCALES = ["note", "body", "pull"] as const;
export type EmptyRoomTextScale = (typeof EMPTY_ROOM_TEXT_SCALES)[number];

export const EMPTY_ROOM_INK_TONES = ["primary", "muted"] as const;
export type EmptyRoomInkTone = (typeof EMPTY_ROOM_INK_TONES)[number];

export const EMPTY_ROOM_ORIENTATIONS = ["horizontal", "vertical"] as const;
export type EmptyRoomOrientation = (typeof EMPTY_ROOM_ORIENTATIONS)[number];

export const EMPTY_ROOM_QUOTE_SOURCE_KINDS = [
  "work_quote",
  "review_quote",
  "reading_quote",
] as const;
export type EmptyRoomQuoteSourceKind = (typeof EMPTY_ROOM_QUOTE_SOURCE_KINDS)[number];

const ulidPattern = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i;
const forbiddenObjectKeys = new Set(["__proto__", "constructor", "prototype"]);

const publicSlugSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9-]+$/)
  .refine((slug) => !ulidPattern.test(slug), "ULID slugs are forbidden in public room links");

const blockIdSchema = z
  .string()
  .min(1)
  .max(16)
  .regex(/^[a-zA-Z0-9_-]+$/)
  .refine((id) => !forbiddenObjectKeys.has(id), "Prototype-reserved block ids are forbidden");

const hasForbiddenChars = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    // C0 controls (except LF), DEL, C1 controls, and Unicode Bidi override/isolate controls.
    if (
      (code >= 0x00 && code <= 0x1f && code !== 0x0a) ||
      (code >= 0x7f && code <= 0x9f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      return true;
    }
  }
  return false;
};

const baseBlockFields = {
  id: blockIdSchema,
  /** Logical coordinate on 1000×750 (4:3) postcard canvas (`09 §2.3`, `D74`). */
  x: z.number().int().min(0).max(1000),
  y: z.number().int().min(0).max(750),
  material: z.enum(EMPTY_ROOM_MATERIALS),
  scale: z.enum(EMPTY_ROOM_TEXT_SCALES),
  ink: z.enum(EMPTY_ROOM_INK_TONES),
  orientation: z.enum(EMPTY_ROOM_ORIENTATIONS),
  rotation: z.number().int().min(-180).max(180),
  pinned: z.boolean(),
  layout: z
    .object({
      wrap: z.number().int().min(4).max(40),
      size: z.number().int().min(50).max(200),
      leading: z.number().int().min(100).max(250),
      tracking: z.number().int().min(0).max(50),
      align: z.enum(["start", "center", "end"]),
    })
    .optional(),
};

export const emptyRoomQuoteRefBlockSchema = z
  .object({
    ...baseBlockFields,
    kind: z.literal("quote_ref"),
    sourceKind: z.enum(EMPTY_ROOM_QUOTE_SOURCE_KINDS).optional(),
    // Published works use Unicode title slugs. Keep chapter references on their existing format.
    workSlug: z
      .string()
      .max(80)
      .regex(/^[\p{L}\p{N}][\p{L}\p{N}-]*$/u)
      .refine((slug) => !ulidPattern.test(slug), "ULID slugs are forbidden in public room links"),
    chapterSlug: publicSlugSchema.optional(),
    contentRevision: z.number().int().nonnegative().optional(),
    textVersion: z.number().int().nonnegative().optional(),
    refId: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-zA-Z0-9_-]+$/)
      .refine((id) => !ulidPattern.test(id), "ULIDs are forbidden in public room links")
      .optional(),
    paragraphIndex: z.number().int().min(0).max(100_000),
    offsetStart: z.number().int().min(0).max(100_000),
    offsetEnd: z.number().int().min(1).max(100_000),
  })
  .refine((val) => val.offsetEnd > val.offsetStart, {
    message: "offsetEnd must be greater than offsetStart",
    path: ["offsetEnd"],
  });

export const emptyRoomUserNoteBlockSchema = z.object({
  ...baseBlockFields,
  kind: z.literal("user_note"),
  text: z
    .string()
    .transform((raw) => raw.replace(/\r\n?/g, "\n").trim())
    .refine(
      (text) =>
        text.length > 0 &&
        Array.from(text).length <= EMPTY_ROOM_MAX_USER_NOTE_CHARS &&
        !hasForbiddenChars(text),
      `User note must be plain text 1..${EMPTY_ROOM_MAX_USER_NOTE_CHARS} chars without control/bidi characters`,
    ),
});

export const emptyRoomBlockSchema = z.discriminatedUnion("kind", [
  emptyRoomQuoteRefBlockSchema,
  emptyRoomUserNoteBlockSchema,
]);
export type EmptyRoomBlock = z.output<typeof emptyRoomBlockSchema>;

export const emptyRoomStateSchema = z
  .object({
    v: z.literal(1),
    showGrid: z.boolean(),
    blocks: z.array(emptyRoomBlockSchema).max(EMPTY_ROOM_MAX_BLOCKS),
    links: z.array(z.tuple([blockIdSchema, blockIdSchema])).max(EMPTY_ROOM_MAX_LINKS),
  })
  .superRefine((state, ctx) => {
    const ids = new Set<string>();
    for (let i = 0; i < state.blocks.length; i += 1) {
      const id = state.blocks[i]?.id;
      if (!id) continue;
      if (ids.has(id)) {
        ctx.addIssue({
          code: "custom",
          path: ["blocks", i, "id"],
          message: `Duplicate block id: ${id}`,
        });
      }
      ids.add(id);
    }
    for (let i = 0; i < state.links.length; i += 1) {
      const pair = state.links[i];
      if (!pair) continue;
      const [from, to] = pair;
      if (from === to || !ids.has(from) || !ids.has(to)) {
        ctx.addIssue({
          code: "custom",
          path: ["links", i],
          message: "Links must reference two distinct existing block ids",
        });
      }
    }
  });
export type EmptyRoomState = z.output<typeof emptyRoomStateSchema>;

function utf8ToBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToUtf8(encoded: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  const padded =
    encoded.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (encoded.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export type EncodeEmptyRoomResult =
  | { readonly ok: true; readonly hash: string; readonly length: number }
  | {
      readonly ok: false;
      readonly reason: "invalid_state" | "hash_too_long";
      readonly length?: number;
    };

export function encodeEmptyRoomHash(state: EmptyRoomState): EncodeEmptyRoomResult {
  const parsed = emptyRoomStateSchema.safeParse(state);
  if (!parsed.success) {
    return { ok: false, reason: "invalid_state" };
  }
  const hash = `${EMPTY_ROOM_HASH_PREFIX}${utf8ToBase64Url(JSON.stringify(parsed.data))}`;
  if (hash.length > EMPTY_ROOM_MAX_HASH_LENGTH) {
    return { ok: false, reason: "hash_too_long", length: hash.length };
  }
  return { ok: true, hash, length: hash.length };
}

export type DecodeEmptyRoomResult =
  | { readonly ok: true; readonly state: EmptyRoomState }
  | {
      readonly ok: false;
      readonly reason: "empty" | "hash_too_long" | "malformed_encoding" | "invalid_state";
    };

export function decodeEmptyRoomHash(rawHash: string): DecodeEmptyRoomResult {
  const trimmed = rawHash.trim();
  if (trimmed.length === 0) return { ok: false, reason: "empty" };
  const payload = trimmed.startsWith(EMPTY_ROOM_HASH_PREFIX)
    ? trimmed.slice(EMPTY_ROOM_HASH_PREFIX.length)
    : trimmed;
  if (payload.length === 0) return { ok: false, reason: "empty" };
  if (EMPTY_ROOM_HASH_PREFIX.length + payload.length > EMPTY_ROOM_MAX_HASH_LENGTH) {
    return { ok: false, reason: "hash_too_long" };
  }

  const decoded = base64UrlToUtf8(payload);
  if (decoded === null) return { ok: false, reason: "malformed_encoding" };

  let json: unknown;
  try {
    json = JSON.parse(decoded) as unknown;
  } catch {
    return { ok: false, reason: "malformed_encoding" };
  }
  const parsed = emptyRoomStateSchema.safeParse(json);
  if (!parsed.success) return { ok: false, reason: "invalid_state" };
  return { ok: true, state: parsed.data };
}
