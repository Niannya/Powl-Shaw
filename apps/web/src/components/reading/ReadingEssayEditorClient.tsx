"use client";

import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { useSiteCopy, useExtraCopy } from "@/lib/ui/site-copy-context";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { countNetWords, READING_ESSAY_MAX_PUBLIC_QUOTE_WORDS } from "@powlshaw/contracts";
import {
  ArictiaButton,
  EmptyState,
  FieldError,
  HairlineInput,
  HairlineSelect,
  Icon,
  PaperButton,
  PaperDrawer,
  RouteHeadingFocus,
  StatusNotice,
} from "@/components/primitives";
import { formatSiteCopy } from "@/config/site-copy";
import { formatRetryAfterMessage, parseRetryAfterSeconds } from "@/lib/ui/rate-limit-notice";
import { useRetryCooldown } from "@/lib/ui/use-retry-cooldown";
import type { ViewerAuthorOption } from "@/app/(editorial)/reading/_data";

export interface EssayWorkspaceHighlight {
  readonly bubbleRef: string;
  readonly chapterIndex: number;
  readonly chapterTitle: string;
  readonly isChapterNote: boolean;
  readonly quoteExact: string;
  readonly noteText: string;
  readonly visibility: "co_reading_shared" | "private_self";
  readonly createdDateLabel: string;
}

export interface EssayWorkspaceExisting {
  readonly essayRef: string;
  readonly authorSlug: string;
  readonly title: string;
  readonly contentHtml: string;
  readonly contentDocJson: string;
  readonly hasSpoilerWarning: boolean;
  readonly maxSpoilerChapterIndex: number | null;
  readonly visibility: "public" | "members_only";
  readonly updatedDateLabel: string;
}

export interface ReadingEssayEditorClientProps {
  readonly bookSlug: string;
  readonly bookTitle: string;
  readonly bookAuthor: string;
  readonly totalChapters: number;
  readonly ownAuthors: readonly ViewerAuthorOption[];
  readonly existingEssay: EssayWorkspaceExisting | null;
  readonly existingEssays?: readonly EssayWorkspaceExisting[];
  readonly myHighlights: readonly EssayWorkspaceHighlight[];
  /** Stable opaque per-account client storage scope (`P0-07`). */
  readonly accountScope?: string | null;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Converts lightweight essay source (plain paragraphs, Markdown `>` quotes, and explicit
 * `<blockquote data-chapter-index="N">...</blockquote>` blocks) into clean HTML aligned
 * with `sanitizeReadingEssayHtml`.
 */
function essaySourceToHtml(source: string): string {
  const blocks = source
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0);

  return blocks
    .map((block) => {
      const explicitBlockquote =
        /^<blockquote(?:\s+data-chapter-index="(\d+)")?>([\s\S]*?)<\/blockquote>$/iu.exec(block);
      if (explicitBlockquote) {
        const chAttr = explicitBlockquote[1]
          ? ` data-chapter-index="${explicitBlockquote[1]}"`
          : "";
        const inner = escapeHtml(explicitBlockquote[2] ?? "").replace(/\n/g, "<br />");
        return `<blockquote${chAttr}><p>${inner}</p></blockquote>`;
      }
      if (block.startsWith("> ")) {
        const quotedLines = block
          .split("\n")
          .map((line) => line.replace(/^>\s?/, ""))
          .join("\n");
        const chapterMatch = /^\[第(\d+)章[^\]]*\]\s*/.exec(quotedLines);
        const chAttr = chapterMatch?.[1] ? ` data-chapter-index="${chapterMatch[1]}"` : "";
        return `<blockquote${chAttr}><p>${escapeHtml(quotedLines).replace(/\n/g, "<br />")}</p></blockquote>`;
      }
      if (block.startsWith("## ")) {
        return `<h2>${escapeHtml(block.slice(3).trim())}</h2>`;
      }
      if (block.startsWith("### ")) {
        return `<h3>${escapeHtml(block.slice(4).trim())}</h3>`;
      }
      return `<p>${escapeHtml(block).replace(/\n/g, "<br />")}</p>`;
    })
    .join("\n");
}

