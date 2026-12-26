import { describe, expect, it } from "vitest";
import { sentenceFrom } from "../apps/client/src/reader/last-sentence";

describe("上次读到的那句话", () => {
  const text = "他把灯火拨亮。灯火又暗下去，他没有动。钟声响了。";
  it("取停下处所在的句子，停在句中时只取看得见的后半句", () => {
    const at = (offset: number) => {
      const r = sentenceFrom(text, offset);
      return r && text.slice(r.start, r.end);
    };
    expect(at(0)).toBe("他把灯火拨亮。");
    expect(at(9)).toBe("又暗下去，他没有动。");
    // 只剩句尾两三个字时顺延到下一句
    expect(at(5)).toBe("灯火又暗下去，他没有动。");
    expect(at(text.length)).toBeNull();
    expect(sentenceFrom("", 0)).toBeNull();
  });
});
