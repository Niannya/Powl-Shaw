import { extractVisibleText } from "../algorithms/word-count.ts";
import { formatVisibleDisplayName } from "../text-validation.ts";
import type { AuthorRow } from "../entities/identity.ts";
import type { PublicAccountBadgeDto, PublicAuthorLinkDto } from "./identity.ts";
import type {
  CommentRow,
  WorkAuthorRow,
  WorkChapterRow,
  WorkMarkRow,
  WorkRow,
} from "../entities/works.ts";

export interface PublicWorkDto {
  slug: string;
  title: string;
  subtitleHook: string;
  /** V6 optional author-authored motif tag (`04 §5`, `D69`). */
  motifTag: string;
  structureMode: WorkRow["structure_mode"];
  wordCount: number;
  layoutPreset: WorkRow["layout_preset"];
  allowRobotsIndex: boolean;
}

const ulidPattern = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i;

export function toPublicWorkDto(
  work: Pick<
    WorkRow,
    | "visibility"
    | "slug"
    | "title"
    | "subtitle_hook"
    | "motif_tag"
    | "structure_mode"
    | "word_count"
    | "layout_preset"
    | "allow_robots_index"
  >,
): PublicWorkDto | null {
  if (work.visibility !== "published" || work.slug.length === 0 || ulidPattern.test(work.slug)) {
    return null;
  }
  return {
    slug: work.slug,
    title: work.title,
    subtitleHook: work.subtitle_hook,
    motifTag: work.motif_tag,
    structureMode: work.structure_mode,
    wordCount: work.word_count,
    layoutPreset: work.layout_preset,
    allowRobotsIndex: work.allow_robots_index === 1,
  };
}

export type PublicWorkBylinesDto =
  | { kind: "anonymous"; stageAliasCode: string }
  | {
      kind: "signed";
      authors: (PublicAuthorLinkDto & { postscriptMarkdown: string })[];
    };

type WorkAuthorJoin = { credit: WorkAuthorRow; author: AuthorRow };

function hasOnlyRevealedCredits(
  work: Pick<WorkRow, "id">,
  credits: readonly WorkAuthorRow[],
): boolean {
  return (
    credits.length > 0 &&
    credits.every((credit) => credit.work_id === work.id && credit.is_revealed === 1)
  );
}

/** Supply the complete byline set for this work, including unrevealed credits. */
export function toPublicWorkBylinesDto(
  work: Pick<WorkRow, "id" | "visibility">,
  bylines: readonly WorkAuthorJoin[],
): PublicWorkBylinesDto | null {
  if (work.visibility !== "published" || bylines.length === 0) return null;
  const credits = bylines.map(({ credit }) => credit);
  if (credits.some((credit) => credit.work_id !== work.id)) return null;
  if (credits.some((credit) => credit.is_revealed !== 1)) {
    const stageAliasCode = credits[0]?.stage_alias_code;
    if (!stageAliasCode || !credits.every((credit) => credit.stage_alias_code === stageAliasCode)) {
      return null;
    }
    return { kind: "anonymous", stageAliasCode };
  }
  if (bylines.some(({ credit, author }) => credit.author_id !== author.id)) return null;
  return {
    kind: "signed",
    authors: [...bylines]
      // Unclaimed historical pen names are blank on public work surfaces; the
      // work still renders with an empty byline instead of leaking the old name.
      .filter(({ author }) => author.claimed_by_user_id !== null)
      .sort((a, b) => a.credit.sort_order - b.credit.sort_order)
      .map(({ author, credit }) => ({
        slug: author.slug,
        displayName: formatVisibleDisplayName(author.display_name),
        postscriptMarkdown: credit.coauthor_postscript_md,
      })),
  };
}

export interface PublicWorkSidenoteDto {
  id: string;
  index: number;
  label: string;
  contentHtml: string;
}

export interface PublicWorkBgmDto {
  title: string;
  artist: string;
  lyricQuote: string;
}

export interface PublicWorkReadingDto {
  contentHtml: string;
  sidenotes: PublicWorkSidenoteDto[];
  bgm: PublicWorkBgmDto | null;
}

/**
 * Single-layer hover snippet preview payload for `GET /api/works/[slug]/preview` (`01 §3`, `06 §3.1`, `08 §3.2`, `D75`).
 * Strictly plain-text excerpt (zero raw HTML), never leaks `user_id`, ULIDs, or unrevealed real author names.
 */
