"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { CurrentReadingNavItem, EventNavigation } from "@/app/(editorial)/_lib/events-data";
import { Avatar } from "@/components/primitives/Avatar";
import { BrandMark } from "@/components/primitives/BrandMark";
import { DayNightToggle } from "@/components/primitives/DayNightToggle";
import { Icon } from "@/components/primitives/Icon";
import { PaperSchemePopover } from "@/components/primitives/PaperSchemePopover";
import { PaperDrawer } from "@/components/primitives/overlays";
import { SearchModal } from "@/components/editorial/SearchModal";
import {
  applyPaperToDom,
  selectEffectiveTheme,
  useAppearanceState,
  V6_PAPERS,
} from "@/lib/ui/appearance";
import {
  clearClientAccountScope,
  getClientAccountScope,
  useAuthCookie,
} from "@/lib/ui/auth-cookie";
import { clearOfflineReadingEntries, syncNativeOfflineSessionScope } from "@/lib/ui/offline-cache";
import { clearPendingReadingProgress } from "@/lib/ui/reading-progress-beacon";
import { clearReviewDraftsOnLogout } from "@/lib/ui/review-draft-idb";
import { useClientPathname } from "@/lib/ui/client-pathname";
import { CHECK_APP_UPDATE_EVENT, OPEN_MOBILE_DRAWER_EVENT } from "@/lib/ui/native-bridge";
import { useRoutePopoverCleanup } from "@/lib/ui/view-transition";

// Reuse an in-flight request across route changes and header remounts.
let inboxSummary: { scope: string | null; at: number; request: Promise<number | null> } | undefined;
function readInboxSummary(force: boolean) {
  const scope = getClientAccountScope();
  if (
    !force &&
    inboxSummary &&
    inboxSummary.scope === scope &&
    Date.now() - inboxSummary.at < 60_000
  )
    return inboxSummary;
  const request = fetch("/api/private/inbox/summary", {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store",
    priority: "low",
  })
    .then(async (res) => {
      if (!res.ok) return null;
      const data = (await res.json()) as { unreadCount?: unknown };
      return typeof data?.unreadCount === "number" && Number.isFinite(data.unreadCount)
        ? Math.max(0, Math.trunc(data.unreadCount))
        : null;
    })
    .catch(() => null);
  inboxSummary = { scope, at: Date.now(), request };
  return inboxSummary;
}

export interface EditorialHeaderProps {
  /** Optional display name for logged-in user when hydrated inside a private shell. */
  navigation?: EventNavigation;
  /** Active / recruiting co-reading books shown dynamically under the reading channel. */
  currentReadingBooks?: readonly CurrentReadingNavItem[];
  accountDisplayName?: string;
  accountAvatarUrl?: string | null;
  accountSlug?: string;
  unreadInboxCount?: number;
}

interface ChannelSubItem {
  readonly label: string;
  readonly href: string;
  readonly status?: string;
  readonly live?: boolean;
}

interface PrimaryChannel {
  readonly key: string;
  readonly label: string;
  readonly href: string;
  readonly subItems?: readonly ChannelSubItem[];
  /** When true, omit expanded sub-items in the `< 1024px` mobile directory drawer to keep navigation scannable. */
  readonly collapseSubItemsInDrawer?: boolean;
}

const emptySubscribe = () => () => {};
const getIsAppleClient = () => /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
const getIsAppleServer = () => false;

function getSupportsAnchorClient(): boolean {
  return (
    typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" &&
    CSS.supports("position-area: block-end") &&
    CSS.supports("anchor-name: --a")
  );
}

function getSupportsAnchorServer(): boolean {
  return false;
}

/**
 * V6.0 Single-Layer 58px Sticky Translucent Masthead (`00 §4.2`, `02 §2.1`, `D70`, `D74`):
 * - Desktop (`>= 1024px`): Brand + `EST. 2017` + 6 primary channels (`正赛 / 活动 / 共读 / 实验室 ▾ / 评议 ▾ / 展厅 ▾`)
 *   + fine vertical divider + independent `空房间` and `提问箱`
 * - Right fixed order: frameless icon group (`搜索` · `素纸` · `昼/夜`) | `消息` (logged-in only, zero red dot) · `个人ID▾` (`max-w-[8em]` ellipsis via `useSyncExternalStore` on `ps_logged_in=1`, zero anonymous fetch)
 * - `< 1024px`: Collapses into right-sliding pure-white `PaperDrawer` with `>= 44×44px` hit areas.
 */
