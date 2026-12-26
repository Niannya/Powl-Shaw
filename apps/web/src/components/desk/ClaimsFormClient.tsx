"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import { isCapacitorNative } from "@/lib/ui/native-bridge";
import {
  formatVisibleDisplayName,
  isValidDisplayName,
  PEN_NAME_MAX_CHARS,
  type SiteCopyCatalog,
} from "@powlshaw/contracts";
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArictiaButton,
  DangerConfirmAction,
  EmptyState,
  HairlineInput,
  HairlineTextarea,
  Icon,
  Stamp,
  StatusNotice,
} from "@/components/primitives";
import { DeskAdminShell } from "@/components/desk/DeskAdminShell";
import {
  searchClaimableWorksAction,
  type ClaimPickerWork as ClaimableWork,
} from "@/app/(editorial)/desk/claims/actions";
import type { OwnPenName, OwnPenNameClaim } from "@/server/auth/claims";
import type { EXTENDED_COPY_SOURCES } from "@/config/copy-atlas";
type P2Copy = (typeof EXTENDED_COPY_SOURCES)["p2"];
type StudioCopy = (typeof EXTENDED_COPY_SOURCES)["studio"];

export interface ClaimsFormClientProps {
  readonly initialQuery: string;
  readonly initialResults?: { works: readonly ClaimableWork[]; more: boolean } | undefined;
  readonly actor: {
    readonly role: "member" | "curator" | "admin";
    readonly username: string;
  };
  readonly initialClaims: readonly OwnPenNameClaim[];
  readonly initialOwnPenNames: readonly OwnPenName[];
  readonly initialWorkTitlesById: Readonly<Record<string, string>>;
  readonly initialWorkSlugsById?: Readonly<Record<string, string>>;
}

function claimStatusLabel(status: OwnPenNameClaim["status"]): string {
  switch (status) {
    case "approved":
      return "已通过";
    case "rejected":
      return "未通过";
    case "pending":
      return "待审核";
  }
}

function mapSubmitClaimError(
  catalog: SiteCopyCatalog,
  p2Copy: P2Copy,
  code: string | undefined,
  retryAfterSeconds: number | null | undefined,
): string {
  switch (code) {
    case "claim_exists":
      return p2Copy.desk.claimErrorDuplicate;
    case "author_already_claimed":
      return p2Copy.desk.claimErrorAlreadyClaimed;
    case "author_not_claimable":
    case "not_found":
      return p2Copy.desk.claimErrorNotClaimable;
    case "invalid_target":
      return p2Copy.desk.claimErrorInvalidTarget;
    case "unauthorized":
      return catalog.errors.unauthorized;
    case "rate_limited":
      return typeof retryAfterSeconds === "number" &&
        Number.isFinite(retryAfterSeconds) &&
        retryAfterSeconds > 0
        ? `操作过于频繁，请 ${Math.ceil(retryAfterSeconds)} 秒后再试。`
        : catalog.errors.rateLimited;
    case "invalid_input":
    case "invalid_json":
      return p2Copy.auth.errorInvalidInput;
    default:
      return catalog.errors.unexpectedErrorDescription;
  }
}

function workMeta(work: ClaimableWork, copy: StudioCopy["claims"]): string {
  const year = work.createdAt.slice(0, 4);
  return [work.intake ? copy.received : null, work.byline, work.eventTitle, year]
    .filter((part): part is string => Boolean(part))
    .join(" · ");
}

