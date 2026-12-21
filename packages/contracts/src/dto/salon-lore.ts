import type { SalonChannel, SalonPostRow, SalonReplyRow } from "../entities/salon-lore.ts";
import type { PublicAccountBadgeDto } from "./identity.ts";

/**
 * Public DTOs for `08` Salon (`NOTES` / `THREADS`).
 * Note: Lore DTOs were retired from the active V6.0 contract surface per `D73` (`deferred/lab-deferred.md`).
 */

const ulidPattern = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i;

function isSafePublicSlug(slug: string): boolean {
  return slug.length > 0 && !ulidPattern.test(slug);
}

export interface PublicSalonQuoteDto {
  slug: string;
  title: string;
  quoteText: string;
  authorDisplayName: string;
  chapterIndex?: number;
}

/** Current source and attributed quote from a server-side join, not a decoded storage snapshot. */
export interface PublicSalonQuoteSource extends PublicSalonQuoteDto {
  workId: string;
  visibility: "published";
  isRevealed: true;
}

/**
 * Public site-work micro-card embedded automatically in `THREADS` when 1 work is referenced (`08 §3.1`, `08 §4 R1`).
 */
export interface SalonWorkMicroCardDto {
  readonly slug: string;
  readonly title: string;
  readonly bylineText: string;
  readonly doneCount: number;
  readonly wishCount: number;
  readonly memoCount: number;
}

export interface PublicSalonPostDto {
  channel: SalonChannel;
  prefixTag: SalonPostRow["prefix_tag"];
  proposalStatus: SalonPostRow["proposal_status"];
  title: string | null;
  displayName: string;
  readonly publicProfile?: PublicAccountBadgeDto;
  postedOn: string;
  bodyHtml: string | null;
  quote: PublicSalonQuoteDto | null;
  referencedWorks: readonly SalonWorkMicroCardDto[];
  /** Optional per-work editorial note keyed by public work slug (never exposes internal work_id). */
  collectionNotes?: Readonly<Record<string, string>>;
  isPinned: boolean;
  isCollapsed: boolean;
  isDeleted: boolean;
  wasEdited: boolean;
  repliesCount: number;
}

function requiresVerifiedQuoteSource(row: SalonPostRow): boolean {
  return row.source_work_id !== null || row.source_ref_json !== null || row.prefix_tag === "摘句";
}

function isPublicSalonPost(row: SalonPostRow, source?: PublicSalonQuoteSource): boolean {
  if (row.visibility !== "public") return false;
  if (!requiresVerifiedQuoteSource(row)) return true;
  return (
    source !== undefined &&
    row.source_work_id !== null &&
    row.source_work_id === source.workId &&
    source.visibility === "published" &&
    source.isRevealed === true &&
    isSafePublicSlug(source.slug)
  );
}

export function toPublicSalonPostDto(
  row: SalonPostRow,
  source?: PublicSalonQuoteSource,
  referencedWorks: readonly SalonWorkMicroCardDto[] = [],
  collectionNotes?: Readonly<Record<string, string>>,
): PublicSalonPostDto | null {
  if (!isPublicSalonPost(row, source)) return null;

  const isDeleted = row.deleted_at !== null;
  const isCollapsed = row.is_collapsed === 1;
  const hideBody = isDeleted || isCollapsed;
  const isLegacyQuotePost = row.prefix_tag === "摘句";
  let quote: PublicSalonQuoteDto | null = null;
  if (!hideBody && requiresVerifiedQuoteSource(row) && source !== undefined) {
    quote = {
      slug: source.slug,
      title: source.title,
      quoteText: source.quoteText,
      authorDisplayName: source.authorDisplayName,
    };
    if (source.chapterIndex !== undefined) quote.chapterIndex = source.chapterIndex;
  }

  return {
    channel: row.channel,
    prefixTag: row.prefix_tag,
    proposalStatus: row.prefix_tag === "提案" ? row.proposal_status : null,
    title: hideBody ? null : row.title,
    displayName: row.display_name,
    postedOn: row.created_at.slice(0, 10),
    bodyHtml: hideBody || isLegacyQuotePost ? null : row.body_html,
    quote,
    referencedWorks: hideBody ? [] : referencedWorks.filter((card) => isSafePublicSlug(card.slug)),
    ...(hideBody || !collectionNotes || Object.keys(collectionNotes).length === 0
      ? {}
      : { collectionNotes }),
    isPinned: row.is_pinned === 1,
    isCollapsed,
    isDeleted,
    wasEdited: row.updated_at !== null,
    repliesCount: row.replies_count,
  };
}

export interface PublicSalonReplyDto {
  displayName: string;
  readonly publicProfile?: PublicAccountBadgeDto;
  contentHtml: string;
}

export function toPublicSalonReplyDto(
  row: SalonReplyRow,
  post: SalonPostRow,
  source?: PublicSalonQuoteSource,
): PublicSalonReplyDto | null {
  if (row.post_id !== post.id || !isPublicSalonPost(post, source) || post.is_collapsed === 1) {
    return null;
  }
  return { displayName: row.display_name, contentHtml: row.content_html };
}
