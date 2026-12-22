"use client";

import { useExtraCopy } from "@/lib/ui/site-copy-context";
import { useMemo, useRef, useState, type ChangeEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LAYOUT_PRESETS, type LayoutPreset } from "@powlshaw/contracts";
import { importDocxAction } from "@/app/(editorial)/desk/editor/actions";
import { convertMarkdownToStudioHtml } from "@/components/studio/tiptap-extensions";
import { ArictiaButton, FieldError, PaperButton, StatusNotice } from "@/components/primitives";

export interface MailIntakeTrackOption {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

export interface MailIntakeRowView {
  readonly submissionId: string;
  readonly workId: string;
  readonly workSlug: string;
  readonly title: string;
  readonly trackSlug: string;
  readonly trackName: string;
  readonly bylineDisplay: string;
  readonly createdAt: string;
  readonly claimStatus: "unclaimed" | "pending" | "claimed";
  readonly pendingClaimCreatedAt: string | null;
}

export interface MailIntakeClientProps {
  readonly eventSlug: string;
  readonly intakeOpen: boolean;
  readonly reviewOpen: boolean;
  readonly tracks: readonly MailIntakeTrackOption[];
  readonly rows: readonly MailIntakeRowView[];
}

interface DraftRow {
  readonly draftId: string;
  readonly idempotencyKey: string;
  readonly sourceName: string;
  title: string;
  byline: string;
  contentText: string;
  trackSlug: string;
  layoutPreset: LayoutPreset;
  format: "txt" | "md" | "docx";
}

interface RowOutcome {
  readonly status: "created" | "duplicate" | "failed";
  readonly workSlug: string | null;
  readonly code: string | null;
  readonly message: string | null;
}

type FilterKey = "all" | "pending" | "unclaimed" | "claimed";
type Feedback = { readonly variant: "success" | "error" | "info"; readonly message: string };

const MAX_ROWS = 20;
const MAX_TEXT_CHARS = 100_000;

function newKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `k-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function titleFromFileName(name: string): string {
  return name.replace(/\.[^.]+$/, "").trim() || name.trim();
}

/** `---` alone on a line splits one pasted mail dump into several pieces. */
function splitPieces(text: string): string[] {
  return text
    .split(/\n[ \t]*-{3,}[ \t]*\n/)
    .map((piece) => piece.trim())
    .filter((piece) => piece.length > 0);
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function pendingBadge(row: MailIntakeRowView): { label: string; className: string } {
  if (row.claimStatus === "pending") {
    return {
      label: "待审核",
      className: "border-[var(--accent-vermilion-ink)] text-[var(--accent-vermilion-ink)]",
    };
  }
  if (row.claimStatus === "claimed") {
    return {
      label: "已认领",
      className: "border-[var(--border-hair)] text-[var(--ink-secondary)]",
    };
  }
  return { label: "未认领", className: "border-[var(--border-hair)] text-[var(--ink-primary)]" };
}

export function MailIntakeClient({
  eventSlug,
  intakeOpen,
  reviewOpen,
  tracks,
  rows,
}: Readonly<MailIntakeClientProps>) {
  const studioCopy = useExtraCopy("studio");
  const p2Copy = useExtraCopy("p2");
  const formCopy = useExtraCopy("forms");
  const COPY = studioCopy.intake;
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [drafts, setDrafts] = useState<DraftRow[]>([]);
  const [batchTrackSlug, setBatchTrackSlug] = useState<string>(
    tracks.length === 1 ? (tracks[0]?.slug ?? "") : "",
  );
  const [splitOnRule, setSplitOnRule] = useState(false);
  const [outcomes, setOutcomes] = useState<Record<string, RowOutcome>>({});
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [filter, setFilter] = useState<FilterKey>("all");
  const [query, setQuery] = useState("");
  const batchId = useRef<string | null>(null);
  const [importing, setImporting] = useState(false);
  const waiting = drafts.filter(
    (draft) => !outcomes[draft.draftId] || outcomes[draft.draftId]?.status === "failed",
  );
  const [expanded, setExpanded] = useState<string | null>(null);
  const [issue, setIssue] = useState<{ id: string; message: string } | null>(null);

  const filteredRows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return rows.filter((row) => {
      if (filter === "pending" && row.claimStatus !== "pending") return false;
      if (filter === "unclaimed" && row.claimStatus !== "unclaimed") return false;
      if (filter === "claimed" && row.claimStatus !== "claimed") return false;
      if (needle.length === 0) return true;
      return (
        row.title.toLowerCase().includes(needle) ||
        row.bylineDisplay.toLowerCase().includes(needle) ||
        row.workSlug.toLowerCase().includes(needle)
      );
    });
  }, [rows, filter, query]);

  const pendingCount = rows.filter((row) => row.claimStatus === "pending").length;
  const unclaimedCount = rows.filter((row) => row.claimStatus === "unclaimed").length;

  async function importFiles(files: FileList | null): Promise<void> {
    if (!files?.length || busy || importing) return;
    const incoming: DraftRow[] = [];
    let dropped = 0;
    setImporting(true);
    try {
      for (const file of Array.from(files)) {
        if (!/\.(txt|text|md|markdown|docx)$/i.test(file.name) || file.size > 15 * 1024 * 1024) {
          dropped++;
          continue;
        }
        try {
          const format = /\.docx$/i.test(file.name)
            ? "docx"
            : /\.(md|markdown)$/i.test(file.name)
              ? "md"
              : "txt";
          let text: string;
          if (format === "docx") {
            const data = new FormData();
            data.set("file", file);
            const result = await importDocxAction(data);
            if (!result.ok) {
              dropped++;
              continue;
            }
            text = result.html;
          } else text = await file.text();
          if (!text.trim()) {
            dropped++;
            continue;
          }
          const pieces = splitOnRule && format !== "docx" ? splitPieces(text) : [text];
          pieces.forEach((piece, index) => {
            incoming.push({
              draftId: newKey(),
              idempotencyKey: newKey(),
              sourceName: file.name,
              title: titleFromFileName(file.name) + (pieces.length > 1 ? ` ${index + 1}` : ""),
              byline: "",
              contentText: piece,
              trackSlug: "",
              layoutPreset: "classic_book",
              format,
            });
          });
        } catch {
          dropped++;
        }
      }
      const room = Math.max(0, MAX_ROWS - drafts.length);
      setDrafts((current) => [...current, ...incoming.slice(0, room)]);
      const added = Math.min(room, incoming.length);
      setFeedback({
        variant: added ? "info" : "error",
        message: [
          added ? `${COPY.count} ${added} 篇` : COPY.empty,
          dropped ? `${dropped} ${COPY.dropError}` : "",
          added < incoming.length ? COPY.noMore : "",
        ]
          .filter(Boolean)
          .join(" · "),
      });
    } finally {
      setImporting(false);
    }
  }

  function updateDraft(
    draftId: string,
    patch: Partial<
      Pick<DraftRow, "title" | "byline" | "contentText" | "layoutPreset" | "trackSlug">
    >,
  ): void {
    if (issue && Object.keys(patch).some((field) => issue.id === `${draftId}-${field}`))
      setIssue(null);
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.draftId !== draftId) return draft;
        return { ...draft, ...patch };
      }),
    );
    setOutcomes((current) => {
      if (!current[draftId]) return current;
      const next = { ...current };
      delete next[draftId];
      return next;
    });
  }

  function removeDraft(draftId: string): void {
    setDrafts((current) => current.filter((draft) => draft.draftId !== draftId));
    setOutcomes((current) => {
      const next = { ...current };
      delete next[draftId];
      return next;
    });
  }

  async function submitDrafts(onlyFailed: boolean): Promise<void> {
    if (busy) return;
    const actionable = waiting.filter((draft) => {
      if (!onlyFailed) return true;
      return outcomes[draft.draftId]?.status === "failed";
    });
    if (actionable.length === 0) {
      setFeedback({
        variant: "info",
        message: onlyFailed ? "没有待重试的失败行。" : "先载入至少一篇正文。",
      });
      return;
    }
    setIssue(null);
    for (const draft of actionable) {
      const titleError = !draft.title.trim()
        ? formCopy.intakeTitle
        : draft.title.trim().length > 200
          ? formCopy.tooLong(200)
          : null;
      const bodyError = !draft.contentText.trim()
        ? formCopy.intakeBody
        : draft.contentText.length > MAX_TEXT_CHARS
          ? formCopy.tooLong(MAX_TEXT_CHARS)
          : null;
      const message = titleError || bodyError;
      if (message) {
        const id = `${draft.draftId}-${titleError ? "title" : "contentText"}`;
        setFeedback(null);
        setIssue({ id, message: formCopy.intakeError(drafts.indexOf(draft) + 1, message) });
        if (!titleError) setExpanded(draft.draftId);
        window.requestAnimationFrame(() => document.getElementById(id)?.focus());
        return;
      }
    }
    batchId.current ??= newKey();
    setBusy(true);
    setFeedback(null);
    try {
      const response = await fetch(
        `/api/curator/events/${encodeURIComponent(eventSlug)}/mail-intake`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-ps-request": "mail-intake" },
          body: JSON.stringify({
            batchId: batchId.current,
            ...(batchTrackSlug.length > 0 ? { trackSlug: batchTrackSlug } : {}),
            rows: actionable.map((draft) => ({
              idempotencyKey: draft.idempotencyKey,
              title: draft.title.trim(),
              penName: draft.byline.trim() || null,
              layoutPreset: draft.layoutPreset,
              ...(draft.format === "txt"
                ? { contentText: draft.contentText }
                : {
                    contentHtml:
                      draft.format === "md"
                        ? convertMarkdownToStudioHtml(draft.contentText)
                        : draft.contentText,
                  }),
              ...(batchTrackSlug.length === 0 && draft.trackSlug.length > 0
                ? { trackSlug: draft.trackSlug }
                : {}),
            })),
          }),
        },
      );
      const payload = (await response.json().catch(() => null)) as {
        error?: string;
        message?: string;
        rows?: {
          index: number;
          idempotencyKey: string;
          status: "created" | "duplicate" | "failed";
          workSlug?: string;
          code?: string;
          message?: string;
        }[];
      } | null;
      if (!response.ok || payload === null) {
        setFeedback({
          variant: "error",
          message:
            payload?.message ??
            (response.status === 403
              ? "你没有本场编务权限。"
              : response.status === 409
                ? COPY.removed
                : `代收失败（HTTP ${response.status}）。`),
        });
        return;
      }
      const byKey = new Map((payload.rows ?? []).map((row) => [row.idempotencyKey, row]));
      const nextOutcomes: Record<string, RowOutcome> = { ...outcomes };
      for (const draft of actionable) {
        const row = byKey.get(draft.idempotencyKey);
        if (!row) continue;
        nextOutcomes[draft.draftId] = {
          status: row.status,
          workSlug: row.workSlug ?? null,
          code: row.code ?? null,
          message: row.message ?? null,
        };
      }
      setOutcomes(nextOutcomes);
      const created = (payload.rows ?? []).filter((row) => row.status === "created").length;
      const duplicates = (payload.rows ?? []).filter((row) => row.status === "duplicate").length;
      const failed = (payload.rows ?? []).filter((row) => row.status === "failed").length;
      setFeedback({
        variant: failed > 0 ? "error" : "success",
        message: `成功 ${created} 篇，已代收过 ${duplicates} 篇，失败 ${failed} 篇。`,
      });
      if (created > 0) router.refresh();
    } catch {
      setFeedback({
        variant: "error",
        message: COPY.retryHint,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-10">
      <section
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          void importFiles(event.dataTransfer.files);
        }}
        aria-labelledby="intake-upload-title"
        className="flex flex-col gap-5"
      >
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.18em] text-[var(--ink-secondary)] uppercase">
              批量代收 · 邮件稿
            </p>
            <h2
              id="intake-upload-title"
              className="mt-1 font-[family-name:var(--font-serif)] text-[1.45rem] text-[var(--ink-primary)]"
            >
              {COPY.heading}
            </h2>
          </div>
          <p className="max-w-[34rem] font-[family-name:var(--font-ui)] text-[13px] font-medium leading-[1.7] text-[var(--ink-secondary)]">
            {COPY.description}
            <Link
              className="ps-tap-44 inline-flex min-h-[44px] items-center underline underline-offset-2"
              href="/desk/claims"
            >
              认领页
            </Link>{" "}
            逐篇申请。
          </p>
        </div>

        {!intakeOpen ? <StatusNotice variant="info">{COPY.closed}</StatusNotice> : null}
        {!tracks.length ? <StatusNotice variant="error">{COPY.noTrack}</StatusNotice> : null}
        <div className="flex flex-wrap items-center gap-3 border-y border-[var(--border-hair)] py-3">
          <input
            ref={fileInputRef}
            type="file"
            accept=".txt,.md,.markdown,.docx,text/plain,text/markdown,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/octet-stream"
            aria-label={COPY.fileAction}
            disabled={busy || importing}
            multiple
            className="sr-only"
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              void importFiles(event.target.files);
              event.target.value = "";
            }}
          />
          <ArictiaButton
            disabled={importing || busy}
            onClick={() => fileInputRef.current?.click()}
            tone="zone"
            leadingGlyph="＋"
          >
            {importing ? COPY.upload : COPY.fileAction}
          </ArictiaButton>
          <label className="ps-tap-44 flex min-h-[44px] items-center gap-2 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-secondary)]">
            <input
              type="checkbox"
              checked={splitOnRule}
              onChange={(event) => setSplitOnRule(event.target.checked)}
            />
            单文件内用 <code className="text-[12px] font-medium">---</code> 行拆成多篇
          </label>
          {tracks.length > 1 ? (
            <label className="ml-auto flex items-center gap-2 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-secondary)]">
              本批赛道
              <select
                value={batchTrackSlug}
                onChange={(event) => setBatchTrackSlug(event.target.value)}
                className="min-h-[44px] border-b border-[var(--border-control)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-vermilion-ink)] bg-transparent px-1 font-[family-name:var(--font-ui)] text-[0.82rem] max-sm:text-[16px] text-[var(--ink-primary)]"
              >
                <option value="">逐篇选择</option>
                {tracks.map((track) => (
                  <option key={track.id} value={track.slug}>
                    {track.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
            单批 {MAX_ROWS} 篇 · 单篇 {MAX_TEXT_CHARS.toLocaleString("zh-CN")} 字
          </span>
        </div>

        {feedback ? (
          <StatusNotice variant={feedback.variant}>{feedback.message}</StatusNotice>
        ) : null}

        {drafts.length > 0 ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="font-[family-name:var(--font-ui)] text-[0.82rem] text-[var(--ink-secondary)]">
                预览 {drafts.length} 篇 · {COPY.batchHint}
              </p>
              <div className="flex items-center gap-2">
                <PaperButton
                  variant="secondary"
                  onClick={() => {
                    setDrafts([]);
                    setOutcomes({});
                    batchId.current = null;
                    setFeedback(null);
                  }}
                  disabled={busy || importing}
                >
                  清空预览
                </PaperButton>
                <ArictiaButton
                  onClick={() => void submitDrafts(false)}
                  disabled={busy || importing || !tracks.length || !waiting.length}
                  tone="ink"
                >
                  {busy
                    ? "正在发布…"
                    : waiting.length
                      ? `发布 ${waiting.length} 篇`
                      : COPY.submitted}
                </ArictiaButton>
              </div>
            </div>
            <table className="w-full table-fixed border-collapse border-y border-[var(--border-hair)]">
              <caption className="sr-only">{COPY.heading}</caption>
              <tbody>
                {drafts.map((draft, index) => {
                  const outcome = outcomes[draft.draftId];
                  const titleId = `${draft.draftId}-title`;
                  const contentId = `${draft.draftId}-contentText`;
                  return (
                    <tr key={draft.draftId} className="border-b border-[var(--border-hair)]">
                      <td className="py-4">
                        <fieldset
                          className="flex min-w-0 flex-col gap-3"
                          disabled={
                            busy || outcome?.status === "created" || outcome?.status === "duplicate"
                          }
                        >
                          <div className="flex flex-wrap items-center gap-3">
                            <span className="font-[family-name:var(--font-serif)] text-[0.92rem] text-[var(--ink-secondary)]">
                              {String(index + 1).padStart(2, "0")}
                            </span>
                            <input
                              aria-label={`第 ${index + 1} 篇标题`}
                              id={titleId}
                              aria-invalid={issue?.id === titleId}
                              aria-describedby={
                                issue?.id === titleId ? `${titleId}-error` : undefined
                              }
                              value={draft.title}
                              maxLength={200}
                              onChange={(event) =>
                                updateDraft(draft.draftId, { title: event.target.value })
                              }
                              className="min-h-[44px] min-w-0 basis-56 flex-1 border-b border-[var(--border-control)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-vermilion-ink)] bg-transparent px-1 py-1.5 font-[family-name:var(--font-serif)] text-[1rem] max-sm:text-[16px] text-[var(--ink-primary)]"
                            />
                            <input
                              aria-label={`第 ${index + 1} 篇署名（可留空）`}
                              value={draft.byline}
                              maxLength={24}
                              placeholder="署名（可留空）"
                              onChange={(event) =>
                                updateDraft(draft.draftId, { byline: event.target.value })
                              }
                              className="min-h-[44px] w-[11rem] border-b border-[var(--border-control)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-vermilion-ink)] bg-transparent px-1 py-1.5 font-[family-name:var(--font-ui)] text-[0.84rem] max-sm:text-[16px] text-[var(--ink-primary)]"
                            />
                            <select
                              aria-label={`${COPY.layout} ${index + 1}`}
                              value={draft.layoutPreset}
                              className="min-h-[44px] border-b border-[var(--border-control)] bg-[var(--bg-sheet)] font-[family-name:var(--font-ui)] text-[13px] max-sm:text-[16px] font-medium"
                              onChange={(event) =>
                                updateDraft(draft.draftId, {
                                  layoutPreset: event.target.value as LayoutPreset,
                                })
                              }
                            >
                              {LAYOUT_PRESETS.map((layout) => (
                                <option key={layout} value={layout}>
                                  {p2Copy.studio.presets[layout].name}
                                </option>
                              ))}
                            </select>
                            {tracks.length > 1 && batchTrackSlug.length === 0 ? (
                              <select
                                aria-label={`第 ${index + 1} 篇赛道`}
                                value={draft.trackSlug}
                                onChange={(event) =>
                                  updateDraft(draft.draftId, { trackSlug: event.target.value })
                                }
                                className="min-h-[44px] border-b border-[var(--border-control)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-vermilion-ink)] bg-transparent px-1 font-[family-name:var(--font-ui)] text-[0.82rem] max-sm:text-[16px]"
                              >
                                <option value="">选择赛道</option>
                                {tracks.map((track) => (
                                  <option key={track.id} value={track.slug}>
                                    {track.name}
                                  </option>
                                ))}
                              </select>
                            ) : null}
                            <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                              {draft.contentText.length.toLocaleString("zh-CN")} 字 ·{" "}
                              {draft.sourceName}
                            </span>
                            <button
                              type="button"
                              onClick={() => removeDraft(draft.draftId)}
                              className="ps-tap-44 min-h-[44px] min-w-[44px] px-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] underline underline-offset-2"
                              aria-label={`移除第 ${index + 1} 篇`}
                            >
                              移除
                            </button>
                          </div>
                          <FieldError
                            id={`${titleId}-error`}
                            message={issue?.id === titleId ? issue.message : null}
                          />
                          <details
                            className="group"
                            open={expanded === draft.draftId}
                            onToggle={(event) => {
                              const open = (event.currentTarget as HTMLDetailsElement).open;
                              if (open) setExpanded(draft.draftId);
                              else
                                setExpanded((current) =>
                                  current === draft.draftId ? null : current,
                                );
                            }}
                          >
                            <summary className="ps-tap-44 min-h-[44px] cursor-pointer font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                              {COPY.preview} ·{" "}
                              {draft.format === "docx" ? "HTML" : draft.format.toUpperCase()}
                            </summary>
                            <textarea
                              aria-label={`第 ${index + 1} 篇正文`}
                              id={contentId}
                              aria-invalid={issue?.id === contentId}
                              aria-describedby={
                                issue?.id === contentId ? `${contentId}-error` : undefined
                              }
                              value={draft.contentText}
                              onChange={(event) =>
                                updateDraft(draft.draftId, { contentText: event.target.value })
                              }
                              rows={5}
                              className="mt-2 w-full border border-[var(--border-control)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-vermilion-ink)] bg-[var(--bg-subtle)] p-3 font-[family-name:var(--font-serif)] text-[0.9rem] max-sm:text-[16px] leading-[1.8] text-[var(--ink-primary)]"
                            />
                            <FieldError
                              id={`${contentId}-error`}
                              message={issue?.id === contentId ? issue.message : null}
                            />
                          </details>
                        </fieldset>
                        {outcome ? (
                          <p
                            role="status"
                            className={`font-[family-name:var(--font-ui)] text-[13px] font-medium ${
                              outcome.status === "failed"
                                ? "text-[var(--accent-vermilion-ink)]"
                                : "text-[var(--ink-secondary)]"
                            }`}
                          >
                            {outcome.status === "created"
                              ? COPY.result
                              : outcome.status === "duplicate"
                                ? COPY.duplicate
                                : (outcome.message ?? COPY.failed)}
                          </p>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="flex flex-wrap items-center gap-3">
              <PaperButton
                variant="secondary"
                onClick={() => void submitDrafts(true)}
                disabled={
                  busy ||
                  importing ||
                  !tracks.length ||
                  !Object.values(outcomes).some((item) => item.status === "failed")
                }
              >
                {COPY.retry}
              </PaperButton>
            </div>
          </div>
        ) : (
          <div className="border border-dashed border-[var(--border-hair)] px-5 py-10 text-center">
            <p className="font-[family-name:var(--font-serif)] text-[1rem] text-[var(--ink-secondary)]">
              {COPY.supported}
            </p>
            <p className="mt-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
              {COPY.claimHint}
            </p>
          </div>
        )}
      </section>

      <section aria-labelledby="intake-claims-title" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.18em] text-[var(--ink-secondary)] uppercase">
              {COPY.claimHint}
            </p>
            <h2
              id="intake-claims-title"
              className="mt-1 font-[family-name:var(--font-serif)] text-[1.45rem] text-[var(--ink-primary)]"
            >
              本场代收作品
            </h2>
            <p className="mt-1 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-secondary)]">
              共 {rows.length} 篇 · 待审核 {pendingCount} · 未认领 {unclaimedCount}
              {reviewOpen ? " · 评议已开放" : " · 评议未开放"}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
              筛选
              <select
                value={filter}
                onChange={(event) => setFilter(event.target.value as FilterKey)}
                className="ml-2 min-h-[44px] border-b border-[var(--border-control)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-vermilion-ink)] bg-transparent px-1 font-[family-name:var(--font-ui)] text-[0.82rem] max-sm:text-[16px]"
              >
                <option value="all">全部</option>
                <option value="pending">待审核</option>
                <option value="unclaimed">未认领</option>
                <option value="claimed">已认领</option>
              </select>
            </label>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜标题 / 署名 / slug"
              aria-label="搜索代收作品"
              className="min-h-[44px] w-full border-b border-[var(--border-control)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-vermilion-ink)] bg-transparent px-1 font-[family-name:var(--font-ui)] text-[0.82rem] max-sm:text-[16px] sm:w-[13rem]"
            />
          </div>
        </div>

        {filteredRows.length === 0 ? (
          <p className="border border-dashed border-[var(--border-hair)] px-5 py-8 text-center font-[family-name:var(--font-ui)] text-[0.84rem] text-[var(--ink-secondary)]">
            {rows.length === 0 ? "本场还没有代收作品。" : "没有符合筛选条件的作品。"}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[52rem] border-collapse text-left">
              <thead>
                <tr className="border-b border-[var(--border-hair)] font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.1em] text-[var(--ink-secondary)] uppercase">
                  <th className="py-2 pr-3 font-normal">作品</th>
                  <th className="py-2 pr-3 font-normal">署名</th>
                  <th className="py-2 pr-3 font-normal">赛道</th>
                  <th className="py-2 pr-3 font-normal">代收时间</th>
                  <th className="py-2 pr-3 font-normal">认领</th>
                  <th className="py-2 font-normal">操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((row) => {
                  const badge = pendingBadge(row);
                  return (
                    <tr
                      key={row.submissionId}
                      className="border-b border-[var(--border-hair)] align-top"
                    >
                      <td className="py-3 pr-3">
                        <Link
                          href={`/works/${row.workSlug}`}
                          className="ps-tap-44 inline-flex min-h-[44px] items-center font-[family-name:var(--font-serif)] text-[0.94rem] text-[var(--ink-primary)] underline-offset-4 hover:underline"
                        >
                          {row.title}
                        </Link>
                        <p className="mt-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                          /{row.workSlug}
                        </p>
                      </td>
                      <td className="py-3 pr-3 font-[family-name:var(--font-ui)] text-[0.82rem]">
                        {row.bylineDisplay}
                      </td>
                      <td className="py-3 pr-3 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-secondary)]">
                        {row.trackName}
                      </td>
                      <td className="py-3 pr-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                        {formatDate(row.createdAt)}
                      </td>
                      <td className="py-3 pr-3">
                        <span
                          className={`inline-flex border px-2 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                        {row.claimStatus === "pending" ? (
                          <p className="mt-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.6] text-[var(--ink-secondary)]">
                            {row.pendingClaimCreatedAt ? formatDate(row.pendingClaimCreatedAt) : ""}
                          </p>
                        ) : null}
                      </td>
                      <td className="py-3">
                        <Link
                          href={`/desk/editor/${encodeURIComponent(row.workId)}`}
                          className="ps-tap-44 inline-flex min-h-[44px] items-center font-[family-name:var(--font-ui)] text-[13px] font-medium underline underline-offset-4"
                        >
                          {COPY.edit}
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