export function ClaimsFormClient({
  actor,
  initialQuery,
  initialResults,
  initialClaims,
  initialOwnPenNames,
  initialWorkTitlesById,
  initialWorkSlugsById = {},
}: Readonly<ClaimsFormClientProps>) {
  const catalog = useSiteCopy();
  const studioCopy = useExtraCopy("studio");
  const p2Copy = useExtraCopy("p2");
  const COPY = studioCopy.claims;
  const isNative = useSyncExternalStore(
    () => () => {},
    isCapacitorNative,
    () => false,
  );

  const router = useRouter();

  const [claims, setClaims] = useState<readonly OwnPenNameClaim[]>(initialClaims);
  const [workTitles, setWorkTitles] = useState<Record<string, string>>({
    ...initialWorkTitlesById,
  });
  const [workSlugs, setWorkSlugs] = useState<Record<string, string>>({
    ...initialWorkSlugsById,
  });
  const [busyRollbackKey, setBusyRollbackKey] = useState<string | null>(null);
  const [historyNotice, setHistoryNotice] = useState<{
    readonly variant: "success" | "error";
    readonly message: string;
  } | null>(null);

  const [searchQuery, setSearchQuery] = useState(initialQuery);
  const [searchResults, setSearchResults] = useState<readonly ClaimableWork[]>(
    initialResults?.works ?? [],
  );
  const [more, setMore] = useState(initialResults?.more ?? false);
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(!!initialResults);
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchSeqRef = useRef(0);

  const [selectedWorks, setSelectedWorks] = useState<readonly ClaimableWork[]>([]);
  const [penMode, setPenMode] = useState<"existing" | "new">(
    initialOwnPenNames.length > 0 ? "existing" : "new",
  );
  const [selectedPenSlug, setSelectedPenSlug] = useState(initialOwnPenNames[0]?.slug ?? "");
  const [newPenName, setNewPenName] = useState("");
  const [proofNote, setProofNote] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const selectedIdSet = useMemo(
    () => new Set(selectedWorks.map((work) => work.workId)),
    [selectedWorks],
  );

  const preferredPenName =
    penMode === "new"
      ? newPenName.trim()
      : (initialOwnPenNames.find((pen) => pen.slug === selectedPenSlug)?.displayName ?? "");

  const performSearch = useCallback(
    async (query: string, offset = 0) => {
      if (!query.trim()) return;
      const seq = searchSeqRef.current + 1;
      searchSeqRef.current = seq;
      setSearching(true);
      setSearchError(null);
      try {
        const result = await searchClaimableWorksAction(query, offset);
        if (searchSeqRef.current !== seq) return;
        if (!result.ok) {
          setSearchError(
            result.error === "unauthorized"
              ? catalog.errors.unauthorized
              : catalog.errors.unexpectedErrorDescription,
          );
          setSearchResults([]);
          setHasSearched(true);
          return;
        }
        setMore(result.more);
        setSearchResults((old) => (offset ? [...old, ...result.works] : result.works));
        setHasSearched(true);
      } catch {
        if (searchSeqRef.current === seq) {
          setSearchError(p2Copy.auth.errorNetwork);
        }
      } finally {
        if (searchSeqRef.current === seq) {
          setSearching(false);
        }
      }
    },
    [
      catalog.errors.unauthorized,
      catalog.errors.unexpectedErrorDescription,
      p2Copy.auth.errorNetwork,
    ],
  );

  const handleSearchSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void performSearch(searchQuery);
  };

  const toggleWork = (work: ClaimableWork) => {
    setSubmitSuccess(null);
    setSubmitError(null);
    if (selectedIdSet.has(work.workId)) {
      setSelectedWorks((prev) => prev.filter((item) => item.workId !== work.workId));
    } else if (selectedWorks.length >= 100) {
      setSubmitError("每次最多选择 100 篇作品。");
    } else if (selectedWorks.length && (work.intake || selectedWorks.some((item) => item.intake))) {
      setSubmitError(COPY.onlyOne);
    } else {
      setSelectedWorks((prev) => [...prev, work]);
    }
    if (selectedIdSet.has(work.workId)) setSearchError(null);
  };

  const refreshOwnClaims = async () => {
    const res = await fetch("/api/desk/claims", { cache: "no-store" });
    if (!res.ok) return;
    const payload = (await res.json().catch(() => null)) as {
      readonly claims?: readonly OwnPenNameClaim[];
    } | null;
    if (payload && Array.isArray(payload.claims)) {
      setClaims(payload.claims);
    }
  };

  const handleSubmitClaim = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    setSubmitSuccess(null);
    setSubmitError(null);

    if (selectedWorks.length === 0) {
      setSubmitError("请先在步骤 1 勾选至少一篇历史作品。");
      return;
    }
    if (!preferredPenName) {
      setSubmitError("请选择已有笔名，或填写一个新笔名。");
      return;
    }
    if (penMode === "new" && !isValidDisplayName(newPenName, PEN_NAME_MAX_CHARS)) {
      setSubmitError(
        `笔名须为 1–${PEN_NAME_MAX_CHARS} 个可见字符，不能仅为空格、空白填充符或控制字符。`,
      );
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/desk/claims", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targetWorkIds: selectedWorks.map((work) => work.workId),
          preferredPenName,
          proofNote: proofNote.trim(),
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        readonly claimId?: string;
        readonly error?: string;
        readonly retryAfterSeconds?: number | null;
      };

      if (!res.ok || !payload.claimId) {
        setSubmitError(
          mapSubmitClaimError(catalog, p2Copy, payload.error, payload.retryAfterSeconds),
        );
        return;
      }

      const titlePatch: Record<string, string> = {};
      const slugPatch: Record<string, string> = {};
      for (const work of selectedWorks) {
        titlePatch[work.workId] = work.workTitle;
        slugPatch[work.workId] = work.workSlug;
      }
      setWorkTitles((prev) => ({ ...prev, ...titlePatch }));
      setWorkSlugs((prev) => ({ ...prev, ...slugPatch }));
      setSubmitSuccess(`已提交 ${selectedWorks.length} 篇作品的认领申请，请等待编务审核。`);
      setSelectedWorks([]);
      setProofNote("");
      await refreshOwnClaims();
      router.refresh();
    } catch {
      setSubmitError(p2Copy.auth.errorNetwork);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelPendingClaim = async (claimId: string) => {
    setBusyRollbackKey(`cancel:${claimId}`);
    setHistoryNotice(null);
    try {
      const res = await fetch("/api/desk/claims/rollback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "cancel", claimId }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setHistoryNotice({
          variant: "error",
          message:
            err.error === "claim_not_pending"
              ? "该申请已被处理，无法撤销。"
              : catalog.errors.unexpectedErrorDescription,
        });
        return;
      }
      setHistoryNotice({ variant: "success", message: "已撤销该待审核认领申请。" });
      await refreshOwnClaims();
      router.refresh();
    } catch {
      setHistoryNotice({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      setBusyRollbackKey(null);
    }
  };

  const handleRollbackClaimedWork = async (claimId: string, workId: string | null) => {
    const key = workId === null ? `legacy:${claimId}` : `work:${claimId}:${workId}`;
    setBusyRollbackKey(key);
    setHistoryNotice(null);
    try {
      const res = await fetch("/api/desk/claims/rollback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          workId === null
            ? { action: "rollback_legacy", claimId }
            : { action: "rollback_work", claimId, workId },
        ),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setHistoryNotice({
          variant: "error",
          message:
            err.error === "already_reverted"
              ? "该作品已回退或已解除关联。"
              : err.error === "forbidden"
                ? "当前作品暂不允许自助回退，请联系管理员处理。"
                : catalog.errors.unexpectedErrorDescription,
        });
        return;
      }
      const workName = workId ? workTitles[workId] : null;
      setHistoryNotice({
        variant: "success",
        message: workName
          ? `已回退《${workName}》的认领，该作品现已恢复为未认领状态。`
          : "已回退该认领关联，原作品现已恢复为未认领状态。",
      });
      await refreshOwnClaims();
      router.refresh();
    } catch {
      setHistoryNotice({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      setBusyRollbackKey(null);
    }
  };

  return (
    <DeskAdminShell
      activeSection="claims"
      role={actor.role}
      username={actor.username}
      title={catalog.desk.claims.title}
    >
      <div className="space-y-5">
        <section
          aria-labelledby="claims-step-search"
          className="border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] p-5 shadow-[var(--shadow-sheet-subtle)]"
        >
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-hair)] pb-2.5">
            <div>
              <h2
                id="claims-step-search"
                className="m-0 flex items-center gap-2 font-[family-name:var(--font-display-serif)] text-[1.12rem] font-normal text-[var(--ink-primary)]"
              >
                <span className="inline-flex h-6 w-6 items-center justify-center border border-[var(--border-control)] font-[family-name:var(--font-mono)] text-[12px]">
                  1
                </span>
                {COPY.select}
              </h2>
              <p className="m-0 mt-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.65] text-[var(--ink-secondary)]">
                {catalog.desk.claims.lead}
              </p>
            </div>
            <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
              已选 {selectedWorks.length} 篇作品
            </span>
          </div>

          <form
            onSubmit={handleSearchSubmit}
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
          >
            <HairlineInput
              label={COPY.search}
              placeholder={catalog.desk.claims.searchPlaceholder}
              value={searchQuery}
              required
              maxLength={200}
              onChange={(event) => {
                searchSeqRef.current++;
                setSearching(false);
                setMore(false);
                setSearchError(null);
                setHasSearched(false);
                setSearchResults([]);
                setSearchQuery(event.target.value);
              }}
              containerClassName="flex-1"
            />
            <ArictiaButton type="submit" disabled={searching}>
              <Icon name="search" size={14} />
              <span>{searching ? "搜索中…" : "搜索作品"}</span>
            </ArictiaButton>
          </form>

          {selectedWorks.length > 0 ? (
            <div className="mt-4 border border-[var(--border-hair)] bg-[var(--bg-panel)] p-3">
              <p className="m-0 mb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                待认领作品
              </p>
              <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
                {selectedWorks.map((work) => (
                  <li key={work.workSlug}>
                    <button
                      type="button"
                      onClick={() => toggleWork(work)}
                      className="ps-tap-44 inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] hover:border-[var(--ink-primary)]"
                    >
                      <span>《{work.workTitle}》</span>
                      <Icon name="x" size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {searchError ? (
            <StatusNotice variant="error" className="mt-4">
              {searchError}
            </StatusNotice>
          ) : null}

          {hasSearched && !searchError ? (
            searchResults.length === 0 ? (
              <StatusNotice variant="info" className="mt-4">
                没有找到匹配的未认领作品，可以换一个标题关键词试试。
              </StatusNotice>
            ) : (
              <ul className="m-0 mt-4 grid list-none grid-cols-1 gap-2.5 p-0 sm:grid-cols-2">
                {searchResults.map((work) => {
                  const selected = selectedIdSet.has(work.workId);
                  const pending = claims.some(
                    (claim) =>
                      claim.status === "pending" && claim.targetWorkIds.includes(work.workId),
                  );
                  return (
                    <li key={work.workSlug}>
                      <button
                        type="button"
                        disabled={pending}
                        aria-pressed={selected}
                        onClick={() => toggleWork(work)}
                        className={`ps-tap-44 flex min-h-[64px] w-full cursor-pointer items-start gap-3 border p-3 text-left transition-colors duration-[120ms] ${
                          selected
                            ? "border-[var(--ink-primary)] bg-[var(--bg-panel)] shadow-[var(--shadow-sheet-subtle)]"
                            : "border-[var(--border-hair)] bg-[var(--bg-panel)] hover:border-[var(--border-control)]"
                        }`}
                      >
                        <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center border border-[var(--border-control)] font-[family-name:var(--font-ui)] text-[12px] text-[var(--ink-primary)]">
                          {selected ? "✓" : ""}
                        </span>
                        <span className="min-w-0">
                          <span className="block font-[family-name:var(--font-display-serif)] text-[1rem] leading-[1.45] text-[var(--ink-primary)]">
                            《{work.workTitle}》
                          </span>
                          <span className="mt-1 block font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                            {workMeta(work, COPY) || "历史作品"} {pending ? COPY.pending : null}
                          </span>
                        </span>
                      </button>
                      <Link
                        {...(isNative ? {} : { target: "_blank", rel: "noopener noreferrer" })}
                        className="ps-tap-44 inline-flex min-h-[44px] items-center font-[family-name:var(--font-ui)] text-[12px] font-medium underline underline-offset-4"
                        href={`/works/${encodeURIComponent(work.workSlug)}`}
                      >
                        {COPY.read} · {work.workSlug}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )
          ) : null}
          {more && !searchError ? (
            <ArictiaButton
              type="button"
              disabled={searching}
              onClick={() => void performSearch(searchQuery, searchResults.length)}
            >
              加载更多作品
            </ArictiaButton>
          ) : null}
        </section>

        <section
          aria-labelledby="claims-step-pen-name"
          className="border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] p-5 shadow-[var(--shadow-sheet-subtle)]"
        >
          <div className="mb-4 border-b border-[var(--border-hair)] pb-2.5">
            <h2
              id="claims-step-pen-name"
              className="m-0 flex items-center gap-2 font-[family-name:var(--font-display-serif)] text-[1.12rem] font-normal text-[var(--ink-primary)]"
            >
              <span className="inline-flex h-6 w-6 items-center justify-center border border-[var(--border-control)] font-[family-name:var(--font-mono)] text-[12px]">
                2
              </span>
              选择归属笔名
            </h2>
            <p className="m-0 mt-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.65] text-[var(--ink-secondary)]">
              笔名只是作品前的署名。认领后，所选作品与笔名都会归入你的唯一账号主页。
            </p>
          </div>

          <div className="space-y-4">
            {initialOwnPenNames.length > 0 ? (
              <div>
                <p className="m-0 mb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  使用已有笔名
                </p>
                <div className="flex flex-wrap gap-2">
                  {initialOwnPenNames.map((pen) => {
                    const active = penMode === "existing" && selectedPenSlug === pen.slug;
                    return (
                      <button
                        key={pen.slug}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setPenMode("existing");
                          setSelectedPenSlug(pen.slug);
                        }}
                        className={`ps-tap-44 inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center border-b-2 px-3 font-[family-name:var(--font-ui)] text-[12.5px] font-medium ${
                          active
                            ? "border-[var(--accent-vermilion-ink)] text-[var(--accent-vermilion-ink)]"
                            : "border-transparent text-[var(--ink-primary)] hover:border-[var(--border-control)]"
                        }`}
                      >
                        {pen.displayName}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    aria-pressed={penMode === "new"}
                    onClick={() => setPenMode("new")}
                    className={`ps-tap-44 inline-flex min-h-[44px] cursor-pointer items-center gap-2 border-b-2 px-3 font-[family-name:var(--font-ui)] text-[12.5px] font-medium ${
                      penMode === "new"
                        ? "border-[var(--accent-vermilion-ink)] text-[var(--accent-vermilion-ink)]"
                        : "border-transparent text-[var(--ink-primary)] hover:border-[var(--border-control)]"
                    }`}
                  >
                    <Icon name="plus" size={13} />
                    使用新笔名
                  </button>
                </div>
              </div>
            ) : (
              <p className="m-0 border border-[var(--border-hair)] bg-[var(--bg-panel)] px-3 py-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                你还没有笔名。可以直接填写一个喜欢的署名，它会随本次认领归入你的账号。
              </p>
            )}

            <div className={penMode === "new" ? "block" : "opacity-80"}>
              <HairlineInput
                label="新笔名"
                hint={studioCopy.penHint}
                maxLength={24}
                value={newPenName}
                placeholder="例如：夜航船"
                onFocus={() => setPenMode("new")}
                onChange={(event) => {
                  setPenMode("new");
                  setNewPenName(event.target.value);
                }}
              />
            </div>

            <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
              当前将使用：
              <span className="text-[var(--ink-primary)]">
                {preferredPenName
                  ? formatVisibleDisplayName(preferredPenName, "（无效空白笔名，请重新填写）")
                  : "尚未选择笔名"}
              </span>
            </p>
          </div>
        </section>

        <section
          aria-labelledby="claims-step-submit"
          className="border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] p-5 shadow-[var(--shadow-sheet-subtle)]"
        >
          <div className="mb-4 border-b border-[var(--border-hair)] pb-2.5">
            <h2
              id="claims-step-submit"
              className="m-0 flex items-center gap-2 font-[family-name:var(--font-display-serif)] text-[1.12rem] font-normal text-[var(--ink-primary)]"
            >
              <span className="inline-flex h-6 w-6 items-center justify-center border border-[var(--border-control)] font-[family-name:var(--font-mono)] text-[12px]">
                3
              </span>
              填写核验说明并提交
            </h2>
            <p className="m-0 mt-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.65] text-[var(--ink-secondary)]">
              可以简单说明你与这些作品的关联；没有补充也可以直接提交。
            </p>
          </div>

          <form
            onSubmit={(event) => void handleSubmitClaim(event)}
            className="space-y-4"
            noValidate
          >
            {submitSuccess ? <StatusNotice variant="success">{submitSuccess}</StatusNotice> : null}
            {submitError ? <StatusNotice variant="error">{submitError}</StatusNotice> : null}

            <HairlineTextarea
              label={catalog.desk.claims.proofNoteLabel}
              placeholder={p2Copy.desk.claimsProofPlaceholder}
              maxLength={2000}
              rows={3}
              value={proofNote}
              onChange={(event) => setProofNote(event.target.value)}
            />

            <div className="flex flex-wrap items-center gap-3 border-t border-[var(--border-hair)] pt-3">
              <ArictiaButton type="submit" disabled={submitting}>
                {submitting
                  ? catalog.chrome.status.loadingDelayed
                  : catalog.desk.claims.submitClaimAction}
              </ArictiaButton>
              <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                {selectedWorks.length > 0
                  ? `将提交 ${selectedWorks.length} 篇作品`
                  : "尚未选择作品"}
              </span>
            </div>
          </form>
        </section>

        <section
          aria-labelledby="claims-history-heading"
          className="border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] p-5 shadow-[var(--shadow-sheet-subtle)]"
        >
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)] pb-2.5">
            <h2
              id="claims-history-heading"
              className="m-0 font-[family-name:var(--font-display-serif)] text-[1.12rem] font-normal text-[var(--ink-primary)]"
            >
              我的认领记录
            </h2>
            <Link
              href="/desk/claims"
              className="ps-tap-44 inline-flex min-h-[44px] items-center font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)] hover:underline"
            >
              共 {claims.length} 条{" "}
              <Icon name="arrow-up-right" size={12} className="ml-0.5 inline" />
            </Link>
          </div>

          {historyNotice ? (
            <StatusNotice variant={historyNotice.variant} className="mb-4">
              {historyNotice.message}
            </StatusNotice>
          ) : null}

          {claims.length === 0 ? (
            <EmptyState message={catalog.empty.claimsHistoryEmpty} showWatermark={false} />
          ) : (
            <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0">
              {claims.map((claim) => {
                const activeSet = new Set(claim.activeWorkIds);
                return (
                  <li
                    key={claim.claimId}
                    className="border border-[var(--border-hair)] bg-[var(--bg-panel)] p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="m-0 font-[family-name:var(--font-display-serif)] text-[1.02rem] text-[var(--ink-primary)]">
                          归属笔名：
                          {formatVisibleDisplayName(
                            claim.preferredPenName || claim.authorDisplayName,
                          )}
                        </p>
                        <p className="m-0 mt-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                          {claim.targetWorkIds.length > 0
                            ? `涉及 ${claim.targetWorkIds.length} 篇作品`
                            : `整笔名认领（${claim.authorDisplayName}）`}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <Stamp variant={claim.status === "rejected" ? "vermilion-ink" : "ink"}>
                          {claimStatusLabel(claim.status)}
                        </Stamp>
                        <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                          {claim.createdAt.slice(0, 10)}
                        </span>
                        {claim.status === "pending" ? (
                          <DangerConfirmAction
                            label="撤销申请"
                            confirmTitle="确认撤销此认领申请？"
                            confirmDescription="撤销后申请将被删除，如需认领可重新发起。"
                            disabled={busyRollbackKey === `cancel:${claim.claimId}`}
                            onConfirm={() => handleCancelPendingClaim(claim.claimId)}
                          />
                        ) : null}
                        {claim.canRollbackLegacyPen ? (
                          <DangerConfirmAction
                            label="回退认领"
                            confirmTitle="确认回退该笔名认领？"
                            confirmDescription={`回退后，笔名「${claim.authorDisplayName}」及其名下历史作品将恢复为未认领状态，其他成员可重新认领。`}
                            disabled={busyRollbackKey === `legacy:${claim.claimId}`}
                            onConfirm={() => handleRollbackClaimedWork(claim.claimId, null)}
                          />
                        ) : null}
                      </div>
                    </div>

                    {claim.targetWorkIds.length > 0 ? (
                      <ul className="m-0 mt-3 divide-y divide-[var(--border-hair)] border-t border-[var(--border-hair)] p-0 list-none">
                        {claim.targetWorkIds.map((workId) => {
                          const workTitle = workTitles[workId] ?? workId;
                          const workSlug = workSlugs[workId];
                          const isStillActive = activeSet.has(workId);
                          const rollbackKey = `work:${claim.claimId}:${workId}`;
                          return (
                            <li
                              key={workId}
                              className="flex flex-wrap items-center justify-between gap-2 py-2.5 last:pb-0"
                            >
                              <div className="flex min-w-0 flex-wrap items-center gap-2">
                                {workSlug ? (
                                  <Link
                                    href={`/works/${encodeURIComponent(workSlug)}`}
                                    className="font-[family-name:var(--font-display-serif)] text-[0.95rem] text-[var(--ink-primary)] no-underline hover:text-[var(--accent-vermilion-ink)] hover:underline"
                                  >
                                    《{workTitle}》
                                  </Link>
                                ) : (
                                  <span className="font-[family-name:var(--font-display-serif)] text-[0.95rem] text-[var(--ink-primary)]">
                                    《{workTitle}》
                                  </span>
                                )}
                                {claim.status === "approved" ? (
                                  <span className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                                    {isStillActive ? "当前已关联" : "已回退 / 已解绑"}
                                  </span>
                                ) : null}
                              </div>

                              {claim.status === "approved" && isStillActive ? (
                                <DangerConfirmAction
                                  label="回退此篇认领"
                                  confirmTitle={`确认回退《${workTitle}》的认领？`}
                                  confirmDescription="回退后，该作品将从你的账号移除并恢复为可认领状态，不影响你账号下的其他作品。"
                                  disabled={busyRollbackKey === rollbackKey}
                                  onConfirm={() => handleRollbackClaimedWork(claim.claimId, workId)}
                                />
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}

                    {claim.proofNote ? (
                      <p className="m-0 mt-2 border-t border-[var(--border-hair)] pt-2 font-[family-name:var(--font-body-serif)] text-[0.9rem] leading-[1.7] text-[var(--ink-secondary)]">
                        {claim.proofNote}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </DeskAdminShell>
  );
}