export function EditorialHeader({
  accountDisplayName,
  accountAvatarUrl,
  accountSlug,
  navigation = { main: "/powlshaw", special: "/events" },
  currentReadingBooks = [],
  unreadInboxCount,
}: Readonly<EditorialHeaderProps>) {
  const catalog = useSiteCopy();

  useRoutePopoverCleanup();
  const pathname = useClientPathname();
  const router = useRouter();
  const accountPopoverId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const accountAnchorName = `--ps-account-anchor-${accountPopoverId}`;
  const accountTriggerRef = useRef<HTMLButtonElement | null>(null);
  const accountPopoverRef = useRef<HTMLDivElement | null>(null);
  const openSubmenuTriggerRef = useRef<HTMLAnchorElement | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [openSubmenuKey, setOpenSubmenuKey] = useState<string | null>(null);
  const [liveUnreadCount, setLiveUnreadCount] = useState<number | null>(null);
  const [accountPanelPos, setAccountPanelPos] = useState<{ top: number; right: number }>({
    top: 64,
    right: 24,
  });
  const { paper, effectiveTheme } = useAppearanceState();
  const supportsAnchor = useSyncExternalStore(
    emptySubscribe,
    getSupportsAnchorClient,
    getSupportsAnchorServer,
  );

  const isEditorStudioRoute = pathname === "/desk/editor" || pathname.startsWith("/desk/editor/");

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    setLogoutError(null);
    try {
      const res = await fetch("/api/auth/logout", { method: "POST" });
      if (!res.ok) throw new Error(`Logout failed with status ${res.status}`);
      window.dispatchEvent(new Event("ps-auth-change"));
      accountPopoverRef.current?.hidePopover?.();
      setDrawerOpen(false);
      router.push("/home");
      router.refresh();

      setLiveUnreadCount(null);
      clearClientAccountScope();
      clearPendingReadingProgress();
      try {
        const essayDraftKeys: string[] = [];
        for (let i = 0; i < window.localStorage.length; i += 1) {
          const k = window.localStorage.key(i);
          if (k && k.startsWith("ps:reading:essay-draft:")) essayDraftKeys.push(k);
        }
        for (const k of essayDraftKeys) window.localStorage.removeItem(k);
      } catch {
        // Ignore storage restrictions
      }
      await Promise.allSettled([
        syncNativeOfflineSessionScope(null),
        clearOfflineReadingEntries("restricted"),
        clearReviewDraftsOnLogout(),
      ]);
    } catch (error) {
      setLogoutError(
        error instanceof TypeError
          ? catalog.errors.serviceUnavailableTitle
          : catalog.errors.unexpectedErrorDescription,
      );
    } finally {
      setLoggingOut(false);
    }
  };

  const isApple = useSyncExternalStore(emptySubscribe, getIsAppleClient, getIsAppleServer);
  const isLoggedIn = useAuthCookie();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
      if (e.key === "Escape") {
        const trigger = openSubmenuTriggerRef.current;
        if (trigger?.parentElement?.contains(document.activeElement)) {
          trigger.focus();
        }
        setOpenSubmenuKey(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!searchOpen) window.dispatchEvent(new Event("ps-search-close"));
  }, [searchOpen]);

  useEffect(() => {
    const onOpenDrawer = () => setDrawerOpen(true);
    window.addEventListener(OPEN_MOBILE_DRAWER_EVENT, onOpenDrawer);
    return () => window.removeEventListener(OPEN_MOBILE_DRAWER_EVENT, onOpenDrawer);
  }, []);

  useEffect(() => {
    const el = accountPopoverRef.current;
    if (!el) return;
    const onBeforeToggle = () => {
      const btn = accountTriggerRef.current;
      if (btn && !supportsAnchor) {
        const rect = btn.getBoundingClientRect();
        const panelWidth = Math.min(260, window.innerWidth - 24);
        const maxRight = Math.max(12, window.innerWidth - panelWidth - 12);
        setAccountPanelPos({
          top: Math.round(rect.bottom + 8),
          right: Math.min(maxRight, Math.max(12, Math.round(window.innerWidth - rect.right))),
        });
      }
    };
    const onToggle = () => {
      if (el.hasAttribute("data-route-closing")) {
        el.removeAttribute("data-route-closing");
      }
      setAccountOpen(el.matches(":popover-open"));
    };
    el.addEventListener("beforetoggle", onBeforeToggle);
    el.addEventListener("toggle", onToggle);
    return () => {
      el.removeEventListener("beforetoggle", onBeforeToggle);
      el.removeEventListener("toggle", onToggle);
    };
  }, [isLoggedIn, supportsAnchor]);

  useEffect(() => {
    if (!isLoggedIn) {
      const clearOnAuthEvent = () => {
        inboxSummary = undefined;
        setLiveUnreadCount(null);
      };
      window.addEventListener("ps-auth-change", clearOnAuthEvent);
      return () => window.removeEventListener("ps-auth-change", clearOnAuthEvent);
    }

    let disposed = false;
    const syncInboxSummary = (force = false) => {
      const summary = readInboxSummary(force);
      void summary.request.then((value) => {
        if (disposed || summary !== inboxSummary) return;
        if (value === null) {
          inboxSummary = undefined;
          return;
        }
        if (summary.scope === getClientAccountScope()) setLiveUnreadCount(value);
      });
    };
    syncInboxSummary();

    const onFocus = () => syncInboxSummary();
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        syncInboxSummary();
      }
    };
    const onInboxChange = () => syncInboxSummary(true);
    const onAuthChange = () => {
      setLiveUnreadCount(null);
      syncInboxSummary(true);
    };

    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("ps-inbox-change", onInboxChange);
    window.addEventListener("ps-inbox-updated", onInboxChange);
    window.addEventListener("ps-auth-change", onAuthChange);

    return () => {
      disposed = true;

      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("ps-inbox-change", onInboxChange);
      window.removeEventListener("ps-inbox-updated", onInboxChange);
      window.removeEventListener("ps-auth-change", onAuthChange);
    };
  }, [isLoggedIn, pathname]);

  const { nav, topbar, colophon } = catalog.chrome;
  const { pages, prologue } = catalog;
  const appearanceCopy = useExtraCopy("appearance");
  const accountProfileCopy = useExtraCopy("accountProfile");
  const p4Copy = useExtraCopy("p4");
  const mobileAppCopy = useExtraCopy("mobileApp");
  const reviewsCopy = p4Copy.reviews;
  const searchShortcut = isApple ? nav.searchShortcutMac : nav.searchShortcutOther;
  const searchTriggerLabel = appearanceCopy.searchTriggerAriaTemplate.replace(
    "{shortcut}",
    searchShortcut,
  );

  const independentLinks = [
    { href: "/wander", label: nav.wander },
    { href: "/askbox", label: pages.reviews.askboxTitle },
  ].map(({ href, label }) => ({
    href,
    label,
    active: pathname === href || pathname.startsWith(`${href}/`),
  }));

  const primaryChannels: readonly PrimaryChannel[] = [
    {
      key: "powlshaw",
      label: nav.powlshaw,
      href: navigation.main,
      subItems: [
        {
          label: p4Copy.events.currentPeriodPowlshawTitle,
          live: navigation.main === "/powlshaw/current",
          href: "/powlshaw/current",
        },
        {
          label: p4Copy.events.archivedPeriodLink + nav.powlshaw,
          href: "/powlshaw",
        },
      ],
    },
    {
      key: "events",
      label: nav.events,
      href: navigation.special,
      subItems: [
        {
          label: p4Copy.events.currentPeriodEventsTitle,
          live: navigation.special === "/events/current",
          href: "/events/current",
        },
        {
          label: p4Copy.events.archivedPeriodLink + nav.events,
          href: "/events",
        },
      ],
    },
    {
      key: "reading",
      label: nav.reading,
      href: "/reading",
      ...(currentReadingBooks.length > 0
        ? {
            subItems: currentReadingBooks.map((book) => ({
              label: book.title,
              href: `/reading/${encodeURIComponent(book.slug)}`,
              live: book.status === "active",
              ...(book.status === "recruiting" ? { status: pages.reading.statusRecruiting } : {}),
            })),
          }
        : {}),
    },
    {
      key: "lab",
      label: nav.lab,
      href: "/lab",
      collapseSubItemsInDrawer: true,
      subItems: [
        {
          label: pages.lab.itemLoreTitle,
          href: "/lab#lab-lore_cocreation",
          status: pages.lab.statusComingSoon,
        },
        {
          label: pages.lab.itemCrisisTitle,
          href: "/lab#lab-crisis_contract",
          status: pages.lab.statusComingSoon,
        },
        {
          label: pages.lab.itemExchangeTitle,
          href: "/lab#lab-exchange_writing",
          status: pages.lab.statusComingSoon,
        },
        {
          label: pages.lab.itemRelayTitle,
          href: "/lab#lab-relay_writing",
          status: pages.lab.statusComingSoon,
        },
        {
          label: pages.lab.itemMapTitle,
          href: "/lab#lab-literary_map",
          status: pages.lab.statusComingSoon,
        },
        {
          label: pages.lab.itemPawlkmonTitle,
          href: "/lab#lab-pawlkmon_go",
          status: pages.lab.statusPlanning,
        },
      ],
    },
    {
      key: "reviews",
      label: nav.reviews,
      href: "/reviews",
      subItems: [
        { label: reviewsCopy.currentReviewsLabel, href: "/reviews#current-reviews" },
        { label: reviewsCopy.pastReviewsLabel, href: "/reviews#past-reviews" },
      ],
    },
    {
      key: "salon",
      label: nav.salon,
      href: "/salon",
      subItems: [
        { label: pages.salon.foliosHeading, href: "/salon/folios" },
        { label: pages.salon.notesHeading, href: "/salon/notes" },
        { label: pages.salon.threadsHeading, href: "/salon/threads" },
      ],
    },
  ];

  const effectiveUnreadCount = isLoggedIn ? (liveUnreadCount ?? unreadInboxCount ?? 0) : 0;

  const inboxLabel =
    effectiveUnreadCount > 0
      ? nav.inboxUnreadTemplate.replace("{count}", String(effectiveUnreadCount))
      : nav.inbox;

  const displayAccount = accountDisplayName?.trim() || topbar.accountMenuProfile;
  const accountTriggerStyle = supportsAnchor
    ? ({ anchorName: accountAnchorName } as CSSProperties)
    : undefined;
  const accountPopoverStyle: CSSProperties = supportsAnchor
    ? ({ positionAnchor: accountAnchorName } as CSSProperties)
    : {
        position: "fixed",
        top: `${accountPanelPos.top}px`,
        right: `${accountPanelPos.right}px`,
        left: "auto",
        bottom: "auto",
        margin: 0,
      };
  const closeAccountPopover = () => {
    accountPopoverRef.current?.hidePopover?.();
  };

  if (isEditorStudioRoute) {
    return null;
  }

  return (
    <>
      <header
        data-ps-editorial-header=""
        className="sticky top-0 z-[100] min-h-[calc(var(--header-main-h)+var(--safe-area-top))] border-b border-[var(--border-hair)] bg-[var(--bg-header-frost)] pt-[var(--safe-area-top)] backdrop-blur-[10px]"
      >
        <div className="mx-auto flex h-[var(--header-main-h)] max-w-[1200px] items-center justify-between gap-3 px-4 pr-[max(1rem,var(--safe-area-right))] pl-[max(1rem,var(--safe-area-left))] max-[399px]:gap-1 max-[399px]:px-2 sm:px-6">
          {/* Left: Brand + EST. 2017 + primary channels + independent pages */}
          <div className="flex min-w-0 items-center gap-4 max-sm:@container max-sm:flex-1 xl:gap-6">
            <a
              href="#main-content"
              className="absolute z-10 inline-flex items-center bg-[var(--bg-sheet)] px-4 font-[family-name:var(--font-ui)] text-sm font-medium whitespace-nowrap text-[var(--ink-primary)] not-focus:sr-only focus:min-h-[44px]"
            >
              跳到正文
            </a>
            <Link
              href="/home"
              aria-label={nav.brandHomeAriaLabel}
              className="ps-syzygy-trigger inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center gap-2 text-[var(--ink-primary)] no-underline"
            >
              <BrandMark
                size={28}
                showWordmark
                hideLatinOnMobile
                enableViewTransition
                className="@max-[5rem]:[&>span]:hidden"
              />
              <span className="hidden font-[family-name:var(--font-mono)] text-[11px] tracking-[0.08em] text-[var(--ink-muted)] xl:inline">
                {topbar.estLabel}
              </span>
            </Link>

            <nav
              aria-label={nav.mobileDrawerTitle}
              className="hidden items-center gap-3.5 font-[family-name:var(--font-ui)] text-[13px] font-medium lg:flex xl:gap-5"
            >
              {primaryChannels.map((ch) => {
                const root = ch.href.replace(/\/current$/, "");
                const isActive = pathname === root || pathname.startsWith(`${root}/`);
                const hasSub = Boolean(ch.subItems && ch.subItems.length > 0);
                const isSubOpen = openSubmenuKey === ch.key;

                return (
                  <div
                    key={ch.key}
                    className="relative flex items-center"
                    onMouseEnter={hasSub ? () => setOpenSubmenuKey(ch.key) : undefined}
                    onMouseLeave={hasSub ? () => setOpenSubmenuKey(null) : undefined}
                    onBlurCapture={
                      hasSub
                        ? (e) => {
                            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                              setOpenSubmenuKey(null);
                            }
                          }
                        : undefined
                    }
                  >
                    <Link
                      ref={isSubOpen ? openSubmenuTriggerRef : null}
                      href={ch.href}
                      aria-current={isActive ? "page" : undefined}
                      aria-expanded={hasSub ? isSubOpen : undefined}
                      onFocus={hasSub && !isSubOpen ? () => setOpenSubmenuKey(ch.key) : undefined}
                      className={`ps-tap-44 inline-flex items-center py-1 whitespace-nowrap no-underline transition-colors duration-[140ms] ${
                        isActive
                          ? "border-b-2 border-[var(--zone-accent)] text-[var(--ink-primary)]"
                          : "border-b-2 border-transparent text-[var(--ink-secondary)] hover:text-[var(--zone-accent-ink)]"
                      }`}
                    >
                      {ch.label}
                    </Link>

                    {hasSub && ch.subItems ? (
                      <div
                        inert={!isSubOpen}
                        className={`absolute top-full left-0 z-[110] pt-2 transition-opacity duration-[140ms] ${
                          isSubOpen
                            ? "visible pointer-events-auto opacity-100"
                            : "invisible pointer-events-none opacity-0"
                        }`}
                      >
                        <div className="max-h-[min(60dvh,420px)] min-w-[168px] max-w-[260px] overflow-y-auto overscroll-contain border border-[var(--border-control)] bg-[var(--bg-sheet)] py-1.5 shadow-[var(--shadow-popover)]">
                          {ch.subItems.map((sub) => (
                            <Link
                              key={`${ch.key}-${sub.href}-${sub.label}`}
                              href={sub.href}
                              title={sub.label}
                              onClick={() => setOpenSubmenuKey(null)}
                              className="ps-tap-44 flex min-h-[34px] items-center justify-between gap-3 px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium whitespace-nowrap text-[var(--ink-secondary)] no-underline hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                            >
                              <span className="min-w-0 truncate">{sub.label}</span>
                              {sub.live ? (
                                <span
                                  aria-hidden="true"
                                  className="ml-2 inline-block size-1.5 shrink-0 rounded-full bg-[var(--accent-vermilion)]"
                                />
                              ) : null}
                              {sub.status ? (
                                <span className="shrink-0 font-[family-name:var(--font-ui)] text-[12px] text-[var(--ink-muted)]">
                                  {sub.status}
                                </span>
                              ) : null}
                            </Link>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}

              <span aria-hidden="true" className="h-3.5 w-px bg-[var(--border-hair)]" />

              {independentLinks.map(({ href, label, active }) => (
                <Link
                  key={href}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={`ps-tap-44 inline-flex items-center py-1 whitespace-nowrap no-underline transition-colors duration-[140ms] ${
                    active
                      ? "border-b-2 border-[var(--zone-wander-ink)] text-[var(--ink-primary)]"
                      : "border-b-2 border-transparent text-[var(--zone-wander-ink)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {label}
                </Link>
              ))}
            </nav>
          </div>

          {/* Right Fixed Order: Frameless Icon Group (Prologue · Search · Paper · Day/Night) | Inbox (logged-in) · AccountID▾ / Login · Drawer */}
          <div className="flex shrink-0 items-center gap-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] sm:gap-2.5">
            <div className="flex items-center gap-0.5 sm:gap-1">
              <Link
                href="/"
                aria-label={colophon.backToPrologue}
                title={colophon.backToPrologue}
                className="ps-icon-action hidden h-[34px] min-w-[34px] px-1.5 text-[var(--ink-secondary)] no-underline hover:text-[var(--accent-vermilion-ink)] sm:inline-flex [@media(pointer:coarse)]:h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
              >
                <Icon name="feather" size={16} />
              </Link>
              <button
                type="button"
                onClick={() => setSearchOpen(true)}
                aria-label={searchTriggerLabel}
                title={searchTriggerLabel}
                className="ps-icon-action h-[34px] min-w-[34px] gap-1.5 px-1.5 [@media(pointer:coarse)]:h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
              >
                <Icon name="search" size={18} />
              </button>
              <PaperSchemePopover />
              <DayNightToggle />
            </div>

            <span
              aria-hidden="true"
              className="hidden h-3.5 w-px bg-[var(--border-hair)] lg:inline-block"
            />

            {isLoggedIn ? (
              <Link
                href="/inbox"
                className="hidden min-h-[34px] items-center px-1 whitespace-nowrap text-[var(--ink-secondary)] no-underline underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline lg:inline-flex [@media(pointer:coarse)]:min-h-[44px]"
              >
                {inboxLabel}
              </Link>
            ) : null}

            {isLoggedIn ? (
              <div className="relative hidden lg:inline-flex">
                <button
                  ref={accountTriggerRef}
                  type="button"
                  popoverTarget={`ps-account-${accountPopoverId}`}
                  aria-expanded={accountOpen}
                  aria-controls={`ps-account-${accountPopoverId}`}
                  style={accountTriggerStyle}
                  className="inline-flex min-h-[44px] max-w-[10.5rem] cursor-pointer items-center gap-1 border border-transparent bg-transparent px-1.5 text-[var(--ink-primary)] hover:border-[var(--border-hair)] [@media(pointer:coarse)]:min-h-[44px]"
                >
                  {accountDisplayName ? (
                    <Avatar
                      nickname={displayAccount}
                      avatarUrl={accountAvatarUrl ?? null}
                      size={32}
                    />
                  ) : null}
                  <span className={accountDisplayName ? "sr-only" : "max-w-[8em] truncate"}>
                    {displayAccount}
                  </span>
                  <Icon name="chevron-down" size={13} />
                </button>
                <div
                  ref={accountPopoverRef}
                  id={`ps-account-${accountPopoverId}`}
                  popover="auto"
                  data-anchored={supportsAnchor ? "true" : "false"}
                  style={accountPopoverStyle}
                  className="ps-paper-popover w-[188px]"
                >
                  <div className="flex flex-col gap-1 font-[family-name:var(--font-ui)] text-[12.5px] font-medium">
                    <Link
                      href={
                        accountSlug ? `/authors/${encodeURIComponent(accountSlug)}` : "/authors/me"
                      }
                      onClick={closeAccountPopover}
                      className="ps-tap-44 flex min-h-[34px] items-center px-2 text-[var(--ink-primary)] no-underline hover:bg-[var(--bg-whisper)]"
                    >
                      {topbar.accountMenuProfile}
                    </Link>
                    <Link
                      href="/authors/me/profile"
                      onClick={closeAccountPopover}
                      className="ps-tap-44 flex min-h-[34px] items-center px-2 text-[var(--ink-primary)] no-underline hover:bg-[var(--bg-whisper)]"
                    >
                      {accountProfileCopy.editAction}
                    </Link>
                    <Link
                      href="/desk/editor"
                      onClick={closeAccountPopover}
                      className="ps-tap-44 flex min-h-[34px] items-center px-2 text-[var(--ink-primary)] no-underline hover:bg-[var(--bg-whisper)]"
                    >
                      {topbar.accountMenuUpload}
                    </Link>
                    <Link
                      href="/desk/drawer"
                      onClick={closeAccountPopover}
                      className="ps-tap-44 flex min-h-[34px] items-center gap-1.5 px-2 text-[var(--ink-primary)] no-underline hover:bg-[var(--bg-whisper)]"
                    >
                      <Icon name="lock" size={12} />
                      <span>{topbar.accountMenuDrawer}</span>
                    </Link>
                    <Link
                      href="/desk"
                      onClick={closeAccountPopover}
                      className="ps-tap-44 flex min-h-[34px] items-center px-2 text-[var(--ink-secondary)] no-underline hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                    >
                      {topbar.accountMenuManage}
                    </Link>
                    <div className="my-1 border-t border-[var(--border-hair)]" />
                    {logoutError ? (
                      <p
                        role="alert"
                        className="m-0 px-2 py-1 font-[family-name:var(--font-body-serif)] text-[12px] text-[var(--accent-vermilion-ink)]"
                      >
                        {logoutError}
                      </p>
                    ) : null}
                    <button
                      type="button"
                      disabled={loggingOut}
                      onClick={() => void handleLogout()}
                      className="ps-tap-44 flex min-h-[34px] w-full cursor-pointer items-center border-0 bg-transparent px-2 text-left text-[var(--ink-muted)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed"
                    >
                      {nav.logout}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <Link
                href="/login"
                className="hidden min-h-[34px] items-center px-1.5 whitespace-nowrap text-[var(--ink-secondary)] no-underline underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline lg:inline-flex [@media(pointer:coarse)]:min-h-[44px]"
              >
                {nav.login}
              </Link>
            )}

            <button
              type="button"
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen(true)}
              className="ps-header-mobile-menu-trigger inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center gap-1.5 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2.5 text-[var(--ink-primary)] max-[399px]:gap-1 max-[399px]:px-1.5 lg:hidden"
            >
              <span>{nav.mobileDrawerOpen}</span>
              <span aria-hidden="true">☰</span>
            </button>
          </div>
        </div>
      </header>

      {/* < 1024px Pure-White Paper Drawer (`>= 44×44px` hit areas, channels + Empty Room + Day/Night + 4 Papers) */}
      <PaperDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={nav.mobileDrawerTitle}
        side="right"
      >
        <nav aria-label={nav.mobileDrawerTitle} className="flex flex-col">
          {primaryChannels.map((ch) => (
            <div key={ch.key} className="border-b border-[var(--border-hair)]">
              <Link
                href={ch.href}
                onClick={() => setDrawerOpen(false)}
                className="flex min-h-[48px] items-center justify-between px-2 font-[family-name:var(--font-display-serif)] text-[1rem] text-[var(--ink-primary)] no-underline hover:bg-[var(--bg-whisper)]"
              >
                <span>{ch.label}</span>
              </Link>
              {ch.subItems && !ch.collapseSubItemsInDrawer ? (
                <div className="flex flex-wrap gap-2 pb-2 pl-3">
                  {ch.subItems.map((sub) => (
                    <Link
                      key={`${ch.key}-${sub.href}-${sub.label}`}
                      href={sub.href}
                      title={sub.label}
                      onClick={() => setDrawerOpen(false)}
                      className="inline-flex min-h-[44px] max-w-full items-center border border-[var(--border-hair)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] no-underline hover:border-[var(--border-control)] hover:text-[var(--ink-primary)]"
                    >
                      <span className="min-w-0 truncate">{sub.label}</span>
                      {sub.live ? (
                        <span
                          aria-hidden="true"
                          className="ml-2 inline-block size-1.5 shrink-0 rounded-full bg-[var(--accent-vermilion)]"
                        />
                      ) : null}
                      {sub.status ? (
                        <span className="ml-1.5 shrink-0 text-[12px] text-[var(--ink-muted)]">
                          {sub.status}
                        </span>
                      ) : null}
                    </Link>
                  ))}
                </div>
              ) : null}
            </div>
          ))}

          {independentLinks.map(({ href, label, active }) => (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              onClick={() => setDrawerOpen(false)}
              className="flex min-h-[48px] items-center justify-between border-b border-[var(--border-hair)] px-2 font-[family-name:var(--font-display-serif)] text-[1rem] text-[var(--zone-wander-ink)] no-underline hover:bg-[var(--bg-whisper)]"
            >
              <span className={active ? "underline underline-offset-4" : undefined}>{label}</span>
            </Link>
          ))}

          <div className="mt-4 flex flex-col gap-1 border-b border-[var(--border-hair)] pb-4 font-[family-name:var(--font-ui)] text-[13px] font-medium">
            {isLoggedIn ? (
              <>
                <Link
                  href="/inbox"
                  onClick={() => setDrawerOpen(false)}
                  className="inline-flex min-h-[44px] items-center px-2 text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)]"
                >
                  {inboxLabel}
                </Link>
                <Link
                  href={accountSlug ? `/authors/${encodeURIComponent(accountSlug)}` : "/authors/me"}
                  onClick={() => setDrawerOpen(false)}
                  className="inline-flex min-h-[44px] items-center px-2 text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)]"
                >
                  {accountDisplayName ? (
                    <span className="inline-flex items-center gap-2">
                      <Avatar
                        nickname={displayAccount}
                        avatarUrl={accountAvatarUrl ?? null}
                        size={32}
                      />
                      {displayAccount}
                    </span>
                  ) : (
                    topbar.accountMenuProfile
                  )}
                </Link>
                <Link
                  href="/authors/me/profile"
                  onClick={() => setDrawerOpen(false)}
                  className="inline-flex min-h-[44px] items-center px-2 text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)]"
                >
                  {accountProfileCopy.editAction}
                </Link>
                <Link
                  href="/desk"
                  onClick={() => setDrawerOpen(false)}
                  className="inline-flex min-h-[44px] items-center px-2 text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)]"
                >
                  {topbar.accountMenuManage}
                </Link>
                <Link
                  href="/desk/editor"
                  onClick={() => setDrawerOpen(false)}
                  className="inline-flex min-h-[44px] items-center px-2 text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)]"
                >
                  {topbar.accountMenuUpload}
                </Link>
                <Link
                  href="/desk/drawer"
                  onClick={() => setDrawerOpen(false)}
                  className="inline-flex min-h-[44px] items-center gap-1.5 px-2 text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)]"
                >
                  <Icon name="lock" size={12} />
                  <span>{topbar.accountMenuDrawer}</span>
                </Link>
                {logoutError ? (
                  <p
                    role="alert"
                    className="m-0 px-2 py-1 font-[family-name:var(--font-body-serif)] text-[12px] text-[var(--accent-vermilion-ink)]"
                  >
                    {logoutError}
                  </p>
                ) : null}
                <button
                  type="button"
                  disabled={loggingOut}
                  onClick={() => void handleLogout()}
                  className="inline-flex min-h-[44px] w-full cursor-pointer items-center border-0 bg-transparent px-2 text-left text-[var(--ink-muted)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed"
                >
                  {nav.logout}
                </button>
              </>
            ) : (
              <Link
                href="/login"
                onClick={() => setDrawerOpen(false)}
                className="inline-flex min-h-[44px] items-center px-2 text-[var(--ink-primary)] no-underline hover:underline"
              >
                {nav.login}
              </Link>
            )}
            <Link
              href="/search"
              onClick={() => setDrawerOpen(false)}
              className="inline-flex min-h-[44px] items-center px-2 text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)]"
            >
              {nav.search}
            </Link>
            <Link
              href="/offline"
              onClick={() => setDrawerOpen(false)}
              className="inline-flex min-h-[44px] items-center gap-1.5 px-2 text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)]"
            >
              <Icon name="bookmark" size={12} />
              <span>{mobileAppCopy.offlineShelfTitle}</span>
            </Link>
            <button
              type="button"
              onClick={() => {
                setDrawerOpen(false);
                window.dispatchEvent(new Event(CHECK_APP_UPDATE_EVENT));
              }}
              className="inline-flex min-h-[44px] w-full cursor-pointer items-center gap-1.5 border-0 bg-transparent px-2 text-left text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              <Icon name="download" size={12} />
              <span>{mobileAppCopy.updateCheckAction}</span>
            </button>
            <a
              href={mobileAppCopy.githubReleasesUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setDrawerOpen(false)}
              className="inline-flex min-h-[44px] items-center gap-1.5 px-2 text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)]"
            >
              <Icon name="arrow-up-right" size={12} />
              <span>{mobileAppCopy.updateOpenGithubAction}</span>
            </a>
            <Link
              href="/"
              onClick={() => setDrawerOpen(false)}
              className="inline-flex min-h-[44px] items-center px-2 text-[var(--ink-muted)] no-underline hover:text-[var(--ink-primary)]"
            >
              [ {colophon.backToPrologue} ]
            </Link>
          </div>

          <div className="mt-4 flex flex-col gap-3 px-1">
            <div className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
              {prologue.themeLightLabel} / {prologue.themeDarkLabel}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { key: "light", label: topbar.themeLightFull },
                  { key: "dark", label: topbar.themeDarkFull },
                ] as const
              ).map((item) => {
                const active = effectiveTheme === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => selectEffectiveTheme(item.key, true)}
                    className={`min-h-[44px] cursor-pointer border px-2 font-[family-name:var(--font-ui)] text-[12px] font-medium transition-colors duration-[140ms] ${
                      active
                        ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                        : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] hover:border-[var(--zone-accent)] hover:bg-[var(--bg-whisper)]"
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
            <div className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
              {topbar.paperSectionLabel}
            </div>
            <div className="grid grid-cols-4 gap-2">
              {V6_PAPERS.map((p) => {
                const active = paper === p.key;
                const isDark = effectiveTheme === "dark";
                const groundHex = isDark ? p.nightHex : p.dayHex;
                const label = isDark ? appearanceCopy[p.darkLabel] : prologue[p.label];
                return (
                  <button
                    key={p.key}
                    type="button"
                    aria-pressed={active}
                    aria-label={label}
                    title={label}
                    onClick={() => applyPaperToDom(p.key, true)}
                    className={`flex min-h-[52px] w-full cursor-pointer flex-col items-center justify-center gap-1 border px-1 py-1 transition-colors duration-[140ms] ${
                      active
                        ? "border-[var(--zone-accent)] bg-[var(--bg-whisper)]"
                        : "border-[var(--border-control)] bg-[var(--bg-sheet)] hover:border-[var(--ink-primary)]"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      style={{ backgroundColor: groundHex }}
                      className={`ps-swatch-color block h-[20px] w-[28px] border ${
                        active
                          ? "border-[var(--zone-accent)] ring-1 ring-[var(--zone-accent)] ring-offset-1 ring-offset-[var(--bg-sheet)]"
                          : "border-[var(--border-control)]"
                      }`}
                    />
                    <span
                      className={`font-[family-name:var(--font-ui)] text-[12px] leading-none font-medium ${
                        active
                          ? "text-[var(--zone-accent-ink)] underline underline-offset-[0.18em]"
                          : "text-[var(--ink-secondary)]"
                      }`}
                    >
                      {label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </nav>
      </PaperDrawer>

      {/* Live Quick Search Modal (`⌘K` / `Ctrl K` → `GET /api/search`) */}
      <SearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        shortcutLabel={searchShortcut}
      />
    </>
  );
}
