"use client";

/**
 * Refactoring UI Constraint Brief (`AdminWorkManagementPanel`):
 * - Primary content: Searchable work index with clear title, visibility, author/account binding summary.
 * - Secondary content: Per-work action strip (`查看`, `编辑正文`, `作者与认领`, `下架`) + expandable author-binding & claim-rollback drawer.
 * - Tertiary content: Direct slug quick-takedown collapsed under `<details>`, pagination controls, timestamps.
 * - Tokens: `--bg-sheet`, `--bg-whisper`, `--bg-panel`, `--ink-primary/secondary/muted`, `--border-hair`, `--border-control`, `--accent-vermilion-ink`.
 */
import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import Form from "next/form";
import { useRouter } from "next/navigation";
import {
  DangerConfirmAction,
  EmptyState,
  HairlineInput,
  HairlineSelect,
  Icon,
  PaperButton,
  StatusNotice,
} from "@/components/primitives";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import type {
  AdminAssignableUser,
  AdminPageInfo,
  AdminWorkCreditRecord,
  AdminWorkRecord,
} from "@/app/(editorial)/desk/_data";

export interface AdminWorkManagementPanelProps {
  readonly works: readonly AdminWorkRecord[];
  readonly workPage: AdminPageInfo;
  readonly assignableUsers: readonly AdminAssignableUser[];
  readonly canAssignAuthors?: boolean;
  readonly pagingTop: ReactNode;
  readonly pagingBottom: ReactNode;
  readonly takedownNotice: string;
  readonly worksEmptyMessage: string;
  readonly takedownActionLabel: string;
  readonly onFeedback: (
    feedback: { variant: "success" | "error" | "info"; message: string } | null,
  ) => void;
}

function formatIsoTimestamp(iso: string): string {
  if (!iso) return "";
  return iso.slice(0, 16).replace("T", " ");
}

function mapAuthorApiError(code: string | undefined, status: number): string {
  switch (code) {
    case "already_unclaimed":
      return "该署名目前本来就是未认领状态。";
    case "already_claimed":
      return "该署名已关联账号，请先解除关联或直接改绑。";
    case "duplicate_credit":
      return "该笔名已经在这篇作品的署名列表中，无法重复绑定。";
    case "self_assign_forbidden":
      return "不可将未认领作品直接指派给自己，请通过认领申请由其他管理员复核。";
    case "forbidden":
      return "无权修改该作品（盲审未揭名作品、草稿或权限不足）。";
    case "not_found":
      return "未找到对应的作品、署名或目标账号。";
    case "invalid_input":
      return "输入内容不合法（笔名需为 1–24 字）。";
    default:
      return status === 401 ? "登录已过期，请重新登录。" : "操作失败，请稍后重试。";
  }
}

interface CreditControlRowProps {
  readonly work: AdminWorkRecord;
  readonly credit: AdminWorkCreditRecord;
  readonly assignableUsers: readonly AdminAssignableUser[];
  readonly canAssignAuthors: boolean;
  readonly busy: boolean;
  readonly onStartBusy: () => void;
  readonly onEndBusy: () => void;
  readonly onSuccess: (message: string) => void;
  readonly onError: (message: string) => void;
}

