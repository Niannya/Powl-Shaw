"use client";

import Link from "next/link";
import { AdminWorkManagementPanel } from "./AdminWorkManagementPanel";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import type { SiteCopyCatalog } from "@powlshaw/contracts";
import { useMemo, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  ArictiaButton,
  DangerConfirmAction,
  EmptyState,
  HairlineInput,
  HairlineSelect,
  Icon,
  IndexTab,
  PaperButton,
  SectionRule,
  StatusNotice,
} from "@/components/primitives";
import { RouteHeadingFocus } from "@/components/primitives/RouteHeadingFocus";
import { DeskAdminShell } from "./DeskAdminShell";
import { formatVisibleDisplayName, GRANT_KEYS, type GrantKey } from "@powlshaw/contracts";
import { formatSiteCopy } from "@/config/site-copy";
import type { EXTENDED_COPY_SOURCES } from "@/config/copy-atlas";
type P2Copy = (typeof EXTENDED_COPY_SOURCES)["p2"];
type AdminDeskCopy = (typeof EXTENDED_COPY_SOURCES)["adminDesk"];
import type {
  AdminPageInfo,
  AdminConsoleData,
  AdminUserRecord,
} from "@/app/(editorial)/desk/_data";

type AdminTabKey = "invites" | "claims" | "users" | "takedown";
type InviteRecord = AdminConsoleData["invites"][number];

interface FeedbackState {
  readonly variant: "success" | "error" | "info";
  readonly message: string;
}

interface UserDraftState {
  readonly role: AdminUserRecord["role"];
  readonly status: AdminUserRecord["status"];
  readonly requirePreReview: boolean;
}

function formatIsoTimestamp(iso: string): string {
  if (!iso) return "";
  return iso.slice(0, 16).replace("T", " ");
}

function resolveAdminApiError(
  catalog: SiteCopyCatalog,
  p2Copy: P2Copy,
  status: number,
  errorCode?: string | undefined,
  retryAfterSeconds?: number | undefined,
): string {
  if (errorCode === "unauthorized" || status === 401) {
    return catalog.errors.unauthorized;
  }
  if (errorCode === "rate_limited" || status === 429) {
    if (typeof retryAfterSeconds === "number" && Number.isFinite(retryAfterSeconds)) {
      return formatSiteCopy(p2Copy.auth.errorRetryAfterTemplate, {
        seconds: Math.max(1, Math.ceil(retryAfterSeconds)),
      });
    }
    return catalog.errors.rateLimited;
  }
  if (errorCode === "author_already_claimed") {
    return p2Copy.desk.claimErrorAlreadyClaimed;
  }
  if (errorCode === "claim_not_pending" || errorCode === "version_conflict" || status === 409) {
    return catalog.errors.versionConflict;
  }
  if (errorCode === "cannot_modify_self") {
    return "不能修改自己的管理员角色或账号状态";
  }
  if (errorCode === "forbidden" || status === 403) {
    return catalog.errors.forbiddenTitle;
  }
  if (errorCode === "not_found" || status === 404) {
    return catalog.errors.notFoundTitle;
  }
  if (
    errorCode === "invalid_input" ||
    errorCode === "invalid_json" ||
    errorCode === "invalid_action" ||
    status === 400
  ) {
    return p2Copy.auth.errorInvalidInput;
  }
  if (
    errorCode === "pending_tags_capacity" ||
    errorCode === "claim_review_failed" ||
    errorCode === "works_write_failed" ||
    status >= 500
  ) {
    return `${catalog.errors.serviceUnavailableTitle}：${catalog.errors.serviceUnavailableDescription}`;
  }
  return catalog.errors.unexpectedErrorDescription;
}

async function readErrorDetails(
  response: Response,
): Promise<{ errorCode?: string | undefined; retryAfterSeconds?: number | undefined }> {
  const headerRetry = response.headers.get("retry-after");
  const parsedHeaderRetry = headerRetry ? Number(headerRetry) : NaN;
  try {
    const payload = (await response.json()) as Record<string, unknown>;
    const errorCode = typeof payload["error"] === "string" ? payload["error"] : undefined;
    const bodyRetry =
      typeof payload["retryAfterSeconds"] === "number" ? payload["retryAfterSeconds"] : NaN;
    const retryAfterSeconds = Number.isFinite(bodyRetry)
      ? bodyRetry
      : Number.isFinite(parsedHeaderRetry)
        ? parsedHeaderRetry
        : undefined;
    return { errorCode, retryAfterSeconds };
  } catch {
    return {
      retryAfterSeconds: Number.isFinite(parsedHeaderRetry) ? parsedHeaderRetry : undefined,
    };
  }
}

