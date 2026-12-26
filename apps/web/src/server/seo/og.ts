/**
 * 09 §3 R3 — OG request resolution + presentation model.
 *
 * Public = a `works` row with `visibility='published'` (allow_robots_index is
 * irrelevant for the image itself), or any existing event/author page (those
 * have no private state). Everything else — sealed, draft, members-only,
 * unknown type, missing row — yields the generic sheet, which must never leak a
 * title or a reason and is always paired with `withPrivateNoStore()`.
 */
import { createHash } from "node:crypto";

import { FOUNDED_YEAR } from "@powlshaw/contracts";

import type { LibsqlClient } from "../../../../../packages/db/src/client";

export type OgResourceType = "work" | "event" | "author";
export type OgResolutionKind = "public" | "private" | "missing";

export interface OgParams {
  readonly type?: string | undefined;
  readonly slug?: string | undefined;
  readonly id?: string | undefined;
}

export interface OgResolution {
  readonly kind: OgResolutionKind;
  readonly type: OgResourceType | null;
  readonly slug: string | null;
  readonly title: string | null;
  readonly subtitle: string | null;
  /** Stable hash callers append as `?v=` for immutable CDN caching. */
  readonly cacheKey: string | null;
}

export interface OgModel {
  readonly kind: "public" | "private";
  readonly eyebrowLatin: string;
  readonly eyebrowCjk: string;
  readonly title: string | null;
  readonly subtitle: string | null;
  readonly footerLeft: string;
  readonly footerRight: string;
  readonly sealText: string;
  readonly background: string;
  readonly ink: string;
  readonly muted: string;
  readonly accent: string;
  readonly ruleWidth: number;
  readonly width: number;
  readonly height: number;
  readonly quotes: boolean;
  readonly ariaLabel: string;
}

export const OG_CACHE_CONTROL_PUBLIC = "public, s-maxage=86400, stale-while-revalidate=604800";
export const OG_BACKGROUND = "#F9F8F5";
export const OG_INK = "#22201D";
export const OG_MUTED = "#5F5B55";
export const OG_ACCENT = "#9E3E37";
export const OG_EYEBROW_LATIN = "POWLSHAW";
export const OG_EYEBROW_CJK = "破晓";
export const OG_SEAL_TEXT = "破";
export const OG_FOOTER_RIGHT = "破晓 · 文学档案";
export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;
export const OG_TITLE_MAX_CHARS = 40;
export const OG_SUBTITLE_MAX_CHARS = 44;

/** 1×1 transparent PNG; the last-resort body when even the generic sheet fails. */
export const OG_FALLBACK_PNG: Uint8Array = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

function clip(text: string, max: number): string {
  const chars = Array.from(text.replace(/\s+/gu, " ").trim());
  if (chars.length <= max) return chars.join("");
  return `${chars.slice(0, max - 1).join("")}…`;
}

