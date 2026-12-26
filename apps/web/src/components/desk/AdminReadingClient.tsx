"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import type { SiteCopyCatalog } from "@powlshaw/contracts";
import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import type { ReadingScheduleWeekDto } from "@powlshaw/contracts";
import { DeskAdminShell } from "@/components/desk/DeskAdminShell";
import {
  ArictiaButton,
  EmptyState,
  HairlineInput,
  HairlineSelect,
  HairlineTextarea,
  Icon,
  IndexTab,
  PaperButton,
  PaperDialog,
  RouteHeadingFocus,
  SectionRule,
  StatusNotice,
} from "@/components/primitives";
import { formatSiteCopy } from "@/config/site-copy";
import type { EXTENDED_COPY_SOURCES } from "@/config/copy-atlas";
type P2Copy = (typeof EXTENDED_COPY_SOURCES)["p2"];
type P5Copy = (typeof EXTENDED_COPY_SOURCES)["p5"];
import { formatRetryAfterMessage, parseRetryAfterSeconds } from "@/lib/ui/rate-limit-notice";

export interface AdminReadingBookItem {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly bookAuthor: string;
  readonly introMarkdown: string;
  readonly scheduleWeeks: readonly ReadingScheduleWeekDto[];
  readonly status: "recruiting" | "active" | "concluded" | "taken_down";
  readonly accessMode: "enrolled_only" | "concluded_members_readonly";
  readonly copyrightBasis: "public_domain" | "licensed" | "club_internal_study";
  readonly copyrightNote: string;
  readonly deletedAt: string | null;
  readonly takenDownAt: string | null;
  readonly coverUrl?: string | null;
  readonly hasCover?: boolean;
  readonly coverVersion?: string;
  readonly totalChapters: number;
  readonly enrolledMemberCount: number;
  readonly totalSharedBubblesCount: number;
  readonly createdDateLabel: string;
}

export interface AdminReadingClientProps {
  readonly actor: {
    readonly username: string;
    readonly role: "admin" | "curator" | "member";
  };
  readonly initialBooks: readonly AdminReadingBookItem[];
}

interface FeedbackState {
  readonly variant: "success" | "error" | "info";
  readonly message: string;
}

interface ScheduleRowDraft {
  readonly rowKey: string;
  readonly weekNumber: string;
  readonly label: string;
  readonly targetChapterIndex: string;
  readonly dueAt?: string;
}

type EditableStatus = AdminReadingBookItem["status"];
type AccessMode = AdminReadingBookItem["accessMode"];
type CopyrightBasis = AdminReadingBookItem["copyrightBasis"];

function normalizeAccessMode(value: unknown): AccessMode {
  return value === "concluded_members_readonly" ? "concluded_members_readonly" : "enrolled_only";
}

function normalizeCopyrightBasis(value: unknown): CopyrightBasis {
  if (value === "licensed" || value === "club_internal_study") {
    return value;
  }
  return "public_domain";
}

function normalizeBooksPayload(raw: unknown): AdminReadingBookItem[] {
  if (!Array.isArray(raw)) return [];
  const items: AdminReadingBookItem[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const rawStatus = record["status"];
    const status: AdminReadingBookItem["status"] =
      rawStatus === "active" || rawStatus === "concluded" || rawStatus === "taken_down"
        ? rawStatus
        : "recruiting";
    const weeksRaw = Array.isArray(record["scheduleWeeks"]) ? record["scheduleWeeks"] : [];
    const scheduleWeeks: ReadingScheduleWeekDto[] = [];
    for (const w of weeksRaw) {
      if (typeof w !== "object" || w === null) continue;
      const wr = w as Record<string, unknown>;
      const weekNumber = Number(wr["weekNumber"]);
      const targetChapterIndex = Number(wr["targetChapterIndex"]);
      const label = typeof wr["label"] === "string" ? wr["label"] : "";
      if (Number.isInteger(weekNumber) && Number.isInteger(targetChapterIndex)) {
        scheduleWeeks.push({
          weekNumber,
          label,
          targetChapterIndex,
          ...(typeof wr["dueAt"] === "string" ? { dueAt: wr["dueAt"] } : {}),
        });
      }
    }
    items.push({
      id: String(record["id"] ?? ""),
      slug: String(record["slug"] ?? ""),
      title: String(record["title"] ?? ""),
      bookAuthor: String(record["bookAuthor"] ?? ""),
      introMarkdown: String(record["introMarkdown"] ?? ""),
      scheduleWeeks,
      status,
      accessMode: normalizeAccessMode(record["accessMode"]),
      copyrightBasis: normalizeCopyrightBasis(record["copyrightBasis"]),
      copyrightNote: String(record["copyrightNote"] ?? ""),
      deletedAt: typeof record["deletedAt"] === "string" ? record["deletedAt"] : null,
      takenDownAt: typeof record["takenDownAt"] === "string" ? record["takenDownAt"] : null,
      ...(typeof record["coverUrl"] === "string" || record["coverUrl"] === null
        ? { coverUrl: record["coverUrl"] }
        : {}),
      ...(typeof record["hasCover"] === "boolean" ? { hasCover: record["hasCover"] } : {}),
      ...(typeof record["coverVersion"] === "string"
        ? { coverVersion: record["coverVersion"] }
        : {}),
      totalChapters: Number(record["totalChapters"] ?? 0),
      enrolledMemberCount: Number(record["enrolledMemberCount"] ?? 0),
      totalSharedBubblesCount: Number(record["totalSharedBubblesCount"] ?? 0),
      createdDateLabel: String(record["createdDateLabel"] ?? ""),
    });
  }
  return items;
}

function buildDefaultScheduleRows(): ScheduleRowDraft[] {
  return [1, 2, 3, 4].map((num) => ({
    rowKey: `week-default-${num}`,
    weekNumber: String(num),
    label: "",
    targetChapterIndex: String(num),
  }));
}

function toScheduleDrafts(
  weeks: readonly ReadingScheduleWeekDto[],
  nextSeq: () => number,
): ScheduleRowDraft[] {
  if (weeks.length === 0) return [];
  return weeks.map((week) => ({
    rowKey: `week-${nextSeq()}`,
    weekNumber: String(week.weekNumber),
    label: week.label,
    targetChapterIndex: String(week.targetChapterIndex),
    dueAt:
      week.dueAt && Number.isFinite(Date.parse(week.dueAt))
        ? new Date(Date.parse(week.dueAt) - new Date(week.dueAt).getTimezoneOffset() * 60000)
            .toISOString()
            .slice(0, 19)
        : "",
  }));
}

function resolveExpectedMime(fileName: string): string | null {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith(".epub")) return "application/epub+zip";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "text/markdown";
  if (lower.endsWith(".txt")) return "text/plain";
  return null;
}

interface AdminChapterRow {
  readonly id: string;
  readonly chapterIndex: number;
  readonly title: string;
  readonly wordCount: number;
  readonly bubbleCount: number;
  readonly previewText: string;
}

function resolveApiErrorMessage(
  catalog: SiteCopyCatalog,
  p2Copy: P2Copy,
  p5Copy: P5Copy,
  status: number,
  errorCode?: string,
  detail?: string,
  retryAfterSeconds?: number | null,
): string {
  if (errorCode === "unauthorized" || status === 401) {
    return catalog.errors.unauthorized;
  }
  if (errorCode === "forbidden" || errorCode === "book_taken_down" || status === 403) {
    return errorCode === "book_taken_down"
      ? p5Copy.adminReading.takenDownReadonlyNotice
      : catalog.errors.forbiddenTitle;
  }
  if (errorCode === "not_found" || errorCode === "target_not_found" || status === 404) {
    return catalog.errors.notFoundTitle;
  }
  if (errorCode === "slug_taken") return p5Copy.adminReading.slugTaken;
  if (errorCode === "target_mismatch") return p5Copy.adminReading.uploadTargetMismatchError;
  if (errorCode === "book_already_has_chapters") {
    return p5Copy.adminReading.uploadAlreadyHasChaptersError;
  }
  if (status === 409) {
    return catalog.errors.versionConflict;
  }
  if (errorCode === "rate_limited" || status === 429) {
    return formatRetryAfterMessage(retryAfterSeconds);
  }
  if (
    errorCode === "invalid_input" ||
    errorCode === "invalid_json" ||
    errorCode === "invalid_request" ||
    status === 400
  ) {
    return detail ? `${p2Copy.auth.errorInvalidInput}（${detail}）` : p2Copy.auth.errorInvalidInput;
  }
  if (status >= 500) {
    return `${catalog.errors.serviceUnavailableTitle}：${catalog.errors.serviceUnavailableDescription}`;
  }
  return detail || catalog.errors.unexpectedErrorDescription;
}