export interface WorkHoverPreviewDto {
  readonly slug: string;
  readonly title: string;
  readonly motifTag: string;
  readonly bylines: PublicWorkBylinesDto;
  readonly wordCount: number;
  readonly excerpt: string;
  readonly isRevealed: boolean;
}
export type WorkHoverPreviewDTO = WorkHoverPreviewDto;

export const WORK_HOVER_PREVIEW_MAX_EXCERPT_CHARS = 120 as const;

export function toWorkHoverPreviewDto(
  work: WorkRow,
  bylines: PublicWorkBylinesDto,
  audience: "guest" | "member" = "guest",
  customExcerptPlainText?: string,
): WorkHoverPreviewDto | null {
  if (work.slug.length === 0 || ulidPattern.test(work.slug)) {
    return null;
  }
  if (work.visibility === "members_only") {
    if (audience !== "member") return null;
  } else if (work.visibility !== "published") {
    return null;
  }

  const rawSource =
    customExcerptPlainText !== undefined
      ? customExcerptPlainText
      : work.subtitle_hook.trim().length > 0
        ? work.subtitle_hook
        : extractVisibleText(work.content_html, "count");
  const normalized = rawSource.replace(/\s+/gu, " ").trim();
  const chars = Array.from(normalized);
  const excerpt =
    chars.length <= WORK_HOVER_PREVIEW_MAX_EXCERPT_CHARS
      ? normalized
      : `${chars
          .slice(0, WORK_HOVER_PREVIEW_MAX_EXCERPT_CHARS - 2)
          .join("")
          .trimEnd()}……`;

  return {
    slug: work.slug,
    title: work.title,
    motifTag: work.motif_tag,
    bylines,
    wordCount: work.word_count,
    excerpt,
    isRevealed: bylines.kind === "signed",
  };
}

/**
 * Read-only CSS source gate for `[ 查看装帧源码 ]` drawer (`04 §3.2`, `D75`).
 * Strictly returns `null` unless:
 * 1. `work.visibility === "published"`,
 * 2. `isRevealed` (`bylines.kind === "signed"`, preventing blind-review CSS style fingerprinting),
 * 3. the author explicitly opted in via `typography_config_json.shareCustomCssSource === true`
 *    (default `false`, preventing accidental raw CSS comment leaks on 13-plane `strictly_isolated` aliases),
 * 4. and `raw_custom_css` is non-empty.
 */
export function toPublicCustomCssSource(
  work: Pick<WorkRow, "visibility" | "raw_custom_css" | "typography_config_json">,
  bylines: PublicWorkBylinesDto,
): string | null {
  if (work.visibility !== "published" || bylines.kind !== "signed") {
    return null;
  }
  const typographyCfg = readJson(work.typography_config_json);
  if (!isRecord(typographyCfg) || typographyCfg.shareCustomCssSource !== true) {
    return null;
  }
  const trimmed = work.raw_custom_css.trim();
  return trimmed.length > 0 ? work.raw_custom_css : null;
}

/**
 * Extracts an optional Taper-style leading `/* ... *\/` artist note from opted-in `raw_custom_css` (`04 §3.2`, `D75`).
 */
export function extractCustomCssArtistNote(rawCss: string): {
  readonly artistNote: string | null;
  readonly cssBody: string;
} {
  const match = /^\s*\/\*([\s\S]*?)\*\/\s*/u.exec(rawCss);
  if (!match) {
    return { artistNote: null, cssBody: rawCss.trim() };
  }
  const cleanedNote = (match[1] ?? "")
    .split(/\r?\n/u)
    .map((line) => line.replace(/^\s*\*\s?/u, "").trimEnd())
    .join("\n")
    .trim();
  const remainder = rawCss.slice(match[0].length).trim();
  if (cleanedNote.length === 0) {
    return { artistNote: null, cssBody: remainder };
  }
  return { artistNote: cleanedNote, cssBody: remainder };
}

