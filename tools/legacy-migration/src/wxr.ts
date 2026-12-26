/**
 * 旧站 WXR（`网站残骸.xml`）尽力归一化。
 *
 * - 多级嵌套评论拍平为单层，回复正文前缀 `@原评论者：`；
 * - 能匹配到已导入作品的评论写入 `comments`；
 * - 匹配不到作品的独存文章 → `salonPosts(channel='threads')`；
 * - 文章/页面链接归一化为 301 `legacy_redirects`（含 `?p=<id>` 与绝对 URL）。
 *
 * 源目录当前没有该文件：`parseWxr("")` 与 `loadWxr(不存在)` 均返回空数组。
 */
import { XMLParser } from "fast-xml-parser";
import { normalizeTitle } from "./catalog.js";
import { deterministicId } from "./ids.js";
import { escapeHtml, htmlToPlainText, redactPii, sanitizeHtml } from "./pii.js";
import type { BundleComment, BundleRedirect, BundleSalonPost } from "./types.js";
import { childNamed, findAll, nodeChildren, nodeName, nodeText, type XmlNode } from "./xml.js";

export interface WxrWorkRef {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
}

export interface WxrParseResult {
  readonly comments: readonly BundleComment[];
  readonly salonPosts: readonly BundleSalonPost[];
  readonly redirects: readonly BundleRedirect[];
}

const FALLBACK_DATE = "2017-01-01T00:00:00.000Z";

const wxrParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  textNodeName: "#text",
  cdataPropName: "#cdata",
  trimValues: true,
  processEntities: true,
  allowBooleanAttributes: true,
  parseTagValue: false,
  parseAttributeValue: false,
});

function parseXml(xml: string): readonly XmlNode[] {
  try {
    const parsed: unknown = wxrParser.parse(xml);
    return Array.isArray(parsed) ? (parsed as XmlNode[]) : [];
  } catch {
    return [];
  }
}

function textOf(parent: XmlNode, tag: string): string {
  const node = childNamed(parent, tag);
  return node === null ? "" : nodeText(node).trim();
}

function dateOf(parent: XmlNode, ...tags: readonly string[]): string {
  for (const tag of tags) {
    const raw = textOf(parent, tag);
    if (raw.length === 0) continue;
    const iso = raw.includes("T") ? raw : raw.replace(" ", "T");
    const withZone = /[zZ]|[+-]\d{2}:?\d{2}$/u.test(iso) ? iso : `${iso}Z`;
    const date = new Date(withZone);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return FALLBACK_DATE;
}

/**
 * 归一化旧站路径：绝对 URL 取 path，`index.php` 去掉，`?p=12` → `/p/12`，
 * 折叠重复斜杠并去掉末尾斜杠（根路径除外）。
 */
export function normalizeLegacyPath(link: string): string {
  const raw = link.trim();
  if (raw.length === 0) return "/";
  let pathname = raw;
  let search = "";
  try {
    const url = new URL(raw, "http://legacy.local");
    pathname = url.pathname;
    search = url.search;
  } catch {
    const hashIndex = raw.indexOf("#");
    const withoutHash = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
    const queryIndex = withoutHash.indexOf("?");
    pathname = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
    search = queryIndex >= 0 ? withoutHash.slice(queryIndex) : "";
  }

  pathname = pathname.replace(/^\/index\.php/iu, "");
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const postId = params.get("p");
  if (postId !== null && postId.length > 0) return `/p/${encodeURIComponent(postId)}`;

  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // 保留原路径。
  }
  decoded = decoded.replace(/\/{2,}/gu, "/");
  if (decoded.length === 0) return "/";
  if (decoded.length > 1 && decoded.endsWith("/")) decoded = decoded.slice(0, -1);
  return decoded.startsWith("/") ? decoded : `/${decoded}`;
}

interface WxrCommentRaw {
  readonly id: string;
  readonly parentId: string;
  readonly author: string;
  readonly content: string;
  readonly createdAt: string;
}

function readComments(item: XmlNode): WxrCommentRaw[] {
  const comments: WxrCommentRaw[] = [];
  for (const node of nodeChildren(item)) {
    if (nodeName(node) !== "wp:comment") continue;
    const id = textOf(node, "wp:comment_id");
    const parentId = textOf(node, "wp:comment_parent");
    const approved = textOf(node, "wp:comment_approved");
    if (approved === "spam" || approved === "trash") continue;
    comments.push({
      id: id.length > 0 ? id : String(comments.length + 1),
      parentId: parentId.length > 0 ? parentId : "0",
      author: textOf(node, "wp:comment_author"),
      content: textOf(node, "wp:comment_content"),
      createdAt: dateOf(node, "wp:comment_date_gmt", "wp:comment_date"),
    });
  }
  return comments;
}

function displayAuthor(raw: string): string {
  const clean = raw.trim();
  if (clean.length === 0) return "匿名读者";
  return redactPii(clean, "wxr:author").text.slice(0, 60);
}