function formatStatusLabel(
  catalog: SiteCopyCatalog,
  p5Copy: P5Copy,
  status: AdminReadingBookItem["status"],
): string {
  switch (status) {
    case "recruiting":
      return catalog.pages.reading.statusRecruiting;
    case "active":
      return catalog.pages.reading.statusActive;
    case "concluded":
      return catalog.pages.reading.statusConcluded;
    case "taken_down":
      return p5Copy.adminReading.takedownStatusBadge;
  }
}

function formatCopyrightBasisLabel(basis: CopyrightBasis, p5Copy: P5Copy): string {
  switch (basis) {
    case "public_domain":
      return p5Copy.adminReading.copyrightPublicDomain;
    case "licensed":
      return p5Copy.adminReading.copyrightLicensed;
    case "club_internal_study":
      return p5Copy.adminReading.copyrightClubInternal;
  }
}

function isBookTakenDown(book: AdminReadingBookItem): boolean {
  return book.status === "taken_down" || book.takenDownAt !== null;
}

function canUploadToBook(book: AdminReadingBookItem): boolean {
  return !isBookTakenDown(book) && book.deletedAt === null;
}

// Same file limit as the admin cover route, excluding multipart overhead.
const MAX_READING_COVER_BYTES = 8 * 1024 * 1024;

type CoverPreview =
  | { status: "loading" }
  | { status: "ready"; coverUrl: string }
  | { status: "missing" }
  | { status: "error" };

