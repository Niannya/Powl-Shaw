"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import type { SiteCopyCatalog } from "@powlshaw/contracts";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { normalizeSafeNextPath, type InboxPageViewDto } from "@powlshaw/contracts";
import { DeskAdminShell } from "@/components/desk/DeskAdminShell";
import {
  ArictiaButton,
  DangerConfirmAction,
  DelayedLoadingText,
  EmptyState,
  HairlineSelect,
  Icon,
  IndexTab,
  PaperButton,
  PaperDrawer,
  RouteHeadingFocus,
  SectionRule,
  Stamp,
  StatusNotice,
} from "@/components/primitives";
import { formatRetryAfterMessage, parseRetryAfterSeconds } from "@/lib/ui/rate-limit-notice";

export interface InboxAuthorMeta {
  readonly slug: string;
  readonly displayName: string;
  readonly hasRssToken: boolean;
}

export interface InboxClientProps {
  readonly initialInbox: InboxPageViewDto | null;
  readonly initialLoadFailed: boolean;
  readonly initialAuthors: readonly InboxAuthorMeta[] | null;
  readonly actor: {
    readonly role: "member" | "curator" | "admin";
    readonly username: string;
  };
}

interface ListFailure {
  readonly filter: InboxPageViewDto["filter"];
  readonly authorSlug: string | null;
  readonly message: string;
}

interface RevealedRssSecret {
  readonly targetLabel: string;
  readonly url: string;
}

function mapApiError(
  catalog: SiteCopyCatalog,
  status: number,
  code?: string,
  retryAfterSeconds?: number | null,
): string {
  if (status === 401 || code === "unauthorized") {
    return catalog.errors.unauthorized;
  }
  if (status === 429 || code === "rate_limited") {
    return formatRetryAfterMessage(retryAfterSeconds);
  }
  return catalog.errors.unexpectedErrorDescription;
}

function sanitizeInternalHref(rawUrl: string): string {
  return normalizeSafeNextPath(rawUrl.trim(), "/inbox");
}

function formatInboxTimestamp(iso: string): string {
  return iso.slice(0, 16).replace("T", " ");
}

