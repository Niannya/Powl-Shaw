import type { ReviewEntryViewDto, SiteCopyCatalog } from "@powlshaw/contracts";

export function resolveDisplayTrailId(review: ReviewEntryViewDto): string {
  if (review.asSelf || review.isBoundJudge) return `bound:${review.reviewerTrailKey}`;
  const name = review.judgeDisplayName.trim().normalize("NFC").toLowerCase();
  return name ? `alias:${name}` : `review:${review.reviewRef}`;
}

export function voteLabel(
  vote: ReviewEntryViewDto["passVote"],
  copy: SiteCopyCatalog["pages"]["reviews"],
): string | null {
  if (vote === "pass") return `✓ ${copy.votePass}`;
  if (vote === "fail") return `× ${copy.voteFail}`;
  if (vote === "abstain") return `— ${copy.voteAbstain}`;
  return null;
}

const HTML_TOKENS_RE =
  /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<\/?[a-zA-Z][\w:-]*(?:[^"'<>]|"[^"]*"|'[^']*')*>|[^<]+|</g;

const HIDDEN_ELEMENTS = new Set(["head", "script", "style", "template", "noscript"]);

const BLOCK_ELEMENTS = new Set([
  "article",
  "aside",
  "blockquote",
  "dd",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "li",
  "main",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "tr",
  "ul",
]);

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  cent: "¢",
  copy: "©",
  emsp: "\u2003",
  ensp: "\u2002",
  gt: ">",
  hellip: "…",
  laquo: "«",
  ldquo: "“",
  lsquo: "‘",
  lt: "<",
  mdash: "—",
  middot: "·",
  nbsp: "\u00a0",
  ndash: "–",
  pound: "£",
  quot: '"',
  raquo: "»",
  rdquo: "”",
  reg: "®",
  rsquo: "’",
  thinsp: "\u2009",
  times: "×",
  yen: "¥",
};

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z][a-z\d]*);/gi, (entity: string, name: string) => {
    if (name[0] !== "#") {
      const key = name.toLowerCase();
      return Object.hasOwn(NAMED_ENTITIES, key) ? (NAMED_ENTITIES[key] ?? entity) : entity;
    }

    const isHex = name[1]?.toLowerCase() === "x";
    const codePoint = Number.parseInt(name.slice(isHex ? 2 : 1), isHex ? 16 : 10);
    if (codePoint === 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
      return "\ufffd";
    }
    return String.fromCodePoint(codePoint);
  });
}

export function reviewParagraphs(bodyHtml: string): string[] {
  const paragraphs: string[] = [];
  const hidden: string[] = [];
  let paragraph = "";

  const finishParagraph = () => {
    const text = paragraph
      .replace(/[ \t\f]+/g, " ")
      .replace(/ *\n */g, "\n")
      .trim();
    if (text) paragraphs.push(text);
    paragraph = "";
  };

  for (const [token] of bodyHtml.matchAll(HTML_TOKENS_RE)) {
    if (token.startsWith("<!")) continue;

    const tag = /^<(\/?)([\w:-]+)/.exec(token);
    if (!tag) {
      if (hidden.length === 0) paragraph += decodeHtmlEntities(token.replace(/\r\n?|\n|\t/g, " "));
      continue;
    }

    const closing = tag[1] === "/";
    const name = (tag[2] ?? "").toLowerCase();
    const hiddenParent = hidden.at(-1);

    if (hiddenParent === "script" || hiddenParent === "style" || hiddenParent === "noscript") {
      if (closing && hiddenParent === name) hidden.pop();
      continue;
    }

    if (HIDDEN_ELEMENTS.has(name)) {
      if (closing) {
        if (hiddenParent === name) hidden.pop();
      } else {
        hidden.push(name);
      }
      continue;
    }

    if (hidden.length > 0) continue;

    if (name === "br") {
      paragraph += "\n";
    } else if (BLOCK_ELEMENTS.has(name) || name === "hr") {
      finishParagraph();
    } else if (name === "td" || name === "th") {
      paragraph += " ";
    }
  }

  finishParagraph();
  return paragraphs;
}