function countBlockquoteNetWords(contentHtml: string): number {
  let total = 0;
  let depth = 0;
  let start = 0;
  for (const match of contentHtml.matchAll(
    /<(\/?)blockquote(?=[\s>])(?:[^<>"']|"[^"]*"|'[^']*')*>/giu,
  )) {
    if (match[1] !== "/") {
      if (depth++ === 0) start = match.index + match[0].length;
    } else if (depth > 0 && --depth === 0) {
      total += countNetWords(contentHtml.slice(start, match.index));
    }
  }
  return depth === 0 ? total : total + countNetWords(contentHtml.slice(start));
}

function extractInitialSource(existing: EssayWorkspaceExisting | null): string {
  if (!existing) return "";
  try {
    const parsed = JSON.parse(existing.contentDocJson) as { source?: unknown } | null;
    if (parsed && typeof parsed.source === "string" && parsed.source.trim().length > 0) {
      return parsed.source;
    }
  } catch {
    // Fallback to plain stripped HTML
  }
  return existing.contentHtml
    .replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/giu, (_, inner: string) => {
      const clean = inner.replace(/<[^>]+>/g, "").trim();
      return `> ${clean}\n\n`;
    })
    .replace(/<\/p>\s*<p[^>]*>/giu, "\n\n")
    .replace(/<br\s*\/?>/giu, "\n")
    .replace(/<[^>]+>/g, "")
    .trim();
}

/**
 * Refactoring UI Constraint Brief (`07 §3.4`):
 * - Primary focus: Left essay composition folio with live 1,000-word public quote counter.
 * - Secondary focus: Right personal highlights & bubbles sidebar (mobile drawer) with 1-click quote insertion.
 * - Tertiary focus: Spoiler chapter cap & visibility toggle.
 */
export function ReadingEssayEditorClient({
  bookSlug,
  bookTitle,
  bookAuthor,
  totalChapters,
  ownAuthors,
  existingEssay,
  existingEssays,
  myHighlights,
  accountScope = null,
}: Readonly<ReadingEssayEditorClientProps>) {
  const essaysByAuthor = useMemo(() => {
    const map = new Map<string, EssayWorkspaceExisting>();
    for (const item of existingEssays ?? (existingEssay ? [existingEssay] : [])) {
      map.set(item.authorSlug, item);
    }
    return map;
  }, [existingEssay, existingEssays]);
  const catalog = useSiteCopy();

  const router = useRouter();
  const readingCopy = catalog.pages.reading;
  const p5 = useExtraCopy("p5").reading;
  const formCopy = useExtraCopy("forms");

  const [title, setTitle] = useState<string>(existingEssay?.title ?? "");
  const [authorSlug, setAuthorSlug] = useState<string>(
    existingEssay?.authorSlug ?? ownAuthors[0]?.slug ?? "",
  );
  const activeExistingEssay = essaysByAuthor.get(authorSlug) ?? null;
  // Isolate local draft by opaque account scope and author pen name (`P0-07`).
  const draftStorageKey = accountScope
    ? `ps:reading:essay-draft:v2:${accountScope}:${bookSlug}:${authorSlug || "self"}`
    : null;
  const [hydratedDraftKey, setHydratedDraftKey] = useState<string | null>(null);
  const [visibility, setVisibility] = useState<"public" | "members_only">(
    existingEssay?.visibility ?? "public",
  );
  const [hasSpoilerWarning, setHasSpoilerWarning] = useState<boolean>(
    existingEssay?.hasSpoilerWarning ?? false,
  );
  const [maxSpoilerChapter, setMaxSpoilerChapter] = useState<string>(
    existingEssay?.maxSpoilerChapterIndex ? String(existingEssay.maxSpoilerChapterIndex) : "",
  );
  const [bodySource, setBodySource] = useState<string>(() => extractInitialSource(existingEssay));
  const bodyErrorId = useId();
  const [bodyTouched, setBodyTouched] = useState(false);
  const bodyError = bodyTouched && !bodySource.trim() ? formCopy.essayBody : null;
  const [previewMode, setPreviewMode] = useState<boolean>(false);
  const [highlightFilter, setHighlightFilter] = useState<string>("");
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [restoredDraft, setRestoredDraft] = useState<boolean>(false);
  const [notice, setNotice] = useState<{
    readonly variant: "success" | "error" | "info";
    readonly text: string;
  } | null>(null);
  const { cooldownSeconds, startCooldown } = useRetryCooldown();

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Restore local offline draft if present and newer than server state (`P0-07`, `P2-06`).
  // Defer autosave until hydration completes so stale server state cannot overwrite local edits.
  useEffect(() => {
    if (!draftStorageKey) return;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      try {
        const raw = window.localStorage.getItem(draftStorageKey);
        if (raw) {
          const saved = JSON.parse(raw) as {
            title?: string;
            bodySource?: string;
            visibility?: "public" | "members_only";
            updatedAt?: string;
          };
          const savedTitle = typeof saved.title === "string" ? saved.title : "";
          const savedBody = typeof saved.bodySource === "string" ? saved.bodySource : "";
          const hasDraftContent = savedTitle.trim().length > 0 || savedBody.trim().length > 0;
          const serverSource = activeExistingEssay ? extractInitialSource(activeExistingEssay) : "";
          const differsFromServer =
            !activeExistingEssay ||
            savedTitle !== activeExistingEssay.title ||
            savedBody !== serverSource;
          const serverStamp = activeExistingEssay?.updatedDateLabel ?? "";
          const savedStamp = typeof saved.updatedAt === "string" ? saved.updatedAt : "";
          const newerThanServer =
            !activeExistingEssay ||
            (savedStamp.length > 0 && savedStamp.slice(0, 10) >= serverStamp);
          if (hasDraftContent && differsFromServer && newerThanServer) {
            setTitle(savedTitle);
            setBodySource(savedBody);
            if (saved.visibility === "public" || saved.visibility === "members_only") {
              setVisibility(saved.visibility);
            }
            setRestoredDraft(true);
          }
        }
      } catch {
        // Ignore storage access failures
      } finally {
        if (!cancelled) setHydratedDraftKey(draftStorageKey);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeExistingEssay, draftStorageKey]);

  // Persist local draft defensively on edits (only after initial recovery check finishes)
  useEffect(() => {
    if (!draftStorageKey || hydratedDraftKey !== draftStorageKey) return;
    if (!title && !bodySource) return;
    const handle = window.setTimeout(() => {
      try {
        window.localStorage.setItem(
          draftStorageKey,
          JSON.stringify({
            title,
            bodySource,
            visibility,
            updatedAt: new Date().toISOString(),
          }),
        );
      } catch {
        // Ignore storage quota errors
      }
    }, 600);
    return () => window.clearTimeout(handle);
  }, [bodySource, draftStorageKey, hydratedDraftKey, title, visibility]);

  const compiledHtml = useMemo(() => essaySourceToHtml(bodySource), [bodySource]);
  const quotedWordsCount = useMemo(() => countBlockquoteNetWords(compiledHtml), [compiledHtml]);
  const overPublicQuoteLimit =
    visibility === "public" && quotedWordsCount > READING_ESSAY_MAX_PUBLIC_QUOTE_WORDS;

  const filteredHighlights = useMemo(() => {
    const q = highlightFilter.trim().toLowerCase();
    if (!q) return myHighlights;
    return myHighlights.filter(
      (item) =>
        item.quoteExact.toLowerCase().includes(q) ||
        item.noteText.toLowerCase().includes(q) ||
        item.chapterTitle.toLowerCase().includes(q) ||
        String(item.chapterIndex).includes(q),
    );
  }, [highlightFilter, myHighlights]);

  const insertHighlightQuote = (item: EssayWorkspaceHighlight) => {
    const citationLabel = formatSiteCopy(p5.essayQuoteSourceTemplate, {
      chapter: item.chapterIndex,
      title: item.chapterTitle,
    });
    const textBody = item.quoteExact.trim() || item.noteText.trim();
    const snippet = `<blockquote data-chapter-index="${item.chapterIndex}">[${citationLabel}] ${textBody}</blockquote>`;

    const el = textareaRef.current;
    if (el && !previewMode) {
      const start = el.selectionStart ?? bodySource.length;
      const end = el.selectionEnd ?? bodySource.length;
      const before = bodySource.slice(0, start);
      const after = bodySource.slice(end);
      const prefix = before.length > 0 && !before.endsWith("\n\n") ? "\n\n" : "";
      const suffix = after.length > 0 && !after.startsWith("\n\n") ? "\n\n" : "\n\n";
      const next = `${before}${prefix}${snippet}${suffix}${after}`;
      setBodySource(next);
      window.requestAnimationFrame(() => {
        el.focus();
        const cursor = before.length + prefix.length + snippet.length + suffix.length;
        el.setSelectionRange(cursor, cursor);
      });
    } else {
      setBodySource((prev) =>
        prev.trim().length > 0 ? `${prev.trim()}\n\n${snippet}\n\n` : `${snippet}\n\n`,
      );
    }
    setMobileDrawerOpen(false);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || cooldownSeconds > 0 || overPublicQuoteLimit) return;
    if (!bodySource.trim()) {
      setPreviewMode(false);
      setBodyTouched(true);
      window.requestAnimationFrame(() => textareaRef.current?.focus());
      return;
    }

    setSaving(true);
    setNotice(null);
    const parsedChapter = maxSpoilerChapter ? Number(maxSpoilerChapter) : null;
    try {
      const response = await fetch(`/api/reading/${encodeURIComponent(bookSlug)}/essays`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          bookSlug,
          authorSlug,
          title: title.trim(),
          contentDocJson: JSON.stringify({ version: 1, source: bodySource }),
          contentHtml: compiledHtml,
          quotedOriginalWordsCount: quotedWordsCount,
          hasSpoilerWarning,
          maxSpoilerChapterIndex:
            parsedChapter !== null && Number.isInteger(parsedChapter) && parsedChapter >= 1
              ? parsedChapter
              : null,
          visibility,
        }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          error?: string;
          retryAfterSeconds?: number | null;
        } | null;
        if (response.status === 429 || payload?.error === "rate_limited") {
          const seconds = parseRetryAfterSeconds(response, payload);
          startCooldown(seconds ?? 30);
          setNotice({ variant: "error", text: formatRetryAfterMessage(seconds) });
        } else if (payload?.error === "quote_limit_exceeded") {
          setNotice({ variant: "error", text: catalog.errors.publicEssayQuoteLimitExceeded });
        } else if (response.status === 401) {
          setNotice({ variant: "error", text: catalog.errors.unauthorized });
        } else if (response.status === 404) {
          setNotice({ variant: "error", text: catalog.errors.readingTakenDownTitle });
        } else {
          setNotice({ variant: "error", text: catalog.errors.unexpectedErrorDescription });
        }
        return;
      }

      try {
        if (draftStorageKey) window.localStorage.removeItem(draftStorageKey);
      } catch {
        // Ignore storage cleanup error
      }
      setRestoredDraft(false);
      setNotice({
        variant: "success",
        text: visibility === "public" ? p5.essaySavedPublicNotice : p5.essaySavedMembersNotice,
      });
      router.refresh();
    } catch {
      setNotice({ variant: "error", text: catalog.errors.serviceUnavailableDescription });
    } finally {
      setSaving(false);
    }
  };

  const chapterOptions = useMemo(
    () => [
      { value: "", label: p5.essayMaxSpoilerNone },
      ...Array.from({ length: Math.max(0, totalChapters) }, (_, idx) => ({
        value: String(idx + 1),
        label: formatSiteCopy(p5.matrixChapterColTemplate, { chapter: idx + 1 }),
      })),
    ],
    [p5.essayMaxSpoilerNone, p5.matrixChapterColTemplate, totalChapters],
  );

  const highlightsListContent = (
    <div className="flex flex-col gap-3">
      {myHighlights.length > 0 ? (
        <HairlineInput
          label={readingCopy.essayNotesDrawerTitle}
          placeholder={p5.essayHighlightsSearchPlaceholder}
          value={highlightFilter}
          onChange={(e) => setHighlightFilter(e.target.value)}
        />
      ) : null}

      {myHighlights.length === 0 ? (
        <EmptyState message={catalog.empty.essayHighlightsEmpty} showWatermark={false} />
      ) : filteredHighlights.length === 0 ? (
        <EmptyState
          message={catalog.empty.searchFiltered}
          showWatermark={false}
          action={
            <PaperButton variant="secondary" onClick={() => setHighlightFilter("")}>
              {catalog.empty.searchClearAction}
            </PaperButton>
          }
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {filteredHighlights.map((item) => (
            <li
              key={item.bubbleRef}
              className="border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                <span>
                  {formatSiteCopy(p5.essayQuoteSourceTemplate, {
                    chapter: item.chapterIndex,
                    title: item.chapterTitle,
                  })}
                </span>
                {item.visibility === "private_self" ? (
                  <span className="inline-flex items-center gap-1 text-[var(--ink-secondary)]">
                    <Icon name="lock" size={12} />
                    <span>{p5.privateLockBadge}</span>
                  </span>
                ) : null}
              </div>

              {item.quoteExact ? (
                <blockquote className="m-0 mt-2 border-l-2 border-[var(--accent-vermilion)] pl-2.5 font-[family-name:var(--font-body-serif)] text-[0.88rem] leading-[1.7] text-[var(--ink-primary)]">
                  {item.quoteExact}
                </blockquote>
              ) : null}

              {item.noteText ? (
                <p className="m-0 mt-2 font-[family-name:var(--font-marginalia)] text-[0.86rem] leading-[1.65] text-[var(--ink-secondary)]">
                  {item.noteText}
                </p>
              ) : null}

              <div className="mt-3 flex items-center justify-between gap-2">
                <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                  {item.createdDateLabel}
                </span>
                <button
                  type="button"
                  onClick={() => insertHighlightQuote(item)}
                  className="inline-flex min-h-[44px] cursor-pointer items-center border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] hover:border-[var(--accent-vermilion)] hover:text-[var(--accent-vermilion-ink)] sm:min-h-[34px]"
                >
                  {p5.essayInsertQuoteAction}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <BreadcrumbBar
          compact
          items={[
            { label: readingCopy.title, href: "/reading" },
            { label: bookTitle, href: "/reading/" + encodeURIComponent(bookSlug) },
            { label: readingCopy.writeEssayAction },
          ]}
        />

        <button
          type="button"
          onClick={() => setMobileDrawerOpen(true)}
          className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] lg:hidden"
        >
          <Icon name="quote" size={14} />
          <span>
            {p5.essayHighlightsDrawerTrigger} ({myHighlights.length})
          </span>
        </button>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left 8-Col Composition Sheet */}
        <section className="border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] p-6 sm:p-8 lg:col-span-8">
          <RouteHeadingFocus targetId="reading-essay-heading" />
          <h1
            id="reading-essay-heading"
            tabIndex={-1}
            className="m-0 font-[family-name:var(--font-display-serif)] text-[1.5rem] font-normal text-[var(--ink-primary)]"
          >
            {p5.essayEditorTitle} · 《{bookTitle}》
          </h1>
          <p className="m-0 mt-1.5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-muted)]">
            {bookAuthor} · {p5.essayEditorLead}
          </p>

          {restoredDraft ? (
            <div className="mt-4">
              <StatusNotice variant="info">{p5.essayDraftRestoredNotice}</StatusNotice>
            </div>
          ) : null}

          {cooldownSeconds > 0 ? (
            <div className="mt-4">
              <StatusNotice variant="error">
                {formatRetryAfterMessage(cooldownSeconds)}
              </StatusNotice>
            </div>
          ) : notice ? (
            <div className="mt-4">
              <StatusNotice variant={notice.variant}>{notice.text}</StatusNotice>
            </div>
          ) : null}

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-6 flex flex-col gap-5">
            <HairlineInput
              label={readingCopy.essayTitleLabel}
              required
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <HairlineSelect
                  label={p5.essayAuthorLabel}
                  required
                  disabled={!ownAuthors.length}
                  value={authorSlug}
                  onChange={(e) => {
                    const nextSlug = e.target.value;
                    setAuthorSlug(nextSlug);
                    const matched = essaysByAuthor.get(nextSlug) ?? null;
                    if (matched) {
                      setTitle(matched.title);
                      setVisibility(matched.visibility);
                      setHasSpoilerWarning(matched.hasSpoilerWarning);
                      setMaxSpoilerChapter(
                        matched.maxSpoilerChapterIndex
                          ? String(matched.maxSpoilerChapterIndex)
                          : "",
                      );
                      setBodySource(extractInitialSource(matched));
                      setNotice(null);
                    }
                  }}
                >
                  {ownAuthors.map((author) => (
                    <option key={author.slug} value={author.slug}>
                      {author.linkVisibility === "strictly_isolated"
                        ? `${author.displayName}（${p5.enrollIsolatedBadge}）`
                        : author.displayName}
                    </option>
                  ))}
                </HairlineSelect>
                {ownAuthors.length === 0 ? (
                  <p className="mt-2 text-sm text-[var(--ink-secondary)]">
                    {formCopy.essayPen}{" "}
                    <Link className="underline" href="/desk/pen-names">
                      {formCopy.addPen}
                    </Link>
                  </p>
                ) : null}
              </div>

              <HairlineSelect
                label={p5.essayVisibilityLabel}
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as "public" | "members_only")}
              >
                <option value="public">{p5.essayVisibilityPublic}</option>
                <option value="members_only">{p5.essayVisibilityMembers}</option>
              </HairlineSelect>
            </div>

            <div className="grid grid-cols-1 gap-4 border-y border-[var(--border-hair)] py-4 sm:grid-cols-2 sm:items-center">
              <label className="flex min-h-[44px] cursor-pointer items-center gap-2 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)]">
                <input
                  type="checkbox"
                  checked={hasSpoilerWarning}
                  onChange={(e) => setHasSpoilerWarning(e.target.checked)}
                  className="h-4 w-4 accent-[var(--accent-vermilion)]"
                />
                <span>{p5.essaySpoilerToggleLabel}</span>
              </label>

              <HairlineSelect
                label={p5.essayMaxSpoilerChapterLabel}
                value={maxSpoilerChapter}
                onChange={(e) => setMaxSpoilerChapter(e.target.value)}
              >
                {chapterOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </HairlineSelect>
            </div>

            {/* Live 1,000-Word Public Quote Limit Meter (`07 §4 R4`) */}
            <div
              className={`flex flex-wrap items-center justify-between gap-2 border px-3.5 py-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium ${
                overPublicQuoteLimit
                  ? "border-[var(--accent-vermilion)] bg-[var(--surface-bubble-drop)] text-[var(--accent-vermilion-ink)]"
                  : "border-[var(--border-hair)] bg-[var(--bg-whisper)] text-[var(--ink-secondary)]"
              }`}
            >
              <span className="tabular-nums">
                {formatSiteCopy(p5.essayQuoteCounterTemplate, {
                  count: quotedWordsCount,
                  limit: READING_ESSAY_MAX_PUBLIC_QUOTE_WORDS,
                })}
                {" · "}
                {readingCopy.essayPublicQuoteLimitHint}
              </span>
              {overPublicQuoteLimit ? (
                <button
                  type="button"
                  onClick={() => setVisibility("members_only")}
                  className="ps-tap-44 inline-flex min-h-[34px] cursor-pointer items-center border border-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-2.5 text-[12px] font-medium text-[var(--accent-vermilion-ink)]"
                >
                  {p5.essaySwitchToMembersAction}
                </button>
              ) : null}
            </div>

            {overPublicQuoteLimit ? (
              <StatusNotice variant="error">{p5.essayQuoteOverLimitError}</StatusNotice>
            ) : null}

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                  {p5.essayBodyLabel}
                </span>
                <button
                  type="button"
                  onClick={() => setPreviewMode((prev) => !prev)}
                  className="ps-tap-44 inline-flex min-h-[36px] cursor-pointer items-center border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline"
                >
                  [ {previewMode ? p5.essayPreviewToggleEdit : p5.essayPreviewToggleShow} ]
                </button>
              </div>

              {previewMode ? (
                <div
                  className="ps-prose min-h-[260px] border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-5 text-[0.96rem] leading-[1.9]"
                  dangerouslySetInnerHTML={{ __html: compiledHtml }}
                />
              ) : (
                <textarea
                  ref={textareaRef}
                  aria-invalid={Boolean(bodyError)}
                  aria-describedby={bodyError ? bodyErrorId : undefined}
                  onBlur={() => setBodyTouched(true)}
                  onInvalid={() => setBodyTouched(true)}
                  aria-label={p5.essayBodyLabel}
                  required
                  rows={14}
                  placeholder={p5.essayBodyPlaceholder}
                  value={bodySource}
                  onChange={(e) => setBodySource(e.target.value)}
                  className="ps-hairline-field w-full resize-y border-0 border-b border-[var(--border-control)] bg-transparent px-0 py-2 font-[family-name:var(--font-body-serif)] text-[0.98rem] leading-[1.85] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-b-2 focus:border-[var(--ink-primary)]"
                />
              )}
              <FieldError id={bodyErrorId} message={bodyError} />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--border-hair)] pt-4">
              <PaperButton
                variant="secondary"
                onClick={() => router.push(`/reading/${encodeURIComponent(bookSlug)}`)}
              >
                {p5.matrixForwardCancelAction}
              </PaperButton>
              <ArictiaButton
                type="submit"
                tone="zone"
                disabled={
                  saving || cooldownSeconds > 0 || overPublicQuoteLimit || ownAuthors.length === 0
                }
              >
                {saving
                  ? p5.essaySaving
                  : cooldownSeconds > 0
                    ? `${
                        visibility === "public"
                          ? p5.essayPublishPublicAction
                          : p5.essaySaveDraftAction
                      } (${cooldownSeconds}s)`
                    : visibility === "public"
                      ? p5.essayPublishPublicAction
                      : p5.essaySaveDraftAction}
              </ArictiaButton>
            </div>
          </form>
        </section>

        {/* Desktop Right 4-Col Personal Highlights Sidebar */}
        <aside
          aria-label={readingCopy.essayNotesDrawerTitle}
          className="hidden border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-5 lg:col-span-4 lg:block"
        >
          <h2 className="m-0 mb-3 flex items-center gap-1.5 border-b border-[var(--border-hair)] pb-2.5 font-[family-name:var(--font-display-serif)] text-[1.02rem] font-normal text-[var(--ink-primary)]">
            <Icon name="quote" size={14} className="text-[var(--accent-vermilion-ink)]" />
            <span>
              {readingCopy.essayNotesDrawerTitle} ({myHighlights.length})
            </span>
          </h2>
          <div className="ps-thin-scroll max-h-[72vh] overflow-y-auto pr-1">
            {highlightsListContent}
          </div>
        </aside>
      </div>

      <PaperDrawer
        open={mobileDrawerOpen}
        onClose={() => setMobileDrawerOpen(false)}
        title={readingCopy.essayNotesDrawerTitle}
        mobileBottom={true}
        widthClass="w-[min(26rem,92dvw)]"
      >
        {highlightsListContent}
      </PaperDrawer>
    </div>
  );
}
