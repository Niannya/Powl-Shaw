"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import type { SiteCopyCatalog } from "@powlshaw/contracts";
import { useState, type FormEvent } from "react";
import Link from "next/link";
import { boxHref } from "@/components/askbox/box-route";
import { useRouter } from "next/navigation";
import type { WorkVisibility } from "@powlshaw/contracts";
import {
  ArictiaButton,
  DangerConfirmAction,
  EmptyState,
  HairlineInput,
  Icon,
  PaperButton,
  Stamp,
  StatusNotice,
} from "@/components/primitives";
import { DeskAdminShell } from "@/components/desk/DeskAdminShell";
import { WorkDisclosureActions } from "@/components/desk/WorkDisclosureActions";
import type { DeskOverviewData, DeskWorkSummary } from "@/app/(editorial)/desk/_data";
import { formatSiteCopy } from "@/config/site-copy";
import type { EXTENDED_COPY_SOURCES } from "@/config/copy-atlas";
type P2Copy = (typeof EXTENDED_COPY_SOURCES)["p2"];

export interface DeskManagementCapabilities {
  readonly canManageReading: boolean;
  readonly canPlanEvents: boolean;
  readonly manageAccounts: boolean;
}

export interface DeskOverviewClientProps {
  readonly initialData: DeskOverviewData;
  readonly management?: DeskManagementCapabilities;
}

type VisibilityFilter = "all" | WorkVisibility;

const CARD_CLASS =
  "border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] p-5 shadow-[var(--shadow-sheet-subtle)]";
const CARD_HEADER_CLASS =
  "mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)] pb-2.5";

function visibilityLabel(visibility: WorkVisibility, p2Copy: P2Copy): string {
  switch (visibility) {
    case "draft":
      return p2Copy.desk.visibilityDraft;
    case "pending_review":
      return p2Copy.desk.visibilityPendingReview;
    case "submitted_sealed":
      return p2Copy.desk.visibilitySealed;
    case "published":
      return p2Copy.desk.visibilityPublished;
    case "members_only":
      return p2Copy.desk.visibilityMembersOnly;
  }
}

function claimStatusLabel(status: "pending" | "approved" | "rejected", p2Copy: P2Copy): string {
  switch (status) {
    case "approved":
      return p2Copy.desk.claimStatusApproved;
    case "rejected":
      return p2Copy.desk.claimStatusRejected;
    case "pending":
      return p2Copy.desk.claimStatusPending;
  }
}

function formatRetryAfter(
  catalog: SiteCopyCatalog,
  p2Copy: P2Copy,
  seconds: number | null | undefined,
): string {
  if (typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0) {
    return formatSiteCopy(p2Copy.auth.errorRetryAfterTemplate, {
      seconds: Math.ceil(seconds),
    });
  }
  return catalog.errors.rateLimited;
}

function mapWithdrawError(
  catalog: SiteCopyCatalog,
  p2Copy: P2Copy,
  code: string | undefined,
  retryAfterSeconds: number | null | undefined,
): string {
  switch (code) {
    case "unauthorized":
      return catalog.errors.unauthorized;
    case "rate_limited":
      return formatRetryAfter(catalog, p2Copy, retryAfterSeconds);
    case "withdraw_blocked":
      return p2Copy.desk.withdrawConfirmDesc;
    default:
      return catalog.errors.unexpectedErrorDescription;
  }
}

function mapChangePasswordError(
  catalog: SiteCopyCatalog,
  p2Copy: P2Copy,
  code: string | undefined,
  retryAfterHeader: string | null,
): string {
  switch (code) {
    case "unauthorized":
      return catalog.errors.unauthorized;
    case "invalid_credentials":
      return p2Copy.auth.errorInvalidCredentials;
    case "invalid_input":
    case "invalid_json":
    case "password_unchanged":
      return p2Copy.auth.errorInvalidInput;
    case "rate_limited": {
      const parsed = retryAfterHeader ? Number(retryAfterHeader) : NaN;
      return formatRetryAfter(catalog, p2Copy, Number.isFinite(parsed) ? parsed : null);
    }
    default:
      return catalog.errors.unexpectedErrorDescription;
  }
}

