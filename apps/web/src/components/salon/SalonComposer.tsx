"use client";
import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { SalonChannel, SearchHitDto, SearchResponseDto } from "@powlshaw/contracts";
import {
  createSalonPostAction,
  loadEditableSalonPostDraftAction,
  updateSalonPostAction,
} from "@/app/(editorial)/salon/actions";
import type { ViewerAuthorOption } from "@/app/(editorial)/reading/_data";
import { Icon, StatusNotice } from "@/components/primitives";
import { formatSiteCopy, P6_UI_COPY } from "@/config/site-copy";
import { useRetryCooldown } from "@/lib/ui/use-retry-cooldown";

const MAX_MENTION_HITS = 6;
const MENTION_DEBOUNCE_MS = 380;
const NOTES_SOFT_CHAR_LIMIT = 500;

interface InlineMentionMatch {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

interface MentionFetchState {
  readonly query: string;
  readonly loading: boolean;
  readonly searched: boolean;
  readonly hits: readonly SearchHitDto[];
}

interface DraftLoadState {
  readonly postId: string;
  readonly remainingMinutes: number | null;
  readonly expired: boolean;
}

const EMPTY_MENTION_FETCH: MentionFetchState = {
  query: "",
  loading: false,
  searched: false,
  hits: [],
};

function normalizeHeimuSyntax(markdown: string): string {
  return markdown.replace(/\/heimu\{([^}]+)\}/g, "%%$1%%");
}

function findInlineWorkMention(text: string, cursor: number): InlineMentionMatch | null {
  const safeCursor = Math.max(0, Math.min(cursor, text.length));
  const beforeCursor = text.slice(0, safeCursor);
  const match = /(?:^|[^a-zA-Z0-9_])@([^\s@]{1,24})$/.exec(beforeCursor);
  if (!match || !match[1]) return null;
  const atIndex = beforeCursor.lastIndexOf("@");
  if (atIndex < 0) return null;
  return {
    start: atIndex,
    end: safeCursor,
    query: match[1],
  };
}

async function fetchWorkMentionHits(
  query: string,
  signal: AbortSignal,
): Promise<readonly SearchHitDto[]> {
  const res = await fetch(`/api/search?q=${encodeURIComponent(query)}&scope=works`, { signal });
  if (!res.ok) {
    throw new Error(`search_http_${res.status}`);
  }
  const data = (await res.json()) as SearchResponseDto;
  return (data.groups?.works ?? []).slice(0, MAX_MENTION_HITS);
}

export function mapSalonError(
  code: string,
  retryAfterSeconds?: number | null,
  p6: (typeof P6_UI_COPY)["salon"] = P6_UI_COPY.salon,
): string {
  if (code === "unauthorized") return p6.errorUnauthorized;
  if (code === "edit_window_expired") return p6.errorEditExpired;
  if (code === "rate_limited") {
    return formatSiteCopy(p6.errorRateLimitedTemplate, {
      seconds: retryAfterSeconds ?? 30,
    });
  }
  if (
    code === "forbidden" ||
    code === "author_not_owned" ||
    code === "reading_book_public_quote_blocked"
  ) {
    return p6.errorForbidden;
  }
  if (code === "invalid_input") return p6.errorInvalidInput;
  return p6.errorGeneric;
}

export interface SalonComposerProps {
  readonly channel: SalonChannel;
  readonly isLoggedIn: boolean;
  readonly ownAuthors: readonly ViewerAuthorOption[];
  readonly editPostId?: string;
  readonly initialTitle?: string;
  readonly initialBody?: string;
  readonly initialVisibility?: "public" | "members_only";
  readonly onSuccess?: (postRef: string) => void;
  readonly onCancel?: () => void;
}

/**
 * Pure-white, celadon-ruled Salon composer (`08 §3.2–§3.3`).
 * - `notes`: untitled lightweight composer with `1px dashed` celadon top rule.
 * - `threads`: titled long-form composer with `2px solid` celadon top bar.
 */
