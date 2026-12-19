"use client";
import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import type { SiteCopyCatalog } from "@powlshaw/contracts";

import { createContext, useContext, type ReactNode } from "react";
import Link from "next/link";
import { Icon, type IconName } from "@/components/primitives/Icon";
import { BreadcrumbBar, type BreadcrumbItem } from "@/components/editorial/BreadcrumbBar";

import type { GrantKey } from "@powlshaw/contracts";
import type { EXTENDED_COPY_SOURCES } from "@/config/copy-atlas";
type DeskRenewalCopy = (typeof EXTENDED_COPY_SOURCES)["deskRenewal"];
const GrantsContext = createContext<readonly GrantKey[]>([]);
export function DeskGrants({
  value,
  children,
}: {
  value: readonly GrantKey[];
  children: ReactNode;
}) {
  return <GrantsContext value={value}>{children}</GrantsContext>;
}
export type DeskSectionId =
  | "pen-names"
  | "works"
  | "bookshelf"
  | "profile"
  | "overview"
  | "claims"
  | "drawer"
  | "inbox"
  | "curator"
  | "admin"
  | "copy"
  | "bulletins"
  | "reading";

export interface DeskAdminShellProps {
  readonly activeSection: DeskSectionId;
  readonly role: "member" | "curator" | "admin";
  readonly username?: string;
  readonly title: string;
  readonly eyebrow?: string;
  readonly breadcrumbs?: readonly BreadcrumbItem[];
  readonly headerActions?: ReactNode;
  readonly children: ReactNode;
}

interface NavEntry {
  readonly id: DeskSectionId;
  readonly label: string;
  readonly href: string;
  readonly icon: IconName;
  readonly group: "personal" | "editorial" | "club";
}

function deskNavItems(
  desk: SiteCopyCatalog["desk"],
  accountLabel: string,
  copy: DeskRenewalCopy,
): readonly NavEntry[] {
  return [
    {
      id: "overview",
      label: accountLabel,
      href: "/desk",
      icon: "user-check",
      group: "personal",
    },
    {
      id: "profile",
      label: copy.profile,
      href: "/authors/me/profile",
      icon: "user-check",
      group: "personal",
    },
    {
      id: "pen-names",
      label: desk.navPenNames,
      href: "/desk/pen-names",
      icon: "file-text",
      group: "personal",
    },
    {
      id: "works",
      label: copy.myWorks,
      href: "/desk/works",
      icon: "file-text",
      group: "personal",
    },
    {
      id: "bookshelf",
      label: copy.bookshelf,
      href: "/desk/bookshelf",
      icon: "layers",
      group: "personal",
    },
    {
      id: "claims",
      label: desk.navHistoricalClaims,
      href: "/desk/claims",
      icon: "file-text",
      group: "personal",
    },
    {
      id: "drawer",
      label: desk.navPrivateDrawer,
      href: "/desk/drawer",
      icon: "lock",
      group: "personal",
    },
    {
      id: "inbox",
      label: "站内消息",
      href: "/inbox",
      icon: "inbox",
      group: "personal",
    },
    {
      id: "curator",
      label: desk.navCuratorConsole,
      href: "/desk/curator",
      icon: "layers",
      group: "editorial",
    },
    {
      id: "copy",
      label: "文案与门廊",
      href: "/desk/admin/copy",
      icon: "sliders-horizontal",
      group: "editorial",
    },
    {
      id: "bulletins",
      label: "公告与关于",
      href: "/desk/admin/bulletins",
      icon: "archive",
      group: "editorial",
    },
    {
      id: "admin",
      label: desk.navAdminConsole,
      href: "/desk/admin",
      icon: "shield",
      group: "club",
    },
    {
      id: "reading",
      label: "共读书目",
      href: "/desk/admin/reading",
      icon: "book-open",
      group: "club",
    },
  ];
}

export const managementTabs =
  "mb-5 flex flex-wrap gap-x-3 border-b border-[var(--border-hair)] [&>button]:px-1 [&>button]:whitespace-nowrap sm:[&>button]:px-2.5";