function readParam(params: OgParams, key: "type" | "slug" | "id"): string | null {
  const value = params[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeType(value: string | null): OgResourceType | null {
  if (value === "work" || value === "event" || value === "author") return value;
  return null;
}

function hashCacheKey(type: OgResourceType, slug: string, title: string): string {
  return createHash("sha256")
    .update(`${type}\u0000${slug}\u0000${title}`)
    .digest("hex")
    .slice(0, 16);
}

/** Reads a plain `Record` (route params) or a `URLSearchParams`. */
export function ogParamsFromSearch(search: URLSearchParams | Record<string, unknown>): OgParams {
  const read = (key: string): string | undefined => {
    if (search instanceof URLSearchParams) return search.get(key) ?? undefined;
    const value = search[key];
    if (typeof value === "string") return value;
    if (Array.isArray(value)) {
      const first = value.find((item) => typeof item === "string" && item.trim().length > 0);
      return typeof first === "string" ? first : undefined;
    }
    return undefined;
  };
  return { type: read("type"), slug: read("slug"), id: read("id") };
}

export function buildOgModel(
  kind: "public" | "private" | "missing",
  title?: string | null,
  subtitle?: string | null,
): OgModel {
  const publicSheet = kind === "public" && typeof title === "string" && title.length > 0;
  return {
    kind: publicSheet ? "public" : "private",
    eyebrowLatin: OG_EYEBROW_LATIN,
    eyebrowCjk: OG_EYEBROW_CJK,
    title: publicSheet ? clip(title, OG_TITLE_MAX_CHARS) : null,
    subtitle:
      publicSheet && typeof subtitle === "string" && subtitle.length > 0
        ? clip(subtitle, OG_SUBTITLE_MAX_CHARS)
        : null,
    footerLeft: `${OG_EYEBROW_LATIN} · EST. ${FOUNDED_YEAR}`,
    footerRight: OG_FOOTER_RIGHT,
    sealText: OG_SEAL_TEXT,
    background: OG_BACKGROUND,
    ink: OG_INK,
    muted: OG_MUTED,
    accent: OG_ACCENT,
    ruleWidth: 4,
    width: OG_WIDTH,
    height: OG_HEIGHT,
    quotes: publicSheet,
    ariaLabel: publicSheet
      ? `${OG_EYEBROW_CJK} · ${clip(title ?? "", OG_TITLE_MAX_CHARS)}`
      : `${OG_EYEBROW_CJK} · 未公开书页`,
  };
}

async function resolveWork(
  client: LibsqlClient,
  slug: string,
): Promise<{ kind: OgResolutionKind; title: string | null; subtitle: string | null }> {
  const result = await client.execute({
    sql: "SELECT title, subtitle_hook, visibility FROM works WHERE slug = ? LIMIT 1",
    args: [slug],
  });
  const row = result.rows[0];
  if (row === undefined) return { kind: "missing", title: null, subtitle: null };
  // Sealed / members-only / draft rows exist but must look identical to missing.
  if (row["visibility"] !== "published") return { kind: "private", title: null, subtitle: null };
  return {
    kind: "public",
    title: typeof row["title"] === "string" ? row["title"] : null,
    subtitle: typeof row["subtitle_hook"] === "string" ? row["subtitle_hook"] : null,
  };
}

async function resolveEvent(
  client: LibsqlClient,
  slug: string,
): Promise<{ kind: OgResolutionKind; title: string | null; subtitle: string | null }> {
  const result = await client.execute({
    sql: "SELECT title FROM events WHERE slug = ? AND taken_down_at IS NULL LIMIT 1",
    args: [slug],
  });
  const row = result.rows[0];
  if (row === undefined) return { kind: "missing", title: null, subtitle: null };
  return {
    kind: "public",
    title: typeof row["title"] === "string" ? row["title"] : null,
    subtitle: null,
  };
}

async function resolveAuthor(
  client: LibsqlClient,
  slug: string,
): Promise<{ kind: OgResolutionKind; title: string | null; subtitle: string | null }> {
  const result = await client.execute({
    sql: "SELECT display_name, bio_markdown FROM authors WHERE slug = ? LIMIT 1",
    args: [slug],
  });
  const row = result.rows[0];
  if (row === undefined) return { kind: "missing", title: null, subtitle: null };
  const bio = typeof row["bio_markdown"] === "string" ? row["bio_markdown"] : "";
  return {
    kind: "public",
    title: typeof row["display_name"] === "string" ? row["display_name"] : null,
    subtitle: bio.length > 0 ? bio : null,
  };
}

export async function resolveOgRequest(
  client: LibsqlClient,
  params: OgParams,
): Promise<OgResolution> {
  const type = normalizeType(readParam(params, "type"));
  const slug = readParam(params, "slug") ?? readParam(params, "id");
  if (type === null || slug === null) {
    return { kind: "missing", type, slug, title: null, subtitle: null, cacheKey: null };
  }

  try {
    const resolved =
      type === "work"
        ? await resolveWork(client, slug)
        : type === "event"
          ? await resolveEvent(client, slug)
          : await resolveAuthor(client, slug);
    if (resolved.kind !== "public" || resolved.title === null) {
      return {
        kind: resolved.kind === "private" ? "private" : "missing",
        type,
        slug,
        title: null,
        subtitle: null,
        cacheKey: null,
      };
    }
    return {
      kind: "public",
      type,
      slug,
      title: resolved.title,
      subtitle: resolved.subtitle,
      cacheKey: hashCacheKey(type, slug, resolved.title),
    };
  } catch {
    // A broken DB must not turn into a 500; the generic sheet is the contract.
    return { kind: "missing", type, slug, title: null, subtitle: null, cacheKey: null };
  }
}