function readJson(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function projectSidenotes(text: string): PublicWorkSidenoteDto[] {
  const notes = readJson(text);
  if (!Array.isArray(notes)) return [];
  const result: PublicWorkSidenoteDto[] = [];
  for (const note of notes) {
    if (
      isRecord(note) &&
      typeof note.id === "string" &&
      note.id !== "" &&
      typeof note.index === "number" &&
      Number.isSafeInteger(note.index) &&
      typeof note.label === "string" &&
      typeof note.contentHtml === "string"
    ) {
      result.push({
        id: note.id,
        index: note.index,
        label: note.label,
        contentHtml: note.contentHtml,
      });
    }
  }
  return result;
}

function projectBgm(text: string | null): PublicWorkBgmDto | null {
  const bgm = readJson(text);
  if (
    !isRecord(bgm) ||
    typeof bgm.title !== "string" ||
    typeof bgm.artist !== "string" ||
    typeof bgm.lyricQuote !== "string"
  ) {
    return null;
  }
  return { title: bgm.title, artist: bgm.artist, lyricQuote: bgm.lyricQuote };
}

/** HTML is already sanitized by the writing pipeline; this projector only selects fields. */
export function toPublicWorkReadingDto(work: WorkRow): PublicWorkReadingDto | null {
  if (work.visibility !== "published") return null;
  return {
    contentHtml: work.content_html,
    sidenotes: projectSidenotes(work.sidenotes_json),
    bgm: projectBgm(work.bgm_meta_json),
  };
}

export interface PublicWorkChapterDto {
  slug: string;
  title: string;
  contentHtml: string;
  sidenotes: PublicWorkSidenoteDto[];
  wordCount: number;
}

export function toPublicWorkChapterDto(
  work: WorkRow,
  chapter: WorkChapterRow,
): PublicWorkChapterDto | null {
  if (
    work.visibility !== "published" ||
    work.structure_mode !== "multi_chapter" ||
    chapter.work_id !== work.id ||
    chapter.visibility !== "published"
  ) {
    return null;
  }
  return {
    slug: chapter.slug,
    title: chapter.title,
    contentHtml: chapter.content_html,
    sidenotes: projectSidenotes(chapter.sidenotes_json),
    wordCount: chapter.word_count,
  };
}

export interface PublicWorkMarkDto {
  readStatus: NonNullable<WorkMarkRow["read_status"]>;
  tags: string[];
  shortMemo: string;
}

/** Public book-mark visibility also needs the reading module's access checks. */
export function toPublicWorkMarkDto(
  row: WorkMarkRow,
  author: AuthorRow,
  work: Pick<WorkRow, "id" | "visibility">,
  credits: readonly WorkAuthorRow[],
): PublicWorkMarkDto | null {
  if (
    row.is_public !== 1 ||
    row.author_id !== author.id ||
    row.target_type !== "work" ||
    row.target_id !== work.id ||
    row.read_status === null ||
    work.visibility !== "published" ||
    !hasOnlyRevealedCredits(work, credits)
  ) {
    return null;
  }
  const tags = readJson(row.tags_json);
  return {
    readStatus: row.read_status,
    tags: Array.isArray(tags)
      ? tags.filter((tag): tag is string => typeof tag === "string" && tag.length <= 24).slice(0, 5)
      : [],
    shortMemo: row.short_memo,
  };
}

export type PublicCommentDto =
  | { kind: "removed" }
  | {
      kind: "comment";
      displayName: string;
      readonly publicProfile?: PublicAccountBadgeDto;
      contentHtml: string;
      isWorkAuthor: boolean;
      hasHeimuSpoiler: boolean;
    };

/** Group one-level replies on the server, without returning the internal comment IDs. */
export function toPublicCommentDto(
  row: CommentRow,
  work: Pick<WorkRow, "id" | "visibility">,
  credits: readonly WorkAuthorRow[],
): PublicCommentDto | null {
  if (work.visibility !== "published" || row.work_id !== work.id) return null;
  if (row.deleted_at !== null) return { kind: "removed" };
  if (credits.some((credit) => credit.work_id !== work.id)) return null;
  const isAnonymous = row.is_work_author_anon === 1;
  if (
    isAnonymous &&
    (row.author_id !== null ||
      !row.display_name ||
      credits.length === 0 ||
      !credits.every((credit) => credit.stage_alias_code === row.display_name))
  ) {
    return null;
  }
  const isWorkAuthor =
    isAnonymous ||
    (row.author_id !== null &&
      hasOnlyRevealedCredits(work, credits) &&
      credits.some((credit) => credit.author_id === row.author_id));
  return {
    kind: "comment",
    displayName: row.display_name,
    contentHtml: row.content_html,
    isWorkAuthor,
    hasHeimuSpoiler: row.has_heimu_spoiler === 1,
  };
}
