import type { PublicWorkBgmDto, PublicWorkSidenoteDto } from "@powlshaw/contracts";
export interface StudioChapterRecord {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly sortOrder: number;
  readonly contentHtml: string;
  readonly contentDocJson: string | null;
  readonly sidenotes: readonly PublicWorkSidenoteDto[];
  readonly visibility: string;
}

// The editor's private whole-work draft owns the complete chapter list. Temporary
// IDs never become work_chapters foreign keys, even when the active chapter is new.
type DraftBody = Pick<StudioChapterRecord, "contentHtml" | "contentDocJson"> & {
  sidenotes?: readonly PublicWorkSidenoteDto[];
};
export function canPublishChapters(
  chapters: readonly Pick<StudioChapterRecord, "visibility">[],
  visibility: string,
) {
  return (
    visibility === "draft" ||
    chapters.some(
      (ch) =>
        ch.visibility === "published" ||
        (visibility === "members_only" && ch.visibility === "members_only"),
    )
  );
}

export function newestStudioDraft<
  T extends { baseVersion: number; chapterId: string | null; updatedAt: string },
>(drafts: readonly T[], version: number, ids: readonly string[]): T | undefined {
  return drafts
    .filter((d) => d.baseVersion === version && (d.chapterId === null || ids.includes(d.chapterId)))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

export function readDraftNotes(raw: string | undefined) {
  if (!raw) return undefined;
  try {
    const notes: unknown = JSON.parse(raw);
    return validNotes(notes) ? notes : undefined;
  } catch {
    return undefined;
  }
}
function validNotes(notes: unknown): notes is PublicWorkSidenoteDto[] {
  return (
    Array.isArray(notes) &&
    notes.every(
      (n) =>
        n &&
        typeof n.id === "string" &&
        typeof n.index === "number" &&
        typeof n.label === "string" &&
        typeof n.contentHtml === "string",
    )
  );
}
type Mode = "single" | "multi_chapter";
interface RestoredDraft {
  bgm?: PublicWorkBgmDto | undefined;
  structureMode: Mode;
  single: DraftBody | null;
  active: DraftBody;
  activeChapterId: string | null;
  chapters: StudioChapterRecord[];
}

export function draftDocument(
  chapters: readonly StudioChapterRecord[],
  activeChapterId: string | null,
  contentHtml: string,
  contentDocJson: string | null,
  structureMode: Mode = chapters.length ? "multi_chapter" : "single",
  single: DraftBody | null = null,
  sidenotes?: readonly PublicWorkSidenoteDto[],
  bgm?: PublicWorkBgmDto,
) {
  return JSON.stringify({
    kind: "ps-chapters-v2",
    bgm,
    structureMode,
    single: structureMode === "single" ? { contentHtml, contentDocJson, sidenotes } : single,
    activeChapterId,
    // Both the local recovery comparison and the server use this stable field order.
    chapters: chapters.map((ch) => {
      const current = structureMode === "multi_chapter" && ch.id === activeChapterId;
      return {
        id: ch.id,
        slug: ch.slug,
        title: ch.title,
        sortOrder: ch.sortOrder,
        contentHtml: current ? contentHtml : ch.contentHtml,
        contentDocJson: current ? contentDocJson : ch.contentDocJson,
        sidenotes: current ? (sidenotes ?? ch.sidenotes) : ch.sidenotes,
        visibility: ch.visibility,
      };
    }),
  });
}

function isChapter(ch: unknown): ch is StudioChapterRecord {
  if (!ch || typeof ch !== "object") return false;
  const c = ch as Partial<StudioChapterRecord>;
  return (
    typeof c.id === "string" &&
    !!c.id &&
    typeof c.title === "string" &&
    typeof c.slug === "string" &&
    typeof c.contentHtml === "string" &&
    (typeof c.contentDocJson === "string" || c.contentDocJson === null) &&
    Number.isInteger(c.sortOrder) &&
    typeof c.visibility === "string" &&
    validNotes(c.sidenotes)
  );
}

export function readChapterDraft(
  value: string | null | undefined,
  existing: readonly StudioChapterRecord[] = [],
  html = "",
): RestoredDraft | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as {
      type?: unknown;
      kind?: unknown;
      bgm?: PublicWorkBgmDto;
      structureMode?: unknown;
      single?: DraftBody | null;
      activeChapterId?: unknown;
      chapters?: unknown;
    } | null;
    // Bare Tiptap documents at the root key were single works, even if the
    // published work still has chapters. Chapter-specific keys are read separately.
    if (parsed?.type === "doc" && !parsed.kind) {
      const single = { contentHtml: html, contentDocJson: value };
      return {
        structureMode: "single",
        single,
        active: single,
        chapters: [...existing],
        activeChapterId: existing[0]?.id ?? null,
      };
    }
    if (parsed?.kind !== "ps-chapters-v1" && parsed?.kind !== "ps-chapters-v2") return null;
    const legacy = parsed.kind === "ps-chapters-v1";
    const structureMode = legacy ? "multi_chapter" : parsed.structureMode;
    const single = legacy ? null : parsed.single;
    const { activeChapterId, chapters, bgm } = parsed;
    if (
      bgm !== undefined &&
      (!bgm ||
        typeof bgm.title !== "string" ||
        typeof bgm.artist !== "string" ||
        typeof bgm.lyricQuote !== "string")
    )
      return null;
    if (single?.sidenotes !== undefined && !validNotes(single.sidenotes)) return null;
    if (
      (structureMode !== "single" && structureMode !== "multi_chapter") ||
      (single !== null &&
        (typeof single?.contentHtml !== "string" ||
          (single.contentDocJson !== null && typeof single.contentDocJson !== "string"))) ||
      (activeChapterId !== null && typeof activeChapterId !== "string") ||
      !Array.isArray(chapters) ||
      !chapters.every(isChapter) ||
      new Set(chapters.map((ch) => ch.id)).size !== chapters.length
    )
      return null;
    const chapter = chapters.find((ch) => ch.id === activeChapterId);
    if (activeChapterId !== null && !chapter) return null;
    const active = structureMode === "single" ? single : chapter;
    return active ? { bgm, structureMode, single, active, activeChapterId, chapters } : null;
  } catch {
    return null;
  }
}

// Manual and automatic writes share a queue. A late response cannot acknowledge
// edits made while that request was in flight, or race a newer write on the server.
export class DraftSaveQueue {
  private revision = 0;
  private savedRevision = 0;
  private tail = Promise.resolve();

  get dirty() {
    return this.revision !== this.savedRevision;
  }
  edit() {
    this.revision++;
  }
  reset() {
    this.edit();
    this.savedRevision = this.revision;
  }
  drain() {
    return this.tail;
  }
  save<T>(send: () => Promise<T>, onSaved: (value: T) => void): Promise<void> {
    const version = this.revision;
    const request = this.tail.then(async () => {
      if (version !== this.revision) return;
      try {
        const value = await send();
        if (version !== this.revision) return;
        this.savedRevision = version;
        onSaved(value);
      } catch (error) {
        if (version === this.revision) throw error;
      }
    });
    this.tail = request.catch(() => {});
    return request;
  }
}
