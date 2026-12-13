"use client";

import { useSiteCopy } from "@/lib/ui/site-copy-context";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  answerAskboxItemAction,
  batchArchiveAskboxItemsAction,
  loadOwnAskboxInboxAction,
  muteAskboxSenderAction,
  toggleAuthorAskboxAction,
  type OwnAskboxInboxPayload,
} from "@/app/(editorial)/_actions/askbox";
import {
  DangerConfirmAction,
  DelayedLoadingText,
  EmptyState,
  HairlineSelect,
  HairlineTextarea,
  Icon,
  IndexTab,
  PaperButton,
  PaperDrawer,
  StatusNotice,
} from "@/components/primitives";
import { formatSiteCopy, P2_UI_COPY, P4_UI_COPY } from "@/config/site-copy";
import { Avatar } from "@/components/primitives/Avatar";
import type { AskboxInboxItem } from "@/server/askbox/queries";

export interface AskboxManageAuthorOption {
  readonly slug: string;
  readonly displayName: string;
}

export interface AskboxManageDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly authors: readonly AskboxManageAuthorOption[];
  readonly initialAuthorSlug?: string | undefined;
  readonly onChanged?: (() => void) | undefined;
}

type AskboxTabStatus = "pending_private" | "answered_held" | "answered_public";

function resolveInitialSlug(
  authors: readonly AskboxManageAuthorOption[],
  initialAuthorSlug?: string,
): string {
  if (initialAuthorSlug && authors.some((a) => a.slug === initialAuthorSlug)) {
    return initialAuthorSlug;
  }
  return authors[0]?.slug ?? "";
}

/**
 * Tier-B Author Askbox Management Drawer (`06 §4`, `D74`):
 * - Uses `<PaperDrawer side="right">` and `<IndexTab>` for `pending_private` / `answered_held` / `answered_public`.
 * - Zero `user_id` exposure on the client; muting passes only `itemRef` to `muteAskboxSenderAction`.
 */