// §2.1, §3.6. Show the result count before paging and keep navigation secondary to search.
// Use the desk's UI type, ink tokens and 44px touch targets.
function PageLinks({
  tab,
  info,
  admin,
}: {
  tab: "claims" | "takedown";
  info: AdminPageInfo;
  admin: AdminDeskCopy;
}) {
  if (info.pages < 2) return null;
  function href(page: number) {
    const params = new URLSearchParams({ tab, page: String(page) });
    if (info.query) params.set("q", info.query);
    return "/desk/admin?" + params.toString();
  }
  const navClass =
    "inline-flex min-h-11 items-center justify-center px-2 text-[var(--ink-primary)] underline underline-offset-4";
  return (
    <nav
      aria-label={admin.paging}
      className="flex flex-wrap items-center justify-between gap-2 border-y border-[var(--border-hair)] font-[family-name:var(--font-ui)] text-[0.82rem] font-medium text-[var(--ink-secondary)]"
    >
      {info.page > 1 ? (
        <Link prefetch={false} className={navClass} href={href(info.page - 1)}>
          {admin.previous}
        </Link>
      ) : (
        <span aria-hidden="true" />
      )}
      <span className="tabular-nums">{admin.page(info.page, info.pages)}</span>
      {info.page < info.pages ? (
        <Link prefetch={false} className={navClass} href={href(info.page + 1)}>
          {admin.next}
        </Link>
      ) : (
        <span aria-hidden="true" />
      )}
    </nav>
  );
}

export interface AdminConsoleClientProps {
  readonly initialData: AdminConsoleData;
}

