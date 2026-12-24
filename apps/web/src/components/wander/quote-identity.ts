import { WANDER_TEXT_VERSION, type WanderFragmentDto } from "@powlshaw/contracts";

export type QuoteVersions = {
  readonly chapterSlug?: string | undefined;
  readonly contentRevision?: number | undefined;
  readonly textVersion?: number | undefined;
};

type QuoteIdentity = Pick<
  WanderFragmentDto,
  "workSlug" | "paragraphIndex" | "offsetStart" | "offsetEnd"
> &
  QuoteVersions;

export function fragmentMatchKey(ref: QuoteIdentity) {
  return JSON.stringify([
    ref.workSlug,
    ref.chapterSlug,
    ref.paragraphIndex,
    ref.offsetStart,
    ref.offsetEnd,
    ref.contentRevision,
    ref.textVersion,
  ]);
}

// A cached pool match cannot establish live access or freshness for versioned links.
export function matchLegacyFragment<T>(ref: QuoteIdentity, pool: ReadonlyMap<string, T>) {
  if (
    ref.chapterSlug !== undefined ||
    ref.contentRevision !== undefined ||
    ref.textVersion !== undefined
  )
    return undefined;
  return pool.get(fragmentMatchKey(ref));
}

export function quoteParameters(refBlock: QuoteIdentity) {
  const params = new URLSearchParams({
    tv: String(refBlock.textVersion ?? WANDER_TEXT_VERSION),
    p: String(refBlock.paragraphIndex),
    s: String(refBlock.offsetStart),
    e: String(refBlock.offsetEnd),
    rev: String(refBlock.contentRevision ?? 1),
  });
  if (refBlock.chapterSlug) params.set("ch", refBlock.chapterSlug);
  return params;
}
