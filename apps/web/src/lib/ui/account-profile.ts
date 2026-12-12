import type { getProfileSettings } from "@/server/auth/account-profile";
export type ProfileSettings = NonNullable<Awaited<ReturnType<typeof getProfileSettings>>>;
export const ACCOUNT_AVATAR_MAX_BYTES = 5 * 1024 * 1024;
export const ACCOUNT_AVATAR_ACCEPT = "image/png,image/jpeg,image/webp";
export const PROFILE_SLUG = /^[a-z0-9-]{3,32}$/u;
export const fieldClass =
  "min-h-11 w-full min-w-0 border-b border-[var(--border-control)] bg-transparent px-1 py-2 text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-[var(--border-control)]";
export const lineClass =
  "flex min-h-11 items-center gap-2 text-sm font-medium text-[var(--ink-secondary)]";