function commentHtml(author: string, content: string, replyTo: string | null): string {
  const redacted = redactPii(content, "wxr:comment");
  const prefix =
    replyTo === null ? "" : `<span class="legacy-reply-to">@${escapeHtml(replyTo)}：</span>`;
  return sanitizeHtml(`<p>${prefix}${escapeHtml(redacted.text).replace(/\n/gu, "<br />")}</p>`);
}

function commentMarkdown(author: string, content: string, replyTo: string | null): string {
  const redacted = redactPii(content, "wxr:comment");
  const prefix = replyTo === null ? "" : `@${replyTo}：`;
  return `> ${prefix}${redacted.text.trim()}`;
}

export function parseWxr(xml: string, works: readonly WxrWorkRef[] = []): WxrParseResult {
  if (xml.trim().length === 0) {
    return { comments: [], salonPosts: [], redirects: [] };
  }
  const nodes = parseXml(xml);
  const workByTitle = new Map<string, WxrWorkRef>();
  for (const work of works) {
    workByTitle.set(normalizeTitle(work.title), work);
  }

  const comments: BundleComment[] = [];
  const salonPosts: BundleSalonPost[] = [];
  const redirects: BundleRedirect[] = [];
  const seenRedirects = new Set<string>();

  for (const item of findAll(nodes, "item")) {
    const postType = textOf(item, "wp:post_type");
    if (postType === "attachment" || postType === "nav_menu_item") continue;
    const postId = textOf(item, "wp:post_id") || String(comments.length + salonPosts.length + 1);
    const titleRedaction = redactPii(
      textOf(item, "title") || `旧站文章 ${postId}`,
      `wxr:post:${postId}`,
    );
    const title = titleRedaction.text.trim().slice(0, 160) || `旧站文章 ${postId}`;
    const link = textOf(item, "link");
    const content = textOf(item, "content:encoded");
    const author = redactPii(
      displayAuthor(textOf(item, "dc:creator")),
      `wxr:author:${postId}`,
    ).text.slice(0, 60);
    const createdAt = dateOf(item, "wp:post_date_gmt", "wp:post_date", "pubDate");
    const work = workByTitle.get(normalizeTitle(title)) ?? null;

    if (work !== null) {
      const rawComments = readComments(item);
      const byId = new Map<string, WxrCommentRaw>();
      for (const raw of rawComments) byId.set(raw.id, raw);
      for (const raw of rawComments) {
        const parent = raw.parentId === "0" ? null : (byId.get(raw.parentId) ?? null);
        const replyTo = parent === null ? null : displayAuthor(parent.author);
        const legacySourceId = `wxr:comment:${postId}:${raw.id}`;
        comments.push({
          id: deterministicId("comment", legacySourceId),
          legacySourceId,
          workId: work.id,
          displayName: redactPii(displayAuthor(raw.author), legacySourceId).text.slice(0, 60),
          contentHtml: commentHtml(raw.author, raw.content, replyTo),
          createdAt: raw.createdAt,
        });
      }
    } else {
      const redactedContent = redactPii(content, `wxr:post:${postId}`);
      const rawComments = readComments(item);
      const byId = new Map<string, WxrCommentRaw>();
      for (const raw of rawComments) byId.set(raw.id, raw);
      const blocksMarkdown: string[] = [];
      const blocksHtml: string[] = [];
      for (const raw of rawComments) {
        const parent = raw.parentId === "0" ? null : (byId.get(raw.parentId) ?? null);
        const replyTo = parent === null ? null : displayAuthor(parent.author);
        blocksMarkdown.push(commentMarkdown(raw.author, raw.content, replyTo));
        blocksHtml.push(
          `<blockquote>${commentHtml(raw.author, raw.content, replyTo)}</blockquote>`,
        );
      }
      const bodyHtmlBase = sanitizeHtml(redactedContent.text).trim();
      const bodyHtmlParts = [bodyHtmlBase, ...blocksHtml].filter((part) => part.length > 0);
      const bodyHtml =
        bodyHtmlParts.length > 0
          ? `<article class="legacy-post">${bodyHtmlParts.join("\n")}</article>`
          : `<article class="legacy-post"><p>${escapeHtml(title)}</p></article>`;
      const markdownParts = [htmlToPlainText(bodyHtmlBase).trim(), ...blocksMarkdown].filter(
        (part) => part.length > 0,
      );
      const legacySourceId = `wxr:post:${postId}`;
      salonPosts.push({
        id: deterministicId("salon_post", legacySourceId),
        legacySourceId,
        channel: "threads",
        title,
        bodyMarkdown: markdownParts.join("\n\n").length > 0 ? markdownParts.join("\n\n") : title,
        bodyHtml,
        displayName: author,
        referencedWorkIdsJson: "[]",
        visibility: "public",
        createdAt,
        publishedAt: createdAt,
      });
    }

    if (link.length > 0) {
      const oldPath = normalizeLegacyPath(link);
      if (!seenRedirects.has(oldPath)) {
        seenRedirects.add(oldPath);
        redirects.push({
          oldPath,
          newPath: work !== null ? `/works/${work.slug}` : `/salon/legacy-${postId}`,
          statusCode: 301,
        });
      }
    }
  }

  return { comments, salonPosts, redirects };
}
