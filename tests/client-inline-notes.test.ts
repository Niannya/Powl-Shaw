import { describe, expect, it } from "vitest";
import { segmentInlineFootnotes, type InlineFootnote } from "../apps/client/src/reader/InlineNote";
import { hasExplicitLineBreaks } from "../apps/client/src/reader/useReadingFocus";

const note = (id: string, startUtf16?: number, endUtf16?: number): InlineFootnote => ({
  id,
  label: id,
  body: `${id} body`,
  ...(startUtf16 === undefined ? {} : { startUtf16 }),
  ...(endUtf16 === undefined ? {} : { endUtf16 }),
});

describe("inline reader notes", () => {
  it("preserves UTF-16 text length with CJK and surrogate pairs", () => {
    const text = "春天🌱的风吹过湖面";
    const result = segmentInlineFootnotes(text, [note("a", 2, 6), note("b", 5, 8)]);
    expect(result.segments.map((segment) => segment.text).join("")).toBe(text);
    expect(result.segments.reduce((sum, segment) => sum + segment.text.length, 0)).toBe(
      text.length,
    );
    expect(
      result.segments.find((segment) => segment.start === 5)?.notes.map((item) => item.id),
    ).toEqual(["a", "b"]);
  });

  it("keeps missing or invalid offsets as end-of-paragraph fallbacks", () => {
    const result = segmentInlineFootnotes("一段正文", [note("missing"), note("invalid", 4, 40)]);
    expect(result.fallback.map((item) => item.id)).toEqual(["missing", "invalid"]);
    expect(result.segments.map((segment) => segment.text).join("")).toBe("一段正文");
  });

  it("detects poetry and explicit br breaks for no-indent styling", () => {
    expect(hasExplicitLineBreaks("第一行\n第二行")).toBe(true);
    expect(hasExplicitLineBreaks("第一行<br/>第二行")).toBe(true);
    expect(hasExplicitLineBreaks({ text: "短句", isPoetry: true })).toBe(true);
    expect(hasExplicitLineBreaks("普通段落")).toBe(false);
  });
});
