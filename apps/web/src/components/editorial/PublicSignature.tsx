import type { ReactNode } from "react";
import Link from "next/link";
import type { PublicAccountBadgeDto } from "@powlshaw/contracts";

import { Avatar, type AvatarProps } from "@/components/primitives/Avatar";
export interface PublicSignatureProps {
  /** The signature text already chosen by the author. Never replaced. */
  readonly name: string;
  /** Typed public account badge bound by the author. Absent = plain signature. */
  readonly publicProfile?: PublicAccountBadgeDto | null | undefined;
  /**
   * Account slug already authorized by the server projection
   * (`PublicAuthorLinkDto.profileSlug` / `SalonFolioAuthor.profileSlug`).
   * Used only when no full badge is available; anything malformed stays plain.
   */
  readonly profileSlug?: string | null | undefined;
  readonly className?: string;
  readonly nameClassName?: string;
  readonly linkClassName?: string;
  readonly nicknameClassName?: string;
  /** Framed portrait edge in px; defaults to the inline 24px rhythm. */
  readonly avatarSize?: AvatarProps["size"];
  readonly overline?: ReactNode;
  readonly avatarUrl?: string | null | undefined;
}

/**
 * Optional account slug projected onto signed bylines (work pages, salon FOLIOS,
 * reading essays). Contracts add `profileSlug?: string` for those byline DTOs
 * (task-18 server projection, main-controlled freeze); read is structural so the
 * UI keeps working before and after the freeze, and stays silent (plain authored
 * name) while no public account is shown.
 */
export function projectedProfileSlug(author: unknown): string | null {
  if (typeof author !== "object" || author === null) return null;
  const value = (author as { profileSlug?: unknown }).profileSlug;
  if (typeof value !== "string") return null;
  const slug = value.trim();
  // Same registry alphabet as the account profile slug; anything else would be a
  // dead link, so it degrades to the plain authored name.
  return PUBLIC_PROFILE_SLUG_PATTERN.test(slug) ? slug : null;
}

/** Registry alphabet shared by `users.public_profile_slug` (2–32, `a-z0-9_-`). */
export const PUBLIC_PROFILE_SLUG_PATTERN = /^[a-z0-9_-]{2,32}$/u;

/** Canonical public account page for a projected slug. */
export function peopleHrefForProfileSlug(slug: string): string {
  return `/authors/${encodeURIComponent(slug)}`;
}

const DEFAULT_LINK_CLASS = "no-underline underline-offset-2 hover:underline";
export function PublicSignature({
  name,
  publicProfile,
  profileSlug,
  className = "",
  nameClassName = "",
  linkClassName = DEFAULT_LINK_CLASS,
  avatarSize = 24,
  overline,
  avatarUrl,
}: Readonly<PublicSignatureProps>) {
  const slug = publicProfile?.slug ?? profileSlug;
  const label = (
    <span className={nameClassName}>
      {overline}
      {name}
    </span>
  );
  if (!slug || !PUBLIC_PROFILE_SLUG_PATTERN.test(slug))
    return <span className={className}>{label}</span>;
  return (
    <Link
      href={peopleHrefForProfileSlug(slug)}
      className={`inline-flex min-w-0 items-center ${avatarSize === 24 ? "gap-1.5" : "gap-2.5"} [@media(pointer:coarse)]:min-h-[44px] ${className} ${linkClassName}`}
    >
      <Avatar
        nickname={publicProfile?.nickname ?? name}
        avatarUrl={publicProfile?.avatarUrl ?? avatarUrl}
        size={avatarSize}
      />
      {label}
    </Link>
  );
}