export function AskboxManageDrawer({
  open,
  onClose,
  authors,
  initialAuthorSlug,
  onChanged,
}: Readonly<AskboxManageDrawerProps>) {
  const catalog = useSiteCopy();

  const askCopy = P4_UI_COPY.askbox;
  const reviewCopy = catalog.pages.reviews;
  const drawerCopy = catalog.desk.drawer;
  const p2Copy = P2_UI_COPY.authorProfile;

  const [selectedAuthorSlug, setSelectedAuthorSlug] = useState<string | null>(null);
  const [inboxState, setInboxState] = useState<{
    readonly slug: string;
    readonly data: OwnAskboxInboxPayload;
  } | null>(null);
  const [loadFailedSlug, setLoadFailedSlug] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<AskboxTabStatus>("pending_private");
  const [selectedRefs, setSelectedRefs] = useState<readonly string[]>([]);
  const [draftAnswers, setDraftAnswers] = useState<Record<string, string>>({});
  const [itemErrors, setItemErrors] = useState<Record<string, string>>({});
  const [savingItemRef, setSavingItemRef] = useState<string | null>(null);
  const [togglingPause, setTogglingPause] = useState(false);
  const [batchArchiving, setBatchArchiving] = useState(false);
  const [notice, setNotice] = useState<{
    readonly variant: "success" | "error" | "info";
    readonly text: string;
  } | null>(null);

  const requestSeqRef = useRef(0);

  const activeAuthorSlug = useMemo(() => {
    if (selectedAuthorSlug && authors.some((a) => a.slug === selectedAuthorSlug)) {
      return selectedAuthorSlug;
    }
    return resolveInitialSlug(authors, initialAuthorSlug);
  }, [authors, initialAuthorSlug, selectedAuthorSlug]);

  const inbox = inboxState && inboxState.slug === activeAuthorSlug ? inboxState.data : null;
  const loading =
    open && Boolean(activeAuthorSlug) && inbox === null && loadFailedSlug !== activeAuthorSlug;

  const refreshInbox = useCallback(
    async (slug: string) => {
      if (!slug) return;
      const seq = ++requestSeqRef.current;
      try {
        const res = await loadOwnAskboxInboxAction(slug);
        if (seq !== requestSeqRef.current) return;
        if (!res.ok) {
          setLoadFailedSlug(slug);
          setNotice({ variant: "error", text: res.error.message });
          return;
        }
        setLoadFailedSlug(null);
        setInboxState({ slug, data: res.data });
      } catch {
        if (seq !== requestSeqRef.current) return;
        setLoadFailedSlug(slug);
        setNotice({ variant: "error", text: catalog.errors.unexpectedErrorDescription });
      }
    },
    [catalog.errors.unexpectedErrorDescription],
  );

  useEffect(() => {
    if (!open || !activeAuthorSlug) return;
    let active = true;
    const seq = ++requestSeqRef.current;
    void loadOwnAskboxInboxAction(activeAuthorSlug)
      .then((res) => {
        if (!active || seq !== requestSeqRef.current) return;
        if (!res.ok) {
          setLoadFailedSlug(activeAuthorSlug);
          setNotice({ variant: "error", text: res.error.message });
          return;
        }
        setLoadFailedSlug(null);
        setInboxState({ slug: activeAuthorSlug, data: res.data });
      })
      .catch(() => {
        if (!active || seq !== requestSeqRef.current) return;
        setLoadFailedSlug(activeAuthorSlug);
        setNotice({ variant: "error", text: catalog.errors.unexpectedErrorDescription });
      });
    return () => {
      active = false;
    };
  }, [catalog.errors.unexpectedErrorDescription, open, activeAuthorSlug]);

  const pendingItems = useMemo(
    () => (inbox?.items ?? []).filter((item) => item.status === "pending_private"),
    [inbox],
  );
  const heldItems = useMemo(
    () => (inbox?.items ?? []).filter((item) => item.status === "answered_held"),
    [inbox],
  );
  const publicItems = useMemo(
    () => (inbox?.items ?? []).filter((item) => item.status === "answered_public"),
    [inbox],
  );

  const visibleItems =
    activeTab === "pending_private"
      ? pendingItems
      : activeTab === "answered_held"
        ? heldItems
        : publicItems;

  const selectedSet = useMemo(() => new Set(selectedRefs), [selectedRefs]);

  const handleClose = useCallback(() => {
    setSelectedAuthorSlug(null);
    setInboxState(null);
    setLoadFailedSlug(null);
    setSelectedRefs([]);
    setItemErrors({});
    setNotice(null);
    onClose();
  }, [onClose]);

  const handleAuthorSwitch = (nextSlug: string) => {
    setSelectedAuthorSlug(nextSlug);
    setInboxState(null);
    setLoadFailedSlug(null);
    setSelectedRefs([]);
    setDraftAnswers({});
    setItemErrors({});
    setNotice(null);
  };

  const handleToggleSelect = (itemRef: string, checked: boolean) => {
    setSelectedRefs((prev) => {
      if (checked) {
        return prev.includes(itemRef) ? prev : [...prev, itemRef];
      }
      return prev.filter((ref) => ref !== itemRef);
    });
  };

  const handleTogglePause = async (paused: boolean) => {
    if (!activeAuthorSlug || togglingPause) return;
    const nextEnabled = !paused;
    setTogglingPause(true);
    setNotice(null);
    try {
      const res = await toggleAuthorAskboxAction(activeAuthorSlug, nextEnabled);
      if (!res.ok) {
        setNotice({ variant: "error", text: res.error.message });
        return;
      }
      setInboxState((prev) =>
        prev && prev.slug === activeAuthorSlug
          ? { ...prev, data: { ...prev.data, askboxEnabled: res.data.askboxEnabled } }
          : prev,
      );
      setNotice({
        variant: "success",
        text: res.data.askboxEnabled ? askCopy.managePauseSavedOff : askCopy.managePauseSavedOn,
      });
      onChanged?.();
    } catch {
      setNotice({ variant: "error", text: catalog.errors.unexpectedErrorDescription });
    } finally {
      setTogglingPause(false);
    }
  };

  const handleBatchArchive = async () => {
    if (!activeAuthorSlug || selectedRefs.length === 0 || batchArchiving) return;
    setBatchArchiving(true);
    setNotice(null);
    try {
      const refsToArchive = [...selectedRefs];
      const res = await batchArchiveAskboxItemsAction(activeAuthorSlug, refsToArchive);
      if (!res.ok) {
        setNotice({ variant: "error", text: res.error.message });
        return;
      }
      const archivedSet = new Set(refsToArchive);
      setInboxState((prev) =>
        prev && prev.slug === activeAuthorSlug
          ? {
              ...prev,
              data: {
                ...prev.data,
                items: prev.data.items.filter((item) => !archivedSet.has(item.itemRef)),
              },
            }
          : prev,
      );
      setSelectedRefs([]);
      setNotice({
        variant: "success",
        text: formatSiteCopy(askCopy.manageArchiveSuccessTemplate, {
          count: res.data.archivedCount,
        }),
      });
      onChanged?.();
    } catch {
      setNotice({ variant: "error", text: catalog.errors.unexpectedErrorDescription });
    } finally {
      setBatchArchiving(false);
    }
  };

  const handleAnswerSubmit = async (item: AskboxInboxItem) => {
    if (savingItemRef !== null) return;
    const rawDraft = draftAnswers[item.itemRef] ?? item.answerMarkdown ?? "";
    const trimmed = rawDraft.trim();
    if (!trimmed) {
      setItemErrors((prev) => ({
        ...prev,
        [item.itemRef]: askCopy.manageAnswerPlaceholder,
      }));
      return;
    }

    setSavingItemRef(item.itemRef);
    setNotice(null);
    setItemErrors((prev) => {
      const next = { ...prev };
      delete next[item.itemRef];
      return next;
    });

    try {
      const res = await answerAskboxItemAction({
        itemRef: item.itemRef,
        expectedVersion: item.version,
        answerMarkdown: trimmed,
      });
      if (!res.ok) {
        setItemErrors((prev) => ({ ...prev, [item.itemRef]: res.error.message }));
        return;
      }

      setDraftAnswers((prev) => {
        const next = { ...prev };
        delete next[item.itemRef];
        return next;
      });
      setSelectedRefs((prev) => prev.filter((ref) => ref !== item.itemRef));
      setNotice({
        variant: "success",
        text:
          res.data.status === "answered_held"
            ? reviewCopy.askboxHeldForRevealNotice
            : askCopy.manageAnswerSavedPublic,
      });
      await refreshInbox(activeAuthorSlug);
      onChanged?.();
    } catch {
      setItemErrors((prev) => ({
        ...prev,
        [item.itemRef]: catalog.errors.unexpectedErrorDescription,
      }));
    } finally {
      setSavingItemRef(null);
    }
  };

  const handleMuteSender = async (itemRef: string) => {
    if (!activeAuthorSlug) return;
    setNotice(null);
    try {
      const res = await muteAskboxSenderAction(activeAuthorSlug, itemRef);
      if (!res.ok) {
        setNotice({ variant: "error", text: res.error.message });
        return;
      }
      setInboxState((prev) =>
        prev && prev.slug === activeAuthorSlug
          ? {
              ...prev,
              data: {
                ...prev.data,
                items: prev.data.items.filter((item) => item.itemRef !== itemRef),
              },
            }
          : prev,
      );
      setSelectedRefs((prev) => prev.filter((ref) => ref !== itemRef));
      setDraftAnswers((prev) => {
        const next = { ...prev };
        delete next[itemRef];
        return next;
      });
      setNotice({ variant: "success", text: res.data.message });
      onChanged?.();
    } catch {
      setNotice({ variant: "error", text: catalog.errors.unexpectedErrorDescription });
    }
  };

  const activeAuthor = authors.find((a) => a.slug === activeAuthorSlug) ?? authors[0] ?? null;

  const emptyMessage =
    activeTab === "pending_private"
      ? catalog.empty.manageEmptyPending
      : activeTab === "answered_held"
        ? catalog.empty.manageEmptyHeld
        : catalog.empty.manageEmptyPublic;

  return (
    <PaperDrawer open={open} onClose={handleClose} title={askCopy.manageDrawerTitle} side="right">
      <div className="flex flex-col gap-4">
        {authors.length > 1 ? (
          <HairlineSelect
            label={askCopy.manageSelectAuthorLabel}
            value={activeAuthorSlug}
            disabled={loading}
            onChange={(e) => handleAuthorSwitch(e.target.value)}
          >
            {authors.map((author) => (
              <option key={author.slug} value={author.slug}>
                {author.displayName}
              </option>
            ))}
          </HairlineSelect>
        ) : activeAuthor ? (
          <div className="flex items-baseline justify-between gap-2 border-b border-[var(--border-hair)] pb-2">
            <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
              {askCopy.manageSelectAuthorLabel}
            </span>
            <span className="font-[family-name:var(--font-display-serif)] text-[0.95rem] text-[var(--ink-primary)]">
              {activeAuthor.displayName}
            </span>
          </div>
        ) : null}

        {notice ? <StatusNotice variant={notice.variant}>{notice.text}</StatusNotice> : null}

        {authors.length === 0 ? (
          <EmptyState message={catalog.empty.authorAskbox} showWatermark={false} />
        ) : loading ? (
          <DelayedLoadingText active />
        ) : inbox ? (
          <>
            <div className="flex flex-col gap-2 border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-3 py-2.5">
              <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
                <input
                  type="checkbox"
                  checked={!inbox.askboxEnabled}
                  disabled={togglingPause}
                  onChange={(e) => void handleTogglePause(e.target.checked)}
                  className="h-4 w-4 shrink-0 cursor-pointer accent-[var(--ink-primary)]"
                />
                <span>{drawerCopy.pauseAskboxToggle}</span>
              </label>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-dashed border-[var(--border-hair)] pt-2">
                <PaperButton
                  variant="secondary"
                  disabled={selectedRefs.length === 0 || batchArchiving}
                  busy={batchArchiving}
                  onClick={() => void handleBatchArchive()}
                  className="px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium"
                >
                  <Icon name="archive" size={13} />
                  <span>{drawerCopy.batchArchiveAction}</span>
                  {selectedRefs.length > 0 ? (
                    <span className="font-[family-name:var(--font-mono)] text-[11px] tabular-nums">
                      ({selectedRefs.length})
                    </span>
                  ) : null}
                </PaperButton>
              </div>
            </div>

            <div
              role="tablist"
              aria-label={askCopy.manageDrawerTitle}
              className="flex flex-wrap items-center gap-1 border-b border-[var(--border-hair)]"
            >
              <IndexTab
                active={activeTab === "pending_private"}
                count={pendingItems.length}
                onClick={() => setActiveTab("pending_private")}
                className="px-2 text-[12px] font-medium"
              >
                {askCopy.manageTabPending}
              </IndexTab>
              <IndexTab
                active={activeTab === "answered_held"}
                count={heldItems.length}
                onClick={() => setActiveTab("answered_held")}
                className="px-2 text-[12px] font-medium"
              >
                {askCopy.manageTabHeld}
              </IndexTab>
              <IndexTab
                active={activeTab === "answered_public"}
                count={publicItems.length}
                onClick={() => setActiveTab("answered_public")}
                className="px-2 text-[12px] font-medium"
              >
                {askCopy.manageTabPublic}
              </IndexTab>
            </div>

            {visibleItems.length === 0 ? (
              <EmptyState message={emptyMessage} showWatermark={false} />
            ) : (
              <div className="flex flex-col gap-4">
                {visibleItems.map((item) => {
                  const senderLabel =
                    item.isAnonymous || !item.senderDisplayName
                      ? reviewCopy.askboxAnonymousDisplayName
                      : item.senderDisplayName;
                  const draftValue = draftAnswers[item.itemRef] ?? item.answerMarkdown ?? "";
                  const isChecked = selectedSet.has(item.itemRef);
                  const isSaving = savingItemRef === item.itemRef;

                  return (
                    <article
                      key={item.itemRef}
                      className="flex flex-col gap-3 border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-3.5"
                    >
                      <div className="flex items-start justify-between gap-2 border-b border-dashed border-[var(--border-hair)] pb-2">
                        <label className="inline-flex min-h-[44px] min-w-0 flex-1 cursor-pointer items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={(e) => handleToggleSelect(item.itemRef, e.target.checked)}
                            aria-label={`${senderLabel} ${item.createdAt.slice(0, 10)}`}
                            className="h-4 w-4 shrink-0 cursor-pointer accent-[var(--ink-primary)]"
                          />
                          {item.publicProfile && !item.isAnonymous ? (
                            <Avatar
                              nickname={item.publicProfile.nickname}
                              avatarUrl={item.publicProfile.avatarUrl}
                            />
                          ) : null}
                          <span className="truncate">{senderLabel}</span>
                        </label>
                        <time
                          dateTime={item.createdAt}
                          className="shrink-0 pt-3 font-[family-name:var(--font-mono)] text-[11px] tabular-nums text-[var(--ink-muted)]"
                        >
                          {item.createdAt.slice(0, 10)}
                        </time>
                      </div>

                      {item.targetWorkSlug ? (
                        <div>
                          <span className="inline-flex items-center border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-2 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                            {formatSiteCopy(askCopy.manageTargetWorkBadgeTemplate, {
                              slug: item.targetWorkSlug,
                            })}
                          </span>
                        </div>
                      ) : null}

                      <div className="flex gap-2">
                        <span className="mt-0.5 shrink-0 font-[family-name:var(--font-display-serif)] text-[0.9rem] font-medium text-[var(--accent-vermilion-ink)]">
                          {p2Copy.askboxQuestionLabel}
                        </span>
                        <p className="m-0 min-w-0 flex-1 whitespace-pre-wrap break-words font-[family-name:var(--font-body-serif)] text-[0.92rem] leading-[1.78] text-[var(--ink-primary)]">
                          {item.questionText}
                        </p>
                      </div>

                      <form
                        className="flex flex-col gap-2.5 border-t border-dashed border-[var(--border-hair)] pt-3"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void handleAnswerSubmit(item);
                        }}
                      >
                        <HairlineTextarea
                          required
                          label={p2Copy.askboxAnswerLabel}
                          rows={3}
                          maxLength={20000}
                          value={draftValue}
                          placeholder={askCopy.manageAnswerPlaceholder}
                          error={itemErrors[item.itemRef] ?? null}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (itemErrors[item.itemRef])
                              setItemErrors((prev) => ({ ...prev, [item.itemRef]: "" }));
                            setDraftAnswers((prev) => ({ ...prev, [item.itemRef]: val }));
                          }}
                        />

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <DangerConfirmAction
                            label={drawerCopy.silentMuteSenderDanger}
                            confirmTitle={askCopy.manageMuteConfirmTitle}
                            confirmDescription={
                              <div className="flex flex-col gap-2.5 text-[0.88rem] leading-[1.75] text-[var(--ink-secondary)]">
                                <p className="m-0">{askCopy.manageMuteConfirmDesc}</p>
                                <p className="m-0 border-l-2 border-[var(--border-control)] bg-[var(--bg-subtle)] px-3 py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.6] text-[var(--ink-muted)]">
                                  {drawerCopy.coauthorMuteNotice}
                                </p>
                              </div>
                            }
                            onConfirm={() => handleMuteSender(item.itemRef)}
                            className="px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium"
                          />

                          <PaperButton
                            variant="primary"
                            busy={isSaving}
                            type="submit"
                            disabled={savingItemRef !== null}
                            className="px-3.5 font-[family-name:var(--font-ui)] text-[12px] font-medium"
                          >
                            <Icon name="pen-line" size={13} />
                            <span>{askCopy.manageAnswerSubmit}</span>
                          </PaperButton>
                        </div>
                      </form>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        ) : null}
      </div>
    </PaperDrawer>
  );
}