export function InboxClient({
  initialInbox,
  initialLoadFailed,
  initialAuthors,
  actor,
}: Readonly<InboxClientProps>) {
  const catalog = useSiteCopy();
  const p2Copy = useExtraCopy("p2");
  const p5Copy = useExtraCopy("p5");

  // The selectors, rows and count always describe the same successful response.
  const [inbox, setInbox] = useState(initialInbox);
  const filter = inbox?.filter ?? "all";
  const selectedAuthorSlug = inbox?.selectedAuthorSlug ?? null;
  const unreadCount = inbox?.unreadCount;
  const hasAccountRssToken = inbox?.hasAccountRssToken;
  const [authorsMeta, setAuthorsMeta] = useState<readonly InboxAuthorMeta[]>(initialAuthors ?? []);

  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<ListFailure | null>(
    initialLoadFailed
      ? { filter: "all", authorSlug: null, message: catalog.errors.serviceUnavailableTitle }
      : null,
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [markingIds, setMarkingIds] = useState<ReadonlySet<string>>(() => new Set());

  const [rssDrawerOpen, setRssDrawerOpen] = useState(false);
  const [rssBusyKey, setRssBusyKey] = useState<string | null>(null);
  const [rssError, setRssError] = useState<string | null>(null);
  const [rssCopied, setRssCopied] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState<RevealedRssSecret | null>(null);

  const pendingList = useRef<{
    controller: AbortController;
    filter: InboxPageViewDto["filter"];
    authorSlug: string | null;
  } | null>(null);

  useEffect(() => {
    return () => {
      pendingList.current?.controller.abort();
      pendingList.current = null;
    };
  }, []);

  async function handleFilterChange(
    nextFilter: "all" | "unread",
    nextAuthorSlug: string | null,
  ): Promise<void> {
    pendingList.current?.controller.abort();
    const controller = new AbortController();
    const selection = { filter: nextFilter, authorSlug: nextAuthorSlug };
    pendingList.current = { controller, ...selection };
    setLoadingList(true);
    setListError(null);

    try {
      const params = new URLSearchParams({ filter: nextFilter });
      if (nextAuthorSlug) {
        params.set("author", nextAuthorSlug);
      }
      const res = await fetch(`/api/private/inbox?${params.toString()}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      });
      const payload = (await res.json().catch(() => null)) as
        (InboxPageViewDto & { readonly ok?: boolean; readonly error?: string }) | null;

      if (controller.signal.aborted || pendingList.current?.controller !== controller) return;

      if (!res.ok || !payload || payload.ok === false || !Array.isArray(payload.items)) {
        setListError({
          ...selection,
          message: mapApiError(
            catalog,
            res.status,
            payload?.error,
            parseRetryAfterSeconds(res, payload),
          ),
        });
        return;
      }

      setInbox(payload);
      setActionError(null);
    } catch {
      if (!controller.signal.aborted && pendingList.current?.controller === controller) {
        setListError({ ...selection, message: p2Copy.auth.errorNetwork });
      }
    } finally {
      if (!controller.signal.aborted && pendingList.current?.controller === controller) {
        pendingList.current = null;
        setLoadingList(false);
      }
    }
  }

  // A pending filter change may have read a snapshot from before the successful POST.
  function refreshPendingList() {
    const pending = pendingList.current;
    if (pending) void handleFilterChange(pending.filter, pending.authorSlug);
  }

  async function handleMarkSingleRead(
    notificationRef: string,
    options?: { readonly keepalive?: boolean },
  ): Promise<void> {
    setActionError(null);
    setMarkingIds((prev) => new Set(prev).add(notificationRef));

    try {
      const res = await fetch("/api/private/inbox/read", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: [notificationRef] }),
        keepalive: options?.keepalive ?? false,
      });

      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { readonly error?: string } | null;
        if (!options?.keepalive) {
          setActionError(
            mapApiError(catalog, res.status, payload?.error, parseRetryAfterSeconds(res, payload)),
          );
        }
        return;
      }

      refreshPendingList();
      setInbox((prev) => {
        if (!prev?.items.some((item) => item.notificationRef === notificationRef && !item.isRead)) {
          return prev;
        }
        return {
          ...prev,
          unreadCount: Math.max(0, prev.unreadCount - 1),
          items:
            prev.filter === "unread"
              ? prev.items.filter((item) => item.notificationRef !== notificationRef)
              : prev.items.map((item) =>
                  item.notificationRef === notificationRef ? { ...item, isRead: true } : item,
                ),
        };
      });
      window.dispatchEvent(new Event("ps-inbox-change"));
    } catch {
      if (!options?.keepalive) {
        setActionError(p2Copy.auth.errorNetwork);
      }
    } finally {
      setMarkingIds((prev) => {
        const next = new Set(prev);
        next.delete(notificationRef);
        return next;
      });
    }
  }

  async function handleMarkAllRead(): Promise<void> {
    if (markingAll || !unreadCount) return;
    setMarkingAll(true);
    setActionError(null);

    try {
      const res = await fetch("/api/private/inbox/read", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { readonly error?: string } | null;
        setActionError(
          mapApiError(catalog, res.status, payload?.error, parseRetryAfterSeconds(res, payload)),
        );
        return;
      }

      refreshPendingList();
      setInbox(
        (prev) =>
          prev && {
            ...prev,
            unreadCount: 0,
            items:
              prev.filter === "unread" ? [] : prev.items.map((item) => ({ ...item, isRead: true })),
          },
      );
      window.dispatchEvent(new Event("ps-inbox-change"));
    } catch {
      setActionError(p2Copy.auth.errorNetwork);
    } finally {
      setMarkingAll(false);
    }
  }

  async function handleRotateRssToken(
    authorSlug: string | null,
    targetLabel: string,
  ): Promise<void> {
    const busyKey = authorSlug ?? "account";
    setRssBusyKey(busyKey);
    setRssError(null);
    setRssCopied(false);

    try {
      const res = await fetch("/api/private/inbox/rss-token", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ authorSlug }),
      });
      const payload = (await res.json().catch(() => null)) as {
        readonly ok?: boolean;
        readonly token?: string;
        readonly error?: string;
      } | null;

      if (!res.ok || !payload?.ok || typeof payload.token !== "string") {
        setRssError(
          mapApiError(catalog, res.status, payload?.error, parseRetryAfterSeconds(res, payload)),
        );
        return;
      }

      if (authorSlug === null) {
        setInbox((prev) => prev && { ...prev, hasAccountRssToken: true });
      } else {
        setAuthorsMeta((prev) =>
          prev.map((author) =>
            author.slug === authorSlug ? { ...author, hasRssToken: true } : author,
          ),
        );
      }

      setRevealedSecret({
        targetLabel,
        url: `${window.location.origin}/api/inbox/rss/${payload.token}`,
      });
    } catch {
      setRssError(p2Copy.auth.errorNetwork);
    } finally {
      setRssBusyKey(null);
    }
  }

  async function handleCopyRssUrl(url: string): Promise<void> {
    setRssError(null);
    setRssCopied(false);
    try {
      await navigator.clipboard.writeText(url);
      setRssCopied(true);
    } catch {
      setRssError(catalog.errors.unexpectedErrorDescription);
    }
  }

  const hasActiveFilter = filter !== "all" || selectedAuthorSlug !== null;
  const showFilterToolbar =
    inbox && (inbox.items.length > 0 || hasActiveFilter || loadingList || listError !== null);
  const failedAuthor = listError?.authorSlug
    ? authorsMeta.find((author) => author.slug === listError.authorSlug)
    : null;

  return (
    <DeskAdminShell
      activeSection="inbox"
      role={actor.role}
      username={actor.username}
      title={catalog.pages.inbox.title}
      headerActions={
        <>
          {unreadCount !== undefined && unreadCount > 0 ? (
            <PaperButton
              variant="secondary"
              busy={markingAll}
              onClick={() => void handleMarkAllRead()}
            >
              {catalog.pages.inbox.markAllReadAction}
            </PaperButton>
          ) : null}

          <ArictiaButton
            tone="ink"
            disabled={!inbox}
            onClick={() => setRssDrawerOpen(true)}
            className="min-h-[44px]"
          >
            <span className="inline-flex items-center gap-1.5 font-[family-name:var(--font-ui)] text-[13px] font-medium tracking-[0.04em]">
              <Icon name="rss" size={14} />
              <span>{catalog.pages.inbox.rssSettingsTrigger}</span>
            </span>
          </ArictiaButton>
        </>
      }
    >
      <RouteHeadingFocus targetId="desk-shell-heading" />

      <div className="border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] p-5 shadow-[var(--shadow-sheet-subtle)] sm:p-6">
        {showFilterToolbar ? (
          <div className="flex flex-col gap-4 border-b border-[var(--border-hair)] pb-4 sm:flex-row sm:items-end sm:justify-between">
            <div
              role="group"
              aria-label={catalog.pages.inbox.title}
              className="flex flex-wrap items-center gap-2"
            >
              <IndexTab
                mode="filter"
                active={filter === "all"}
                onClick={() => void handleFilterChange("all", selectedAuthorSlug)}
              >
                {catalog.pages.inbox.tabAll}
              </IndexTab>
              <IndexTab
                mode="filter"
                active={filter === "unread"}
                count={listError || actionError || loadingList ? undefined : unreadCount}
                onClick={() => void handleFilterChange("unread", selectedAuthorSlug)}
              >
                {catalog.pages.inbox.tabUnread}
              </IndexTab>
            </div>

            {authorsMeta.length > 0 ? (
              <HairlineSelect
                label={p5Copy.inbox.filterAuthorLabel}
                value={selectedAuthorSlug ?? ""}
                onChange={(e) => {
                  const value = e.currentTarget.value.trim();
                  void handleFilterChange(filter, value.length > 0 ? value : null);
                }}
                containerClassName="w-full sm:w-[17rem]"
                className="min-h-[44px]"
              >
                <option value="">{p5Copy.inbox.filterAuthorAll}</option>
                {authorsMeta.map((author) => (
                  <option key={author.slug} value={author.slug}>
                    {author.displayName}
                  </option>
                ))}
              </HairlineSelect>
            ) : null}
          </div>
        ) : null}

        {listError || initialAuthors === null ? (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <StatusNotice variant="error">
              {listError?.message ?? catalog.errors.serviceUnavailableTitle}
            </StatusNotice>
            <PaperButton
              type="button"
              variant="secondary"
              onClick={() => {
                // Only a fresh server render can reload the author and RSS metadata.
                if (initialAuthors === null) window.location.reload();
                else if (listError) void handleFilterChange(listError.filter, listError.authorSlug);
              }}
            >
              {catalog.errors.retryAction}
              {inbox && listError && initialAuthors !== null ? (
                <span>
                  {listError.filter === "unread"
                    ? catalog.pages.inbox.tabUnread
                    : catalog.pages.inbox.tabAll}
                  {failedAuthor ? ` · ${failedAuthor.displayName}` : null}
                </span>
              ) : null}
            </PaperButton>
          </div>
        ) : null}

        {actionError ? (
          <StatusNotice variant="error" className="mt-4">
            {actionError}
          </StatusNotice>
        ) : null}

        <DelayedLoadingText active={loadingList} delayMs={400} className="mt-2" />

        {inbox && inbox.items.length === 0 && !loadingList && !listError && !actionError ? (
          <div className="mt-4">
            <EmptyState message={catalog.empty.inboxNotifications} />
          </div>
        ) : null}
        {inbox && inbox.items.length > 0 ? (
          <ul className="m-0 mt-4 list-none space-y-3 p-0">
            {inbox.items.map((item) => {
              const typeLabel = p5Copy.inbox.typeLabels[item.type];
              const isMarking = markingIds.has(item.notificationRef);
              const safeHref = sanitizeInternalHref(item.targetUrl);

              return (
                <li
                  key={item.notificationRef}
                  className={`border border-[var(--border-hair)] bg-[var(--bg-panel)] p-4 ${
                    item.isRead ? "" : "border-l-2 border-l-[var(--accent-vermilion-ink)]"
                  }`}
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                          {typeLabel}
                        </span>

                        {!item.isRead ? (
                          <Stamp variant="vermilion-ink">{p5Copy.inbox.unreadBadgeText}</Stamp>
                        ) : (
                          <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                            {p5Copy.inbox.readBadgeText}
                          </span>
                        )}

                        <span className="font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-primary)]">
                          {item.actorDisplay}
                        </span>

                        {item.recipientAuthor ? (
                          <span className="inline-flex items-center gap-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                            <span>·</span>
                            <span>{item.recipientAuthor.displayName}</span>
                          </span>
                        ) : null}

                        <time
                          dateTime={item.createdAt}
                          className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums"
                        >
                          {formatInboxTimestamp(item.createdAt)}
                        </time>
                      </div>

                      {item.excerpt50 ? (
                        <p className="m-0 mt-2 font-[family-name:var(--font-body-serif)] text-[0.95rem] leading-[1.75] text-[var(--ink-secondary)]">
                          {item.excerpt50}
                        </p>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      {!item.isRead ? (
                        <PaperButton
                          variant="secondary"
                          busy={isMarking}
                          onClick={() => void handleMarkSingleRead(item.notificationRef)}
                        >
                          {p5Copy.inbox.markReadAction}
                        </PaperButton>
                      ) : null}

                      <Link
                        href={safeHref}
                        onClick={() => {
                          if (!item.isRead) {
                            void handleMarkSingleRead(item.notificationRef, { keepalive: true });
                          }
                        }}
                        className="inline-flex min-h-[44px] items-center gap-1 px-2 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-primary)] no-underline underline-offset-[0.2em] hover:text-[var(--accent-vermilion-ink)] hover:underline"
                      >
                        <span>{p5Copy.inbox.openTargetAction}</span>
                      </Link>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>

      <PaperDrawer
        open={rssDrawerOpen}
        onClose={() => setRssDrawerOpen(false)}
        title={p5Copy.inbox.rssDrawerTitle}
        side="right"
        widthClass="w-[min(28rem,92dvw)]"
      >
        <div className="flex flex-col gap-5">
          {rssError ? <StatusNotice variant="error">{rssError}</StatusNotice> : null}
          {rssCopied ? (
            <StatusNotice variant="success">{p5Copy.inbox.rssCopiedNotice}</StatusNotice>
          ) : null}

          {revealedSecret ? (
            <div className="border border-[var(--ink-primary)] bg-[var(--bg-whisper)] p-4">
              <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]">
                {catalog.pages.inbox.rssOneTimeSecretHint}
              </p>
              <p className="m-0 mt-1.5 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-primary)]">
                {revealedSecret.targetLabel}
              </p>
              <div className="mt-2 border border-[var(--border-control)] bg-[var(--bg-sheet)] p-2.5 font-[family-name:var(--font-mono)] text-[12px] break-all text-[var(--ink-primary)] select-all">
                {revealedSecret.url}
              </div>
              <div className="mt-3">
                <PaperButton
                  variant="primary"
                  onClick={() => void handleCopyRssUrl(revealedSecret.url)}
                >
                  <Icon name="copy" size={14} />
                  <span>{p5Copy.inbox.rssCopyUrlAction}</span>
                </PaperButton>
              </div>
            </div>
          ) : null}

          <section aria-labelledby="inbox-rss-account-heading">
            <SectionRule eyebrow="账号级通知订阅" spacingTop="none" />
            <h2 id="inbox-rss-account-heading" className="sr-only">
              账号级通知订阅
            </h2>

            <p className="m-0 mt-3 font-[family-name:var(--font-body-serif)] text-[0.9rem] leading-[1.7] text-[var(--ink-secondary)]">
              汇总你账号下全部笔名的站内通知，可生成一条通用的订阅地址。
            </p>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border border-[var(--border-hair)] bg-[var(--bg-panel)] p-3.5">
              <span className="inline-flex items-center gap-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                <Icon name="key-round" size={14} />
                <span>
                  {hasAccountRssToken
                    ? p5Copy.inbox.rssStatusConfigured
                    : p5Copy.inbox.rssStatusUnset}
                </span>
              </span>

              {hasAccountRssToken ? (
                <DangerConfirmAction
                  label={catalog.pages.inbox.rssResetDanger}
                  confirmTitle={p5Copy.inbox.rssResetConfirmTitle}
                  confirmDescription={p5Copy.inbox.rssResetConfirmDesc}
                  confirmActionLabel={catalog.pages.inbox.rssResetDanger}
                  disabled={rssBusyKey !== null}
                  onConfirm={() => handleRotateRssToken(null, "账号级通知订阅")}
                />
              ) : (
                <PaperButton
                  variant="primary"
                  busy={rssBusyKey === "account"}
                  disabled={rssBusyKey !== null}
                  onClick={() => void handleRotateRssToken(null, "账号级通知订阅")}
                >
                  {catalog.pages.inbox.rssGenerateAction}
                </PaperButton>
              )}
            </div>
          </section>

          <section aria-labelledby="inbox-rss-authors-heading">
            <SectionRule eyebrow="按笔名订阅" spacingTop="none" />
            <h2 id="inbox-rss-authors-heading" className="sr-only">
              按笔名订阅
            </h2>

            <p className="m-0 mt-3 font-[family-name:var(--font-body-serif)] text-[0.9rem] leading-[1.7] text-[var(--ink-secondary)]">
              为每个笔名单独生成一条订阅地址，便于分别接收对应通知。
            </p>

            {authorsMeta.length === 0 ? (
              <p className="m-0 mt-3 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-muted)]">
                {catalog.empty.penNamesEmpty}
              </p>
            ) : (
              <ul className="m-0 mt-3 flex list-none flex-col gap-3 p-0">
                {authorsMeta.map((author) => (
                  <li
                    key={author.slug}
                    className="border border-[var(--border-hair)] bg-[var(--bg-panel)] p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-[family-name:var(--font-display-serif)] text-[0.98rem] text-[var(--ink-primary)]">
                        {author.displayName}
                      </span>

                      <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                        {author.hasRssToken
                          ? p5Copy.inbox.rssStatusConfigured
                          : p5Copy.inbox.rssStatusUnset}
                      </span>
                    </div>

                    <div className="mt-3">
                      {author.hasRssToken ? (
                        <DangerConfirmAction
                          label={catalog.pages.inbox.rssResetDanger}
                          confirmTitle={p5Copy.inbox.rssResetConfirmTitle}
                          confirmDescription={p5Copy.inbox.rssResetConfirmDesc}
                          confirmActionLabel={catalog.pages.inbox.rssResetDanger}
                          disabled={rssBusyKey !== null}
                          onConfirm={() => handleRotateRssToken(author.slug, author.displayName)}
                        />
                      ) : (
                        <PaperButton
                          variant="primary"
                          busy={rssBusyKey === author.slug}
                          disabled={rssBusyKey !== null}
                          onClick={() => void handleRotateRssToken(author.slug, author.displayName)}
                        >
                          {catalog.pages.inbox.rssGenerateAction}
                        </PaperButton>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </PaperDrawer>
    </DeskAdminShell>
  );
}
