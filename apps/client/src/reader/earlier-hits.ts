import type { SearchHit } from "@/ports/types";

export interface SplitHits {
  /** 选中处之前的出现，离得最近的在前。 */
  readonly earlier: readonly SearchHit[];
  /** 选中处之后的出现，按正文次序；可能透露后面的情节，由读者决定是否展开。 */
  readonly later: readonly SearchHit[];
}
export interface TextPlace {
  readonly chapterIndex: number;
  readonly paragraphIndex: number;
}
const compare = (a: TextPlace, b: TextPlace) =>
  a.chapterIndex - b.chapterIndex || a.paragraphIndex - b.paragraphIndex;

/** 按正文次序以选中的段落为界分开；所选的那一段本身不列。 */
export function splitHits(hits: readonly SearchHit[], at: TextPlace): SplitHits {
  const ordered = [...hits].sort(compare);
  return {
    earlier: ordered.filter((h) => compare(h, at) < 0).reverse(),
    later: ordered.filter((h) => compare(h, at) > 0),
  };
}
