"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import { useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { IndexTab, IndexTabPanel } from "@/components/primitives/IndexTab";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DeskAdminShell, managementTabs } from "@/components/desk/DeskAdminShell";
import {
  ArictiaButton,
  DangerConfirmAction,
  HairlineInput,
  HairlineTextarea,
  Icon,
  PaperButton,
  StatusNotice,
} from "@/components/primitives";
import { RouteHeadingFocus } from "@/components/primitives/RouteHeadingFocus";
import {
  deleteBulletinAction,
  saveBulletinAction,
  setBulletinPinnedAction,
} from "@/server/actions/site-config";
import { saveAboutCharterAction } from "@/app/(editorial)/desk/admin/bulletins/actions";
import { formatShanghaiDate } from "@/lib/ui/bulletin-changelog";

type BulletinsTabKey = "bulletins" | "about";

interface FeedbackState {
  readonly variant: "success" | "error" | "info";
  readonly message: string;
}

export interface AdminBulletinItem {
  readonly id: string;
  readonly bodyMd: string;
  readonly bodyHtml: string;
  readonly detailMarkdown: string | null;
  readonly detailHtml: string | null;
  readonly isPinned: boolean;
  readonly publishedAt: string;
  readonly createdAt: string;
}

export interface AdminBulletinsClientProps {
  readonly actor: {
    readonly username: string;
    readonly role: "admin" | "curator" | "member";
  };
  readonly initialBulletins: readonly AdminBulletinItem[];
  readonly initialCharterMd: string;
}

const ABOUT_MAX_CHARS = 50_000;
const BULLETIN_BODY_MAX_CHARS = 500;
const BULLETIN_DETAIL_MAX_CHARS = 20_000;
const CHANGELOG_ID = "bulletin-site-changelog";

function isChangelogEntry(item: AdminBulletinItem): boolean {
  return item.id === CHANGELOG_ID || /<h3[^>]*>\s*v\d+\.\d+/i.test(item.detailHtml ?? "");
}

function renderSafeInlinePreview(text: string): ReactNode[] {
  const pattern = /\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+|#[^\s)]+)\)|\*\*([^*]+)\*\*/g;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let key = 0;
  for (const match of text.matchAll(pattern)) {
    const idx = match.index ?? 0;
    if (idx > cursor) {
      nodes.push(text.slice(cursor, idx));
    }
    const linkLabel = match[1];
    const linkHref = match[2];
    const boldText = match[3];
    if (linkLabel !== undefined && linkHref !== undefined) {
      nodes.push(
        <a
          key={key++}
          href={linkHref}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="text-[var(--accent-vermilion-ink)] underline underline-offset-[0.2em]"
        >
          {linkLabel}
        </a>,
      );
    } else if (boldText !== undefined) {
      nodes.push(
        <strong key={key++} className="font-semibold text-[var(--ink-primary)]">
          {boldText}
        </strong>,
      );
    }
    cursor = idx + match[0].length;
  }
  if (cursor < text.length) {
    nodes.push(text.slice(cursor));
  }
  return nodes;
}

function isoToDatetimeLocalValue(iso: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function sortBulletins(list: readonly AdminBulletinItem[]): AdminBulletinItem[] {
  return [...list].sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    return b.publishedAt.localeCompare(a.publishedAt) || b.id.localeCompare(a.id);
  });
}

function GroupCard({
  title,
  accentTop = false,
  headerAction,
  children,
}: Readonly<{
  title: string;
  accentTop?: boolean;
  headerAction?: ReactNode;
  children: ReactNode;
}>) {
  return (
    <div
      className={`border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-5 shadow-[var(--shadow-sheet-subtle)] ${
        accentTop ? "border-t-2 border-t-[var(--accent-vermilion)]" : ""
      }`}
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)] pb-2.5">
        <h3 className="m-0 font-[family-name:var(--font-ui)] text-[13px] font-medium tracking-[0.04em] text-[var(--ink-primary)]">
          {title}
        </h3>
        {headerAction ?? null}
      </div>
      {children}
    </div>
  );
}

/**
 * Streamlined Admin Bulletins & Charter Console (`v0.2.12`):
 * - Two-field composer (Title/Summary + optional Detail with Bold/List/Link helpers & live preview).
 * - Immediate publishing by default; optional custom schedule tucked behind a clean toggle.
 * - One-click Pin / Unpin directly in the affairs notices list.
 * - System-synced changelog folded cleanly into a dedicated lower drawer so daily affairs
 *   notices never drown in raw release HTML.
 */