export function DeskAdminShell({
  activeSection,
  role,
  username,
  title,
  eyebrow,
  breadcrumbs,
  headerActions,
  children,
}: Readonly<DeskAdminShellProps>) {
  const catalog = useSiteCopy();
  const copy = useExtraCopy("deskRenewal");
  const roleLabel: Record<"member" | "curator" | "admin", string> = {
    member: "成员",
    curator: "策划人",
    admin: copy.admin,
  };
  const grants = useContext(GrantsContext);
  const visibleItems = deskNavItems(
    catalog.desk,
    catalog.chrome.topbar.accountMenuManage,
    copy,
  ).filter(({ id, group }) => {
      if (group === "personal" || role === "admin") return true;
      if (id === "admin") return grants.includes("members") || grants.includes("moderation");
      return grants.includes(
        id === "curator" ? "events" : id === "reading" ? "reading" : "content",
      );
    },
  );

  const personalItems = visibleItems.filter((item) => item.group === "personal");
  const manageItems = visibleItems.filter((item) => item.group !== "personal");

  const defaultBreadcrumbs: readonly BreadcrumbItem[] = breadcrumbs ?? [
    { label: "首页", href: "/home" },
    { label: "工作台", href: "/desk" },
    { label: title },
  ];

  return (
    <div className="mx-auto w-full max-w-[1200px]">
      <BreadcrumbBar
        items={defaultBreadcrumbs}
        backHref={activeSection === "overview" ? "/home" : "/desk"}
        rightSlot={
          username ? (
            <span className="inline-flex items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
              <span className="border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-1.5 py-0.5 text-[var(--ink-primary)]">
                {roleLabel[role]}
              </span>
              <span>当前成员：{username}</span>
            </span>
          ) : null
        }
      />

      {/* Mobile navigation: single horizontally scrollable tab strip on < 640px, compact two-group bar on 640px–1023px. */}
      <nav
        aria-label="后台导航"
        className="mb-4 border-y border-[var(--border-hair)] bg-[var(--surface-admin-sidebar)] px-3 py-1.5 sm:space-y-2 sm:py-2.5 lg:hidden"
      >
        <div className="flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-1.5 [-webkit-overflow-scrolling:touch] sm:flex-col sm:items-stretch sm:gap-2 sm:overflow-visible sm:pb-0">
          <div className="shrink-0 sm:shrink">
            <p className="m-0 mb-1 hidden font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.06em] text-[var(--ink-muted)] sm:block">
              个人工作台
            </p>
            <ul className="m-0 flex list-none flex-nowrap items-center gap-1.5 p-0 sm:flex-wrap sm:gap-x-3 sm:gap-y-0.5">
              {personalItems.map((item) => {
                const active = item.id === activeSection;
                return (
                  <li key={item.id} className="shrink-0">
                    <Link
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      className={`inline-flex min-h-[38px] shrink-0 items-center gap-1.5 border-b-2 px-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium whitespace-nowrap no-underline transition-colors duration-[140ms] [@media(pointer:coarse)]:min-h-[44px] sm:min-h-[44px] sm:px-1 ${
                        active
                          ? "border-b-[var(--accent-vermilion)] text-[var(--accent-vermilion-ink)]"
                          : "border-b-transparent text-[var(--ink-secondary)] hover:border-b-[var(--border-control)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <Icon name={item.icon} size={13} />
                      <span>{item.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>

          {manageItems.length > 0 ? (
            <>
              <span
                aria-hidden="true"
                className="mx-1 h-5 w-px shrink-0 bg-[var(--border-control)] sm:hidden"
              />
              <div className="shrink-0 sm:shrink sm:border-t sm:border-[var(--border-hair)] sm:pt-2">
                <p className="m-0 mb-1 hidden font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.06em] text-[var(--ink-muted)] sm:block">
                  编务与社团管理
                </p>
                <ul className="m-0 flex list-none flex-nowrap items-center gap-1.5 p-0 sm:flex-wrap sm:gap-x-3 sm:gap-y-0.5">
                  {manageItems.map((item) => {
                    const active = item.id === activeSection;
                    return (
                      <li key={item.id} className="shrink-0">
                        <Link
                          href={item.href}
                          aria-current={active ? "page" : undefined}
                          className={`inline-flex min-h-[38px] shrink-0 items-center gap-1.5 border-b-2 px-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium whitespace-nowrap no-underline transition-colors duration-[140ms] [@media(pointer:coarse)]:min-h-[44px] sm:min-h-[44px] sm:px-1 ${
                            active
                              ? "border-b-[var(--accent-vermilion)] text-[var(--accent-vermilion-ink)]"
                              : "border-b-transparent text-[var(--ink-secondary)] hover:border-b-[var(--border-control)] hover:text-[var(--ink-primary)]"
                          }`}
                        >
                          <Icon name={item.icon} size={13} />
                          <span>{item.label}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </>
          ) : null}
        </div>
      </nav>

      {/* Desktop Two-Column Hybrid Shell: Persistent 204px Sidebar + Breathing Workspace */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[204px_minmax(0,1fr)]">
        <aside
          aria-label="后台导航栏"
          className="sticky top-[calc(var(--header-main-h)+1.25rem)] hidden max-h-[calc(100dvh-var(--header-main-h)-2.5rem)] overflow-y-auto border border-[var(--border-hair)] bg-[var(--surface-admin-sidebar)] p-3 lg:block"
        >
          <div className="mb-2 px-2 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.06em] text-[var(--ink-muted)]">
            个人工作台
          </div>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {personalItems.map((item) => {
              const active = item.id === activeSection;
              return (
                <li key={item.id}>
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    className={`flex min-h-[36px] ps-tap-44 items-center gap-2 border-l-2 px-2.5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium no-underline transition-colors duration-[140ms] ${
                      active
                        ? "border-l-[var(--accent-vermilion)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-[var(--shadow-sheet-subtle)]"
                        : "border-l-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    <Icon
                      name={item.icon}
                      size={14}
                      className={
                        active ? "text-[var(--accent-vermilion-ink)]" : "text-[var(--ink-muted)]"
                      }
                    />
                    <span>{item.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>

          {manageItems.length > 0 ? (
            <>
              <div className="my-3 border-t border-[var(--border-hair)]" />
              <div className="mb-2 px-2 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.06em] text-[var(--ink-muted)]">
                编务与社团管理
              </div>
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                {manageItems.map((item) => {
                  const active = item.id === activeSection;
                  return (
                    <li key={item.id}>
                      <Link
                        href={item.href}
                        aria-current={active ? "page" : undefined}
                        className={`flex min-h-[36px] ps-tap-44 items-center gap-2 border-l-2 px-2.5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium no-underline transition-colors duration-[140ms] ${
                          active
                            ? "border-l-[var(--accent-vermilion)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-[var(--shadow-sheet-subtle)]"
                            : "border-l-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        <Icon
                          name={item.icon}
                          size={14}
                          className={
                            active
                              ? "text-[var(--accent-vermilion-ink)]"
                              : "text-[var(--ink-muted)]"
                          }
                        />
                        <span>{item.label}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : null}

          <div className="mt-3 border-t border-[var(--border-hair)] pt-2.5">
            <Link
              href="/authors/me"
              className="flex min-h-[34px] ps-tap-44 items-center justify-between px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] no-underline hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
            >
              <span>个人主页</span>
              <Icon name="arrow-up-right" size={13} />
            </Link>
            <Link
              href="/desk/editor"
              className="flex min-h-[34px] ps-tap-44 items-center justify-between px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] no-underline hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
            >
              <span>上传作品</span>
              <Icon name="arrow-up-right" size={13} />
            </Link>
          </div>
        </aside>

        <div className="min-w-0 space-y-5">
          <header className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--border-hair)] pb-3.5">
            <div className="min-w-0">
              {eyebrow ? (
                <p className="m-0 mb-1 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.08em] text-[var(--ink-muted)]">
                  {eyebrow}
                </p>
              ) : null}
              <h1
                id="desk-shell-heading"
                tabIndex={-1}
                className="m-0 font-[family-name:var(--font-display-serif)] text-[1.6rem] leading-[1.28] font-normal tracking-[0.03em] text-[var(--ink-primary)] outline-none"
              >
                {title}
              </h1>
            </div>
            {headerActions ? (
              <div className="flex flex-wrap items-center gap-2">{headerActions}</div>
            ) : null}
          </header>

          {children}
        </div>
      </div>
    </div>
  );
}
