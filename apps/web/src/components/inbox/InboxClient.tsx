"use client";

import { useSiteCopy } from "@/lib/ui/site-copy-context";
import type { SiteCopyCatalog } from "@powlshaw/contracts";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { InboxNotificationItemDto, InboxPageViewDto } from "@powlshaw/contracts";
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
import { P2_UI_COPY, P5_UI_COPY } from "@/config/site-copy";
import { formatRetryAfterMessage, parseRetryAfterSeconds } from "@/lib/ui/rate-limit-notice";

export interface InboxAuthorMeta {
  readonly slug: string;
  readonly displayName: string;
  readonly hasRssToken: boolean;
}

export interface InboxClientProps {
  readonly initialInbox: InboxPageViewDto;
  readonly initialAuthors: readonly InboxAuthorMeta[];
  readonly actor: {
    readonly role: "member" | "curator" | "admin";
    readonly username: string;
  };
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
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed;
  }
  return "/inbox";
}

function formatInboxTimestamp(iso: string): string {
  return iso.slice(0, 16).replace("T", " ");
}

export function InboxClient({ initialInbox, initialAuthors, actor }: Readonly<InboxClientProps>) {
  const catalog = useSiteCopy();

  const [filter, setFilter] = useState<"all" | "unread">(initialInbox.filter);
  const [selectedAuthorSlug, setSelectedAuthorSlug] = useState<string | null>(
    initialInbox.selectedAuthorSlug,
  );
  const [items, setItems] = useState<readonly InboxNotificationItemDto[]>(initialInbox.items);
  const [unreadCount, setUnreadCount] = useState<number>(initialInbox.unreadCount);
  const [hasAccountRssToken, setHasAccountRssToken] = useState<boolean>(
    initialInbox.hasAccountRssToken,
  );
  const [authorsMeta, setAuthorsMeta] = useState<readonly InboxAuthorMeta[]>(initialAuthors);

  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [markingIds, setMarkingIds] = useState<ReadonlySet<string>>(() => new Set());

  const [rssDrawerOpen, setRssDrawerOpen] = useState(false);
  const [rssBusyKey, setRssBusyKey] = useState<string | null>(null);
  const [rssError, setRssError] = useState<string | null>(null);
  const [rssCopied, setRssCopied] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState<RevealedRssSecret | null>(null);

  const filterAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      filterAbortRef.current?.abort();
    };
  }, []);

  async function handleFilterChange(
    nextFilter: "all" | "unread",
    nextAuthorSlug: string | null,
  ): Promise<void> {
    filterAbortRef.current?.abort();
    const controller = new AbortController();
    filterAbortRef.current = controller;

    setFilter(nextFilter);
    setSelectedAuthorSlug(nextAuthorSlug);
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

      if (controller.signal.aborted) return;

      if (!res.ok || !payload || payload.ok === false) {
        setListError(
          mapApiError(catalog, res.status, payload?.error, parseRetryAfterSeconds(res, payload)),
        );
        return;
      }

      setItems(payload.items);
      setUnreadCount(payload.unreadCount);
      setHasAccountRssToken(payload.hasAccountRssToken);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      if (!controller.signal.aborted) {
        setListError(P2_UI_COPY.auth.errorNetwork);
      }
    } finally {
      if (filterAbortRef.current === controller) {
        setLoadingList(false);
      }
    }
  }

  async function handleMarkSingleRead(
    notificationRef: string,
    options?: { readonly keepalive?: boolean },
  ): Promise<void> {
    setListError(null);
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
          setListError(
            mapApiError(catalog, res.status, payload?.error, parseRetryAfterSeconds(res, payload)),
          );
        }
        return;
      }

      let decremented = false;
      setItems((prev) => {
        const next = prev.map((item) => {
          if (item.notificationRef === notificationRef && !item.isRead) {
            decremented = true;
            return { ...item, isRead: true };
          }
          return item;
        });
        return filter === "unread" ? next.filter((item) => !item.isRead) : next;
      });
      if (decremented) {
        setUnreadCount((prev) => Math.max(0, prev - 1));
      }
      window.dispatchEvent(new Event("ps-inbox-change"));
    } catch {
      if (!options?.keepalive) {
        setListError(P2_UI_COPY.auth.errorNetwork);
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
    if (markingAll || unreadCount === 0) return;
    setMarkingAll(true);
    setListError(null);

    try {
      const res = await fetch("/api/private/inbox/read", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { readonly error?: string } | null;
        setListError(
          mapApiError(catalog, res.status, payload?.error, parseRetryAfterSeconds(res, payload)),
        );
        return;
      }

      setUnreadCount(0);
      setItems((prev) =>
        filter === "unread" ? [] : prev.map((item) => ({ ...item, isRead: true })),
      );
      window.dispatchEvent(new Event("ps-inbox-change"));
    } catch {
      setListError(P2_UI_COPY.auth.errorNetwork);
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
        setHasAccountRssToken(true);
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
      setRssError(P2_UI_COPY.auth.errorNetwork);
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
  const showFilterToolbar = items.length > 0 || hasActiveFilter || loadingList;

  return (
    <DeskAdminShell
      activeSection="inbox"
      role={actor.role}
      username={actor.username}
      title={catalog.pages.inbox.title}
      headerActions={
        <>
          {unreadCount > 0 ? (
            <PaperButton
              variant="secondary"
              busy={markingAll}
              onClick={() => void handleMarkAllRead()}
            >
              {catalog.pages.inbox.markAllReadAction}
            </PaperButton>
          ) : null}

          <ArictiaButton tone="ink" onClick={() => setRssDrawerOpen(true)} className="min-h-[44px]">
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
              role="tablist"
              aria-label={catalog.pages.inbox.title}
              className="flex flex-wrap items-center gap-2"
            >
              <IndexTab
                active={filter === "all"}
                onClick={() => void handleFilterChange("all", selectedAuthorSlug)}
              >
                {catalog.pages.inbox.tabAll}
              </IndexTab>
              <IndexTab
                active={filter === "unread"}
                count={unreadCount}
                onClick={() => void handleFilterChange("unread", selectedAuthorSlug)}
              >
                {catalog.pages.inbox.tabUnread}
              </IndexTab>
            </div>

            {authorsMeta.length > 0 ? (
              <HairlineSelect
                label={P5_UI_COPY.inbox.filterAuthorLabel}
                value={selectedAuthorSlug ?? ""}
                onChange={(e) => {
                  const value = e.currentTarget.value.trim();
                  void handleFilterChange(filter, value.length > 0 ? value : null);
                }}
                containerClassName="w-full sm:w-[17rem]"
                className="min-h-[44px]"
              >
                <option value="">{P5_UI_COPY.inbox.filterAuthorAll}</option>
                {authorsMeta.map((author) => (
                  <option key={author.slug} value={author.slug}>
                    {author.displayName}
                  </option>
                ))}
              </HairlineSelect>
            ) : null}
          </div>
        ) : null}

        {listError ? (
          <StatusNotice variant="error" className="mt-4">
            {listError}
          </StatusNotice>
        ) : null}

        <DelayedLoadingText active={loadingList} delayMs={400} className="mt-2" />

        {items.length === 0 && !loadingList ? (
          <div className="mt-4">
            <EmptyState message={catalog.empty.inboxNotifications} />
          </div>
        ) : (
          <ul className="m-0 mt-4 list-none space-y-3 p-0">
            {items.map((item) => {
              const typeLabel = P5_UI_COPY.inbox.typeLabels[item.type];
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
                          <Stamp variant="vermilion-ink">{P5_UI_COPY.inbox.unreadBadgeText}</Stamp>
                        ) : (
                          <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                            {P5_UI_COPY.inbox.readBadgeText}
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
                          {P5_UI_COPY.inbox.markReadAction}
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
                        <span>{P5_UI_COPY.inbox.openTargetAction}</span>
                      </Link>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <PaperDrawer
        open={rssDrawerOpen}
        onClose={() => setRssDrawerOpen(false)}
        title={P5_UI_COPY.inbox.rssDrawerTitle}
        side="right"
        widthClass="w-[min(28rem,92dvw)]"
      >
        <div className="flex flex-col gap-5">
          {rssError ? <StatusNotice variant="error">{rssError}</StatusNotice> : null}
          {rssCopied ? (
            <StatusNotice variant="success">{P5_UI_COPY.inbox.rssCopiedNotice}</StatusNotice>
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
                  <span>{P5_UI_COPY.inbox.rssCopyUrlAction}</span>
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
                    ? P5_UI_COPY.inbox.rssStatusConfigured
                    : P5_UI_COPY.inbox.rssStatusUnset}
                </span>
              </span>

              {hasAccountRssToken ? (
                <DangerConfirmAction
                  label={catalog.pages.inbox.rssResetDanger}
                  confirmTitle={P5_UI_COPY.inbox.rssResetConfirmTitle}
                  confirmDescription={P5_UI_COPY.inbox.rssResetConfirmDesc}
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
                {P2_UI_COPY.desk.penNamesEmpty}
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
                          ? P5_UI_COPY.inbox.rssStatusConfigured
                          : P5_UI_COPY.inbox.rssStatusUnset}
                      </span>
                    </div>

                    <div className="mt-3">
                      {author.hasRssToken ? (
                        <DangerConfirmAction
                          label={catalog.pages.inbox.rssResetDanger}
                          confirmTitle={P5_UI_COPY.inbox.rssResetConfirmTitle}
                          confirmDescription={P5_UI_COPY.inbox.rssResetConfirmDesc}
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
