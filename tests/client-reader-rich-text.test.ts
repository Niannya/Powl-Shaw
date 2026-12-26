import { describe, expect, it } from "vitest";
import type { ReaderParagraph } from "../apps/client/src/ports/types";
import { alignMarkup, inlineGroups, type MarkupNode } from "../apps/client/src/reader/rich-text";

// 只够测试用的小解析器：输入都是净化后的规整标记。真实 DOMParser 由仓库外的 Chrome 实验台覆盖。
function parse(html: string): MarkupNode {
  type Node = MarkupNode & { childNodes: Node[] };
  const make = (nodeName: string): Node => ({
    nodeType: 1,
    nodeName,
    nodeValue: null,
    childNodes: [],
  });
  const root = make("BODY");
  const stack = [root];
  for (const m of html.matchAll(/<(\/?)([a-z0-9]+)[^>]*>|([^<]+)/gu)) {
    const top = stack.at(-1)!;
    if (m[3] !== undefined)
      top.childNodes.push({ nodeType: 3, nodeName: "#text", nodeValue: m[3], childNodes: [] });
    else if (m[1]) stack.pop();
    else {
      const node = make(m[2]!.toUpperCase());
      top.childNodes.push(node);
      if (!["br", "img", "hr"].includes(m[2]!)) stack.push(node);
    }
  }
  return root;
}
const align = (html: string, ...texts: string[]) =>
  alignMarkup(
    parse(html),
    texts.map((text, index): ReaderParagraph => ({ index, id: `p${index}`, text })),
  );

describe("章节标记与正文对齐", () => {
  it("注音、强调与段内换行不改变正文偏移", () => {
    const rich = align(
      "<h2>一</h2>\n<p><ruby>山路<rp>(</rp><rt>やまみち</rt><rp>)</rp></ruby>を<em>登り</em>ながら<br>考えた。</p>",
      "一",
      "山路を登りながら\n考えた。",
    )!;
    expect(rich.get(0)!.level).toBe(2);
    expect(rich.get(1)).toMatchObject({
      rubies: [{ start: 0, end: 2, text: "やまみち" }],
      styles: [{ start: 3, end: 5, style: "em" }],
    });
  });
  it("一个 ruby 里分段标注的注音各归其字", () => {
    expect(
      align("<p><ruby>漢<rt>かん</rt>字<rt>じ</rt></ruby></p>", "漢字")!.get(0)!.rubies,
    ).toEqual([
      { start: 0, end: 1, text: "かん" },
      { start: 1, end: 2, text: "じ" },
    ]);
  });
  it("没有新正文的连续注音层仍归同一组", () => {
    const rich = align("<p><ruby>今日<rt>きょう</rt><rtc>today</rtc></ruby></p>", "今日")!;
    expect(rich.get(0)!.rubies).toEqual([{ start: 0, end: 2, text: "きょう today" }]);
  });
  it("划线跨过两组注音时，单字各自注音，多字共用一个注音", () => {
    const text = "漢字今日";
    const rich = align(
      "<p><ruby>漢<rt>かん</rt>字<rt>じ</rt></ruby><ruby>今日<rt>きょう</rt></ruby></p>",
      text,
    )!.get(0)!;
    // 划线选中「字今」，在「今日」中间结束。
    const slices = [
      { start: 0, end: 1 },
      { start: 1, end: 3 },
      { start: 3, end: 4 },
    ];
    const groups = inlineGroups(0, text.length, rich, undefined, slices);
    expect(
      groups.map(({ ruby, pieces }) => ({
        ruby,
        base: pieces.map((p) => text.slice(p.start, p.end)),
      })),
    ).toEqual([
      { ruby: "かん", base: ["漢"] },
      { ruby: "じ", base: ["字"] },
      { ruby: "きょう", base: ["今", "日"] },
    ]);
  });
  it("跨段强调拆到各段，引文逐段标出", () => {
    const rich = align("<blockquote><em><p>甲乙</p><p>丙</p></em></blockquote>", "甲乙", "丙")!;
    expect([0, 1].map((i) => rich.get(i)!.styles)).toEqual([
      [{ start: 0, end: 2, style: "em" }],
      [{ start: 0, end: 1, style: "em" }],
    ]);
    expect(rich.get(1)!.quoted).toBe(true);
  });
  it("正文与标记有出入时整章按纯文本显示", () => {
    expect(align("<p><b>甲乙丙</b></p>", "甲乙丁")).toBeNull();
    expect(align("<p><b>甲乙</b></p>", "甲乙", "多出来的段")).toBeNull();
  });
  it("被错标成标题的正文按正文显示", () => {
    const rich = align(
      "<h2>章名</h2><h5>他说，走吧。</h5><h5>于是，走了。</h5>",
      "章名",
      "他说，走吧。",
      "于是，走了。",
    )!;
    expect([...rich.keys()]).toEqual([0]);
  });
});

describe("段内切分", () => {
  const text = "山路を登りながら考えた。";
  const rich = align(
    "<p><ruby>山路<rt>やまみち</rt></ruby>を<em>登りながら</em>考えた。</p>",
    text,
  )!.get(0)!;
  const joined = (cuts: number[], cue?: { start: number; end: number }) =>
    cuts
      .slice(1)
      .flatMap((end, i) => inlineGroups(cuts[i]!, end, rich, cue))
      .flatMap((g) => g.pieces)
      .map((p) => text.slice(p.start, p.end))
      .join("");
  it("无论划线和提示从哪里切开，拼起来都是原文", () => {
    for (let a = 1; a < text.length; a++)
      for (let b = a; b < text.length; b++)
        expect(joined([0, a, text.length], { start: a, end: b + 1 })).toBe(text);
  });
  it("划线切开注音字时，注音只出现一次", () => {
    const groups = [...inlineGroups(0, 1, rich, undefined), ...inlineGroups(1, 4, rich, undefined)];
    expect(groups.map((g) => g.ruby).filter(Boolean)).toEqual(["やまみち"]);
  });
  it("提示范围切进注音字时仍是同一个注音", () => {
    const [first] = inlineGroups(0, text.length, rich, { start: 1, end: 5 });
    expect(first).toMatchObject({
      ruby: "やまみち",
      pieces: [
        { start: 0, end: 1, cue: false },
        { start: 1, end: 2, cue: true },
      ],
    });
  });
});