function ReadingCoverEditor({ book }: { book: AdminReadingBookItem }) {
  const catalog = useSiteCopy();
  const p2Copy = useExtraCopy("p2");
  const p5Copy = useExtraCopy("p5");
  const router = useRouter();
  const hintId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const canUpload = canUploadToBook(book);
  // Older admin lists omit cover metadata. Public 404s can mean restricted
  // access, so leave the idempotent admin removal available in that case.
  const [hasCover, setHasCover] = useState(
    book.hasCover ??
      (!canUpload || book.coverUrl === undefined ? undefined : Boolean(book.coverUrl)),
  );
  const publicPath = `/api/media/reading-covers/${encodeURIComponent(book.slug)}`;
  const [previewUrl, setPreviewUrl] = useState(
    book.coverVersion
      ? `${publicPath}?v=${encodeURIComponent(book.coverVersion)}`
      : book.coverUrl || publicPath,
  );
  const [cover, setCover] = useState<CoverPreview>(
    canUpload && hasCover !== false ? { status: "loading" } : { status: "missing" },
  );
  const [busy, setBusy] = useState<"uploading" | "removing" | null>(null);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);

  // Keep the same effect alive from the GET through display of its blob.
  const mediaPreviewActive =
    (cover.status === "loading" && !busy) ||
    (cover.status === "ready" && cover.coverUrl.startsWith("blob:"));

  useEffect(() => {
    if (!canUpload || !mediaPreviewActive) return;
    const controller = new AbortController();
    const { signal } = controller;
    let objectUrl: string | undefined;
    async function loadCover() {
      if (signal.aborted) return;
      try {
        const response = await fetch(previewUrl, {
          method: "GET",
          cache: "no-store",
          signal,
        });
        if (signal.aborted) return;
        if (!response.ok) {
          setCover({ status: response.status === 404 && !hasCover ? "missing" : "error" });
          return;
        }
        const blob = await response.blob();
        if (signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setCover({ status: "ready", coverUrl: objectUrl });
      } catch {
        if (!signal.aborted) setCover({ status: "error" });
      }
    }
    // Strict Mode can clean up the first mount before its request starts.
    queueMicrotask(() => void loadCover());
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [canUpload, hasCover, mediaPreviewActive, previewUrl]);

  async function updateCover(file: File | null) {
    if (busy || (file && !canUpload)) return;
    if (file && file.size === 0) {
      setFeedback({ variant: "error", message: "封面文件为空，请重新选择。" });
      return;
    }
    if (file && file.size > MAX_READING_COVER_BYTES) {
      setFeedback({ variant: "error", message: "封面文件不能超过 8 MiB。" });
      return;
    }
    setBusy(file ? "uploading" : "removing");
    setFeedback(null);
    try {
      let body: FormData | null = null;
      if (file) {
        body = new FormData();
        body.set("file", file);
      }
      const response = await fetch(`/api/admin/reading/${encodeURIComponent(book.slug)}/cover`, {
        method: file ? "POST" : "DELETE",
        body,
      });
      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        coverUrl?: string;
      };
      if (!response.ok || !payload.ok) {
        setFeedback({
          variant: "error",
          message: resolveApiErrorMessage(catalog, p2Copy, p5Copy, response.status, payload.error),
        });
        return;
      }
      setHasCover(file !== null);
      if (!file) {
        setCover({ status: "missing" });
      } else if (typeof payload.coverUrl === "string" && payload.coverUrl) {
        setPreviewUrl(payload.coverUrl);
        setCover({ status: "ready", coverUrl: payload.coverUrl });
      } else {
        setCover({ status: "error" });
        return;
      }
      setFeedback({ variant: "success", message: file ? "封面已保存。" : "封面已移除。" });
      router.refresh();
    } catch {
      setFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-4 border-t border-[var(--border-hair)] pt-4 sm:flex-row sm:items-start">
      <div
        aria-live="polite"
        aria-busy={cover.status === "loading"}
        className="flex h-[180px] w-[120px] shrink-0 flex-col items-center justify-center overflow-hidden border border-[var(--border-hair)] bg-[var(--bg-sheet)] font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]"
      >
        {cover.status === "ready" ? (
          <Image
            key={cover.coverUrl}
            src={cover.coverUrl}
            alt={`${book.title}封面`}
            width={120}
            height={180}
            unoptimized
            className="h-full w-full object-contain"
            // next/image reassigns src on mount when given onError.
            onErrorCapture={() => setCover({ status: "error" })}
          />
        ) : cover.status === "error" ? (
          <>
            <span>封面加载失败</span>
            <PaperButton
              type="button"
              variant="secondary"
              disabled={busy !== null}
              onClick={() => setCover({ status: "loading" })}
            >
              {catalog.errors.retryAction}
            </PaperButton>
          </>
        ) : cover.status === "missing" ? (
          hasCover === false || (canUpload && !hasCover) ? (
            "暂无封面"
          ) : (
            "封面无法预览"
          )
        ) : (
          "封面加载中…"
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
          共读封面
        </span>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          hidden
          disabled={busy !== null || !canUpload}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void updateCover(file);
          }}
        />
        <div className="flex flex-wrap gap-2">
          <PaperButton
            type="button"
            variant="secondary"
            aria-describedby={hintId}
            busy={busy === "uploading"}
            busyLabel="上传中…"
            disabled={busy !== null || !canUpload}
            onClick={() => fileInputRef.current?.click()}
          >
            上传/更换封面
          </PaperButton>
          {hasCover !== false ? (
            <PaperButton
              type="button"
              variant="secondary"
              aria-describedby={hintId}
              busy={busy === "removing"}
              busyLabel="移除中…"
              disabled={busy !== null}
              onClick={() => void updateCover(null)}
            >
              移除封面
            </PaperButton>
          ) : null}
        </div>
        <span
          id={hintId}
          className="font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.6] text-[var(--ink-muted)]"
        >
          {canUpload
            ? "支持 PNG、JPEG、WebP 或 GIF，文件不超过 8 MiB。封面操作即时生效。"
            : "书目已下架，无法上传或更换封面。"}
        </span>
        {feedback ? (
          <StatusNotice variant={feedback.variant}>{feedback.message}</StatusNotice>
        ) : null}
      </div>
    </div>
  );
}

export function AdminReadingClient({ actor, initialBooks }: Readonly<AdminReadingClientProps>) {
  const catalog = useSiteCopy();
  const formCopy = useExtraCopy("forms");
  const p2Copy = useExtraCopy("p2");
  const p3Copy = useExtraCopy("p3");
  const p5Copy = useExtraCopy("p5");

  const router = useRouter();
  const fileInputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const seqRef = useRef(1);
  const chapterRequest = useRef(0);
  const mountedRef = useRef(true);
  const pollTimerRef = useRef<number | null>(null);

  const nextRowKey = () => {
    const val = seqRef.current;
    seqRef.current += 1;
    return val;
  };

  const [books, setBooks] = useState<readonly AdminReadingBookItem[]>(initialBooks);
  // Never silently pre-select an existing book on mount; require explicit selection
  // or a newly saved book so another admin cannot accidentally overwrite an existing book.
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null);
  const [targetSelectTouched, setTargetSelectTouched] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);
  const [subTab, setSubTab] = useState<"list" | "edit" | "upload" | "chapters">("list");
  const [chaptersList, setChaptersList] = useState<readonly AdminChapterRow[]>([]);
  const [chaptersLoading, setChaptersLoading] = useState(false);
  const [chapterTitleDrafts, setChapterTitleDrafts] = useState<Record<string, string>>({});
  const [chapterBusyId, setChapterBusyId] = useState<string | null>(null);
  const [chapterFeedback, setChapterFeedback] = useState<FeedbackState | null>(null);

  // Create / Edit form state
  const [editingSlug, setEditingSlug] = useState<string | null>(null);
  const [slugInput, setSlugInput] = useState("");
  const [titleInput, setTitleInput] = useState("");
  const [bookAuthorInput, setBookAuthorInput] = useState("");
  const [introInput, setIntroInput] = useState("");
  const [statusInput, setStatusInput] = useState<EditableStatus>("recruiting");
  const [accessModeInput, setAccessModeInput] = useState<AccessMode>("enrolled_only");
  const [copyrightBasisInput, setCopyrightBasisInput] = useState<CopyrightBasis>("public_domain");
  const [copyrightNoteInput, setCopyrightNoteInput] = useState("");
  const [scheduleRows, setScheduleRows] = useState<ScheduleRowDraft[]>(buildDefaultScheduleRows);
  const [savingBook, setSavingBook] = useState(false);

  // Upload & split panel state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadStage, setUploadStage] = useState<string | null>(null);
  const [uploadFeedback, setUploadFeedback] = useState<FeedbackState | null>(null);
  const [overwriteConfirmTarget, setOverwriteConfirmTarget] = useState<{
    readonly book: AdminReadingBookItem;
    readonly file: File;
  } | null>(null);
  const [overwriteConfirmSlug, setOverwriteConfirmSlug] = useState("");

  // Emergency takedown two-step dialog state
  const [takedownTarget, setTakedownTarget] = useState<AdminReadingBookItem | null>(null);
  const [takedownConfirmSlug, setTakedownConfirmSlug] = useState("");
  const [takedownSubmitting, setTakedownSubmitting] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, []);

  const uploadableBooks = books.filter(canUploadToBook);
  const selectedBook = books.find((item) => item.id === selectedBookId) ?? null;
  const editingBook = books.find((item) => item.slug === editingSlug);
  const uploadableSelectedBook =
    selectedBook && canUploadToBook(selectedBook) ? selectedBook : null;

  const refreshBooksFromApi = async (): Promise<AdminReadingBookItem[] | null> => {
    const response = await fetch("/api/admin/reading", { cache: "no-store" });
    if (!response.ok) return null;
    const raw = (await response.json()) as unknown;
    const normalized = normalizeBooksPayload(raw);
    if (mountedRef.current) {
      setBooks(normalized);
      setSelectedBookId((prev) => {
        if (!prev) return null;
        const stillUploadable = normalized.find(
          (item) => item.id === prev && canUploadToBook(item),
        );
        return stillUploadable ? prev : null;
      });
    }
    return normalized;
  };

  async function changeDeleted(book: AdminReadingBookItem) {
    if (!book.deletedAt && !window.confirm(p5Copy.adminReading.deleteHint)) return;
    setSavingBook(true);
    try {
      const res = await fetch("/api/admin/reading", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug: book.slug, deleted: !book.deletedAt }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        setFeedback({
          variant: "error",
          message: resolveApiErrorMessage(catalog, p2Copy, p5Copy, res.status, errBody.error),
        });
        return;
      }
      await refreshBooksFromApi();
      router.refresh();
      if (editingSlug === book.slug) {
        setEditingSlug(null);
      }
      if (selectedBookId === book.id) {
        setSelectedBookId(null);
      }
      setFeedback({ variant: "success", message: p5Copy.adminReading.saved });
    } catch {
      setFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      setSavingBook(false);
    }
  }

  const isCurrentChapterRequest = (request: number) =>
    mountedRef.current && request === chapterRequest.current;

  const loadBookChapters = async (slug: string | null) => {
    const request = ++chapterRequest.current;
    setChaptersList([]);
    setChapterTitleDrafts({});
    setChapterBusyId(null);
    setChapterFeedback(null);
    setChaptersLoading(slug !== null);
    if (slug === null) return;
    try {
      const res = await fetch(`/api/admin/reading/${encodeURIComponent(slug)}/chapters`, {
        cache: "no-store",
      });
      if (!isCurrentChapterRequest(request)) return;
      if (!res.ok) {
        setChapterFeedback({
          variant: "error",
          message: resolveApiErrorMessage(catalog, p2Copy, p5Copy, res.status),
        });
        return;
      }
      const data = (await res.json()) as { chapters?: AdminChapterRow[] };
      if (!isCurrentChapterRequest(request)) return;
      const rows = Array.isArray(data.chapters) ? data.chapters : [];
      setChaptersList(rows);
      setChapterTitleDrafts(Object.fromEntries(rows.map((r) => [r.id, r.title])));
    } catch {
      if (!isCurrentChapterRequest(request)) return;
      setChapterFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      if (isCurrentChapterRequest(request)) setChaptersLoading(false);
    }
  };

  const mutateChapter = async (
    slug: string,
    payload:
      | { action: "rename"; chapterId: string; title: string }
      | { action: "delete"; chapterId: string }
      | { action: "merge_prev"; chapterId: string }
      | { action: "move"; chapterId: string; direction: "up" | "down" },
  ) => {
    const request = chapterRequest.current;
    setChapterBusyId(payload.chapterId);
    setChapterFeedback(null);
    try {
      const res = await fetch(`/api/admin/reading/${encodeURIComponent(slug)}/chapters`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        chapters?: AdminChapterRow[];
      };
      if (!isCurrentChapterRequest(request)) return;
      if (!res.ok || !data.ok) {
        setChapterFeedback({
          variant: "error",
          message:
            data.error === "chapter_has_bubbles"
              ? p5Copy.adminReading.chaptersHasBubblesError
              : resolveApiErrorMessage(catalog, p2Copy, p5Copy, res.status, data.error),
        });
        return;
      }
      const rows = Array.isArray(data.chapters) ? data.chapters : [];
      setChaptersList(rows);
      setChapterTitleDrafts(Object.fromEntries(rows.map((r) => [r.id, r.title])));
      await refreshBooksFromApi();
      if (!isCurrentChapterRequest(request)) return;
      setChapterFeedback({
        variant: "success",
        message: p5Copy.adminReading.chaptersSavedNotice,
      });
      router.refresh();
    } catch {
      if (!isCurrentChapterRequest(request)) return;
      setChapterFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      if (isCurrentChapterRequest(request)) setChapterBusyId(null);
    }
  };

  const handleSelectBook = (
    book: AdminReadingBookItem,
    targetTab: "edit" | "upload" | "chapters" = "edit",
  ) => {
    if (book.deletedAt) return;
    setEditingSlug(book.slug);
    setSlugInput(book.slug);
    setTitleInput(book.title);
    setBookAuthorInput(book.bookAuthor);
    setIntroInput(book.introMarkdown);
    setStatusInput(book.status);
    setAccessModeInput(book.accessMode);
    setCopyrightBasisInput(book.copyrightBasis);
    setCopyrightNoteInput(book.copyrightNote);
    setScheduleRows(toScheduleDrafts(book.scheduleWeeks, nextRowKey));
    setSelectedBookId(canUploadToBook(book) ? book.id : null);
    setTargetSelectTouched(false);
    setSubTab(targetTab);
    setFeedback(null);
    setUploadFeedback(null);
    if (targetTab === "chapters") {
      void loadBookChapters(book.slug);
    }
  };

  const handleStartNewBook = () => {
    setEditingSlug(null);
    setSelectedBookId(null);
    setTargetSelectTouched(false);
    setSelectedFile(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    setSlugInput("");
    setTitleInput("");
    setBookAuthorInput("");
    setIntroInput("");
    setStatusInput("recruiting");
    setAccessModeInput("enrolled_only");
    setCopyrightBasisInput("public_domain");
    setCopyrightNoteInput("");
    setScheduleRows(buildDefaultScheduleRows());
    setSubTab("edit");
    setFeedback(null);
    setUploadFeedback(null);
  };

  const handleAddScheduleRow = () => {
    setScheduleRows((prev) => {
      const nextNum =
        prev.reduce((max, row) => {
          const parsed = Number(row.weekNumber);
          return Number.isInteger(parsed) && parsed > max ? parsed : max;
        }, 0) + 1;
      return [
        ...prev,
        {
          rowKey: `week-${nextRowKey()}`,
          weekNumber: String(nextNum),
          label: "",
          targetChapterIndex: String(nextNum),
        },
      ];
    });
  };

  const handleRemoveScheduleRow = (rowKey: string) => {
    setScheduleRows((prev) => prev.filter((row) => row.rowKey !== rowKey));
  };

  const handleUpdateScheduleRow = (
    rowKey: string,
    patch: Partial<Pick<ScheduleRowDraft, "weekNumber" | "label" | "targetChapterIndex" | "dueAt">>,
  ) => {
    setScheduleRows((prev) =>
      prev.map((row) => (row.rowKey === rowKey ? { ...row, ...patch } : row)),
    );
  };

  const handleSaveBook = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingBook) return;

    const slug = (editingSlug ?? slugInput).trim();
    const title = titleInput.trim();
    const bookAuthor = bookAuthorInput.trim();
    const introMarkdown = introInput.trim();
    const copyrightNote = copyrightNoteInput.trim();

    const parsedScheduleWeeks: ReadingScheduleWeekDto[] = [];
    for (const row of scheduleRows) {
      const weekNumber = Number(row.weekNumber.trim());
      const targetChapterIndex = Number(row.targetChapterIndex.trim());
      const label = row.label.trim();
      let dueAtIso: string | undefined;
      if (row.dueAt && row.dueAt.trim().length > 0) {
        const parsedMs = Date.parse(row.dueAt);
        if (!Number.isFinite(parsedMs)) {
          setFeedback({
            variant: "error",
            message: p5Copy.adminReading.invalidDueDateError,
          });
          return;
        }
        dueAtIso = new Date(parsedMs).toISOString();
      }
      parsedScheduleWeeks.push({
        weekNumber,
        label,
        targetChapterIndex,
        ...(dueAtIso ? { dueAt: dueAtIso } : {}),
      });
    }

    setFeedback(null);
    setSavingBook(true);

    try {
      const response = await fetch("/api/admin/reading", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          slug,
          title,
          bookAuthor,
          introMarkdown,
          createOnly: !editingSlug,
          scheduleWeeks: parsedScheduleWeeks,
          status: statusInput,
          accessMode: accessModeInput,
          copyrightBasis: copyrightBasisInput,
          copyrightNote,
        }),
      });

      if (!response.ok) {
        const errBody = (await response.json().catch(() => ({}))) as { error?: string };
        setFeedback({
          variant: "error",
          message: resolveApiErrorMessage(catalog, p2Copy, p5Copy, response.status, errBody.error),
        });
        return;
      }

      const data = (await response.json()) as { ok: true; bookSlug: string };
      const refreshed = await refreshBooksFromApi();
      const savedBook = refreshed?.find((item) => item.slug === data.bookSlug);
      if (savedBook) {
        setEditingSlug(savedBook.slug);
        setSlugInput(savedBook.slug);
        setSelectedBookId(savedBook.id);
        setScheduleRows(toScheduleDrafts(savedBook.scheduleWeeks, nextRowKey));
      } else {
        setEditingSlug(data.bookSlug);
      }
      setFeedback({
        variant: "success",
        message: p5Copy.adminReading.bookSavedNotice,
      });
      router.refresh();
    } catch {
      setFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      if (mountedRef.current) {
        setSavingBook(false);
      }
    }
  };

  const handleFileSelected = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    setSelectedFile(file);
    setUploadFeedback(null);
  };

  const waitDelay = (ms: number) =>
    new Promise<void>((resolve) => {
      pollTimerRef.current = window.setTimeout(() => {
        pollTimerRef.current = null;
        resolve();
      }, ms);
    });

  const executeUploadBook = async (
    targetBook: AdminReadingBookItem,
    file: File,
    allowOverwrite: boolean,
  ) => {
    const expectedMime = resolveExpectedMime(file.name);
    if (!expectedMime) {
      setUploadFeedback({
        variant: "error",
        message: p5Copy.adminReading.uploadOnlyEpubError,
      });
      return;
    }

    setUploading(true);
    setUploadFeedback(null);
    setUploadStage(p5Copy.adminReading.uploadStagePresign);

    try {
      const presignRes = await fetch("/api/desk/uploads/presign", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          purpose: "reading_book",
          targetEntityId: targetBook.id,
          expectedBookSlug: targetBook.slug,
          allowOverwrite,
          mimeType: expectedMime,
          byteLength: file.size,
        }),
      });

      if (!presignRes.ok) {
        const errPayload = (await presignRes.json().catch(() => ({}))) as {
          error?: string;
          message?: string;
          retryAfterSeconds?: number;
        };
        if (
          errPayload.error === "book_already_has_chapters" ||
          errPayload.error === "target_mismatch"
        ) {
          await refreshBooksFromApi();
        }
        setUploadFeedback({
          variant: "error",
          message: `${p5Copy.adminReading.uploadFailedPrefix}${resolveApiErrorMessage(
            catalog,
            p2Copy,
            p5Copy,
            presignRes.status,
            errPayload.error,
            errPayload.message,
            parseRetryAfterSeconds(presignRes, errPayload),
          )}`,
        });
        return;
      }

      const { jobId, uploadUrl } = (await presignRes.json()) as {
        jobId: string;
        uploadUrl: string;
      };

      if (!mountedRef.current) return;
      setUploadStage(p5Copy.adminReading.uploadStagePutting);

      const putRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "content-type": expectedMime },
        body: file,
      });

      if (!putRes.ok) {
        setUploadFeedback({
          variant: "error",
          message: `${p5Copy.adminReading.uploadFailedPrefix}HTTP ${putRes.status}`,
        });
        return;
      }

      if (!mountedRef.current) return;
      setUploadStage(p5Copy.adminReading.uploadStageProcessing);

      const commitRes = await fetch("/api/desk/uploads/commit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jobId }),
      });

      if (!commitRes.ok) {
        const errPayload = (await commitRes.json().catch(() => ({}))) as { error?: string };
        setUploadFeedback({
          variant: "error",
          message: `${p5Copy.adminReading.uploadFailedPrefix}${resolveApiErrorMessage(
            catalog,
            p2Copy,
            p5Copy,
            commitRes.status,
            errPayload.error,
          )}`,
        });
        return;
      }

      for (let attempt = 0; attempt < 60; attempt += 1) {
        await waitDelay(1200);
        if (!mountedRef.current) return;

        const pollRes = await fetch(`/api/desk/uploads/${encodeURIComponent(jobId)}`, {
          cache: "no-store",
        });
        if (!pollRes.ok) {
          const errPayload = (await pollRes.json().catch(() => ({}))) as { error?: string };
          setUploadFeedback({
            variant: "error",
            message: `${p5Copy.adminReading.uploadFailedPrefix}${resolveApiErrorMessage(
              catalog,
              p2Copy,
              p5Copy,
              pollRes.status,
              errPayload.error,
            )}`,
          });
          return;
        }

        const job = (await pollRes.json()) as {
          status?: string;
          result?: { chapters?: number } | null;
          error?: string | null;
        };

        if (job.status === "committed") {
          const refreshed = await refreshBooksFromApi();
          const updatedBook = refreshed?.find((item) => item.id === targetBook.id);
          const chapters =
            typeof job.result?.chapters === "number"
              ? job.result.chapters
              : (updatedBook?.totalChapters ?? targetBook.totalChapters);

          if (mountedRef.current) {
            // A re-import can replace the cover without changing the slug or chapter count.
            const version = updatedBook?.coverVersion ?? jobId;
            setBooks((prev) =>
              prev.map((item) =>
                item.id === targetBook.id ? { ...item, coverVersion: version } : item,
              ),
            );
            setSelectedFile(null);
            if (fileInputRef.current) {
              fileInputRef.current.value = "";
            }
            setUploadFeedback({
              variant: "success",
              message: formatSiteCopy(p5Copy.adminReading.uploadSuccessTemplate, { chapters }),
            });
          }
          router.refresh();
          return;
        }

        if (job.status === "failed") {
          const errText = job.error ?? "";
          if (errText.includes("book_already_has_chapters")) {
            await refreshBooksFromApi();
          }
          setUploadFeedback({
            variant: "error",
            message: `${p5Copy.adminReading.uploadFailedPrefix}${
              errText.includes("book_already_has_chapters")
                ? p5Copy.adminReading.uploadAlreadyHasChaptersError
                : errText.includes("target_mismatch")
                  ? p5Copy.adminReading.uploadTargetMismatchError
                  : errText || catalog.errors.unexpectedErrorDescription
            }`,
          });
          return;
        }
      }

      if (mountedRef.current) {
        setUploadFeedback({
          variant: "info",
          message: catalog.chrome.status.loadingDelayed,
        });
      }
    } catch {
      if (mountedRef.current) {
        setUploadFeedback({
          variant: "error",
          message: `${p5Copy.adminReading.uploadFailedPrefix}${p2Copy.auth.errorNetwork}`,
        });
      }
    } finally {
      if (mountedRef.current) {
        setUploading(false);
        setUploadStage(null);
      }
    }
  };

  const handleUploadBook = async () => {
    if (uploading) return;
    if (!uploadableSelectedBook) {
      setTargetSelectTouched(true);
      setUploadFeedback({
        variant: "error",
        message: p5Copy.adminReading.uploadTargetRequiredError,
      });
      return;
    }
    if (!selectedFile) {
      setUploadFeedback({
        variant: "error",
        message: p5Copy.adminReading.uploadSelectFileLabel,
      });
      fileInputRef.current?.focus();
      return;
    }
    if (!resolveExpectedMime(selectedFile.name)) {
      setUploadFeedback({
        variant: "error",
        message: p5Copy.adminReading.uploadOnlyEpubError,
      });
      return;
    }

    // Require explicit two-step slug confirmation before overwriting an already-populated book.
    if (uploadableSelectedBook.totalChapters > 0) {
      setOverwriteConfirmTarget({ book: uploadableSelectedBook, file: selectedFile });
      setOverwriteConfirmSlug("");
      return;
    }

    await executeUploadBook(uploadableSelectedBook, selectedFile, false);
  };

  const handleConfirmOverwriteUpload = async () => {
    if (!overwriteConfirmTarget || uploading) return;
    if (overwriteConfirmSlug.trim() !== overwriteConfirmTarget.book.slug) return;
    const { book, file } = overwriteConfirmTarget;
    setOverwriteConfirmTarget(null);
    setOverwriteConfirmSlug("");
    await executeUploadBook(book, file, true);
  };

  const handleOpenTakedownDialog = (book: AdminReadingBookItem) => {
    setTakedownTarget(book);
    setTakedownConfirmSlug("");
  };

  const handleConfirmTakedown = async () => {
    if (!takedownTarget || takedownSubmitting) return;
    if (takedownConfirmSlug.trim() !== takedownTarget.slug) return;

    setTakedownSubmitting(true);
    setFeedback(null);

    try {
      const response = await fetch(
        `/api/admin/reading/${encodeURIComponent(takedownTarget.slug)}/take-down`,
        { method: "POST" },
      );

      if (!response.ok) {
        const errBody = (await response.json().catch(() => ({}))) as { error?: string };
        setFeedback({
          variant: "error",
          message: resolveApiErrorMessage(catalog, p2Copy, p5Copy, response.status, errBody.error),
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const targetId = takedownTarget.id;
      const targetSlug = takedownTarget.slug;

      setBooks((prev) =>
        prev.map((item) =>
          item.id === targetId
            ? { ...item, status: "taken_down", takenDownAt: item.takenDownAt ?? nowIso }
            : item,
        ),
      );
      if (selectedBookId === targetId) {
        setSelectedBookId(null);
      }
      if (editingSlug === targetSlug) {
        handleStartNewBook();
      }
      setTakedownTarget(null);
      setTakedownConfirmSlug("");
      setFeedback({
        variant: "success",
        message: p5Copy.adminReading.takedownSuccessNotice,
      });
      router.refresh();
    } catch {
      setFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      if (mountedRef.current) {
        setTakedownSubmitting(false);
      }
    }
  };

  const slugMatchesConfirm =
    takedownTarget !== null && takedownConfirmSlug.trim() === takedownTarget.slug;
  const overwriteSlugMatchesConfirm =
    overwriteConfirmTarget !== null &&
    overwriteConfirmSlug.trim() === overwriteConfirmTarget.book.slug;

  return (
    <DeskAdminShell
      activeSection="reading"
      role={actor.role}
      username={actor.username}
      title={catalog.desk.admin.readingAdminHeading}
    >
      <RouteHeadingFocus targetId="desk-shell-heading" />

      <div className="mb-5 flex flex-wrap gap-1 border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-4 shadow-[var(--shadow-sheet-subtle)]">
        <IndexTab active={subTab === "list"} count={books.length} onClick={() => setSubTab("list")}>
          书目列表
        </IndexTab>
        <IndexTab active={subTab === "edit"} onClick={() => setSubTab("edit")}>
          登记与编辑书目
        </IndexTab>
        <IndexTab active={subTab === "upload"} onClick={() => setSubTab("upload")}>
          上传正本与拆章
        </IndexTab>
        <IndexTab
          active={subTab === "chapters"}
          onClick={() => {
            setSubTab("chapters");
            void loadBookChapters(uploadableSelectedBook?.slug ?? null);
          }}
        >
          {p5Copy.adminReading.chaptersTabLabel}
        </IndexTab>
      </div>

      <section className="min-w-0 border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] p-3 shadow-[var(--shadow-sheet-subtle)] sm:p-5 lg:p-6">
        {feedback ? (
          <StatusNotice variant={feedback.variant} className="mb-6">
            {feedback.message}
          </StatusNotice>
        ) : null}

        {subTab === "list" ? (
          <div>
            {/* Section 1: Books Registry */}
            <SectionRule
              eyebrow={p5Copy.adminReading.booksListHeading}
              spacingTop="none"
              trailing={
                <PaperButton variant="secondary" onClick={handleStartNewBook}>
                  {p5Copy.adminReading.newBookAction}
                </PaperButton>
              }
            />

            <div className="mt-5">
              {books.length === 0 ? (
                <EmptyState message={catalog.empty.readingBooks} />
              ) : (
                <ul className="m-0 divide-y divide-[var(--border-hair)] p-0 list-none">
                  {books.map((book) => {
                    const isTakenDown = isBookTakenDown(book);
                    const isSelected = selectedBookId === book.id;
                    const statusLabel = book.deletedAt
                      ? p5Copy.adminReading.deleted
                      : formatStatusLabel(
                          catalog,
                          p5Copy,
                          isTakenDown ? "taken_down" : book.status,
                        );
                    const copyrightLabel = formatCopyrightBasisLabel(book.copyrightBasis, p5Copy);

                    return (
                      <li
                        key={book.id}
                        className={`py-3 ${
                          isSelected && !isTakenDown
                            ? "border-l-2 border-l-[var(--ink-primary)] bg-[var(--bg-whisper)] px-3"
                            : ""
                        }`.trim()}
                      >
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2.5">
                              <span className="font-[family-name:var(--font-display-serif)] text-[1.05rem] text-[var(--ink-primary)]">
                                {book.title}
                              </span>
                              <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
                                {book.slug}
                              </span>
                              <span
                                className={`border px-2 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium ${
                                  isTakenDown
                                    ? "border-[var(--accent-vermilion-ink)] text-[var(--accent-vermilion-ink)]"
                                    : "border-[var(--border-hair)] bg-[var(--bg-whisper)] text-[var(--ink-primary)]"
                                }`}
                              >
                                {statusLabel}
                              </span>
                              {isTakenDown && book.takenDownAt ? (
                                <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
                                  {book.takenDownAt.slice(0, 16).replace("T", " ")}
                                </span>
                              ) : null}
                            </div>

                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                              <span>{book.bookAuthor}</span>
                              <span>{copyrightLabel}</span>
                              <span>
                                {formatSiteCopy(p5Copy.reading.chaptersCountTemplate, {
                                  count: book.totalChapters,
                                })}
                              </span>
                              <span>
                                {formatSiteCopy(catalog.pages.reading.publicEnrolledCountTemplate, {
                                  count: book.enrolledMemberCount,
                                })}
                              </span>
                              <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
                                {book.createdDateLabel}
                              </span>
                            </div>

                            {isTakenDown && !book.deletedAt ? (
                              <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                                {p5Copy.adminReading.takenDownReadonlyNotice}
                              </p>
                            ) : null}
                          </div>

                          <div className="flex shrink-0 flex-wrap items-center gap-2">
                            {!book.deletedAt ? (
                              <>
                                <button
                                  type="button"
                                  className="ps-btn-bookmark font-[family-name:var(--font-ui)] text-[12px] font-medium [@media(pointer:coarse)]:min-h-[44px]"
                                  data-tone="core"
                                  onClick={() => handleSelectBook(book, "edit")}
                                >
                                  {isTakenDown
                                    ? p5Copy.adminReading.edit
                                    : p3Copy.adminP3.bulletinEditAction}
                                </button>
                                {!isTakenDown ? (
                                  <button
                                    type="button"
                                    className="ps-btn-bookmark font-[family-name:var(--font-ui)] text-[12px] font-medium [@media(pointer:coarse)]:min-h-[44px]"
                                    data-tone="core"
                                    onClick={() => handleSelectBook(book, "upload")}
                                  >
                                    {p5Copy.adminReading.uploadActionShort}
                                  </button>
                                ) : null}
                                {!isTakenDown && book.totalChapters > 0 ? (
                                  <button
                                    type="button"
                                    className="ps-btn-bookmark font-[family-name:var(--font-ui)] text-[12px] font-medium [@media(pointer:coarse)]:min-h-[44px]"
                                    data-tone="core"
                                    onClick={() => handleSelectBook(book, "chapters")}
                                  >
                                    {p5Copy.adminReading.chaptersActionShort}
                                  </button>
                                ) : null}
                                {!isTakenDown && (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenTakedownDialog(book)}
                                    className="inline-flex min-h-[44px] cursor-pointer items-center bg-transparent px-2 font-[family-name:var(--font-ui)] text-[0.82rem] font-medium tracking-[0.02em] text-[var(--accent-vermilion-ink)] underline decoration-1 underline-offset-[0.2em] hover:decoration-2"
                                  >
                                    {catalog.desk.admin.readingEmergencyTakedownDanger}
                                  </button>
                                )}
                              </>
                            ) : null}
                            <ArictiaButton
                              type="button"
                              tone="secondary"
                              disabled={savingBook}
                              onClick={() => void changeDeleted(book)}
                            >
                              {book.deletedAt
                                ? p5Copy.adminReading.restore
                                : p5Copy.adminReading.deleteAction}
                            </ArictiaButton>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        ) : null}

        {subTab === "edit" ? (
          <>
            {/* Section 2: Create / Edit Book Form */}
            <SectionRule
              eyebrow={p5Copy.adminReading.createBookHeading}
              trailing={
                editingSlug ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-2 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
                      {formatSiteCopy(p5Copy.adminReading.editingBadgeTemplate, {
                        slug: editingSlug,
                      })}
                    </span>
                    <PaperButton variant="secondary" onClick={handleStartNewBook}>
                      {p5Copy.adminReading.newBookAction}
                    </PaperButton>
                  </div>
                ) : null
              }
            />

            <form
              onSubmit={(event) => void handleSaveBook(event)}
              className="mt-5 min-w-0 space-y-5 border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-3 sm:p-4 lg:p-5"
            >
              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                <HairlineInput
                  label={p5Copy.adminReading.slugLabel}
                  required
                  minLength={2}
                  title={formCopy.slug}
                  pattern="[a-z0-9\-]{2,80}"
                  disabled={Boolean(editingSlug)}
                  maxLength={80}
                  value={slugInput}
                  onChange={(e) => setSlugInput(e.target.value)}
                  className="font-[family-name:var(--font-mono)]"
                />
                <HairlineInput
                  label={p5Copy.adminReading.titleLabel}
                  required
                  maxLength={200}
                  value={titleInput}
                  onChange={(e) => setTitleInput(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                <HairlineInput
                  label={p5Copy.adminReading.bookAuthorLabel}
                  required
                  maxLength={120}
                  value={bookAuthorInput}
                  onChange={(e) => setBookAuthorInput(e.target.value)}
                />
                <HairlineSelect
                  label={p5Copy.adminReading.statusLabel}
                  value={statusInput}
                  onChange={(e) => setStatusInput(e.target.value as EditableStatus)}
                >
                  {editingSlug &&
                    books.find((b) => b.slug === editingSlug)?.status === "taken_down" && (
                      <option value="taken_down">{p5Copy.adminReading.takedownStatusBadge}</option>
                    )}
                  <option value="recruiting">{catalog.pages.reading.statusRecruiting}</option>
                  <option value="active">{catalog.pages.reading.statusActive}</option>
                  <option value="concluded">{catalog.pages.reading.statusConcluded}</option>
                </HairlineSelect>
                <HairlineSelect
                  label={p5Copy.adminReading.accessModeLabel}
                  value={accessModeInput}
                  onChange={(e) => setAccessModeInput(e.target.value as AccessMode)}
                >
                  <option value="enrolled_only">{p5Copy.adminReading.accessEnrolledOnly}</option>
                  <option value="concluded_members_readonly">
                    {p5Copy.adminReading.accessConcludedReadonly}
                  </option>
                </HairlineSelect>
              </div>

              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                <HairlineSelect
                  label={p5Copy.adminReading.copyrightBasisLabel}
                  value={copyrightBasisInput}
                  onChange={(e) => setCopyrightBasisInput(e.target.value as CopyrightBasis)}
                >
                  <option value="public_domain">{p5Copy.adminReading.copyrightPublicDomain}</option>
                  <option value="licensed">{p5Copy.adminReading.copyrightLicensed}</option>
                  <option value="club_internal_study">
                    {p5Copy.adminReading.copyrightClubInternal}
                  </option>
                </HairlineSelect>
                <HairlineTextarea
                  label={p5Copy.adminReading.copyrightNoteLabel}
                  rows={2}
                  maxLength={500}
                  value={copyrightNoteInput}
                  onChange={(e) => setCopyrightNoteInput(e.target.value)}
                />
              </div>

              <HairlineTextarea
                label={p5Copy.adminReading.introLabel}
                rows={4}
                maxLength={10000}
                value={introInput}
                onChange={(e) => setIntroInput(e.target.value)}
              />

              {editingBook ? (
                <ReadingCoverEditor
                  key={JSON.stringify([
                    editingBook.id,
                    editingBook.slug,
                    editingBook.status,
                    editingBook.takenDownAt,
                    editingBook.deletedAt,
                    editingBook.coverUrl,
                    editingBook.hasCover,
                    editingBook.coverVersion,
                  ])}
                  book={editingBook}
                />
              ) : null}

              {/* Dynamic weekly schedule rows */}
              <div className="border-t border-[var(--border-hair)] pt-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.04em] text-[var(--ink-primary)]">
                    {p5Copy.adminReading.scheduleHeading}
                  </span>
                  <PaperButton variant="secondary" onClick={handleAddScheduleRow}>
                    {p5Copy.adminReading.scheduleAddWeekAction}
                  </PaperButton>
                </div>

                {scheduleRows.length > 0 ? (
                  <ul className="m-0 space-y-3 p-0 list-none">
                    {scheduleRows.map((row) => (
                      <li
                        key={row.rowKey}
                        className="grid min-w-0 grid-cols-1 gap-3 border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-3 sm:grid-cols-2 sm:items-end xl:grid-cols-[5.5rem_minmax(0,1fr)_7.5rem_16rem_auto]"
                      >
                        <HairlineInput
                          containerClassName="min-w-0"
                          label="周次"
                          type="number"
                          required
                          min={1}
                          value={row.weekNumber}
                          onChange={(e) =>
                            handleUpdateScheduleRow(row.rowKey, { weekNumber: e.target.value })
                          }
                          className="font-[family-name:var(--font-mono)]"
                        />
                        <HairlineInput
                          containerClassName="min-w-0"
                          label="本周领读主题"
                          placeholder={p5Copy.adminReading.scheduleWeekLabelPlaceholder}
                          value={row.label}
                          onChange={(e) =>
                            handleUpdateScheduleRow(row.rowKey, { label: e.target.value })
                          }
                        />
                        <HairlineInput
                          containerClassName="min-w-0"
                          label={p5Copy.adminReading.scheduleTargetChapterLabel}
                          type="number"
                          required
                          min={1}
                          value={row.targetChapterIndex}
                          onChange={(e) =>
                            handleUpdateScheduleRow(row.rowKey, {
                              targetChapterIndex: e.target.value,
                            })
                          }
                          className="font-[family-name:var(--font-mono)]"
                        />
                        <HairlineInput
                          containerClassName="min-w-0"
                          className="min-w-0 max-w-full"
                          type="datetime-local"
                          step="1"
                          label={p5Copy.adminReading.due}
                          value={row.dueAt ?? ""}
                          onChange={(e) =>
                            handleUpdateScheduleRow(row.rowKey, { dueAt: e.target.value })
                          }
                        />
                        <button
                          type="button"
                          aria-label={p3Copy.adminP3.bulletinDeleteAction}
                          onClick={() => handleRemoveScheduleRow(row.rowKey)}
                          className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center justify-self-end border border-[var(--border-control)] bg-transparent text-[var(--ink-primary)] transition-colors duration-[120ms] ease-[var(--ease-editorial)] hover:border-[var(--ink-primary)] hover:bg-[var(--bg-whisper)] sm:col-span-2 xl:col-span-1"
                        >
                          <Icon name="x" size={14} />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <ArictiaButton type="submit" tone="zone" disabled={savingBook}>
                  {savingBook ? p5Copy.adminReading.savingBook : p5Copy.adminReading.saveBookAction}
                </ArictiaButton>
                {uploadableSelectedBook ? (
                  <PaperButton
                    variant="secondary"
                    onClick={() => {
                      setSubTab("upload");
                      setUploadFeedback(null);
                    }}
                  >
                    {p5Copy.adminReading.uploadGoTabAction}
                  </PaperButton>
                ) : null}
              </div>
            </form>
          </>
        ) : null}

        {subTab === "upload" ? (
          <>
            {/* Section 3: Streaming Upload & Split Panel */}
            {uploadableBooks.length === 0 ? (
              <EmptyState
                message={p5Copy.adminReading.uploadNoBooksEmpty}
                action={
                  <PaperButton variant="secondary" onClick={handleStartNewBook}>
                    {p5Copy.adminReading.newBookAction}
                  </PaperButton>
                }
              />
            ) : (
              <>
                <SectionRule
                  eyebrow={p5Copy.adminReading.uploadHeading}
                  trailing={
                    uploadableSelectedBook ? (
                      <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                        《{uploadableSelectedBook.title}》
                      </span>
                    ) : null
                  }
                />

                <div className="mt-5 space-y-4 border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-5">
                  <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.65] text-[var(--ink-secondary)]">
                    {p5Copy.adminReading.uploadHint}
                  </p>

                  <HairlineSelect
                    label={p5Copy.adminReading.uploadTargetSelectLabel}
                    required
                    disabled={uploading}
                    value={uploadableSelectedBook?.id ?? ""}
                    error={
                      targetSelectTouched && !uploadableSelectedBook
                        ? p5Copy.adminReading.uploadTargetRequiredError
                        : null
                    }
                    onChange={(e) => {
                      setTargetSelectTouched(true);
                      setSelectedBookId(e.target.value || null);
                      setUploadFeedback(null);
                      setOverwriteConfirmTarget(null);
                      setOverwriteConfirmSlug("");
                    }}
                  >
                    <option value="" disabled>
                      {p5Copy.adminReading.uploadTargetPlaceholder}
                    </option>
                    {uploadableBooks.map((book) => (
                      <option key={book.id} value={book.id}>
                        《{book.title}》（{book.slug} ·{" "}
                        {book.totalChapters > 0
                          ? formatSiteCopy(p5Copy.reading.chaptersCountTemplate, {
                              count: book.totalChapters,
                            })
                          : p5Copy.reading.bookPendingUploadNotice.slice(0, 8)}
                        ）
                      </option>
                    ))}
                  </HairlineSelect>

                  {uploadableSelectedBook ? (
                    <>
                      <div className="flex flex-wrap items-center gap-3 border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-3.5 py-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
                        <span className="font-[family-name:var(--font-display-serif)] text-[0.98rem]">
                          《{uploadableSelectedBook.title}》
                        </span>
                        <span className="text-[var(--ink-secondary)]">
                          {uploadableSelectedBook.bookAuthor}
                        </span>
                        <span className="font-[family-name:var(--font-mono)] text-[var(--ink-muted)]">
                          {uploadableSelectedBook.slug}
                        </span>
                        <span>
                          {formatSiteCopy(p5Copy.reading.chaptersCountTemplate, {
                            count: uploadableSelectedBook.totalChapters,
                          })}
                        </span>
                      </div>

                      {uploadableSelectedBook.totalChapters > 0 ? (
                        <StatusNotice variant="info">
                          {formatSiteCopy(p5Copy.adminReading.uploadOverwriteWarningTemplate, {
                            title: uploadableSelectedBook.title,
                            slug: uploadableSelectedBook.slug,
                            chapters: uploadableSelectedBook.totalChapters,
                          })}
                        </StatusNotice>
                      ) : null}

                      <div className="space-y-2">
                        <label
                          htmlFor={fileInputId}
                          className="block font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]"
                        >
                          {p5Copy.adminReading.uploadSelectFileLabel}
                        </label>
                        <input
                          ref={fileInputRef}
                          id={fileInputId}
                          type="file"
                          required
                          aria-invalid={uploadFeedback?.variant === "error" && !selectedFile}
                          aria-describedby={uploadFeedback ? `${fileInputId}-feedback` : undefined}
                          accept=".epub,.txt,.md,.markdown,application/epub+zip,text/plain,text/markdown,application/octet-stream"
                          disabled={uploading}
                          onChange={handleFileSelected}
                          className="min-h-[44px] w-full cursor-pointer border-b border-[var(--border-control)] py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] file:mr-3 file:min-h-[36px] file:cursor-pointer file:border file:border-[var(--ink-primary)] file:bg-transparent file:px-3 file:py-1 file:font-[family-name:var(--font-ui)] file:text-[12px] file:font-medium file:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:border-dashed disabled:text-[var(--ink-muted)]"
                        />
                      </div>

                      {uploadStage ? (
                        <StatusNotice variant="info">{uploadStage}</StatusNotice>
                      ) : null}

                      {uploadFeedback ? (
                        <div id={`${fileInputId}-feedback`}>
                          <StatusNotice variant={uploadFeedback.variant}>
                            {uploadFeedback.message}
                          </StatusNotice>
                        </div>
                      ) : null}

                      <div className="flex flex-wrap items-center gap-3 pt-1">
                        <ArictiaButton
                          type="button"
                          tone="zone"
                          disabled={uploading}
                          onClick={() => void handleUploadBook()}
                        >
                          <Icon name="upload" size={14} />
                          <span>
                            {uploading && uploadStage
                              ? uploadStage
                              : p5Copy.adminReading.uploadStartAction}
                          </span>
                        </ArictiaButton>
                        {uploadableSelectedBook.totalChapters > 0 ? (
                          <PaperButton
                            variant="secondary"
                            disabled={uploading}
                            onClick={() => {
                              setSubTab("chapters");
                              void loadBookChapters(uploadableSelectedBook.slug);
                            }}
                          >
                            {p5Copy.adminReading.chaptersUploadDoneGoCheck}
                          </PaperButton>
                        ) : null}
                      </div>
                    </>
                  ) : null}
                </div>
              </>
            )}
          </>
        ) : null}

        {subTab === "chapters" ? (
          <div className="space-y-5">
            <SectionRule
              eyebrow={p5Copy.adminReading.chaptersHeading}
              spacingTop="none"
              trailing={
                uploadableSelectedBook ? (
                  <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                    《{uploadableSelectedBook.title}》 ·{" "}
                    {formatSiteCopy(p5Copy.reading.chaptersCountTemplate, {
                      count: chaptersList.length,
                    })}
                  </span>
                ) : null
              }
            />
            <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.65] text-[var(--ink-secondary)]">
              {p5Copy.adminReading.chaptersHint}
            </p>
            <HairlineSelect
              label={p5Copy.adminReading.uploadTargetSelectLabel}
              value={uploadableSelectedBook?.id ?? ""}
              onChange={(e) => {
                const nextId = e.target.value || null;
                setSelectedBookId(nextId);
                const matched = uploadableBooks.find((b) => b.id === nextId);
                void loadBookChapters(matched?.slug ?? null);
              }}
            >
              <option value="">{p5Copy.adminReading.uploadTargetPlaceholder}</option>
              {uploadableBooks.map((book) => (
                <option key={book.id} value={book.id}>
                  《{book.title}》（{book.slug} ·{" "}
                  {formatSiteCopy(p5Copy.reading.chaptersCountTemplate, {
                    count: book.totalChapters,
                  })}
                  ）
                </option>
              ))}
            </HairlineSelect>

            {chapterFeedback ? (
              <StatusNotice variant={chapterFeedback.variant}>
                {chapterFeedback.message}
              </StatusNotice>
            ) : null}

            {!uploadableSelectedBook ? null : chaptersLoading ? (
              <p className="m-0 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-muted)]">
                {p5Copy.adminReading.chaptersLoading}
              </p>
            ) : chaptersList.length === 0 ? (
              <EmptyState message={p5Copy.adminReading.chaptersEmpty} />
            ) : (
              <ol className="m-0 list-none divide-y divide-[var(--border-hair)] border-y border-[var(--border-hair)] p-0">
                {chaptersList.map((ch, idx) => {
                  const titleVal = chapterTitleDrafts[ch.id] ?? ch.title;
                  const dirty = titleVal.trim() !== ch.title;
                  const busy = chapterBusyId !== null;
                  return (
                    <li key={ch.id} className="space-y-2.5 py-4">
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                        <span className="shrink-0 pb-2 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                          {String(ch.chapterIndex).padStart(2, "0")}
                        </span>
                        <div className="min-w-0 flex-1">
                          <HairlineInput
                            label={formatSiteCopy(p5Copy.reading.matrixChapterColTemplate, {
                              chapter: ch.chapterIndex,
                            })}
                            value={titleVal}
                            maxLength={160}
                            disabled={busy}
                            onChange={(e) =>
                              setChapterTitleDrafts((prev) => ({
                                ...prev,
                                [ch.id]: e.target.value,
                              }))
                            }
                          />
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <PaperButton
                            variant={dirty ? "primary" : "secondary"}
                            disabled={busy || !dirty || titleVal.trim().length === 0}
                            onClick={() =>
                              void mutateChapter(uploadableSelectedBook.slug, {
                                action: "rename",
                                chapterId: ch.id,
                                title: titleVal.trim(),
                              })
                            }
                          >
                            {p5Copy.adminReading.chaptersSaveTitleAction}
                          </PaperButton>
                          <PaperButton
                            variant="secondary"
                            disabled={busy || idx === 0}
                            onClick={() =>
                              void mutateChapter(uploadableSelectedBook.slug, {
                                action: "move",
                                chapterId: ch.id,
                                direction: "up",
                              })
                            }
                          >
                            {p5Copy.adminReading.chaptersMoveUpAction}
                          </PaperButton>
                          <PaperButton
                            variant="secondary"
                            disabled={busy || idx === chaptersList.length - 1}
                            onClick={() =>
                              void mutateChapter(uploadableSelectedBook.slug, {
                                action: "move",
                                chapterId: ch.id,
                                direction: "down",
                              })
                            }
                          >
                            {p5Copy.adminReading.chaptersMoveDownAction}
                          </PaperButton>
                          {idx > 0 ? (
                            <PaperButton
                              variant="secondary"
                              disabled={busy}
                              onClick={() =>
                                void mutateChapter(uploadableSelectedBook.slug, {
                                  action: "merge_prev",
                                  chapterId: ch.id,
                                })
                              }
                            >
                              {p5Copy.adminReading.chaptersMergePrevAction}
                            </PaperButton>
                          ) : null}
                          <PaperButton
                            variant="secondary"
                            disabled={busy || ch.bubbleCount > 0}
                            onClick={() => {
                              if (
                                window.confirm(`确认删除第 ${ch.chapterIndex} 章「${ch.title}」？`)
                              ) {
                                void mutateChapter(uploadableSelectedBook.slug, {
                                  action: "delete",
                                  chapterId: ch.id,
                                });
                              }
                            }}
                          >
                            {p5Copy.adminReading.chaptersDeleteAction}
                          </PaperButton>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 pl-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] sm:pl-7">
                        <span>{ch.wordCount.toLocaleString("en-US")} 字</span>
                        <span>
                          {formatSiteCopy(p5Copy.reading.tocBubblesCountTemplate, {
                            count: ch.bubbleCount,
                          })}
                        </span>
                        {ch.previewText ? (
                          <span className="truncate font-[family-name:var(--font-body-serif)] text-[var(--ink-secondary)]">
                            {ch.previewText}
                          </span>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        ) : null}
      </section>

      {/* Two-step native confirmation <PaperDialog> for Overwriting Existing Chapters */}
      <PaperDialog
        open={overwriteConfirmTarget !== null}
        onClose={() => {
          if (!uploading) {
            setOverwriteConfirmTarget(null);
            setOverwriteConfirmSlug("");
          }
        }}
        title={p5Copy.adminReading.uploadOverwriteDialogTitle}
        {...(overwriteConfirmTarget ? { eyebrow: overwriteConfirmTarget.book.slug } : {})}
        closedBy={uploading ? "none" : "closerequest"}
        footer={
          <>
            <button
              type="button"
              autoFocus
              disabled={uploading}
              onClick={() => {
                setOverwriteConfirmTarget(null);
                setOverwriteConfirmSlug("");
              }}
              data-tone="core"
              className="ps-action-btn min-h-[44px] px-4 font-[family-name:var(--font-ui)] text-[0.82rem] font-medium"
            >
              {p5Copy.reading.matrixForwardCancelAction}
            </button>
            <PaperButton
              variant="secondary"
              busy={uploading}
              disabled={!overwriteSlugMatchesConfirm || uploading}
              onClick={() => void handleConfirmOverwriteUpload()}
              className="text-[var(--ink-primary)]"
            >
              {p5Copy.adminReading.uploadOverwriteConfirmButton}
            </PaperButton>
          </>
        }
      >
        {overwriteConfirmTarget ? (
          <div className="space-y-4">
            <p className="m-0 leading-[1.8]">
              {formatSiteCopy(p5Copy.adminReading.uploadOverwriteConfirmHintTemplate, {
                fileName: overwriteConfirmTarget.file.name,
                title: overwriteConfirmTarget.book.title,
                slug: overwriteConfirmTarget.book.slug,
                chapters: overwriteConfirmTarget.book.totalChapters,
              })}
            </p>
            <HairlineInput
              label={p5Copy.adminReading.slugLabel}
              placeholder={p5Copy.adminReading.takedownConfirmInputPlaceholder}
              value={overwriteConfirmSlug}
              error={
                overwriteConfirmSlug && !overwriteSlugMatchesConfirm
                  ? formCopy.bookConfirmation
                  : null
              }
              disabled={uploading}
              onChange={(e) => setOverwriteConfirmSlug(e.target.value)}
              className="font-[family-name:var(--font-mono)]"
            />
          </div>
        ) : null}
      </PaperDialog>

      {/* Two-step native confirmation <PaperDialog> for Emergency Takedown */}
      <PaperDialog
        open={takedownTarget !== null}
        onClose={() => {
          if (!takedownSubmitting) {
            setTakedownTarget(null);
            setTakedownConfirmSlug("");
          }
        }}
        title="二次确认：下架本书"
        {...(takedownTarget ? { eyebrow: takedownTarget.slug } : {})}
        closedBy={takedownSubmitting ? "none" : "closerequest"}
        footer={
          <>
            <button
              type="button"
              autoFocus
              disabled={takedownSubmitting}
              onClick={() => {
                setTakedownTarget(null);
                setTakedownConfirmSlug("");
              }}
              data-tone="core"
              className="ps-action-btn min-h-[44px] px-4 font-[family-name:var(--font-ui)] text-[0.82rem] font-medium"
            >
              {p5Copy.reading.matrixForwardCancelAction}
            </button>
            <PaperButton
              variant="secondary"
              busy={takedownSubmitting}
              disabled={!slugMatchesConfirm || takedownSubmitting}
              onClick={() => void handleConfirmTakedown()}
              className="text-[var(--ink-primary)]"
            >
              {p5Copy.adminReading.takedownConfirmButton}
            </PaperButton>
          </>
        }
      >
        {takedownTarget ? (
          <div className="space-y-4">
            <p className="m-0 leading-[1.8]">
              {formatSiteCopy(p5Copy.adminReading.takedownConfirmHintTemplate, {
                slug: takedownTarget.slug,
              })}
            </p>
            <HairlineInput
              label={p5Copy.adminReading.slugLabel}
              placeholder={p5Copy.adminReading.takedownConfirmInputPlaceholder}
              value={takedownConfirmSlug}
              error={takedownConfirmSlug && !slugMatchesConfirm ? formCopy.bookConfirmation : null}
              disabled={takedownSubmitting}
              onChange={(e) => setTakedownConfirmSlug(e.target.value)}
              className="font-[family-name:var(--font-mono)]"
            />
          </div>
        ) : null}
      </PaperDialog>
    </DeskAdminShell>
  );
}