function CreditControlRow({
  work,
  credit,
  assignableUsers,
  canAssignAuthors,
  busy,
  onStartBusy,
  onEndBusy,
  onSuccess,
  onError,
}: Readonly<CreditControlRowProps>) {
  const p2Copy = useExtraCopy("p2");
  const [mode, setMode] = useState<"idle" | "rename" | "assign" | "unbind">("idle");
  const [displayNameInput, setDisplayNameInput] = useState(credit.displayName);
  const [unbindNameInput, setUnbindNameInput] = useState("");
  const [userFilter, setUserFilter] = useState("");
  const [selectedUserId, setSelectedUserId] = useState(assignableUsers[0]?.id ?? "");
  const [selectedPenMode, setSelectedPenMode] = useState<string>("__auto__");
  const [customPenName, setCustomPenName] = useState("");

  const filteredUsers = useMemo(() => {
    const q = userFilter.trim().toLowerCase();
    if (!q) return assignableUsers;
    return assignableUsers.filter(
      (u) =>
        u.username.toLowerCase().includes(q) ||
        u.nickname.toLowerCase().includes(q) ||
        u.penNames.some((p) => p.displayName.toLowerCase().includes(q)),
    );
  }, [assignableUsers, userFilter]);

  const effectiveUserId = filteredUsers.some((u) => u.id === selectedUserId)
    ? selectedUserId
    : (filteredUsers[0]?.id ?? "");
  const chosenUser = assignableUsers.find((u) => u.id === effectiveUserId) ?? null;

  const submitAuthorMutation = async (payload: Record<string, unknown>, successMessage: string) => {
    onStartBusy();
    try {
      const res = await fetch(`/api/admin/works/${encodeURIComponent(work.slug)}/authors`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        onError(mapAuthorApiError(err.error, res.status));
        return;
      }
      setMode("idle");
      onSuccess(successMessage);
    } catch {
      onError(p2Copy.auth.errorNetwork);
    } finally {
      onEndBusy();
    }
  };

  return (
    <li className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-[family-name:var(--font-display-serif)] text-[0.98rem] text-[var(--ink-primary)]">
            {credit.displayName}
          </span>
          <span className="border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
            {credit.role === "owner" ? "主作者" : "合著者"}
          </span>
          {!credit.isRevealed ? (
            <span className="border border-[var(--accent-vermilion)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]">
              盲审未揭名
            </span>
          ) : credit.claimedByUserId ? (
            <span className="border border-[var(--border-control)] bg-[var(--bg-whisper)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
              已关联账号：{credit.claimedUsername ?? credit.claimedByUserId}
            </span>
          ) : (
            <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
              未认领{credit.isClaimable ? " · 可认领" : ""}
            </span>
          )}
        </div>

        {credit.isRevealed ? (
          <div className="flex flex-wrap items-center gap-2">
            {credit.claimedByUserId ? (
              canAssignAuthors ? (
                <>
                  <PaperButton
                    variant="secondary"
                    disabled={busy}
                    onClick={() => setMode((m) => (m === "unbind" ? "idle" : "unbind"))}
                  >
                    解除关联 / 回退认领
                  </PaperButton>
                  <PaperButton
                    variant="secondary"
                    disabled={busy}
                    onClick={() => setMode((m) => (m === "assign" ? "idle" : "assign"))}
                  >
                    改绑账号
                  </PaperButton>
                </>
              ) : null
            ) : (
              <>
                <PaperButton
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setDisplayNameInput(credit.displayName);
                    setMode((m) => (m === "rename" ? "idle" : "rename"));
                  }}
                >
                  修改署名
                </PaperButton>
                {canAssignAuthors ? (
                  <PaperButton
                    variant="secondary"
                    disabled={busy}
                    onClick={() => setMode((m) => (m === "assign" ? "idle" : "assign"))}
                  >
                    绑定到账号
                  </PaperButton>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </div>

      {mode === "unbind" && credit.claimedByUserId ? (
        <div className="mt-3 space-y-3 border-t border-[var(--border-hair)] pt-3">
          <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
            解除后，《{work.title}》将与账号「{credit.claimedUsername}
            」断开关联并恢复为可认领状态；若原认领记录保留有历史笔名，留空将优先还原历史署名。
          </p>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <HairlineInput
              label="恢复后的未认领署名（选填）"
              placeholder="留空则恢复历史原署名"
              maxLength={24}
              value={unbindNameInput}
              onChange={(e) => setUnbindNameInput(e.target.value)}
              containerClassName="flex-1"
            />
            <div className="flex items-center gap-2">
              <PaperButton variant="secondary" disabled={busy} onClick={() => setMode("idle")}>
                取消
              </PaperButton>
              <DangerConfirmAction
                label="确认解除关联"
                confirmTitle={`确认解除《${work.title}》与 ${credit.claimedUsername ?? "该账号"} 的关联？`}
                confirmDescription="该作品会从原账号主页移除并重新开放历史作品认领，不影响原账号的其他作品。"
                disabled={busy}
                onConfirm={() =>
                  submitAuthorMutation(
                    {
                      action: "unbind",
                      creditId: credit.creditId,
                      ...(unbindNameInput.trim() ? { displayName: unbindNameInput.trim() } : {}),
                    },
                    `已解除《${work.title}》与账号「${credit.claimedUsername ?? ""}」的关联，现恢复为可认领状态。`,
                  )
                }
              />
            </div>
          </div>
        </div>
      ) : null}

      {mode === "rename" && !credit.claimedByUserId ? (
        <div className="mt-3 flex flex-col gap-3 border-t border-[var(--border-hair)] pt-3 sm:flex-row sm:items-end">
          <HairlineInput
            label="未认领署名（1–24 字）"
            maxLength={24}
            value={displayNameInput}
            onChange={(e) => setDisplayNameInput(e.target.value)}
            containerClassName="flex-1"
          />
          <div className="flex items-center gap-2">
            <PaperButton variant="secondary" disabled={busy} onClick={() => setMode("idle")}>
              取消
            </PaperButton>
            <PaperButton
              variant="primary"
              busy={busy}
              disabled={!displayNameInput.trim()}
              onClick={() =>
                void submitAuthorMutation(
                  {
                    action: "rename_unclaimed",
                    creditId: credit.creditId,
                    displayName: displayNameInput.trim(),
                  },
                  `已将《${work.title}》的未认领署名修改为「${displayNameInput.trim()}」。`,
                )
              }
            >
              保存署名
            </PaperButton>
          </div>
        </div>
      ) : null}

      {mode === "assign" ? (
        <div className="mt-3 space-y-3 border-t border-[var(--border-hair)] pt-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <HairlineInput
              label="筛选目标账号"
              placeholder="按用户名、昵称或笔名筛选"
              value={userFilter}
              onChange={(e) => setUserFilter(e.target.value)}
            />
            <HairlineSelect
              label="选择账号"
              value={effectiveUserId}
              onChange={(e) => {
                setSelectedUserId(e.target.value);
                setSelectedPenMode("__auto__");
              }}
            >
              {filteredUsers.length === 0 ? (
                <option value="">无匹配账号</option>
              ) : (
                filteredUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.username}
                    {u.nickname && u.nickname !== u.username ? `（${u.nickname}）` : ""}
                  </option>
                ))
              )}
            </HairlineSelect>
          </div>

          {chosenUser ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <HairlineSelect
                label="归属笔名"
                value={selectedPenMode}
                onChange={(e) => setSelectedPenMode(e.target.value)}
              >
                <option value="__auto__">自动使用该账号默认笔名</option>
                {chosenUser.penNames.map((pen) => (
                  <option key={pen.slug} value={pen.displayName}>
                    已有笔名：{pen.displayName}
                  </option>
                ))}
                <option value="__custom__">新建 / 指定笔名…</option>
              </HairlineSelect>

              {selectedPenMode === "__custom__" ? (
                <HairlineInput
                  label="指定笔名（1–24 字）"
                  maxLength={24}
                  placeholder="输入要归属的笔名"
                  value={customPenName}
                  onChange={(e) => setCustomPenName(e.target.value)}
                />
              ) : null}
            </div>
          ) : null}

          <div className="flex items-center justify-end gap-2">
            <PaperButton variant="secondary" disabled={busy} onClick={() => setMode("idle")}>
              取消
            </PaperButton>
            <PaperButton
              variant="primary"
              busy={busy}
              disabled={
                !effectiveUserId || (selectedPenMode === "__custom__" && !customPenName.trim())
              }
              onClick={() => {
                const penName =
                  selectedPenMode === "__custom__"
                    ? customPenName.trim()
                    : selectedPenMode === "__auto__"
                      ? null
                      : selectedPenMode;
                void submitAuthorMutation(
                  {
                    action: "assign_user",
                    creditId: credit.creditId,
                    targetUserId: effectiveUserId,
                    ...(penName ? { penName } : {}),
                  },
                  `已将《${work.title}》关联至账号「${chosenUser?.username ?? ""}」。`,
                );
              }}
            >
              确认绑定
            </PaperButton>
          </div>
        </div>
      ) : null}
    </li>
  );
}

