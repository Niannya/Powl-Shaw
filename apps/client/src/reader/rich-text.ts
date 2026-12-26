import type { ReaderChapter, ReaderParagraph } from "@/ports/types";

/**
 * 把净化后的章节 HTML 对回纯文本段落，补出注音、强调、引文和标题层级。
 * 段落文字始终以 `ReaderParagraph.text` 为准：两边逐字核对，有一处对不上就
 * 返回 null，由调用方按纯文本显示，划线与续读的偏移因此不受影响。
 */
export type InlineStyle = "em" | "strong" | "small" | "sup" | "sub" | "code" | "strike";
export interface TextRange {
  readonly start: number;
  readonly end: number;
}
export interface RichParagraph {
  readonly level: number;
  readonly quoted: boolean;
  readonly styles: readonly (TextRange & { readonly style: InlineStyle })[];
  readonly rubies: readonly (TextRange & { readonly text: string })[];
}
export type RichChapter = ReadonlyMap<number, RichParagraph>;

/** 解析器只需要提供这些；浏览器的节点天然符合。 */
export interface MarkupNode {
  readonly nodeType: number;
  readonly nodeName: string;
  readonly nodeValue: string | null;
  readonly childNodes: ArrayLike<MarkupNode>;
}

const STYLES: Readonly<Record<string, InlineStyle>> = {
  em: "em",
  i: "em",
  cite: "em",
  dfn: "em",
  strong: "strong",
  b: "strong",
  small: "small",
  sup: "sup",
  sub: "sub",
  code: "code",
  kbd: "code",
  s: "strike",
  del: "strike",
};
const IGNORED = new Set(["script", "style", "template", "rp"]);

/** 与正文逐字核对时使用的流；位置以「第几个非空白码元」计。 */
interface Flow {
  chars: string;
  styles: { from: number; to: number; style: InlineStyle }[];
  rubies: { from: number; to: number; text: string }[];
  blocks: { from: number; to: number; level: number }[];
}

function textOf(node: MarkupNode): string {
  if (node.nodeType === 3) return node.nodeValue ?? "";
  return Array.from(node.childNodes, textOf).join("");
}

