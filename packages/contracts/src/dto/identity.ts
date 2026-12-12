import type { AuthorRow } from "../entities/identity";

export interface PublicAccountBadgeDto {
  readonly slug: string;
  readonly nickname: string;
  readonly avatarUrl: string | null;
}

export interface PublicAccountProfileDto extends PublicAccountBadgeDto {
  readonly signature: string;
}

export interface PublicAuthorLinkDto {
  slug: string;
  displayName: string;
  /** Present only when the active account has publicly linked this pen name. */
  readonly profileSlug?: string;
  readonly avatarUrl?: string | null;
}

export interface PublicAuthorDto extends PublicAuthorLinkDto {
  bioMarkdown: string;
  allowRobotsIndex: boolean;
  askboxEnabled: boolean;
  askboxAllowAnonymous: boolean;
}

export function toPublicAuthorLinkDto(author: AuthorRow): PublicAuthorLinkDto {
  return { slug: author.slug, displayName: author.display_name };
}

export function toPublicAuthorDto(author: AuthorRow): PublicAuthorDto {
  return {
    slug: author.slug,
    displayName: author.display_name,
    bioMarkdown: author.bio_markdown,
    allowRobotsIndex: author.allow_robots_index === 1,
    askboxEnabled: author.askbox_enabled === 1,
    askboxAllowAnonymous: author.askbox_enabled === 1 && author.askbox_allow_anonymous === 1,
  };
}

/** Grouping must be permitted by both pen names; unclaimed pen names are never grouped. */
export function toPublicRelatedAuthorsDto(
  author: AuthorRow,
  candidates: readonly AuthorRow[],
): PublicAuthorLinkDto[] {
  if (author.claimed_by_user_id === null) return [];
  return candidates
    .filter(
      (candidate) =>
        candidate.id !== author.id && candidate.claimed_by_user_id === author.claimed_by_user_id,
    )
    .map(toPublicAuthorLinkDto);
}
