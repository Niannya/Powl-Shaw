import sanitizeHtml from "sanitize-html";
import { COMMENT_HEIMU_CLASS } from "../works/comment-html";

// Count decoded text, never serialized markup. sanitize-html escapes &, < and >
// in text nodes after decoding entities, so undo exactly one layer for counting.
export function sanitizeNoteHtml(input: string, localExcerpt = false) {
  if (/[\uD800-\uDFFF]|\u0000/u.test(input)) return null;
  const normalized = input.replace(/\r\n?/g, "\n");
  const markup = localExcerpt
    ? normalized.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    : normalized.replace(/%%([\s\S]+?)%%/g, '<span class="' + COMMENT_HEIMU_CLASS + '">$1</span>');
  const html = sanitizeHtml(markup, {
    allowedTags: [
      "p",
      "br",
      "em",
      "strong",
      "del",
      "ins",
      "mark",
      "blockquote",
      "code",
      "pre",
      "a",
      "span",
    ],
    allowedAttributes: { a: ["href", "rel"], span: ["class"] },
    allowedClasses: { span: [COMMENT_HEIMU_CLASS] },
    allowedSchemes: ["http", "https", "mailto"],
    allowProtocolRelative: false,
    transformTags: {
      a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer nofollow" }),
    },
  });
  const text = html
    .replace(/<[^>]*>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
  if (!text.replace(/[\s\p{Cf}]/gu, "") || Array.from(text).length > 20000) return null;
  return { html, text };
}