export function DeskOverviewClient({ initialData, management }: Readonly<DeskOverviewClientProps>) {
  const catalog = useSiteCopy();
  const deskRenewal = useExtraCopy("deskRenewal");
  const accountProfileCopy = useExtraCopy("accountProfile");
  const p2Copy = useExtraCopy("p2");
  const p4Copy = useExtraCopy("p4");

  const { actor, authors, claims } = initialData;

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  async function handleChangePassword(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (passwordBusy) return;

    setPasswordSuccess(null);
    setPasswordError(null);

    if (currentPassword.length === 0 || newPassword.length < 8) {
      setPasswordError(p2Copy.auth.errorInvalidInput);
      return;
    }

    setPasswordBusy(true);
    try {
      const res = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        readonly ok?: boolean;
        readonly error?: string;
      };

      if (!res.ok || !payload.ok) {
        setPasswordError(
          mapChangePasswordError(catalog, p2Copy, payload.error, res.headers.get("retry-after")),
        );
        return;
      }

      setCurrentPassword("");
      setNewPassword("");
      setPasswordSuccess(p2Copy.desk.changePasswordSuccess);
    } catch {
      setPasswordError(p2Copy.auth.errorNetwork);
    } finally {
      setPasswordBusy(false);
    }
  }

  return (
    <DeskAdminShell
      activeSection="overview"
      role={actor.role}
      username={actor.username}
      title={catalog.chrome.topbar.accountMenuManage}
    >
      <div className="space-y-5">
        <section className={CARD_CLASS}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-[family-name:var(--font-display-serif)] text-xl">
              {p2Copy.desk.worksHeading}
            </h2>
            <div className="flex flex-wrap gap-5">
              <ArictiaButton href="/desk/works">{deskRenewal.myWorks}</ArictiaButton>
              <ArictiaButton href="/desk/editor" leadingGlyph="+">
                {catalog.desk.navNewWork}
              </ArictiaButton>
            </div>
          </div>
        </section>
        <section aria-labelledby="desk-bookshelf-heading" className={CARD_CLASS}>
          <div className={CARD_HEADER_CLASS}>
            <div>
              <h2
                id="desk-bookshelf-heading"
                className="m-0 font-[family-name:var(--font-display-serif)] text-[1.12rem] font-normal text-[var(--ink-primary)]"
              >
                {p2Copy.desk.bookshelf.title}
              </h2>
              <p className="m-0 mt-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                {p2Copy.desk.bookshelf.entryHint}
              </p>
            </div>
            <ArictiaButton href="/desk/bookshelf" leadingGlyph="❖">
              {p2Copy.desk.bookshelf.entryAction}
            </ArictiaButton>
          </div>
          <p className="m-0 font-[family-name:var(--font-body-serif)] text-[0.92rem] leading-[1.75] text-[var(--ink-secondary)]">
            {p2Copy.desk.bookshelf.intro}
          </p>
        </section>

        {management &&
        (management.canManageReading || management.canPlanEvents || management.manageAccounts) ? (
          <section aria-labelledby="desk-management-heading" className={CARD_CLASS}>
            <div className={CARD_HEADER_CLASS}>
              <div>
                <h2
                  id="desk-management-heading"
                  className="m-0 font-[family-name:var(--font-display-serif)] text-[1.12rem] font-normal text-[var(--ink-primary)]"
                >
                  {p2Copy.desk.management.heading}
                </h2>
                <p className="m-0 mt-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  {p2Copy.desk.management.hint}
                </p>
              </div>
            </div>
            <ul className="m-0 list-none divide-y divide-[var(--border-hair)] p-0">
              {management.canManageReading ? (
                <li>
                  <Link
                    href="/desk/admin/reading"
                    className="ps-work-row relative flex min-h-[52px] items-center justify-between gap-3 px-4 py-2 no-underline"
                  >
                    <span className="min-w-0">
                      <span className="ps-work-row-title font-[family-name:var(--font-ui)] text-[0.92rem] font-medium text-[var(--ink-primary)]">
                        {p2Copy.desk.management.readingTitle}
                      </span>
                      <span className="mt-0.5 block font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                        {p2Copy.desk.management.readingHint}
                      </span>
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                      {p2Copy.desk.management.action}
                      <Icon name="arrow-up-right" size={13} />
                    </span>
                  </Link>
                </li>
              ) : null}
              {management.canPlanEvents ? (
                <li>
                  <Link
                    href="/desk/curator"
                    className="ps-work-row relative flex min-h-[52px] items-center justify-between gap-3 px-4 py-2 no-underline"
                  >
                    <span className="min-w-0">
                      <span className="ps-work-row-title font-[family-name:var(--font-ui)] text-[0.92rem] font-medium text-[var(--ink-primary)]">
                        {p2Copy.desk.management.eventTitle}
                      </span>
                      <span className="mt-0.5 block font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                        {p2Copy.desk.management.eventHint}
                      </span>
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                      {p2Copy.desk.management.action}
                      <Icon name="arrow-up-right" size={13} />
                    </span>
                  </Link>
                </li>
              ) : null}
              {management.manageAccounts ? (
                <li>
                  <Link
                    href="/desk/admin"
                    className="ps-work-row relative flex min-h-[52px] items-center justify-between gap-3 px-4 py-2 no-underline"
                  >
                    <span className="min-w-0">
                      <span className="ps-work-row-title font-[family-name:var(--font-ui)] text-[0.92rem] font-medium text-[var(--ink-primary)]">
                        {p2Copy.desk.management.founderTitle}
                      </span>
                      <span className="mt-0.5 block font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                        {p2Copy.desk.management.founderHint}
                      </span>
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                      {p2Copy.desk.management.action}
                      <Icon name="arrow-up-right" size={13} />
                    </span>
                  </Link>
                </li>
              ) : null}
            </ul>
          </section>
        ) : null}

        <section aria-labelledby="desk-pen-names-heading" className={CARD_CLASS}>
          <div className={CARD_HEADER_CLASS}>
            <div>
              <h2
                id="desk-pen-names-heading"
                className="m-0 font-[family-name:var(--font-display-serif)] text-[1.12rem] font-normal text-[var(--ink-primary)]"
              >
                名下笔名
              </h2>
              <p className="m-0 mt-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                笔名是作品前的署名，绑在你的同一个账号上。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href="/authors/me/profile"
                className="inline-flex min-h-[36px] ps-tap-44 items-center gap-1 border border-[var(--border-control)] bg-[var(--bg-panel)] px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] no-underline hover:border-[var(--ink-primary)]"
              >
                {accountProfileCopy.editAction}
              </Link>
              <Link
                href="/authors/me"
                className="inline-flex min-h-[36px] ps-tap-44 items-center gap-1 border border-[var(--border-control)] bg-[var(--bg-panel)] px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] no-underline hover:border-[var(--ink-primary)]"
              >
                统一主页 <Icon name="arrow-up-right" size={12} />
              </Link>
              <Link
                href={boxHref({ tab: "received" })}
                className="inline-flex min-h-[36px] ps-tap-44 no-underline items-center gap-1.5 border border-[var(--border-hair)] bg-[var(--bg-panel)] px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              >
                <Icon name="inbox" size={13} />
                {p4Copy.askbox.manageAction}
              </Link>
            </div>
          </div>

          <p className="m-0 mb-4 border border-[var(--border-hair)] bg-[var(--bg-panel)] px-3 py-2.5 font-[family-name:var(--font-body-serif)] text-[0.92rem] leading-[1.75] text-[var(--ink-secondary)]">
            笔名不是独立账号，不会把作品拆散。你所有笔名下的作品都会汇总到唯一的个人主页
            <Link
              href="/authors/me"
              className="ml-1 text-[var(--ink-primary)] underline underline-offset-[0.18em]"
            >
              /authors/{authors[0]?.profileSlug ?? actor.username}
            </Link>
            。 在创作台填写新笔名，也可以认领历史作品。资料维护可在
            <Link
              href="/authors/me/profile"
              className="ml-1 text-[var(--ink-primary)] underline underline-offset-[0.18em]"
            >
              {accountProfileCopy.editAction}
            </Link>
            完成。
          </p>

          {authors.length === 0 ? (
            <EmptyState
              message="还没有笔名，认领一篇历史作品或使用新笔名提交作品即可。"
              showWatermark={false}
              action={<ArictiaButton href="/desk/claims">去认领作品</ArictiaButton>}
            />
          ) : (
            <ul className="m-0 grid list-none grid-cols-1 gap-2.5 p-0 sm:grid-cols-2">
              {authors.map((author) => (
                <li
                  key={author.id}
                  className="flex flex-col justify-between gap-3 border border-[var(--border-hair)] bg-[var(--bg-panel)] p-3.5"
                >
                  <div>
                    <p className="m-0 font-[family-name:var(--font-display-serif)] text-[1.02rem] text-[var(--ink-primary)]">
                      {author.displayName}
                    </p>
                    {/* 一个账号一个主页：这里只展示账号主页，不再给出独立的笔名地址 */}
                    {author.profileSlug === undefined ? null : (
                      <p className="m-0 mt-1 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
                        /authors/{author.profileSlug}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hair)] pt-2">
                    <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                      统一账号署名
                    </span>
                    {author.profileSlug === undefined ? null : (
                      <Link
                        href={`/authors/${encodeURIComponent(author.profileSlug)}`}
                        className="inline-flex min-h-[36px] ps-tap-44 items-center gap-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)] hover:underline [@media(pointer:coarse)]:min-h-[44px]"
                      >
                        查看主页 <Icon name="arrow-up-right" size={12} />
                      </Link>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="desk-claims-summary-heading" className={CARD_CLASS}>
          <div className={CARD_HEADER_CLASS}>
            <div>
              <h2
                id="desk-claims-summary-heading"
                className="m-0 font-[family-name:var(--font-display-serif)] text-[1.12rem] font-normal text-[var(--ink-primary)]"
              >
                历史作品认领记录
              </h2>
              <p className="m-0 mt-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                认领的是作品，不是另一个账号。
              </p>
            </div>
            <Link
              href="/desk/claims"
              className="inline-flex min-h-[36px] ps-tap-44 items-center border border-[var(--border-control)] bg-[var(--bg-panel)] px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] no-underline hover:border-[var(--ink-primary)]"
            >
              {p2Copy.desk.claimsNavLink}
            </Link>
          </div>

          {claims.length === 0 ? (
            <p className="m-0 border border-[var(--border-hair)] bg-[var(--bg-panel)] px-3 py-2.5 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-muted)]">
              {catalog.empty.claimsHistoryEmpty}
            </p>
          ) : (
            <ul className="m-0 grid list-none grid-cols-1 gap-2.5 p-0">
              {claims.map((claim) => (
                <li
                  key={claim.claimId}
                  className="border border-[var(--border-hair)] bg-[var(--bg-panel)] p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="min-w-0">
                      <p className="m-0 font-[family-name:var(--font-display-serif)] text-[0.98rem] text-[var(--ink-primary)]">
                        {claim.preferredPenName || claim.authorDisplayName}
                      </p>
                      <p className="m-0 mt-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                        {claim.targetWorkIds.length} 篇作品 · 笔名将归入统一主页
                      </p>
                    </div>
                    <div className="flex items-center gap-2.5">
                      <Stamp variant={claim.status === "rejected" ? "vermilion-ink" : "ink"}>
                        {claimStatusLabel(claim.status, p2Copy)}
                      </Stamp>
                      <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                        {claim.createdAt.slice(0, 10)}
                      </span>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="desk-password-heading" className={CARD_CLASS}>
          <div className={CARD_HEADER_CLASS}>
            <div>
              <h2
                id="desk-password-heading"
                className="m-0 font-[family-name:var(--font-display-serif)] text-[1.12rem] font-normal text-[var(--ink-primary)]"
              >
                修改登录密码
              </h2>
              <p className="m-0 mt-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                仅影响当前登录账号。
              </p>
            </div>
          </div>

          <form
            onSubmit={(event) => void handleChangePassword(event)}
            className="max-w-[440px] space-y-4"
          >
            {passwordSuccess ? (
              <StatusNotice variant="success">{passwordSuccess}</StatusNotice>
            ) : null}
            {passwordError ? <StatusNotice variant="error">{passwordError}</StatusNotice> : null}

            <HairlineInput
              label={p2Copy.desk.currentPasswordLabel}
              type={showPasswords ? "text" : "password"}
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
            />
            <HairlineInput
              label={catalog.pages.auth.newPasswordLabel}
              hint={p2Copy.auth.passwordHint}
              type={showPasswords ? "text" : "password"}
              autoComplete="new-password"
              minLength={8}
              maxLength={200}
              required
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
            />
            <div className="flex flex-wrap items-center gap-3 border-t border-[var(--border-hair)] pt-3">
              <PaperButton type="submit" variant="primary" busy={passwordBusy}>
                {p2Copy.desk.changePasswordSubmit}
              </PaperButton>
              <button
                type="button"
                onClick={() => setShowPasswords((prev) => !prev)}
                className="inline-flex min-h-[40px] ps-tap-44 cursor-pointer items-center gap-1.5 px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              >
                <Icon name={showPasswords ? "eye-off" : "eye"} size={14} />
                {showPasswords ? p2Copy.auth.hidePasswordAria : p2Copy.auth.showPasswordAria}
              </button>
            </div>
          </form>
        </section>
      </div>
    </DeskAdminShell>
  );
}

export function DeskWorksClient({
  actor,
  initialWorks,
}: {
  actor: DeskOverviewData["actor"];
  initialWorks: readonly DeskWorkSummary[];
}) {
  const catalog = useSiteCopy();
  const deskRenewal = useExtraCopy("deskRenewal");
  const p2Copy = useExtraCopy("p2");
  const router = useRouter();
  const works = initialWorks;
  const [filter, setFilter] = useState<VisibilityFilter>("all");
  const [withdrawNotice, setWithdrawNotice] = useState<string | null>(null);
  const [withdrawError, setWithdrawError] = useState<string | null>(null);

  const filteredWorks =
    filter === "all" ? works : works.filter((work) => work.visibility === filter);

  const filterOptions: readonly { readonly key: VisibilityFilter; readonly label: string }[] = [
    { key: "all", label: "全部" },
    { key: "draft", label: p2Copy.desk.visibilityDraft },
    { key: "pending_review", label: p2Copy.desk.visibilityPendingReview },
    { key: "submitted_sealed", label: p2Copy.desk.visibilitySealed },
    { key: "published", label: p2Copy.desk.visibilityPublished },
    { key: "members_only", label: p2Copy.desk.visibilityMembersOnly },
  ];

  async function handleWithdraw(workId: string): Promise<void> {
    setWithdrawNotice(null);
    setWithdrawError(null);

    try {
      const res = await fetch(`/api/desk/works/${encodeURIComponent(workId)}/withdraw`, {
        method: "POST",
      });
      const payload = (await res.json().catch(() => ({}))) as {
        readonly ok?: boolean;
        readonly error?: string;
        readonly version?: number;
        readonly retryAfterSeconds?: number;
      };

      if (!res.ok || !payload.ok) {
        setWithdrawError(
          mapWithdrawError(catalog, p2Copy, payload.error, payload.retryAfterSeconds),
        );
        return;
      }

      setWithdrawNotice(p2Copy.desk.withdrawSuccessNotice);
      router.refresh();
    } catch {
      setWithdrawError(p2Copy.auth.errorNetwork);
    }
  }

  return (
    <DeskAdminShell
      activeSection="works"
      role={actor.role}
      username={actor.username}
      title={deskRenewal.myWorks}
    >
      <section aria-labelledby="desk-works-heading" className={CARD_CLASS}>
        <div className={CARD_HEADER_CLASS}>
          <div>
            <h2
              id="desk-works-heading"
              className="m-0 font-[family-name:var(--font-display-serif)] text-[1.12rem] font-normal text-[var(--ink-primary)]"
            >
              我的作品与草稿
            </h2>
            <p className="m-0 mt-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
              所有笔名下的作品都在这里统一管理。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ArictiaButton href="/desk/editor" leadingGlyph="+">
              {catalog.desk.navNewWork}
            </ArictiaButton>
            <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
              {works.length}
            </span>
          </div>
        </div>

        {withdrawNotice ? (
          <StatusNotice variant="success" className="mb-4">
            {withdrawNotice}
          </StatusNotice>
        ) : null}
        {withdrawError ? (
          <StatusNotice variant="error" className="mb-4">
            {withdrawError}
          </StatusNotice>
        ) : null}

        {works.length === 0 ? (
          <EmptyState
            message={catalog.empty.worksEmpty}
            action={
              <ArictiaButton href="/desk/editor">{p2Copy.desk.worksEmptyAction}</ArictiaButton>
            }
          />
        ) : (
          <>
            <div
              role="tablist"
              aria-label={p2Copy.desk.worksHeading}
              className="mb-3 flex flex-wrap gap-1.5"
            >
              {filterOptions.map((option) => {
                const active = filter === option.key;
                return (
                  <button
                    key={option.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setFilter(option.key)}
                    className={`inline-flex min-h-[36px] ps-tap-44 cursor-pointer items-center border px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium transition-colors duration-[120ms] ${
                      active
                        ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                        : "border-[var(--border-hair)] bg-[var(--bg-panel)] text-[var(--ink-secondary)] hover:border-[var(--border-control)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>

            {filteredWorks.length === 0 ? (
              <EmptyState
                message={catalog.empty.searchFiltered}
                showWatermark={false}
                action={
                  <PaperButton variant="secondary" onClick={() => setFilter("all")}>
                    查看全部
                  </PaperButton>
                }
              />
            ) : (
              <ul className="m-0 grid list-none grid-cols-1 gap-2.5 p-0">
                {filteredWorks.map((work) => {
                  const isReadable =
                    work.visibility === "published" || work.visibility === "members_only";
                  const authorDisplay =
                    work.authorNames.length > 0 ? work.authorNames.join(" · ") : actor.username;
                  return (
                    <li
                      key={work.id}
                      className="border border-[var(--border-hair)] bg-[var(--bg-panel)] p-3.5"
                    >
                      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline gap-2.5">
                            <span className="font-[family-name:var(--font-display-serif)] text-[1.02rem] leading-[1.45] text-[var(--ink-primary)]">
                              {work.title || p2Copy.studio.newWorkTitle}
                            </span>
                            {work.motifTag ? (
                              <span className="font-[family-name:var(--font-marginalia)] text-[0.85rem] text-[var(--ink-muted)]">
                                {work.motifTag}
                              </span>
                            ) : null}
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                            <span className="border border-[var(--border-control)] bg-[var(--bg-sheet)] px-1.5 py-0.5 leading-none">
                              {visibilityLabel(work.visibility, p2Copy)}
                            </span>
                            <span>{authorDisplay}</span>
                            <span className="font-[family-name:var(--font-mono)] tabular-nums text-[var(--ink-muted)]">
                              {work.wordCount.toLocaleString("en-US")} 字
                            </span>
                            <span className="font-[family-name:var(--font-mono)] tabular-nums text-[var(--ink-muted)]">
                              v{work.version}
                            </span>
                          </div>
                          {work.canReleaseBody || work.canRevealBylines ? (
                            <WorkDisclosureActions
                              workSlug={work.slug}
                              version={work.version}
                              canReleaseBody={work.canReleaseBody}
                              canRevealBylines={work.canRevealBylines}
                            />
                          ) : null}
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          {work.isOwner ? (
                            <Link
                              href={`/desk/editor/${encodeURIComponent(work.id)}?byline=1#studio-byline`}
                              className="inline-flex min-h-[38px] ps-tap-44 items-center px-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)] hover:underline"
                            >
                              {p2Copy.desk.claimsBylinedEditAction}
                            </Link>
                          ) : null}
                          {work.isOwner ? (
                            <Link
                              href={`/desk/editor/${encodeURIComponent(work.id)}`}
                              data-tone="core"
                              className="ps-action-btn ps-action-btn--compact min-h-[38px] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium no-underline"
                            >
                              {p2Copy.desk.actionEdit}
                            </Link>
                          ) : null}
                          {isReadable ? (
                            <Link
                              href={`/works/${encodeURIComponent(work.slug)}`}
                              className="inline-flex min-h-[38px] ps-tap-44 items-center px-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)] hover:underline"
                            >
                              阅读
                            </Link>
                          ) : null}
                          {work.canSelfWithdraw ? (
                            <DangerConfirmAction
                              label={p2Copy.desk.actionWithdraw}
                              confirmTitle={p2Copy.desk.withdrawConfirmTitle}
                              confirmDescription={p2Copy.desk.withdrawConfirmDesc}
                              onConfirm={() => handleWithdraw(work.id)}
                            />
                          ) : null}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </section>
    </DeskAdminShell>
  );
}
