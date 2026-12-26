import { describe, expect, it } from "vitest";
import type { SearchHit } from "../apps/client/src/ports/types";
import { splitHits } from "../apps/client/src/reader/earlier-hits";

const hit = (chapterIndex: number, paragraphIndex: number) =>
  ({ chapterIndex, paragraphIndex }) as SearchHit;

describe("查词只先列出已读部分", () => {
  it("以选中段落为界，近处在前，后文另放", () => {
    const { earlier, later } = splitHits([hit(3, 1), hit(0, 4), hit(1, 7), hit(1, 9), hit(1, 2)], {
      chapterIndex: 1,
      paragraphIndex: 7,
    });
    expect(earlier).toEqual([hit(1, 2), hit(0, 4)]);
    expect(later).toEqual([hit(1, 9), hit(3, 1)]);
  });
});