function readFlow(root: MarkupNode): Flow {
  const flow: Flow = { chars: "", styles: [], rubies: [], blocks: [] };
  const visit = (node: MarkupNode): void => {
    if (node.nodeType === 3) {
      flow.chars += (node.nodeValue ?? "").replace(/\s+/gu, "");
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.nodeName.toLowerCase();
    if (IGNORED.has(tag)) return;
    const from = flow.chars.length;
    if (tag === "rt" || tag === "rtc") return;
    if (tag === "ruby") {
      // 每个注音对应上一次注音之后的全部正文，不按字符或样式拆分。
      let baseFrom = from;
      for (const child of Array.from(node.childNodes)) {
        const childTag = child.nodeType === 1 ? child.nodeName.toLowerCase() : "";
        if (childTag !== "rt" && childTag !== "rtc") {
          visit(child);
          continue;
        }
        const to = flow.chars.length;
        const text = textOf(child).trim();
        if (text && to > baseFrom) {
          flow.rubies.push({ from: baseFrom, to, text });
        } else if (text && to > from) {
          // 连续的注音层之间没有新正文，仍属于同一组。
          const previous = flow.rubies.at(-1);
          if (previous?.to === to) previous.text += ` ${text}`;
        }
        baseFrom = to;
      }
      return;
    }
    for (const child of Array.from(node.childNodes)) visit(child);
    const to = flow.chars.length;
    if (to === from) return;
    const style = STYLES[tag];
    if (style) flow.styles.push({ from, to, style });
    if (/^h[1-6]$/u.test(tag)) flow.blocks.push({ from, to, level: Number(tag[1]) });
    else if (tag === "blockquote") flow.blocks.push({ from, to, level: 0 });
  };
  for (const child of Array.from(root.childNodes)) visit(child);
  return flow;
}

export function alignMarkup(
  root: MarkupNode,
  paragraphs: readonly ReaderParagraph[],
): RichChapter | null {
  const flow = readFlow(root);
  // 每个非空白码元落在哪一段的哪个位置
  const owner: number[] = [];
  const offset: number[] = [];
  let chars = "";
  paragraphs.forEach((p, i) => {
    for (let at = 0; at < p.text.length; at++) {
      const c = p.text[at]!;
      if (/\s/u.test(c)) continue;
      chars += c;
      owner.push(i);
      offset.push(at);
    }
  });
  if (chars !== flow.chars) return null;

  const rich = paragraphs.map(() => ({
    level: 0,
    quoted: false,
    styles: [] as (TextRange & { style: InlineStyle })[],
    rubies: [] as (TextRange & { text: string })[],
  }));
  /** 把流里的范围拆到各段。 */
  const split = (from: number, to: number, use: (paragraph: number, range: TextRange) => void) => {
    for (let a = from; a < to;) {
      const paragraph = owner[a]!;
      let b = a;
      while (b < to && owner[b] === paragraph) b++;
      use(paragraph, { start: offset[a]!, end: offset[b - 1]! + 1 });
      a = b;
    }
  };
  for (const s of flow.styles)
    split(s.from, s.to, (p, r) => rich[p]!.styles.push({ ...r, style: s.style }));
  for (const s of flow.rubies)
    split(s.from, s.to, (p, r) => rich[p]!.rubies.push({ ...r, text: s.text }));
  for (const b of flow.blocks)
    split(b.from, b.to, (p) => {
      if (b.level) rich[p]!.level = b.level;
      else rich[p]!.quoted = true;
    });
  demoteFakeHeadings(rich, paragraphs);
  return new Map(
    paragraphs.flatMap((p, i) => {
      const r = rich[i]!;
      return r.level || r.quoted || r.styles.length || r.rubies.length ? [[p.index, r]] : [];
    }),
  );
}

/** 有些转换器把正文错标成 h5；一个层级里三成以上像句子时，整级按正文处理。 */
function demoteFakeHeadings(rich: { level: number }[], paragraphs: readonly ReaderParagraph[]) {
  for (let level = 1; level <= 6; level++) {
    const own = rich.flatMap((r, i) => (r.level === level ? [i] : []));
    const prose = own.filter((i) => {
      const { text } = paragraphs[i]!;
      return text.length > 80 || /[，。；]/u.test(text);
    });
    if (prose.length > own.length * 0.3) for (const i of own) rich[i]!.level = 0;
  }
}

const cache = new WeakMap<readonly ReaderParagraph[], RichChapter | null>();
/** 在惰性文档里解析：不执行脚本，也不会发起图片请求。 */
export function richChapter(
  chapter: Pick<ReaderChapter, "html" | "paragraphs">,
): RichChapter | null {
  const known = cache.get(chapter.paragraphs);
  if (known !== undefined) return known;
  const rich =
    /<(?:ruby|em|i|cite|dfn|strong|b|small|su[bp]|code|kbd|s|del|h[1-6]|blockquote)\b/iu.test(
      chapter.html,
    )
      ? alignMarkup(
          new DOMParser().parseFromString(chapter.html, "text/html").body,
          chapter.paragraphs,
        )
      : null;
  cache.set(chapter.paragraphs, rich);
  return rich;
}

export interface InlinePiece extends TextRange {
  readonly styles: readonly InlineStyle[];
  readonly cue: boolean;
}
export interface InlineGroup {
  readonly pieces: readonly InlinePiece[];
  /** 同一注音下的各片段共用一个 ruby。 */
  readonly ruby?: string;
}

/** 划线、样式和提示只切分组内正文，注音范围决定分组。 */
export function inlineGroups(
  start: number,
  end: number,
  rich: RichParagraph | undefined,
  cue: TextRange | undefined,
  slices: readonly TextRange[] = [],
): readonly InlineGroup[] {
  const ranges = [
    ...(rich?.styles ?? []),
    ...(rich?.rubies ?? []),
    ...(cue ? [cue] : []),
    ...slices,
  ];
  const cuts = new Set([start, end]);
  for (const r of ranges) {
    if (r.start >= end || r.end <= start) continue;
    if (r.start > start) cuts.add(r.start);
    if (r.end < end) cuts.add(r.end);
  }
  const points = [...cuts].sort((a, b) => a - b);
  const rubies = rich?.rubies.filter((r) => r.start < end && r.end > start) ?? [];
  const groups: { pieces: InlinePiece[]; ruby?: string; until: number }[] = [];
  let ruby = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const from = points[i]!;
    const to = points[i + 1]!;
    const piece: InlinePiece = {
      start: from,
      end: to,
      styles: rich?.styles.filter((s) => s.start <= from && s.end >= to).map((s) => s.style) ?? [],
      cue: !!cue && cue.start <= from && cue.end >= to,
    };
    const last = groups.at(-1);
    if (last && from < last.until) {
      last.pieces.push(piece);
      continue;
    }
    while (rubies[ruby] && rubies[ruby]!.end <= from) ruby++;
    const own = rubies[ruby];
    if (own && own.start <= from)
      groups.push({
        pieces: [piece],
        until: own.end,
        ...(own.start === from && { ruby: own.text }),
      });
    else groups.push({ pieces: [piece], until: to });
  }
  return groups;
}