export function AdminWorkManagementPanel({
  works,
  workPage,
  assignableUsers,
  canAssignAuthors = true,
  pagingTop,
  pagingBottom,
  takedownNotice,
  worksEmptyMessage,
  takedownActionLabel,
  onFeedback,
}: Readonly<AdminWorkManagementPanelProps>) {
  const admin = useExtraCopy("adminDesk");
  const formCopy = useExtraCopy("forms");
  const p2Copy = useExtraCopy("p2");
  const router = useRouter();
  const [expandedSlug, setExpandedSlug] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [manualTakedownSlug, setManualTakedownSlug] = useState("");

  const runTakedown = async (slug: string) => {
    const trimmed = slug.trim();
    if (!trimmed) return;
    onFeedback(null);
    setBusyKey(`takedown:${trimmed}`);
    try {
      const response = await fetch(`/api/admin/works/${encodeURIComponent(trimmed)}/take-down`, {
        method: "POST",
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        onFeedback({
          variant: "error",
          message:
            err.error === "not_found"
              ? "未找到该路径对应的作品。"
              : err.error === "forbidden"
                ? "当前权限不足，无法下架。"
                : "下架失败，请稍后重试。",
        });
        return;
      }
      setManualTakedownSlug("");
      onFeedback({ variant: "success", message: `作品已下架（${trimmed}）。` });
      router.refresh();
    } catch {
      onFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      setBusyKey(null);
    }
  };

  const trimmedManualSlug = manualTakedownSlug.trim();

  return (
    <div role="tabpanel" aria-label="作品管理" className="space-y-5">
      <StatusNotice variant="info">{takedownNotice}</StatusNotice>

      <Form role="search" action="/desk/admin" className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="tab" value="takedown" />
        <HairlineInput
          type="search"
          name="q"
          maxLength={200}
          label="检索作品"
          placeholder="输入作品标题、路径、署名或关联用户名"
          defaultValue={workPage.query}
          containerClassName="min-w-0 basis-full sm:basis-0 sm:flex-1"
        />
        <PaperButton type="submit">{admin.search}</PaperButton>
        {workPage.query ? (
          <Link
            href="/desk/admin?tab=takedown"
            className="inline-flex min-h-11 items-center px-2 font-[family-name:var(--font-ui)] text-sm text-[var(--ink-primary)] underline underline-offset-4"
          >
            {admin.allWorks}
          </Link>
        ) : null}
      </Form>

      <p
        role="status"
        className="m-0 break-words font-[family-name:var(--font-ui)] text-sm font-medium text-[var(--ink-secondary)]"
      >
        {admin.resultSummary(workPage.matched, workPage.query)}
      </p>
      {pagingTop}

      {works.length === 0 ? (
        <EmptyState message={workPage.query ? admin.noResults : worksEmptyMessage} />
      ) : (
        <ul className="m-0 space-y-3 p-0 list-none">
          {works.map((work) => {
            const expanded = expandedSlug === work.slug;
            const visibilityLabel =
              work.visibility === "published"
                ? p2Copy.desk.visibilityPublished
                : p2Copy.desk.visibilityMembersOnly;
            const creditSummary = work.credits
              .map((c) =>
                !c.isRevealed
                  ? "盲审未揭名"
                  : c.claimedUsername
                    ? `${c.displayName}（@${c.claimedUsername}）`
                    : `${c.displayName}（未认领）`,
              )
              .join("、");

            return (
              <li
                key={work.slug}
                className={`border bg-[var(--bg-sheet)] transition-colors duration-[120ms] ${
                  expanded
                    ? "border-[var(--border-control)] border-l-2 border-l-[var(--accent-vermilion)]"
                    : "border-[var(--border-hair)]"
                }`}
              >
                <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 [overflow-wrap:anywhere]">
                      <span className="font-[family-name:var(--font-display-serif)] text-[1.04rem] text-[var(--ink-primary)]">
                        {work.title}
                      </span>
                      <span className="border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                        {visibilityLabel}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                      <span>署名：{creditSummary || "无署名"}</span>
                      <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
                        {work.slug}
                      </span>
                      <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                        {formatIsoTimestamp(work.updatedAt)}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Link
                      href={`/works/${encodeURIComponent(work.slug)}`}
                      className="inline-flex min-h-[44px] items-center gap-1 border border-[var(--border-hair)] bg-transparent px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] no-underline hover:border-[var(--border-control)] hover:text-[var(--ink-primary)]"
                    >
                      <span>查看</span>
                      <Icon name="arrow-up-right" size={13} />
                    </Link>

                    {work.canEdit ? (
                      <Link
                        href={`/desk/editor/${encodeURIComponent(work.id)}`}
                        className="inline-flex min-h-[44px] items-center gap-1.5 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] no-underline hover:border-[var(--accent-vermilion)] hover:bg-[var(--bg-whisper)] hover:text-[var(--accent-vermilion-ink)]"
                      >
                        <Icon name="pen-line" size={13} />
                        <span>编辑正文</span>
                      </Link>
                    ) : null}

                    <PaperButton
                      variant="secondary"
                      aria-expanded={expanded}
                      onClick={() =>
                        setExpandedSlug((prev) => (prev === work.slug ? null : work.slug))
                      }
                    >
                      <Icon name="user-check" size={13} />
                      <span>{expanded ? "收起作者关联" : "作者与认领"}</span>
                    </PaperButton>

                    <DangerConfirmAction
                      label="下架"
                      confirmTitle={`确认下架《${work.title}》？`}
                      confirmDescription={
                        <>
                          <p className="m-0">
                            下架后，访客将无法再访问该作品，相关检索与回链也会同步失效。
                          </p>
                          <p className="m-0 mt-2 font-[family-name:var(--font-mono)] text-[0.85rem] text-[var(--ink-primary)]">
                            {work.slug}
                          </p>
                        </>
                      }
                      disabled={busyKey === `takedown:${work.slug}`}
                      onConfirm={() => runTakedown(work.slug)}
                    />
                  </div>
                </div>

                {expanded ? (
                  <div className="border-t border-[var(--border-hair)] bg-[var(--bg-panel)] p-4">
                    <p className="m-0 mb-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                      管理作品与作者/账号之间的归属关系（解除误认领后自动恢复为可认领状态）：
                    </p>
                    {work.credits.length === 0 ? (
                      <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] text-[var(--ink-muted)]">
                        该作品暂无署名记录。
                      </p>
                    ) : (
                      <ul className="m-0 space-y-2.5 p-0 list-none">
                        {work.credits.map((credit) => (
                          <CreditControlRow
                            key={credit.creditId}
                            work={work}
                            credit={credit}
                            assignableUsers={assignableUsers}
                            canAssignAuthors={canAssignAuthors}
                            busy={busyKey === `credit:${credit.creditId}`}
                            onStartBusy={() => {
                              onFeedback(null);
                              setBusyKey(`credit:${credit.creditId}`);
                            }}
                            onEndBusy={() => setBusyKey(null)}
                            onSuccess={(msg) => {
                              onFeedback({ variant: "success", message: msg });
                              router.refresh();
                            }}
                            onError={(msg) => onFeedback({ variant: "error", message: msg })}
                          />
                        ))}
                      </ul>
                    )}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {pagingBottom}

      <details className="border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-4 py-3">
        <summary className="cursor-pointer font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]">
          按作品路径直接下架
        </summary>
        <div className="mt-4 flex flex-col gap-4 sm:flex-row sm:items-end">
          <HairlineInput
            label="作品路径"
            hint={formCopy.takedown}
            error={manualTakedownSlug && !trimmedManualSlug ? formCopy.spaces : null}
            placeholder={p2Copy.admin.takedownSlugPlaceholder}
            value={manualTakedownSlug}
            onChange={(e) => setManualTakedownSlug(e.target.value)}
            containerClassName="flex-1"
            className="font-[family-name:var(--font-mono)]"
          />
          <DangerConfirmAction
            label={takedownActionLabel}
            confirmTitle={takedownActionLabel}
            confirmDescription={
              <>
                <p className="m-0">下架后，访客将无法再访问该作品，相关检索与回链也会同步失效。</p>
                {trimmedManualSlug ? (
                  <p className="m-0 mt-2 font-[family-name:var(--font-mono)] text-[0.85rem] text-[var(--ink-primary)]">
                    {trimmedManualSlug}
                  </p>
                ) : null}
              </>
            }
            disabled={!trimmedManualSlug || busyKey === `takedown:${trimmedManualSlug}`}
            onConfirm={() => runTakedown(trimmedManualSlug)}
          />
        </div>
      </details>
    </div>
  );
}
