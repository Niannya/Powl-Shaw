const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/i;
const SLUG_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}-]{0,79}$/u;

/**
 * V6 I-05: exposed routes only ever use the immutable `works.slug`. A ULID is
 * never a public identifier, so anything that looks like one is rejected
 * before it can reach a query or get echoed back into a redirect.
 */
export const isUlidLike = (value: string): boolean => ULID_PATTERN.test(value);

export const isPublicWorkSlug = (value: string): boolean =>
  value.length > 0 && value.length <= 80 && !isUlidLike(value) && SLUG_PATTERN.test(value);

export const normalizeWorkSlug = (value: string): string | null => {
  const normalized = value.normalize("NFKC").trim().toLowerCase();
  if (!SLUG_PATTERN.test(normalized)) return null;
  if (normalized.endsWith("-") || normalized.includes("--")) return null;
  if (isUlidLike(normalized)) return null;
  return normalized;
};

const RESERVED_SLUGS = new Set(["new", "preview", "api", "works", "draft"]);

export const isReservedWorkSlug = (slug: string): boolean => RESERVED_SLUGS.has(slug);

/** Stable, non-guessable public slug derived from the title plus entropy. */
export const deriveWorkSlug = (title: string, entropy: string): string => {
  const base = title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  const suffix = entropy
    .replace(/[^a-z0-9]/gi, "")
    .slice(0, 8)
    .toLowerCase();
  const prefix = base.length > 0 ? base : "work";
  const slug = `${prefix}-${suffix || "0"}`;
  return isPublicWorkSlug(slug) && !isReservedWorkSlug(slug) ? slug : `work-${suffix || "0"}`;
};