export function SalonComposer({
  channel,
  isLoggedIn,
  ownAuthors,
  editPostId,
  initialTitle = "",
  initialBody = "",
  initialVisibility = "public",
  onSuccess,
  onCancel,
}: Readonly<SalonComposerProps>) {
  const router = useRouter();
  const salon = useSiteCopy().pages.salon;
  const p6 = useExtraCopy("p6").salon;
  const publishLabel = channel === "notes" ? salon.publishNoteAction : p6.submitThreadAction;

  const titleId = useId();
  const bodyId = useId();
  const inlineListboxId = useId();
  const toolbarListboxId = useId();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const mentionSearchInputRef = useRef<HTMLInputElement | null>(null);
  const lastSelectionRef = useRef<{ start: number; end: number }>({
    start: initialBody.length,
    end: initialBody.length,
  });

  const [title, setTitle] = useState(initialTitle);
  const [body, setBody] = useState(initialBody);
  const [visibility, setVisibility] = useState<"public" | "members_only">(initialVisibility);
  const [authorSlug, setAuthorSlug] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const { cooldownSeconds, startCooldown } = useRetryCooldown();

  // 30-minute edit window draft loading state
  const [draftState, setDraftState] = useState<DraftLoadState | null>(null);
  const [submitExpired, setSubmitExpired] = useState(false);

  // Inline `@work` autocomplete state
  const [inlineMention, setInlineMention] = useState<InlineMentionMatch | null>(null);
  const [inlineDismissedKey, setInlineDismissedKey] = useState<string | null>(null);
  const [inlineFetch, setInlineFetch] = useState<MentionFetchState>(EMPTY_MENTION_FETCH);
  const [inlineActiveIndex, setInlineActiveIndex] = useState(-1);

  // Toolbar `@ 关联作品` inline search bar state
  const [toolbarMentionOpen, setToolbarMentionOpen] = useState(false);
  const [toolbarQuery, setToolbarQuery] = useState("");
  const [toolbarFetch, setToolbarFetch] = useState<MentionFetchState>(EMPTY_MENTION_FETCH);
  const [toolbarActiveIndex, setToolbarActiveIndex] = useState(-1);
  const [composing, setComposing] = useState<"inline" | "toolbar" | null>(null);

  const needsDraftLoad = Boolean(isLoggedIn && editPostId && initialBody.length === 0);
  const loadingDraft = Boolean(needsDraftLoad && editPostId && draftState?.postId !== editPostId);
  const remainingMinutes =
    editPostId && draftState?.postId === editPostId ? draftState.remainingMinutes : null;
  const editWindowExpired = Boolean(
    editPostId && (submitExpired || (draftState?.postId === editPostId && draftState.expired)),
  );

  const inlineMentionKey = inlineMention ? `${inlineMention.start}:${inlineMention.query}` : null;
  const inlineOpen =
    composing !== "inline" &&
    inlineMention !== null &&
    Array.from(inlineMention.query.trim()).length >= 2 &&
    inlineMentionKey !== null &&
    inlineDismissedKey !== inlineMentionKey;
  const inlineMatchesQuery =
    inlineOpen && inlineMention !== null && inlineFetch.query === inlineMention.query;
  const inlineLoading = inlineMatchesQuery && inlineFetch.loading;
  const inlineSearched = inlineMatchesQuery && inlineFetch.searched;
  const inlineResults = inlineMatchesQuery ? inlineFetch.hits : [];
  const inlineOptionId = (index: number) => `${inlineListboxId}-option-${index}`;

  const trimmedToolbarQuery = composing === "toolbar" ? "" : toolbarQuery.trim();
  const toolbarMatchesQuery =
    toolbarMentionOpen &&
    trimmedToolbarQuery.length > 0 &&
    toolbarFetch.query === trimmedToolbarQuery;
  const toolbarLoading = toolbarMatchesQuery && toolbarFetch.loading;
  const toolbarSearched = toolbarMatchesQuery && toolbarFetch.searched;
  const toolbarResults = toolbarMatchesQuery ? toolbarFetch.hits : [];
  const toolbarOptionId = (index: number) => `${toolbarListboxId}-option-${index}`;

  const inlineActiveId = inlineResults[inlineActiveIndex]
    ? inlineOptionId(inlineActiveIndex)
    : undefined;
  const toolbarActiveId = toolbarResults[toolbarActiveIndex]
    ? toolbarOptionId(toolbarActiveIndex)
    : undefined;
  useEffect(() => {
    const activeId = inlineActiveId ?? toolbarActiveId;
    if (activeId) {
      document.getElementById(activeId)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [inlineActiveId, toolbarActiveId]);

  useEffect(() => {
    if (!needsDraftLoad || !editPostId) {
      return;
    }

    let cancelled = false;

    void loadEditableSalonPostDraftAction(editPostId)
      .then((res) => {
        if (cancelled) return;
        if (!res.ok) {
          setError(mapSalonError(res.code, res.retryAfterSeconds, p6));
          setDraftState({ postId: editPostId, remainingMinutes: null, expired: true });
          return;
        }
        setTitle(res.draft.title);
        setBody(res.draft.bodyMarkdown);
        setVisibility(res.draft.visibility);
        setAuthorSlug(res.draft.authorSlug);
        setError(null);
        setDraftState({
          postId: editPostId,
          remainingMinutes: res.draft.remainingMinutes,
          expired: false,
        });
        lastSelectionRef.current = {
          start: res.draft.bodyMarkdown.length,
          end: res.draft.bodyMarkdown.length,
        };
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const offline =
          (typeof navigator !== "undefined" && !navigator.onLine) || err instanceof TypeError;
        setError(offline ? p6.errorOffline : p6.errorGeneric);
        setDraftState({ postId: editPostId, remainingMinutes: null, expired: true });
      });

    return () => {
      cancelled = true;
    };
  }, [editPostId, needsDraftLoad, p6]);

  // Debounced `@work` search inside textarea
  useEffect(() => {
    if (!inlineOpen || !inlineMention) {
      return;
    }

    const query = inlineMention.query;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setInlineFetch({ query, loading: true, searched: false, hits: [] });
      void fetchWorkMentionHits(query, controller.signal)
        .then((hits) => {
          if (controller.signal.aborted) return;
          setInlineFetch({ query, loading: false, searched: true, hits });
          setInlineActiveIndex(hits.length > 0 ? 0 : -1);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setInlineFetch({ query, loading: false, searched: true, hits: [] });
          setInlineActiveIndex(-1);
        });
    }, MENTION_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [inlineMention, inlineOpen]);

  // Debounced search in toolbar `@ 关联作品` bar
  useEffect(() => {
    if (!toolbarMentionOpen || Array.from(trimmedToolbarQuery).length < 2) {
      return;
    }

    const query = trimmedToolbarQuery;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setToolbarFetch({ query, loading: true, searched: false, hits: [] });
      void fetchWorkMentionHits(query, controller.signal)
        .then((hits) => {
          if (controller.signal.aborted) return;
          setToolbarFetch({ query, loading: false, searched: true, hits });
          setToolbarActiveIndex(hits.length > 0 ? 0 : -1);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setToolbarFetch({ query, loading: false, searched: true, hits: [] });
          setToolbarActiveIndex(-1);
        });
    }, MENTION_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [toolbarMentionOpen, trimmedToolbarQuery]);

  const focusTextareaAt = useCallback((start: number, end: number = start) => {
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(start, end);
      lastSelectionRef.current = { start, end };
    });
  }, []);

  const syncTextareaMention = useCallback((value: string, cursor: number | null) => {
    const pos = cursor ?? value.length;
    const match = findInlineWorkMention(value, pos);
    setInlineMention(match);
    if (!match) {
      setInlineDismissedKey(null);
      setInlineActiveIndex(-1);
    }
  }, []);

  const handleSelectInlineWork = useCallback(
    (work: SearchHitDto) => {
      if (!inlineMention) return;
      const token = `[[${work.title}]] `;
      const nextBody = `${body.slice(0, inlineMention.start)}${token}${body.slice(inlineMention.end)}`;
      const nextCursor = inlineMention.start + token.length;
      setBody(nextBody);
      setInlineMention(null);
      setInlineDismissedKey(null);
      setInlineFetch(EMPTY_MENTION_FETCH);
      setInlineActiveIndex(-1);
      setSuccessMessage(null);
      focusTextareaAt(nextCursor);
    },
    [body, focusTextareaAt, inlineMention],
  );

  const handleSelectToolbarWork = useCallback(
    (work: SearchHitDto) => {
      const el = textareaRef.current;
      const start =
        el && document.activeElement === el
          ? (el.selectionStart ?? body.length)
          : Math.min(lastSelectionRef.current.start, body.length);
      const end =
        el && document.activeElement === el
          ? (el.selectionEnd ?? start)
          : Math.min(lastSelectionRef.current.end, body.length);
      const token = `[[${work.title}]] `;
      const nextBody = `${body.slice(0, start)}${token}${body.slice(end)}`;
      const nextCursor = start + token.length;
      setBody(nextBody);
      setToolbarMentionOpen(false);
      setToolbarQuery("");
      setToolbarFetch(EMPTY_MENTION_FETCH);
      setToolbarActiveIndex(-1);
      setSuccessMessage(null);
      focusTextareaAt(nextCursor);
    },
    [body, focusTextareaAt],
  );

  const handleInsertHeimu = useCallback(() => {
    const el = textareaRef.current;
    const start =
      el && document.activeElement === el
        ? (el.selectionStart ?? body.length)
        : Math.min(lastSelectionRef.current.start, body.length);
    const end =
      el && document.activeElement === el
        ? (el.selectionEnd ?? start)
        : Math.min(lastSelectionRef.current.end, body.length);

    if (start !== end) {
      const selected = body.slice(start, end);
      const wrapped = `%%${selected}%%`;
      const nextBody = `${body.slice(0, start)}${wrapped}${body.slice(end)}`;
      setBody(nextBody);
      setSuccessMessage(null);
      focusTextareaAt(start + wrapped.length);
      return;
    }

    const placeholder = p6.insertHeimuPlaceholder;
    const inserted = `%%${placeholder}%%`;
    const nextBody = `${body.slice(0, start)}${inserted}${body.slice(end)}`;
    setBody(nextBody);
    setSuccessMessage(null);
    focusTextareaAt(start + 2, start + 2 + placeholder.length);
  }, [body, focusTextareaAt, p6.insertHeimuPlaceholder]);

  const handleToggleToolbarMention = useCallback(() => {
    setToolbarMentionOpen((prev) => {
      const next = !prev;
      if (next) {
        window.requestAnimationFrame(() => {
          mentionSearchInputRef.current?.focus();
        });
      } else {
        setToolbarQuery("");
        setToolbarFetch(EMPTY_MENTION_FETCH);
        setToolbarActiveIndex(-1);
      }
      return next;
    });
  }, []);

  if (!isLoggedIn) {
    return (
      <div
        className={`flex flex-wrap items-center justify-between gap-3 border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-5 py-4 ${
          channel === "notes"
            ? "border-t border-t-[var(--zone-accent)] [border-top-style:dashed]"
            : "border-t-2 border-t-[var(--zone-accent)]"
        }`}
      >
        <p className="m-0 font-[family-name:var(--font-body-serif)] text-[0.9rem] text-[var(--ink-secondary)]">
          {p6.guestComposeHint}
        </p>
        <Link
          href={channel === "notes" ? "/login?next=/salon/notes" : "/login?next=/salon/threads"}
          className="inline-flex min-h-[36px] items-center border border-[var(--zone-accent)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--zone-accent-ink)] no-underline hover:bg-[var(--bg-whisper)] [@media(pointer:coarse)]:min-h-[44px]"
        >
          {p6.loginToJoinAction}
        </Link>
      </div>
    );
  }

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composing === "inline" || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!inlineOpen) return;

    if (event.key === "ArrowDown" && inlineResults.length > 0) {
      event.preventDefault();
      setInlineActiveIndex((prev) => (prev + 1) % inlineResults.length);
      return;
    }
    if (event.key === "ArrowUp" && inlineResults.length > 0) {
      event.preventDefault();
      setInlineActiveIndex((prev) => (prev <= 0 ? inlineResults.length - 1 : prev - 1));
      return;
    }
    if (event.key === "Enter" && inlineActiveIndex >= 0 && inlineResults[inlineActiveIndex]) {
      event.preventDefault();
      handleSelectInlineWork(inlineResults[inlineActiveIndex]);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setInlineDismissedKey(inlineMentionKey);
    }
  };

  const handleToolbarSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (composing === "toolbar" || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown" && toolbarResults.length > 0) {
      event.preventDefault();
      setToolbarActiveIndex((prev) => (prev + 1) % toolbarResults.length);
      return;
    }
    if (event.key === "ArrowUp" && toolbarResults.length > 0) {
      event.preventDefault();
      setToolbarActiveIndex((prev) => (prev <= 0 ? toolbarResults.length - 1 : prev - 1));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const target =
        toolbarActiveIndex >= 0 ? toolbarResults[toolbarActiveIndex] : toolbarResults[0];
      if (target) {
        handleSelectToolbarWork(target);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setToolbarMentionOpen(false);
      setToolbarQuery("");
      setToolbarFetch(EMPTY_MENTION_FETCH);
      setToolbarActiveIndex(-1);
      focusTextareaAt(lastSelectionRef.current.start, lastSelectionRef.current.end);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting || loadingDraft || editWindowExpired || cooldownSeconds > 0) return;

    const normalizedBody = normalizeHeimuSyntax(body).trim();
    const trimmedTitle = title.trim();
    if (!normalizedBody || (channel === "threads" && !trimmedTitle)) {
      setError(!normalizedBody ? "请填写正文。" : "请填写标题。");
      return;
    }

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setError(p6.errorOffline);
      return;
    }

    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);
    try {
      if (editPostId) {
        const res = await updateSalonPostAction({
          postId: editPostId,
          channel,
          title: channel === "threads" ? trimmedTitle : null,
          bodyMarkdown: normalizedBody,
          visibility,
          authorSlug: authorSlug || null,
        });
        if (!res.ok) {
          if (res.code === "rate_limited") {
            startCooldown(res.retryAfterSeconds ?? 30);
          }
          setError(mapSalonError(res.code, res.retryAfterSeconds, p6));
          if (res.code === "edit_window_expired") {
            setSubmitExpired(true);
          }
          return;
        }
        setBody(normalizedBody);
        setSuccessMessage(p6.postSuccessEdit);
        router.refresh();
        onSuccess?.(res.postId);
      } else {
        const res = await createSalonPostAction({
          channel,
          title: channel === "threads" ? trimmedTitle : null,
          bodyMarkdown: normalizedBody,
          visibility,
          authorSlug: authorSlug || null,
        });
        if (!res.ok) {
          if (res.code === "rate_limited") {
            startCooldown(res.retryAfterSeconds ?? 30);
          }
          setError(mapSalonError(res.code, res.retryAfterSeconds, p6));
          return;
        }
        setTitle("");
        setBody("");
        setInlineMention(null);
        setInlineDismissedKey(null);
        setInlineFetch(EMPTY_MENTION_FETCH);
        lastSelectionRef.current = { start: 0, end: 0 };
        if (channel === "notes") {
          setSuccessMessage(p6.postSuccessNote);
        }
        router.refresh();
        onSuccess?.(res.postRef);
      }
    } catch (err: unknown) {
      const offline =
        (typeof navigator !== "undefined" && !navigator.onLine) || err instanceof TypeError;
      setError(offline ? p6.errorOffline : p6.errorGeneric);
    } finally {
      setSubmitting(false);
    }
  };

  const noteCharCount = body.trim().length;
  const isOverNotesSoftLimit = channel === "notes" && noteCharCount > NOTES_SOFT_CHAR_LIMIT;
  const isFormDisabled = submitting || loadingDraft || editWindowExpired || cooldownSeconds > 0;

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className={`border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-5 py-4 sm:px-6 sm:py-5 ${
        channel === "notes"
          ? "border-t border-t-[var(--zone-accent)] [border-top-style:dashed]"
          : "border-t-2 border-t-[var(--zone-accent)]"
      }`}
    >
      {editPostId && loadingDraft ? (
        <p
          role="status"
          aria-live="polite"
          className="m-0 mb-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]"
        >
          {p6.editLoadingDraft}
        </p>
      ) : null}

      {editPostId && !loadingDraft && remainingMinutes !== null && !editWindowExpired ? (
        <div className="mb-3 flex items-center gap-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--zone-accent-ink)]">
          <Icon name="history" size={13} />
          <span>
            {formatSiteCopy(p6.editWindowRemainingTemplate, {
              minutes: remainingMinutes,
            })}
          </span>
        </div>
      ) : null}

      {channel === "threads" ? (
        <div className="mb-3.5">
          <label
            htmlFor={titleId}
            className="mb-1.5 block font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]"
          >
            标题
          </label>
          <input
            id={titleId}
            type="text"
            value={title}
            disabled={isFormDisabled}
            onChange={(e) => {
              setTitle(e.target.value);
              setSuccessMessage(null);
            }}
            maxLength={120}
            required
            placeholder={p6.threadTitlePlaceholder}
            className="w-full border border-[var(--border-control)] bg-[var(--bg-page)] px-3 py-2 font-[family-name:var(--font-display-serif)] text-[1.02rem] text-[var(--ink-primary)] focus:border-[var(--zone-accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-control)] disabled:cursor-not-allowed disabled:opacity-60 max-sm:text-[16px]"
          />
        </div>
      ) : null}

      <div className="relative">
        <label
          id={`${bodyId}-label`}
          htmlFor={bodyId}
          className={
            channel === "threads"
              ? "mb-1.5 block font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]"
              : "sr-only"
          }
        >
          正文
        </label>

        {/* Editorial Toolbar: @ Work Mention, /heimu Blackout & Notes Soft Count */}
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isFormDisabled}
              aria-label="关联作品"
              title="关联作品"
              aria-expanded={toolbarMentionOpen}
              onClick={handleToggleToolbarMention}
              className={`inline-flex min-h-[32px] cursor-pointer items-center gap-1.5 border px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium transition-colors duration-[120ms] disabled:cursor-not-allowed disabled:opacity-60 [@media(pointer:coarse)]:min-h-[44px] ${
                toolbarMentionOpen
                  ? "border-[var(--zone-accent)] bg-[var(--bg-whisper)] text-[var(--zone-accent-ink)]"
                  : "border-[var(--border-control)] bg-transparent text-[var(--ink-secondary)] hover:border-[var(--zone-accent)] hover:text-[var(--zone-accent-ink)]"
              }`}
            >
              <span aria-hidden="true">@</span>
            </button>

            <button
              type="button"
              disabled={isFormDisabled}
              aria-label="剧透黑幕"
              title="剧透黑幕"
              onClick={handleInsertHeimu}
              className="inline-flex min-h-[32px] cursor-pointer items-center gap-1.5 border border-[var(--border-control)] bg-transparent px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] transition-colors duration-[120ms] hover:border-[var(--zone-accent)] hover:text-[var(--zone-accent-ink)] disabled:cursor-not-allowed disabled:opacity-60 [@media(pointer:coarse)]:min-h-[44px]"
            >
              <Icon name="eye-off" size={14} />
            </button>
          </div>

          {channel === "notes" ? (
            <span
              className={`font-[family-name:var(--font-ui)] text-[12px] font-medium tabular-nums ${
                isOverNotesSoftLimit ? "text-[var(--zone-accent-ink)]" : "text-[var(--ink-muted)]"
              }`}
            >
              {formatSiteCopy(
                isOverNotesSoftLimit ? p6.noteSoftCountOverTemplate : p6.noteSoftCountTemplate,
                { count: noteCharCount },
              )}
            </span>
          ) : null}
        </div>

        {/* Toolbar `@ 关联作品` Inline Search Panel */}
        {toolbarMentionOpen ? (
          <div className="mb-2.5 border border-[var(--border-control)] bg-[var(--bg-sheet)] p-2.5">
            <div className="flex items-center gap-2">
              <Icon name="search" size={14} className="text-[var(--ink-muted)]" />
              <input
                ref={mentionSearchInputRef}
                type="search"
                value={toolbarQuery}
                onCompositionStart={() => setComposing("toolbar")}
                onCompositionEnd={() => setComposing(null)}
                onBlur={() => {
                  setComposing(null);
                  setToolbarQuery("");
                  setToolbarFetch(EMPTY_MENTION_FETCH);
                  setToolbarActiveIndex(-1);
                }}
                onChange={(e) => {
                  setToolbarQuery(e.target.value);
                  setToolbarActiveIndex(-1);
                }}
                onKeyDown={handleToolbarSearchKeyDown}
                placeholder={p6.mentionSearchPlaceholder}
                role="combobox"
                aria-label="关联作品"
                aria-expanded={toolbarResults.length > 0}
                aria-autocomplete="list"
                aria-controls={toolbarResults.length > 0 ? toolbarListboxId : undefined}
                aria-activedescendant={toolbarActiveId}
                className="min-h-[34px] min-w-0 flex-1 border-0 border-b border-[var(--border-control)] bg-transparent px-1 font-[family-name:var(--font-body-serif)] text-[0.9rem] text-[var(--ink-primary)] focus:border-[var(--zone-accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-control)] max-sm:text-[16px] [@media(pointer:coarse)]:min-h-[44px]"
              />
              <button
                type="button"
                aria-label={p6.mentionCloseAria}
                onClick={handleToggleToolbarMention}
                className="inline-flex min-h-[34px] min-w-[34px] cursor-pointer items-center justify-center border border-transparent bg-transparent text-[var(--ink-muted)] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
              >
                <Icon name="x" size={14} />
              </button>
            </div>

            {toolbarLoading ? (
              <p className="m-0 mt-2 px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                {p6.mentionSearching}
              </p>
            ) : toolbarSearched && toolbarResults.length === 0 ? (
              <p className="m-0 mt-2 px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                {p6.mentionEmpty}
              </p>
            ) : toolbarResults.length > 0 ? (
              <div
                id={toolbarListboxId}
                role="listbox"
                aria-label="关联作品"
                className="mt-2 max-h-[40dvh] overflow-y-auto divide-y divide-[var(--border-hair)] border-t border-[var(--border-hair)]"
              >
                {toolbarResults.map((work, idx) => {
                  const active = idx === toolbarActiveIndex;
                  return (
                    <button
                      key={`${work.href}:${idx}`}
                      id={toolbarOptionId(idx)}
                      type="button"
                      role="option"
                      tabIndex={-1}
                      aria-selected={active}
                      onPointerDown={(e) => e.preventDefault()}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setToolbarActiveIndex(idx)}
                      onClick={() => handleSelectToolbarWork(work)}
                      className={`flex min-h-[36px] w-full cursor-pointer items-baseline justify-between gap-3 border-0 px-2 py-1.5 text-left transition-colors duration-[120ms] [@media(pointer:coarse)]:min-h-[44px] ${
                        active
                          ? "bg-[var(--bg-whisper)] text-[var(--zone-accent-ink)]"
                          : "bg-transparent text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
                      }`}
                    >
                      <span className="font-[family-name:var(--font-display-serif)] text-[0.92rem]">
                        {work.title}
                      </span>
                      {work.subtitleMeta ? (
                        <span className="shrink-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                          {work.subtitleMeta}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Keep the native multiline textbox role and focus on the textarea. */}
        <div
          role="combobox"
          aria-labelledby={`${bodyId}-label`}
          aria-expanded={inlineResults.length > 0}
          aria-controls={inlineResults.length > 0 ? inlineListboxId : undefined}
        >
          <textarea
            id={bodyId}
            ref={textareaRef}
            value={body}
            disabled={isFormDisabled}
            onCompositionStart={() => setComposing("inline")}
            onCompositionEnd={(e) => {
              setComposing(null);
              syncTextareaMention(e.currentTarget.value, e.currentTarget.selectionStart);
            }}
            onBlur={() => {
              setComposing(null);
              setInlineMention(null);
              setInlineDismissedKey(null);
              setInlineFetch(EMPTY_MENTION_FETCH);
              setInlineActiveIndex(-1);
            }}
            onChange={(e) => {
              const nextVal = e.target.value;
              const cursor = e.target.selectionStart;
              lastSelectionRef.current = {
                start: cursor ?? nextVal.length,
                end: e.target.selectionEnd ?? cursor ?? nextVal.length,
              };
              setBody(nextVal);
              setSuccessMessage(null);
              syncTextareaMention(nextVal, cursor);
            }}
            onClick={(e) => {
              const target = e.currentTarget;
              lastSelectionRef.current = {
                start: target.selectionStart ?? target.value.length,
                end: target.selectionEnd ?? target.selectionStart ?? target.value.length,
              };
              syncTextareaMention(target.value, target.selectionStart);
            }}
            onKeyUp={(e) => {
              if (
                composing === "inline" ||
                e.nativeEvent.isComposing ||
                e.keyCode === 229 ||
                e.key === "Escape" ||
                (inlineOpen && (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter"))
              ) {
                return;
              }
              const target = e.currentTarget;
              lastSelectionRef.current = {
                start: target.selectionStart ?? target.value.length,
                end: target.selectionEnd ?? target.selectionStart ?? target.value.length,
              };
              syncTextareaMention(target.value, target.selectionStart);
            }}
            onKeyDown={handleTextareaKeyDown}
            rows={channel === "notes" ? 3 : 6}
            maxLength={channel === "notes" ? 4000 : 20000}
            required
            aria-haspopup="listbox"
            aria-autocomplete="list"
            aria-controls={inlineResults.length > 0 ? inlineListboxId : undefined}
            aria-activedescendant={inlineActiveId}
            placeholder={channel === "notes" ? salon.newNotePlaceholder : p6.threadBodyPlaceholder}
            className={`w-full resize-y border border-[var(--border-control)] bg-[var(--bg-page)] px-3 py-2.5 text-[0.95rem] leading-[1.82] text-[var(--ink-primary)] focus:border-[var(--zone-accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-control)] disabled:cursor-not-allowed disabled:opacity-60 max-sm:text-[16px] ${
              channel === "notes"
                ? "font-[family-name:var(--font-marginalia)]"
                : "font-[family-name:var(--font-body-serif)]"
            }`}
          />
        </div>

        {/* Inline `@关键词` Autocomplete Dropdown */}
        {inlineOpen ? (
          <div className="mt-1.5 border border-[var(--border-control)] bg-[var(--bg-sheet)]">
            <div className="flex items-center justify-between border-b border-[var(--border-hair)] px-3 py-1.5">
              <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                {inlineLoading
                  ? p6.mentionSearching
                  : inlineSearched && inlineResults.length === 0
                    ? p6.mentionEmpty
                    : "关联作品"}
              </span>
              <button
                type="button"
                aria-label={p6.mentionCloseAria}
                tabIndex={-1}
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setInlineDismissedKey(inlineMentionKey)}
                className="inline-flex min-h-[28px] min-w-[28px] cursor-pointer items-center justify-center border-0 bg-transparent p-0 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
              >
                <Icon name="x" size={13} />
              </button>
            </div>

            {inlineResults.length > 0 ? (
              <div
                id={inlineListboxId}
                role="listbox"
                aria-label="关联作品"
                className="max-h-[40dvh] overflow-y-auto divide-y divide-[var(--border-hair)]"
              >
                {inlineResults.map((work, idx) => {
                  const active = idx === inlineActiveIndex;
                  return (
                    <button
                      key={`${work.href}:${idx}`}
                      id={inlineOptionId(idx)}
                      type="button"
                      role="option"
                      tabIndex={-1}
                      aria-selected={active}
                      onPointerDown={(e) => e.preventDefault()}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setInlineActiveIndex(idx)}
                      onClick={() => handleSelectInlineWork(work)}
                      className={`flex min-h-[36px] w-full cursor-pointer items-baseline justify-between gap-3 border-0 px-3 py-2 text-left transition-colors duration-[120ms] [@media(pointer:coarse)]:min-h-[44px] ${
                        active
                          ? "bg-[var(--bg-whisper)] text-[var(--zone-accent-ink)]"
                          : "bg-transparent text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
                      }`}
                    >
                      <span className="font-[family-name:var(--font-display-serif)] text-[0.92rem]">
                        {work.title}
                      </span>
                      {work.subtitleMeta ? (
                        <span className="shrink-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                          {work.subtitleMeta}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {cooldownSeconds > 0 ? (
        <div className="mt-3">
          <StatusNotice variant="error">
            {formatSiteCopy(p6.errorRateLimitedTemplate, { seconds: cooldownSeconds })}
          </StatusNotice>
        </div>
      ) : error ? (
        <div className="mt-3">
          <StatusNotice variant="error">{error}</StatusNotice>
        </div>
      ) : null}

      {successMessage && !error ? (
        <div className="mt-3">
          <StatusNotice variant="success">{successMessage}</StatusNotice>
        </div>
      ) : null}

      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
          <select
            aria-label={p6.visibilityPublic}
            value={visibility}
            disabled={isFormDisabled}
            onChange={(e) => {
              setVisibility(e.target.value as "public" | "members_only");
              setSuccessMessage(null);
            }}
            className="min-h-[34px] border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2.5 py-1.5 font-[family-name:var(--font-ui)] text-[12px] leading-[1.35] font-medium text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-60 max-sm:text-[16px] [@media(pointer:coarse)]:min-h-[44px]"
          >
            <option value="public">{p6.visibilityPublic}</option>
            <option value="members_only">{p6.visibilityMembersOnly}</option>
          </select>

          {ownAuthors.length > 0 ? (
            <select
              aria-label={p6.authorIdentityLabel}
              value={authorSlug}
              disabled={isFormDisabled}
              onChange={(e) => {
                setAuthorSlug(e.target.value);
                setSuccessMessage(null);
              }}
              className="min-h-[34px] border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2.5 py-1.5 font-[family-name:var(--font-ui)] text-[12px] leading-[1.35] font-medium text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-60 max-sm:text-[16px] [@media(pointer:coarse)]:min-h-[44px]"
            >
              <option value="">{p6.authorIdentityAccount}</option>
              {ownAuthors.map((author) => (
                <option key={author.slug} value={author.slug}>
                  {author.displayName}
                </option>
              ))}
            </select>
          ) : null}
        </div>

        <div className="flex items-center gap-2.5">
          {onCancel ? (
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex min-h-[36px] cursor-pointer items-center border border-[var(--border-control)] bg-transparent px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] hover:border-[var(--ink-primary)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px]"
            >
              {p6.cancelAction}
            </button>
          ) : null}
          <button
            type="submit"
            disabled={isFormDisabled}
            className="inline-flex min-h-[36px] cursor-pointer items-center border border-[var(--zone-accent)] bg-transparent px-4 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.08em] text-[var(--zone-accent-ink)] transition-colors duration-[140ms] hover:bg-[var(--bg-whisper)] disabled:cursor-not-allowed disabled:opacity-60 [@media(pointer:coarse)]:min-h-[44px]"
          >
            {submitting
              ? p6.submittingAction
              : cooldownSeconds > 0
                ? `${editPostId ? p6.saveEditAction : publishLabel} (${cooldownSeconds}s)`
                : editPostId
                  ? p6.saveEditAction
                  : publishLabel}
          </button>
        </div>
      </div>
    </form>
  );
}