export function AdminBulletinsClient({
  actor,
  initialBulletins,
  initialCharterMd,
}: Readonly<AdminBulletinsClientProps>) {
  const catalog = useSiteCopy();
  const p2Copy = useExtraCopy("p2");
  const p3Copy = useExtraCopy("p3");

  const router = useRouter();
  const tabBaseId = useId();
  const [activeTab, setActiveTab] = useState<BulletinsTabKey>("bulletins");
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);

  const [bulletins, setBulletins] = useState<readonly AdminBulletinItem[]>(initialBulletins);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [bodyMarkdown, setBodyMarkdown] = useState("");
  const [detailMarkdown, setDetailMarkdown] = useState("");
  const [isPinned, setIsPinned] = useState(false);
  const [showSchedule, setShowSchedule] = useState(false);
  const [publishedAtInput, setPublishedAtInput] = useState("");
  const [publishNowRequested, setPublishNowRequested] = useState(false);
  const [previewDetail, setPreviewDetail] = useState(false);
  const [savingBulletin, setSavingBulletin] = useState(false);
  const [togglingPinId, setTogglingPinId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [charterMd, setCharterMd] = useState(initialCharterMd);
  const [savingAbout, setSavingAbout] = useState(false);

  // Track active editing session AND input revision so async completions never wipe newer edits or flip another row's pin box.
  const editSessionRef = useRef(0);
  const editRevisionRef = useRef(0);
  const detailInputRef = useRef<HTMLTextAreaElement>(null);

  const markDirty = () => {
    editRevisionRef.current += 1;
  };

  const affairsBulletins = useMemo(
    () => bulletins.filter((item) => !isChangelogEntry(item)),
    [bulletins],
  );
  const changelogBulletins = useMemo(
    () => bulletins.filter((item) => isChangelogEntry(item)),
    [bulletins],
  );

  const handleSwitchTab = (tab: BulletinsTabKey) => {
    setActiveTab(tab);
    setFeedback(null);
  };

  const resetBulletinForm = () => {
    editSessionRef.current += 1;
    editRevisionRef.current += 1;
    setEditingId(null);
    setBodyMarkdown("");
    setDetailMarkdown("");
    setIsPinned(false);
    setShowSchedule(false);
    setPublishedAtInput("");
    setPublishNowRequested(false);
    setPreviewDetail(false);
  };

  const handleStartEdit = (item: AdminBulletinItem) => {
    editSessionRef.current += 1;
    editRevisionRef.current += 1;
    setEditingId(item.id);
    setBodyMarkdown(item.bodyMd);
    setDetailMarkdown(item.detailMarkdown ?? "");
    setIsPinned(item.isPinned);
    setPublishedAtInput(isoToDatetimeLocalValue(item.publishedAt));
    setPublishNowRequested(false);
    setShowSchedule(false);
    setPreviewDetail(false);
    setFeedback(null);
  };

  const insertFormatSnippet = (before: string, after: string, fallback: string) => {
    setPreviewDetail(false);
    markDirty();
    const el = detailInputRef.current;
    if (!el) {
      setDetailMarkdown(
        (prev) => `${prev}${prev.endsWith("\n") || !prev ? "" : "\n"}${before}${fallback}${after}`,
      );
      return;
    }
    const start = el.selectionStart ?? detailMarkdown.length;
    const end = el.selectionEnd ?? detailMarkdown.length;
    const selected = detailMarkdown.slice(start, end) || fallback;
    const next = `${detailMarkdown.slice(0, start)}${before}${selected}${after}${detailMarkdown.slice(end)}`;
    setDetailMarkdown(next.slice(0, BULLETIN_DETAIL_MAX_CHARS));
    window.requestAnimationFrame(() => {
      el.focus();
      const cursor = Math.min(next.length, start + before.length + selected.length + after.length);
      el.setSelectionRange(cursor, cursor);
    });
  };

  const handleSaveBulletin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingBulletin) return;

    const trimmedBody = bodyMarkdown.trim();
    if (trimmedBody.length === 0) {
      setFeedback({ variant: "error", message: "请先填写公告标题或摘要。" });
      return;
    }
    const trimmedDetail = detailMarkdown.trim();
    const trimmedPublished = publishedAtInput.trim();
    let publishedAtIso: string | null | undefined;
    if (publishNowRequested) {
      publishedAtIso = editingId ? new Date().toISOString() : null;
    } else if (trimmedPublished.length > 0) {
      const parsedMs = Date.parse(trimmedPublished);
      if (!Number.isFinite(parsedMs)) {
        setFeedback({ variant: "error", message: p2Copy.auth.errorInvalidInput });
        return;
      }
      publishedAtIso = new Date(parsedMs).toISOString();
    } else if (editingId) {
      publishedAtIso = undefined;
    } else {
      publishedAtIso = null;
    }

    const sessionAtStart = editSessionRef.current;
    const revisionAtStart = editRevisionRef.current;
    const targetEditId = editingId;
    const existingItem = targetEditId ? bulletins.find((b) => b.id === targetEditId) : undefined;
    const requestCreatedAt = new Date().toISOString();

    setFeedback(null);
    setSavingBulletin(true);
    try {
      const result = await saveBulletinAction({
        ...(targetEditId ? { id: targetEditId } : {}),
        bodyMarkdown: trimmedBody,
        detailMarkdown: trimmedDetail.length > 0 ? trimmedDetail : null,
        isPinned,
        ...(publishedAtIso !== undefined ? { publishedAt: publishedAtIso } : {}),
      });
      if (!result.ok) {
        setFeedback({ variant: "error", message: result.error.message });
        return;
      }

      const saved = result.data;
      const savedItem: AdminBulletinItem = {
        id: saved.id,
        bodyMd: trimmedBody,
        bodyHtml: saved.bodyHtml,
        detailMarkdown: trimmedDetail.length > 0 ? trimmedDetail : null,
        detailHtml: saved.detailHtml,
        isPinned: saved.isPinned,
        publishedAt: saved.publishedAt,
        createdAt: existingItem?.createdAt ?? requestCreatedAt,
      };

      setBulletins((prev) =>
        sortBulletins([savedItem, ...prev.filter((item) => item.id !== savedItem.id)]),
      );

      if (
        editSessionRef.current === sessionAtStart &&
        editRevisionRef.current === revisionAtStart
      ) {
        resetBulletinForm();
      }
      setFeedback({
        variant: "success",
        message: targetEditId ? "修改已保存并刷新前台缓存。" : p3Copy.adminP3.bulletinSavedNotice,
      });
      router.refresh();
    } catch {
      setFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      setSavingBulletin(false);
    }
  };

  const handleQuickTogglePin = async (item: AdminBulletinItem) => {
    if (togglingPinId !== null) return;
    setFeedback(null);
    setTogglingPinId(item.id);
    const nextPinned = !item.isPinned;
    const sessionAtStart = editSessionRef.current;
    const targetEditId = editingId;
    try {
      const result = await setBulletinPinnedAction(item.id, nextPinned);
      if (!result.ok) {
        setFeedback({ variant: "error", message: result.error.message });
        return;
      }
      const saved = result.data;
      setBulletins((prev) =>
        sortBulletins(
          prev.map((row) => (row.id === item.id ? { ...row, isPinned: saved.isPinned } : row)),
        ),
      );
      if (editSessionRef.current === sessionAtStart && targetEditId === item.id) {
        setIsPinned(saved.isPinned);
      }
      setFeedback({
        variant: "success",
        message: nextPinned ? "已设为置顶强调并刷新前台。" : "已取消置顶并刷新前台。",
      });
      router.refresh();
    } catch {
      setFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      setTogglingPinId(null);
    }
  };

  const handleDeleteBulletin = async (id: string) => {
    setFeedback(null);
    setDeletingId(id);
    try {
      const result = await deleteBulletinAction(id);
      if (!result.ok) {
        setFeedback({ variant: "error", message: result.error.message });
        return;
      }
      setBulletins((prev) => prev.filter((item) => item.id !== id));
      if (editingId === id) {
        resetBulletinForm();
      }
      setFeedback({ variant: "success", message: p3Copy.adminP3.bulletinDeletedNotice });
      router.refresh();
    } catch {
      setFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      setDeletingId(null);
    }
  };

  const handleSaveAboutCharter = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingAbout) return;

    setFeedback(null);
    setSavingAbout(true);
    try {
      const result = await saveAboutCharterAction(charterMd);
      if (!result.ok) {
        setFeedback({ variant: "error", message: result.error.message });
        return;
      }
      setCharterMd(result.data.markdown);
      setFeedback({ variant: "success", message: p3Copy.adminP3.aboutSavedNotice });
      router.refresh();
    } catch {
      setFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      setSavingAbout(false);
    }
  };

  const detailPreviewBlocks = useMemo(() => {
    const normalized = detailMarkdown.replace(/\r\n?/g, "\n").trim();
    if (!normalized) return [];
    return normalized.split(/\n{2,}/).map((block) => {
      const lines = block
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      return lines;
    });
  }, [detailMarkdown]);

  return (
    <DeskAdminShell
      activeSection="bulletins"
      role={actor.role}
      username={actor.username}
      title={catalog.desk.admin.bulletinsAndCharterHeading}
      headerActions={
        <Link
          href="/bulletins"
          className="inline-flex min-h-[36px] ps-tap-44 items-center gap-1 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] no-underline transition-colors hover:border-[var(--accent-vermilion)] hover:text-[var(--accent-vermilion-ink)]"
        >
          <span>查看前台公告页</span>
          <Icon name="arrow-up-right" size={13} />
        </Link>
      }
    >
      <RouteHeadingFocus targetId="desk-shell-heading" />

      <div role="tablist" aria-label={p3Copy.adminP3.bulletinsPageTitle} className={managementTabs}>
        <IndexTab
          mode="tabs"
          tabId={`${tabBaseId}-bulletins`}
          active={activeTab === "bulletins"}
          count={affairsBulletins.length}
          onClick={() => handleSwitchTab("bulletins")}
        >
          {p3Copy.adminP3.bulletinsTabList}
        </IndexTab>
        <IndexTab
          mode="tabs"
          tabId={`${tabBaseId}-about`}
          active={activeTab === "about"}
          onClick={() => handleSwitchTab("about")}
        >
          {p3Copy.adminP3.bulletinsTabAbout}
        </IndexTab>
      </div>

      {feedback ? (
        <StatusNotice variant={feedback.variant} className="mb-5">
          {feedback.message}
        </StatusNotice>
      ) : null}

      <IndexTabPanel tabId={`${tabBaseId}-bulletins`} active={activeTab === "bulletins"}>
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)]">
          {/* Left: Clean Two-Field Composer */}
          <GroupCard
            title={editingId ? "编辑公告" : p3Copy.adminP3.bulletinNewAction}
            accentTop
            headerAction={
              editingId ? (
                <button
                  type="button"
                  onClick={resetBulletinForm}
                  className="cursor-pointer border-0 bg-transparent p-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] underline underline-offset-2 hover:text-[var(--ink-primary)]"
                >
                  新建另一条
                </button>
              ) : null
            }
          >
            <form onSubmit={(e) => void handleSaveBulletin(e)} className="space-y-4">
              <div>
                <HairlineInput
                  label={p3Copy.adminP3.bulletinBodyLabel}
                  placeholder="例：第十届破晓正赛评议与提问箱现已全面开放"
                  maxLength={BULLETIN_BODY_MAX_CHARS}
                  required
                  value={bodyMarkdown}
                  onChange={(e) => {
                    markDirty();
                    setBodyMarkdown(e.target.value);
                  }}
                />
                <p className="m-0 mt-1 text-right font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                  {bodyMarkdown.trim().length} / {BULLETIN_BODY_MAX_CHARS}
                </p>
              </div>

              <div>
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="admin-bulletin-detail"
                    className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]"
                  >
                    {p3Copy.adminP3.bulletinDetailLabel}
                  </label>
                  <div className="flex flex-wrap items-center gap-1 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                    <button
                      type="button"
                      onClick={() => insertFormatSnippet("**", "**", "重点说明")}
                      className="min-h-[28px] cursor-pointer border border-[var(--border-hair)] bg-[var(--bg-page)] px-2 text-[var(--ink-secondary)] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)]"
                    >
                      加粗
                    </button>
                    <button
                      type="button"
                      onClick={() => insertFormatSnippet("- ", "", "要点内容")}
                      className="min-h-[28px] cursor-pointer border border-[var(--border-hair)] bg-[var(--bg-page)] px-2 text-[var(--ink-secondary)] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)]"
                    >
                      列表
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        insertFormatSnippet("[", "](https://powlshaw.com)", "链接文字")
                      }
                      className="min-h-[28px] cursor-pointer border border-[var(--border-hair)] bg-[var(--bg-page)] px-2 text-[var(--ink-secondary)] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)]"
                    >
                      链接
                    </button>
                    <button
                      type="button"
                      aria-pressed={previewDetail}
                      onClick={() => setPreviewDetail((prev) => !prev)}
                      className={`min-h-[28px] cursor-pointer border px-2 transition-colors ${
                        previewDetail
                          ? "border-[var(--accent-vermilion)] bg-[var(--surface-bulletin-latest)] text-[var(--accent-vermilion-ink)]"
                          : "border-[var(--border-hair)] bg-[var(--bg-page)] text-[var(--ink-secondary)] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {previewDetail ? "继续撰写" : "预览"}
                    </button>
                  </div>
                </div>

                {previewDetail ? (
                  <div className="ps-bulletin-prose min-h-[8.5rem] border border-[var(--border-hair)] bg-[var(--bg-page)] p-3.5">
                    {detailPreviewBlocks.length === 0 ? (
                      <p className="m-0 text-[var(--ink-muted)]">
                        未填写正文时，该公告在首页与公告页将以简洁单行快讯呈现。
                      </p>
                    ) : (
                      detailPreviewBlocks.map((lines, bIdx) => {
                        if (lines.every((line) => /^[-*]\s+/.test(line))) {
                          return (
                            <ul key={bIdx}>
                              {lines.map((line, lIdx) => (
                                <li key={lIdx}>
                                  {renderSafeInlinePreview(line.replace(/^[-*]\s+/, ""))}
                                </li>
                              ))}
                            </ul>
                          );
                        }
                        return (
                          <p key={bIdx}>
                            {lines.map((line, lIdx) => (
                              <span key={lIdx}>
                                {lIdx > 0 ? <br /> : null}
                                {renderSafeInlinePreview(line.replace(/^[-*]\s+/, "• "))}
                              </span>
                            ))}
                          </p>
                        );
                      })
                    )}
                  </div>
                ) : (
                  <textarea
                    ref={detailInputRef}
                    id="admin-bulletin-detail"
                    rows={6}
                    maxLength={BULLETIN_DETAIL_MAX_CHARS}
                    placeholder="可补充日程、规则说明或链接（支持 **加粗**、- 列表、[链接](https://...)）；不填则直接以单行发布……"
                    value={detailMarkdown}
                    onChange={(e) => {
                      markDirty();
                      setDetailMarkdown(e.target.value);
                    }}
                    className="w-full resize-y border border-[var(--border-control)] bg-[var(--bg-page)] px-3 py-2.5 font-[family-name:var(--font-body-serif)] text-[0.94rem] leading-[1.75] text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-[var(--ink-primary)]"
                  />
                )}
                <p className="m-0 mt-1 text-right font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                  {detailMarkdown.trim().length} / {BULLETIN_DETAIL_MAX_CHARS}
                </p>
              </div>

              {/* Clean Publish Options Strip */}
              <div className="space-y-3 border-t border-[var(--border-hair)] pt-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)]">
                    <input
                      type="checkbox"
                      checked={isPinned}
                      onChange={(e) => {
                        markDirty();
                        setIsPinned(e.target.checked);
                      }}
                      className="h-4 w-4 accent-[var(--ink-primary)]"
                    />
                    <span>{p3Copy.adminP3.bulletinPinnedLabel}</span>
                  </label>

                  <button
                    type="button"
                    aria-expanded={showSchedule}
                    onClick={() => setShowSchedule((prev) => !prev)}
                    className="inline-flex min-h-[34px] ps-tap-44 cursor-pointer items-center gap-1 border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] underline underline-offset-4 hover:text-[var(--ink-primary)]"
                  >
                    <span>
                      {showSchedule
                        ? "收起指定时间"
                        : publishNowRequested
                          ? "已设为立即发布"
                          : publishedAtInput.trim()
                            ? `已定时：${publishedAtInput.replace("T", " ")}`
                            : "定时 / 指定日期"}
                    </span>
                  </button>
                </div>

                {showSchedule ? (
                  <div className="space-y-2 border border-dashed border-[var(--border-hair)] bg-[var(--bg-page)] p-3">
                    <HairlineInput
                      label={p3Copy.adminP3.bulletinPublishedAtLabel}
                      type="datetime-local"
                      value={publishedAtInput}
                      onChange={(e) => {
                        markDirty();
                        setPublishNowRequested(false);
                        setPublishedAtInput(e.target.value);
                      }}
                      className="font-[family-name:var(--font-mono)]"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] font-[family-name:var(--font-ui)] text-[var(--ink-muted)]">
                      <span>收起本栏不会清空已填时间；如需立即发布请点击右侧按钮。</span>
                      <button
                        type="button"
                        onClick={() => {
                          markDirty();
                          setPublishedAtInput("");
                          setPublishNowRequested(true);
                        }}
                        className="cursor-pointer border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2 py-0.5 font-medium text-[var(--ink-primary)] hover:border-[var(--accent-vermilion)] hover:text-[var(--accent-vermilion-ink)]"
                      >
                        设为立即发布
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <ArictiaButton type="submit" tone="zone" disabled={savingBulletin}>
                    {savingBulletin
                      ? catalog.chrome.status.loadingDelayed
                      : editingId
                        ? "保存修改"
                        : p3Copy.adminP3.bulletinSaveAction}
                  </ArictiaButton>
                  {editingId ? (
                    <PaperButton variant="secondary" onClick={resetBulletinForm}>
                      {p3Copy.adminP3.bulletinCancelEdit}
                    </PaperButton>
                  ) : null}
                </div>
              </div>
            </form>
          </GroupCard>

          {/* Right: Separated Affairs Notices List (1-Click Pin) + Folded Changelog */}
          <div className="space-y-4">
            <GroupCard
              title={`已发布站务公告（${affairsBulletins.length}）`}
              headerAction={
                <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  可一键置顶或取消置顶
                </span>
              }
            >
              {affairsBulletins.length === 0 ? (
                <div className="border border-dashed border-[var(--border-hair)] bg-[var(--bg-page)] px-4 py-6 text-center">
                  <p className="m-0 font-[family-name:var(--font-body-serif)] text-[0.94rem] text-[var(--ink-secondary)]">
                    还没有站务公告
                  </p>
                  <p className="m-0 mt-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                    在左侧填写标题即可一键发布，勾选「置顶强调」将在首页和公告页高亮展示。
                  </p>
                </div>
              ) : (
                <ul className="m-0 list-none space-y-3 p-0">
                  {affairsBulletins.map((item) => {
                    const hasDetail = Boolean(
                      item.detailMarkdown && item.detailMarkdown.trim().length > 0,
                    );
                    const isEditing = editingId === item.id;
                    const isToggling = togglingPinId === item.id;

                    return (
                      <li
                        key={item.id}
                        className={`border border-[var(--border-hair)] bg-[var(--bg-panel)] p-3.5 ${
                          item.isPinned ? "border-l-2 border-l-[var(--accent-vermilion)]" : ""
                        } ${isEditing ? "ring-1 ring-[var(--ink-primary)]" : ""}`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            {item.isPinned ? (
                              <span className="border border-[var(--accent-vermilion)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] leading-none font-medium text-[var(--accent-vermilion-ink)]">
                                {catalog.pages.salon.pinnedBadge}
                              </span>
                            ) : null}
                            <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                              {formatShanghaiDate(item.publishedAt)}
                            </span>
                            {hasDetail ? (
                              <span className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] leading-none font-medium text-[var(--ink-secondary)]">
                                含正文
                              </span>
                            ) : null}
                          </div>
                        </div>

                        <p className="m-0 mt-2 font-[family-name:var(--font-body-serif)] text-[0.96rem] leading-[1.65] text-[var(--ink-primary)]">
                          {item.bodyMd}
                        </p>

                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={isToggling}
                            onClick={() => void handleQuickTogglePin(item)}
                            className={`inline-flex min-h-[34px] ps-tap-44 cursor-pointer items-center border px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium transition-colors ${
                              item.isPinned
                                ? "border-[var(--accent-vermilion)] bg-[var(--surface-bulletin-latest)] text-[var(--accent-vermilion-ink)]"
                                : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] hover:border-[var(--accent-vermilion)] hover:text-[var(--accent-vermilion-ink)]"
                            }`}
                          >
                            {isToggling ? "更新中…" : item.isPinned ? "取消置顶" : "设为置顶"}
                          </button>
                          <PaperButton variant="secondary" onClick={() => handleStartEdit(item)}>
                            <Icon name="pen-line" size={14} />
                            <span>{p3Copy.adminP3.bulletinEditAction}</span>
                          </PaperButton>
                          <DangerConfirmAction
                            label={p3Copy.adminP3.bulletinDeleteAction}
                            confirmTitle={p3Copy.adminP3.bulletinDeleteAction}
                            confirmDescription={
                              <>
                                <p className="m-0">{p3Copy.adminP3.bulletinDeleteConfirm}</p>
                                <p className="m-0 mt-2 font-[family-name:var(--font-body-serif)] text-[0.92rem] text-[var(--ink-secondary)]">
                                  {item.bodyMd}
                                </p>
                              </>
                            }
                            disabled={deletingId === item.id}
                            onConfirm={() => handleDeleteBulletin(item.id)}
                          />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </GroupCard>

            {/* System Changelog Kept Folded & Out of the Way */}
            {changelogBulletins.length > 0 ? (
              <details className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] shadow-[var(--shadow-sheet-subtle)]">
                <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]">
                  <span>站点更新日志（{changelogBulletins.length} · 发版自动同步）</span>
                  <span className="text-[12px] text-[var(--ink-muted)]">展开查看</span>
                </summary>
                <div className="space-y-3 border-t border-[var(--border-hair)] p-4">
                  <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                    每次站点与客户端发版时自动同步，日常发站务公告无需改动此处。
                  </p>
                  {changelogBulletins.map((item) => (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-2 border border-[var(--border-hair)] bg-[var(--bg-panel)] p-3"
                    >
                      <div className="min-w-0">
                        <div className="font-[family-name:var(--font-body-serif)] text-[0.92rem] text-[var(--ink-primary)]">
                          {item.bodyMd}
                        </div>
                        <div className="mt-0.5 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                          {formatShanghaiDate(item.publishedAt)}
                        </div>
                      </div>
                      <PaperButton variant="secondary" onClick={() => handleStartEdit(item)}>
                        <Icon name="pen-line" size={14} />
                        <span>手动编辑</span>
                      </PaperButton>
                    </div>
                  ))}
                </div>
              </details>
            ) : null}
          </div>
        </div>
      </IndexTabPanel>

      <IndexTabPanel tabId={`${tabBaseId}-about`} active={activeTab === "about"}>
        <div>
          <GroupCard title={p3Copy.about.pageTitle}>
            <div className="mb-4 flex justify-end">
              <Link
                href="/about"
                className="inline-flex min-h-[40px] ps-tap-44 items-center gap-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] no-underline underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline"
              >
                <span>{p3Copy.about.pageTitle}</span>
                <Icon name="arrow-up-right" size={13} />
              </Link>
            </div>

            <form onSubmit={(e) => void handleSaveAboutCharter(e)} className="space-y-4">
              <div>
                <HairlineTextarea
                  label={p3Copy.adminP3.aboutMarkdownLabel}
                  placeholder={p3Copy.adminP3.aboutMarkdownPlaceholder}
                  rows={14}
                  maxLength={ABOUT_MAX_CHARS}
                  value={charterMd}
                  onChange={(e) => setCharterMd(e.target.value)}
                  className="font-[family-name:var(--font-mono)] text-[0.88rem]"
                />
                <p className="m-0 mt-1 text-right font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                  {charterMd.length} / {ABOUT_MAX_CHARS}
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hair)] pt-5">
                <PaperButton variant="secondary" onClick={() => setCharterMd("")}>
                  {p3Copy.adminP3.aboutClearAction}
                </PaperButton>

                <ArictiaButton type="submit" tone="zone" disabled={savingAbout}>
                  {savingAbout
                    ? catalog.chrome.status.loadingDelayed
                    : p3Copy.adminP3.aboutSaveAction}
                </ArictiaButton>
              </div>
            </form>
          </GroupCard>
        </div>
      </IndexTabPanel>
    </DeskAdminShell>
  );
}