export function AdminConsoleClient({ initialData }: Readonly<AdminConsoleClientProps>) {
  const catalog = useSiteCopy();
  const admin = useExtraCopy("adminDesk");
  const copy = useExtraCopy("deskRenewal");
  const p2Copy = useExtraCopy("p2");

  const router = useRouter();
  const [activeTab, setActiveTab] = useState<AdminTabKey>(initialData.tab);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Tab 1: Invites
  const [invites, setInvites] = useState<readonly InviteRecord[]>(initialData.invites);
  const [batchLabel, setBatchLabel] = useState("");
  const [maxUsesInput, setMaxUsesInput] = useState("1");
  const [expiresDaysInput, setExpiresDaysInput] = useState("");
  const [inviteSubmitting, setInviteSubmitting] = useState(false);
  const [issuedInvite, setIssuedInvite] = useState<{
    readonly code: string;
    readonly maxUses: number;
    readonly expiresAt: string | null;
  } | null>(null);

  // Tab 2: Claims
  const {
    claims: sortedClaims,
    pendingClaims: pendingClaimsCount,
    claimPage,
    workPage,
    works: filteredWorks,
  } = initialData;
  const [busyClaimId, setBusyClaimId] = useState<string | null>(null);

  // Tab 3: Users & Reset Codes
  const [users, setUsers] = useState<readonly AdminUserRecord[]>(initialData.users);
  const [userDrafts, setUserDrafts] = useState<Record<string, UserDraftState>>(() => {
    const initial: Record<string, UserDraftState> = {};
    for (const user of initialData.users) {
      initial[user.id] = {
        role: user.role,
        status: user.status,
        requirePreReview: user.requirePreReview,
      };
    }
    return initial;
  });
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [busyResetUserId, setBusyResetUserId] = useState<string | null>(null);
  const [issuedResetCode, setIssuedResetCode] = useState<{
    readonly username: string;
    readonly code: string;
    readonly expiresAt: string;
  } | null>(null);

  // Tab 4: Work Management
  const [userQuery, setUserQuery] = useState("");

  const filteredUsers = useMemo(() => {
    const query = userQuery.trim().toLowerCase();
    if (!query) return users;
    return users.filter((user) => user.username.toLowerCase().includes(query));
  }, [users, userQuery]);

  const handleCopyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2500);
    } catch {
      setFeedback({ variant: "error", message: catalog.errors.unexpectedErrorDescription });
    }
  };

  const handleSwitchTab = (tab: AdminTabKey) => {
    if (tab !== activeTab) {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", tab);
      const page = tab === "claims" ? claimPage.page : tab === "takedown" ? workPage.page : 1;
      if (page > 1) url.searchParams.set("page", String(page));
      else url.searchParams.delete("page");
      if (tab === "takedown" && workPage.query) url.searchParams.set("q", workPage.query);
      else url.searchParams.delete("q");
      window.history.replaceState(null, "", url);
    }
    setActiveTab(tab);
    setFeedback(null);
  };

  const handleIssueInvite = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (inviteSubmitting) return;

    const trimmedLabel = batchLabel.trim();
    const parsedMaxUses = Number(maxUsesInput.trim());
    const trimmedDays = expiresDaysInput.trim();

    setFeedback(null);
    setInviteSubmitting(true);

    try {
      const days = trimmedDays ? Number(trimmedDays) : null;
      if (
        days !== null &&
        (!Number.isFinite(days) || !Number.isInteger(days) || days < 1 || days > 3650)
      ) {
        setFeedback({ variant: "error", message: p2Copy.auth.errorInvalidInput });
        return;
      }
      const expiresAt = days === null ? null : new Date(Date.now() + days * 86400000).toISOString();
      const response = await fetch("/api/admin/invites", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          batchLabel: trimmedLabel,
          maxUses: parsedMaxUses,
          expiresAt,
        }),
      });

      if (!response.ok) {
        const { errorCode, retryAfterSeconds } = await readErrorDetails(response);
        setFeedback({
          variant: "error",
          message: resolveAdminApiError(
            catalog,
            p2Copy,
            response.status,
            errorCode,
            retryAfterSeconds,
          ),
        });
        return;
      }

      const data = (await response.json()) as {
        code: string;
        id: string;
        maxUses: number;
        expiresAt: string | null;
      };

      const createdRecord: InviteRecord = {
        id: data.id,
        code: data.code,
        batchLabel: trimmedLabel,
        maxUses: data.maxUses,
        usedCount: 0,
        expiresAt: data.expiresAt,
        createdAt: new Date().toISOString(),
      };

      setInvites((prev) => [createdRecord, ...prev]);
      setIssuedInvite({
        code: data.code,
        maxUses: data.maxUses,
        expiresAt: data.expiresAt,
      });
      setBatchLabel("");
      setMaxUsesInput("1");
      setExpiresDaysInput("");
      router.refresh();
    } catch {
      setFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      setInviteSubmitting(false);
    }
  };

  const handleClaimDecision = async (claimId: string, action: "approve" | "reject") => {
    setFeedback(null);
    setBusyClaimId(claimId);
    try {
      const response = await fetch(`/api/admin/claims/${encodeURIComponent(claimId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      });

      if (!response.ok) {
        const { errorCode, retryAfterSeconds } = await readErrorDetails(response);
        setFeedback({
          variant: "error",
          message: resolveAdminApiError(
            catalog,
            p2Copy,
            response.status,
            errorCode,
            retryAfterSeconds,
          ),
        });
        return;
      }

      const data = (await response.json()) as {
        authorSlug: string;
        affectedUserIds: string[];
        cacheTags: string[];
      };

      setFeedback({
        variant: "success",
        message: `${action === "approve" ? p2Copy.desk.claimStatusApproved : p2Copy.desk.claimStatusRejected}（${data.authorSlug}）`,
      });
      router.refresh();
    } catch {
      setFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      setBusyClaimId(null);
    }
  };

  const updateUserDraft = (userId: string, patch: Partial<UserDraftState>) => {
    setUserDrafts((prev) => {
      const existing = prev[userId];
      const fallbackUser = users.find((item) => item.id === userId);
      const current: UserDraftState = existing ?? {
        role: fallbackUser?.role ?? "member",
        status: fallbackUser?.status ?? "active",
        requirePreReview: fallbackUser?.requirePreReview ?? false,
      };
      return {
        ...prev,
        [userId]: { ...current, ...patch },
      };
    });
  };

  async function saveGrant(user: AdminUserRecord, key: GrantKey, enabled: boolean) {
    setBusyUserId(user.id);
    try {
      const res = await fetch("/api/admin/management/grants", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId: user.id, key, enabled }),
      });
      if (!res.ok) {
        setFeedback({
          variant: "error",
          message:
            res.status === 403
              ? catalog.errors.forbiddenTitle
              : catalog.errors.unexpectedErrorDescription,
        });
        return;
      }
      setUsers((prev) =>
        prev.map((row) =>
          row.id !== user.id
            ? row
            : {
                ...row,
                grants: [
                  ...new Set(enabled ? [...row.grants, key] : row.grants.filter((k) => k !== key)),
                ],
              },
        ),
      );
      setFeedback({ variant: "success", message: copy.grantSaved });
    } catch {
      setFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      setBusyUserId(null);
    }
  }
  const handleSaveUserStatus = async (userId: string) => {
    const draft = userDrafts[userId];
    if (!draft) return;
    if (userId === initialData.actor.id && draft.status !== "active") {
      setFeedback({ variant: "error", message: catalog.errors.forbiddenDescription });
      return;
    }

    setFeedback(null);
    setBusyUserId(userId);
    try {
      const response = await fetch(`/api/admin/users/${encodeURIComponent(userId)}/status`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          status: draft.status,
          requirePreReview: draft.requirePreReview,
        }),
      });

      if (!response.ok) {
        const { errorCode, retryAfterSeconds } = await readErrorDetails(response);
        setFeedback({
          variant: "error",
          message: resolveAdminApiError(
            catalog,
            p2Copy,
            response.status,
            errorCode,
            retryAfterSeconds,
          ),
        });
        return;
      }

      setUsers((prev) =>
        prev.map((item) =>
          item.id === userId
            ? {
                ...item,
                status: draft.status,
                requirePreReview: draft.requirePreReview,
              }
            : item,
        ),
      );
      const targetUser = users.find((item) => item.id === userId);
      setFeedback({
        variant: "success",
        message: `${p2Copy.admin.userSaveStatusAction}${targetUser ? ` · ${targetUser.username}` : ""}`,
      });
      router.refresh();
    } catch {
      setFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      setBusyUserId(null);
    }
  };

  const handleIssueResetCode = async (user: AdminUserRecord) => {
    setFeedback(null);
    setBusyResetUserId(user.id);
    try {
      const response = await fetch(`/api/admin/users/${encodeURIComponent(user.id)}/reset-code`, {
        method: "POST",
      });

      if (!response.ok) {
        const { errorCode, retryAfterSeconds } = await readErrorDetails(response);
        setFeedback({
          variant: "error",
          message: resolveAdminApiError(
            catalog,
            p2Copy,
            response.status,
            errorCode,
            retryAfterSeconds,
          ),
        });
        return;
      }

      const data = (await response.json()) as {
        ok: true;
        code: string;
        expiresAt: string;
      };

      setIssuedResetCode({
        username: user.username,
        code: data.code,
        expiresAt: data.expiresAt,
      });
    } catch {
      setFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      setBusyResetUserId(null);
    }
  };

  return (
    <DeskAdminShell
      activeSection="admin"
      role={initialData.actor.role}
      username={initialData.actor.username}
      title={catalog.desk.admin.title}
    >
      <RouteHeadingFocus targetId="desk-shell-heading" />

      <section className="min-w-0 space-y-5">
        <div
          role="tablist"
          aria-label={catalog.desk.admin.title}
          className="grid grid-cols-2 border-b border-[var(--border-hair)] sm:flex sm:flex-wrap sm:gap-x-3 [&>button]:justify-center [&>button]:whitespace-nowrap [&>button]:px-1 sm:[&>button]:px-2.5"
        >
          {initialData.members && (
            <>
              <IndexTab
                active={activeTab === "invites"}
                count={invites.length}
                onClick={() => handleSwitchTab("invites")}
              >
                {"邀请码"}
              </IndexTab>
              <IndexTab
                active={activeTab === "claims"}
                count={pendingClaimsCount}
                onClick={() => handleSwitchTab("claims")}
              >
                {catalog.desk.admin.claimsApprovalHeading}
              </IndexTab>
              <IndexTab
                active={activeTab === "users"}
                count={users.length}
                onClick={() => handleSwitchTab("users")}
              >
                {copy.title}
              </IndexTab>
            </>
          )}
          {initialData.moderation && (
            <IndexTab
              active={activeTab === "takedown"}
              count={workPage.total}
              onClick={() => handleSwitchTab("takedown")}
            >
              {"作品管理"}
            </IndexTab>
          )}
        </div>

        {feedback ? (
          <StatusNotice variant={feedback.variant} className="mb-6">
            {feedback.message}
          </StatusNotice>
        ) : null}

        {activeTab === "invites" ? (
          <div role="tabpanel" aria-label={"邀请码"}>
            <SectionRule eyebrow={catalog.desk.admin.invitesHeading} spacingTop="none" />

            <form
              onSubmit={(event) => void handleIssueInvite(event)}
              className="mt-5 grid grid-cols-1 gap-5 sm:grid-cols-3 sm:items-end"
            >
              <HairlineInput
                label={p2Copy.admin.inviteBatchLabel}
                placeholder={p2Copy.admin.inviteBatchPlaceholder}
                maxLength={64}
                required
                value={batchLabel}
                onChange={(e) => setBatchLabel(e.target.value)}
              />
              <HairlineInput
                label={p2Copy.admin.inviteMaxUsesLabel}
                type="number"
                min={1}
                max={500}
                required
                value={maxUsesInput}
                onChange={(e) => setMaxUsesInput(e.target.value)}
                className="font-[family-name:var(--font-mono)]"
              />
              <HairlineInput
                label={p2Copy.admin.inviteExpiresDaysLabel}
                type="number"
                min={1}
                max={3650}
                value={expiresDaysInput}
                onChange={(e) => setExpiresDaysInput(e.target.value)}
                className="font-[family-name:var(--font-mono)]"
              />
              <div className="sm:col-span-3">
                <ArictiaButton type="submit" tone="zone" disabled={inviteSubmitting}>
                  {inviteSubmitting
                    ? catalog.chrome.status.loadingDelayed
                    : p2Copy.admin.inviteIssueSubmit}
                </ArictiaButton>
              </div>
            </form>

            {issuedInvite ? (
              <div className="mt-6 border border-[var(--border-control)] bg-[var(--bg-whisper)] p-4">
                <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
                  {p2Copy.admin.inviteIssuedBanner}
                </p>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <code className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-3 py-1.5 font-[family-name:var(--font-mono)] text-[0.95rem] tracking-[0.06em] text-[var(--ink-primary)]">
                      {issuedInvite.code}
                    </code>
                    <span className="font-[family-name:var(--font-mono)] text-[0.8rem] text-[var(--ink-secondary)]">
                      {issuedInvite.maxUses}
                    </span>
                    {issuedInvite.expiresAt ? (
                      <span className="font-[family-name:var(--font-mono)] text-[0.8rem] text-[var(--ink-muted)]">
                        {formatIsoTimestamp(issuedInvite.expiresAt)}
                      </span>
                    ) : null}
                  </div>
                  <PaperButton
                    variant="secondary"
                    onClick={() => void handleCopyText(issuedInvite.code, "invite")}
                  >
                    <Icon name="copy" size={14} className="mr-1.5" />
                    {copiedKey === "invite"
                      ? p2Copy.admin.inviteCopiedNotice
                      : p2Copy.admin.inviteCopyAction}
                  </PaperButton>
                </div>
              </div>
            ) : null}

            <SectionRule eyebrow={p2Copy.admin.inviteListHeading} />

            <div className="mt-4">
              {invites.length === 0 ? (
                <EmptyState message={catalog.empty.inviteListEmpty} />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="border-b border-[var(--border-hair)] font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                        <th className="py-2.5 pr-4 font-medium whitespace-nowrap">
                          {catalog.pages.auth.inviteCodeLabel}
                        </th>
                        <th className="py-2.5 pr-4 font-medium whitespace-nowrap">
                          {p2Copy.admin.inviteBatchLabel}
                        </th>
                        <th className="py-2.5 pr-4 font-medium whitespace-nowrap">
                          {p2Copy.admin.inviteMaxUsesLabel}
                        </th>
                        <th className="py-2.5 pr-4 font-medium whitespace-nowrap">创建时间</th>
                        <th className="py-2.5 font-medium whitespace-nowrap">过期时间</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-hair)] text-[0.88rem]">
                      {invites.map((invite) => (
                        <tr key={invite.id}>
                          <td className="py-3 pr-4 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <span className="font-[family-name:var(--font-mono)] text-[0.82rem] text-[var(--ink-primary)]">
                                {invite.code}
                              </span>
                              <button
                                type="button"
                                aria-label={p2Copy.admin.inviteCopyAction}
                                onClick={() => void handleCopyText(invite.code, invite.id)}
                                className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                              >
                                <Icon name={copiedKey === invite.id ? "check" : "copy"} size={14} />
                              </button>
                            </div>
                          </td>
                          <td className="py-3 pr-4 font-[family-name:var(--font-ui)] text-[0.85rem] text-[var(--ink-secondary)]">
                            {invite.batchLabel}
                          </td>
                          <td className="py-3 pr-4 font-[family-name:var(--font-mono)] text-[0.82rem] tabular-nums whitespace-nowrap text-[var(--ink-secondary)]">
                            {invite.usedCount}/{invite.maxUses}
                          </td>
                          <td className="py-3 pr-4 font-[family-name:var(--font-mono)] text-[0.8rem] whitespace-nowrap text-[var(--ink-muted)]">
                            {formatIsoTimestamp(invite.createdAt)}
                          </td>
                          <td className="py-3 font-[family-name:var(--font-mono)] text-[0.8rem] whitespace-nowrap text-[var(--ink-muted)]">
                            {invite.expiresAt ? formatIsoTimestamp(invite.expiresAt) : "长期有效"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        ) : null}

        {activeTab === "claims" ? (
          <div role="tabpanel" aria-label={catalog.desk.admin.claimsApprovalHeading}>
            <SectionRule eyebrow={catalog.desk.admin.claimsApprovalHeading} spacingTop="none" />

            <div className="mt-5">
              <PageLinks tab="claims" info={claimPage} admin={admin} />
              {sortedClaims.length === 0 ? (
                <EmptyState message="当前没有待处理的作品认领申请。" />
              ) : (
                <>
                  {pendingClaimsCount === 0 ? (
                    <StatusNotice variant="info" className="mb-4">
                      当前没有待处理的作品认领申请。
                    </StatusNotice>
                  ) : null}
                  <ul className="m-0 divide-y divide-[var(--border-hair)] p-0 list-none">
                    {sortedClaims.map((claim) => {
                      const statusLabel =
                        claim.status === "approved"
                          ? p2Copy.desk.claimStatusApproved
                          : claim.status === "rejected"
                            ? p2Copy.desk.claimStatusRejected
                            : p2Copy.desk.claimStatusPending;
                      return (
                        <li key={claim.id} className="py-4">
                          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                            <div className="min-w-0 flex-1 space-y-2">
                              <div className="flex flex-wrap items-center gap-2.5">
                                <span className="font-[family-name:var(--font-display-serif)] text-[1.05rem] text-[var(--ink-primary)]">
                                  {claim.authorDisplayName}
                                </span>
                                <span className="font-[family-name:var(--font-mono)] text-[0.78rem] text-[var(--ink-muted)]">
                                  {claim.authorSlug}
                                </span>
                                <span
                                  className={`border px-2 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium ${
                                    claim.status === "pending"
                                      ? "border-[var(--ink-primary)] text-[var(--ink-primary)]"
                                      : "border-[var(--border-hair)] text-[var(--ink-muted)]"
                                  }`}
                                >
                                  {statusLabel}
                                </span>
                                <span className="border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-2 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                                  申请笔名：
                                  {formatVisibleDisplayName(
                                    claim.preferredPenName?.trim() || claim.authorDisplayName,
                                  )}
                                </span>
                              </div>

                              <div className="flex flex-wrap items-center gap-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                                <span>
                                  {catalog.pages.auth.usernameLabel}：{claim.applicantUsername}
                                </span>
                                <span className="font-[family-name:var(--font-mono)] text-[0.78rem] text-[var(--ink-muted)]">
                                  {formatIsoTimestamp(claim.createdAt)}
                                </span>
                              </div>

                              {claim.workTitles.length > 0 && (
                                <p>
                                  {copy.works} · {claim.workTitles.join("、")}
                                </p>
                              )}
                              {claim.own && claim.status === "pending" && <p>{copy.selfClaim}</p>}
                              <p className="m-0 whitespace-pre-wrap break-words bg-[var(--bg-whisper)] px-3.5 py-2.5 font-[family-name:var(--font-body-serif)] text-[0.92rem] leading-[1.7] text-[var(--ink-secondary)]">
                                {claim.proofNote.trim() || "未填写核验说明"}
                              </p>
                            </div>

                            {claim.status === "pending" && !claim.own ? (
                              <div className="flex flex-wrap items-center gap-2">
                                <DangerConfirmAction
                                  label="核准"
                                  confirmTitle="确认核准作品认领？"
                                  confirmDescription={
                                    <>
                                      <p className="m-0">
                                        核准后，所选历史作品将归入申请人的账号与笔名之下。
                                      </p>
                                      <p className="m-0 mt-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
                                        {claim.applicantUsername} →{" "}
                                        {formatVisibleDisplayName(
                                          claim.preferredPenName?.trim() || claim.authorDisplayName,
                                        )}{" "}
                                        (
                                        <span className="font-[family-name:var(--font-mono)]">
                                          {claim.authorSlug}
                                        </span>
                                        )
                                      </p>
                                    </>
                                  }
                                  disabled={busyClaimId === claim.id}
                                  onConfirm={() => handleClaimDecision(claim.id, "approve")}
                                />
                                <DangerConfirmAction
                                  label="驳回"
                                  confirmTitle="确认驳回此认领申请？"
                                  confirmDescription={
                                    <>
                                      <p className="m-0">
                                        驳回后会通知申请人，作品保持未认领状态。
                                      </p>
                                      <p className="m-0 mt-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
                                        {claim.applicantUsername} →{" "}
                                        {formatVisibleDisplayName(
                                          claim.preferredPenName?.trim() || claim.authorDisplayName,
                                        )}
                                      </p>
                                    </>
                                  }
                                  disabled={busyClaimId === claim.id}
                                  onConfirm={() => handleClaimDecision(claim.id, "reject")}
                                />
                              </div>
                            ) : null}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </div>
          </div>
        ) : null}

        {activeTab === "users" ? (
          <div role="tabpanel" aria-label={copy.title}>
            <SectionRule eyebrow={catalog.desk.admin.usersHeading} spacingTop="none" />
            {initialData.actor.role === "admin" && (
              <p className="mt-3 font-[family-name:var(--font-ui)] text-sm text-[var(--ink-secondary)]">
                {admin.grantHint}
              </p>
            )}

            {issuedResetCode ? (
              <div className="mt-5 border border-[var(--border-control)] bg-[var(--bg-whisper)] p-4">
                <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
                  {p2Copy.admin.userResetCodeIssuedBanner}
                </p>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-[family-name:var(--font-ui)] text-[0.85rem] font-medium text-[var(--ink-secondary)]">
                      {issuedResetCode.username}
                    </span>
                    <code className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-3 py-1.5 font-[family-name:var(--font-mono)] text-[0.95rem] tracking-[0.06em] text-[var(--ink-primary)]">
                      {issuedResetCode.code}
                    </code>
                    <span className="font-[family-name:var(--font-mono)] text-[0.8rem] text-[var(--ink-muted)]">
                      {formatIsoTimestamp(issuedResetCode.expiresAt)}
                    </span>
                  </div>
                  <PaperButton
                    variant="secondary"
                    onClick={() => void handleCopyText(issuedResetCode.code, "reset-code")}
                  >
                    <Icon name="copy" size={14} className="mr-1.5" />
                    {copiedKey === "reset-code"
                      ? p2Copy.admin.inviteCopiedNotice
                      : p2Copy.admin.inviteCopyAction}
                  </PaperButton>
                </div>
              </div>
            ) : null}

            <div className="mt-5 max-w-[320px]">
              <HairlineInput
                label="搜索成员"
                placeholder="按账号关键词筛选"
                value={userQuery}
                onChange={(e) => setUserQuery(e.target.value)}
              />
            </div>

            <div className="mt-4">
              {filteredUsers.length === 0 ? (
                <EmptyState
                  message={
                    userQuery.trim()
                      ? formatSiteCopy(catalog.empty.searchNoResultsTemplate, {
                          query: userQuery.trim(),
                        })
                      : catalog.empty.usersEmpty
                  }
                />
              ) : (
                <ul className="m-0 divide-y divide-[var(--border-hair)] p-0 list-none">
                  {filteredUsers.map((user) => {
                    const draft = userDrafts[user.id] ?? {
                      role: user.role,
                      status: user.status,
                      requirePreReview: user.requirePreReview,
                    };
                    const isSelf = user.id === initialData.actor.id || user.role === "admin";
                    const isDirty =
                      draft.status !== user.status ||
                      draft.requirePreReview !== user.requirePreReview;
                    const isSaving = busyUserId === user.id;
                    const isResetting = busyResetUserId === user.id;

                    return (
                      <li key={user.id} className="py-5">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2.5">
                            <span className="font-[family-name:var(--font-ui)] text-[0.95rem] font-medium text-[var(--ink-primary)]">
                              {user.username}
                            </span>
                            {isSelf ? (
                              <span className="border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-2 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                                {copy.admin}
                              </span>
                            ) : null}
                          </div>
                          <span className="font-[family-name:var(--font-mono)] text-[0.78rem] text-[var(--ink-muted)]">
                            {formatIsoTimestamp(user.createdAt)}
                          </span>
                        </div>

                        <div className="mt-3 grid grid-cols-1 gap-x-5 gap-y-2 sm:grid-cols-2 sm:items-end">
                          {initialData.actor.role === "admin" && user.role !== "admin" && (
                            <fieldset
                              className="flex min-w-0 flex-wrap gap-x-4 border-y border-[var(--border-hair)] sm:col-span-full"
                              disabled={busyUserId !== null}
                            >
                              <legend className="sr-only">
                                {user.username} · {copy.title}
                              </legend>
                              {GRANT_KEYS.map((key) => (
                                <label
                                  key={key}
                                  className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 font-[family-name:var(--font-ui)] text-sm font-medium"
                                >
                                  <input
                                    type="checkbox"
                                    className="size-4 accent-[var(--ink-primary)]"
                                    checked={user.grants.includes(key)}
                                    onChange={(e) => void saveGrant(user, key, e.target.checked)}
                                  />
                                  {copy.grants[key]}
                                </label>
                              ))}
                            </fieldset>
                          )}

                          <HairlineSelect
                            label="账号状态"
                            value={draft.status}
                            disabled={isSaving || isSelf}
                            onChange={(e) =>
                              updateUserDraft(user.id, {
                                status: e.target.value as AdminUserRecord["status"],
                              })
                            }
                          >
                            <option value="active">{p2Copy.admin.userStatusActive}</option>
                            <option value="suspended" disabled={isSelf}>
                              {p2Copy.admin.userStatusSuspended}
                            </option>
                            <option value="deactivated" disabled={isSelf}>
                              {p2Copy.admin.userStatusDeactivated}
                            </option>
                          </HairlineSelect>

                          <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
                            <input
                              type="checkbox"
                              checked={draft.requirePreReview}
                              disabled={isSaving || draft.status === "deactivated"}
                              onChange={(e) =>
                                updateUserDraft(user.id, { requirePreReview: e.target.checked })
                              }
                              className="h-4 w-4 accent-[var(--ink-primary)]"
                            />
                            <span>{p2Copy.admin.userRequirePreReviewLabel}</span>
                          </label>
                        </div>

                        <div className="mt-3 flex flex-wrap items-center gap-3">
                          {draft.status === "deactivated" ? (
                            <DangerConfirmAction
                              label={p2Copy.admin.userSaveStatusAction}
                              confirmTitle={p2Copy.admin.userDeactivateConfirmTitle}
                              confirmDescription={
                                <>
                                  <p className="m-0">{p2Copy.admin.userDeactivateConfirmDesc}</p>
                                  <p className="m-0 mt-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
                                    {catalog.pages.auth.usernameLabel}：{user.username}
                                  </p>
                                </>
                              }
                              disabled={isSelf || isSaving || !isDirty}
                              onConfirm={() => handleSaveUserStatus(user.id)}
                            />
                          ) : (
                            <PaperButton
                              variant="primary"
                              busy={isSaving}
                              disabled={!isDirty || (isSelf && draft.status !== "active")}
                              onClick={() => void handleSaveUserStatus(user.id)}
                            >
                              {p2Copy.admin.userSaveStatusAction}
                            </PaperButton>
                          )}

                          <PaperButton
                            variant="secondary"
                            busy={isResetting}
                            disabled={
                              user.status === "deactivated" || (user.role === "admin" && !isSelf)
                            }
                            onClick={() => void handleIssueResetCode(user)}
                          >
                            <Icon name="key-round" size={14} className="mr-1.5" />
                            {catalog.desk.admin.issueResetTokenAction}
                          </PaperButton>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        ) : null}

        {activeTab === "takedown" ? (
          <AdminWorkManagementPanel
            works={filteredWorks}
            workPage={workPage}
            assignableUsers={initialData.assignableUsers}
            canAssignAuthors={initialData.members}
            pagingTop={<PageLinks tab="takedown" info={workPage} admin={admin} />}
            pagingBottom={<PageLinks tab="takedown" info={workPage} admin={admin} />}
            takedownNotice={catalog.desk.admin.workTakedownConfirmNotice}
            worksEmptyMessage={catalog.empty.worksEmpty}
            takedownActionLabel={catalog.desk.admin.workTakedownAction}
            onFeedback={setFeedback}
          />
        ) : null}
      </section>
    </DeskAdminShell>
  );
}
