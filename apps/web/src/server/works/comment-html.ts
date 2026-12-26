import sanitizeHtml from "sanitize-html";

/**
 * Comment body sanitizer (V6 works studio).
 *
 * Input is a small markdown-or-HTML dialect produced by the comment editor:
 * - a fixed tag whitelist (`p/br/em/strong/del/ins/mark/blockquote/code/pre/a/span`)
 *   is preserved;
 * - every other tag is escaped into text, never executed;
 * - anchors keep an http(s)/mailto `href` only and always carry a safe `rel`;
 * - `%%spoiler%%` becomes `<span class="ps-block-heimu">spoiler</span>`, which is
 *   the only class a comment may carry;
 * - the spoiler flag is derived here, from the raw input, and never trusted from
 *   the client.
 *
 * The result is capped defensively: the editor limit is 4000 characters, but
 * wrapping spoilers expands the markup, so the stored HTML gets its own ceiling.
 */

export const COMMENT_HTML_MAX_LENGTH = 8000;
export const COMMENT_HEIMU_CLASS = "ps-block-heimu";

export interface SanitizedCommentHtml {
  readonly html: string;
  readonly hasHeimuSpoiler: boolean;
}

const HEIMU_TOKEN = /%%[\s\S]+?%%/;
const HEIMU_TOKEN_GLOBAL = /%%([\s\S]+?)%%/g;
const HEIMU_SPAN = /<span\b[^>]*\bclass\s*=\s*["'][^"']*\bps-block-heimu\b/;

const SAFE_REL = "noopener noreferrer nofollow";

const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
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
  allowedAttributes: {
    a: ["href", "rel"],
    span: ["class"],
  },
  allowedClasses: {
    span: [COMMENT_HEIMU_CLASS],
  },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesAppliedToAttributes: ["href"],
  allowProtocolRelative: false,
  disallowedTagsMode: "escape",
  transformTags: {
    a: (_tagName, attribs) => {
      const href = typeof attribs["href"] === "string" ? attribs["href"] : "";
      return href.length > 0
        ? { tagName: "a", attribs: { href, rel: SAFE_REL } }
        : { tagName: "a", attribs: { rel: SAFE_REL } };
    },
  },
};

function wrapHeimuTokens(input: string): string {
  return input.replace(
    HEIMU_TOKEN_GLOBAL,
    (_match: string, inner: string): string =>
      `<span class="${COMMENT_HEIMU_CLASS}">${inner}</span>`,
  );
}

/** Cuts at a tag/entity boundary so the stored fragment never ends mid-markup. */
function capHtml(html: string): string {
  if (html.length <= COMMENT_HTML_MAX_LENGTH) return html;
  let cut = html.slice(0, COMMENT_HTML_MAX_LENGTH);
  if (cut.lastIndexOf("<") > cut.lastIndexOf(">")) {
    cut = cut.slice(0, cut.lastIndexOf("<"));
  }
  return cut.replace(/&[#\w]*$/, "");
}

/**
 * Sanitizes a comment body and derives the spoiler flag from the raw input.
 * Pure and synchronous: the caller persists the returned HTML as-is.
 */
export function sanitizeCommentHtml(input: string): SanitizedCommentHtml {
  const normalized = input.replace(/\r\n?/g, "\n");
  const markedUpFront = HEIMU_TOKEN.test(normalized) || HEIMU_SPAN.test(normalized);
  const sanitized = sanitizeHtml(wrapHeimuTokens(normalized), SANITIZE_OPTIONS);
  const html = capHtml(sanitized);
  return {
    html,
    hasHeimuSpoiler: markedUpFront || html.includes(COMMENT_HEIMU_CLASS),
  };
}
