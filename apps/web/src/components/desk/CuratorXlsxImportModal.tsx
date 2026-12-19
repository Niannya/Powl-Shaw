"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import type { SiteCopyCatalog } from "@powlshaw/contracts";
import { useId, useRef, useState, type ChangeEvent } from "react";
import {
  commitEditorialWorkbookImportAction,
  exportEditorialWorkbookAction,
  previewEditorialWorkbookImportAction,
  type WorkbookDiffPreviewRow,
  type WorkbookImportPreviewResult,
} from "@/app/(editorial)/desk/curator/actions";
import {
  ArictiaButton,
  EmptyState,
  Icon,
  PaperButton,
  PaperDialog,
  SectionRule,
  Stamp,
  StatusNotice,
} from "@/components/primitives";
import { formatSiteCopy } from "@/config/site-copy";
import type { EXTENDED_COPY_SOURCES } from "@/config/copy-atlas";
type P4Copy = (typeof EXTENDED_COPY_SOURCES)["p4"];
import { computeWordDiff } from "@/lib/ui/text-diff";

export interface CuratorXlsxImportModalProps {
  readonly eventSlug: string;
  readonly blindConflictLocked: boolean;
  readonly onImported: () => void;
}

interface FeedbackState {
  readonly variant: "success" | "error" | "info";
  readonly message: string;
}

function triggerBase64XlsxDownload(fileName: string, base64: string): void {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

function renderStatusBadge(status: WorkbookDiffPreviewRow["status"], copy: P4Copy["curator"]) {
  switch (status) {
    case "create":
      return <Stamp variant="ink">{copy.xlsxStatusCreate}</Stamp>;
    case "update":
      return <Stamp variant="ink">{copy.xlsxStatusUpdate}</Stamp>;
    case "unchanged":
      return (
        <span className="border border-[var(--border-hair)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
          {copy.xlsxStatusUnchanged}
        </span>
      );
    case "conflict":
      return <Stamp variant="vermilion-ink">{copy.xlsxStatusConflict}</Stamp>;
    case "error":
      return <Stamp variant="vermilion-ink">{copy.xlsxStatusError}</Stamp>;
  }
}

function formatPassVoteLabel(
  catalog: SiteCopyCatalog,
  vote: WorkbookDiffPreviewRow["passVote"],
): string {
  switch (vote) {
    case "pass":
      return catalog.pages.reviews.votePass;
    case "fail":
      return catalog.pages.reviews.voteFail;
    case "abstain":
      return catalog.pages.reviews.voteAbstain;
    default:
      return "—";
  }
}

export function CuratorXlsxImportModal({
  eventSlug,
  blindConflictLocked,
  onImported,
}: Readonly<CuratorXlsxImportModalProps>) {
  const catalog = useSiteCopy();
  const p4Copy = useExtraCopy("p4");

  const fileInputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [exporting, setExporting] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [preview, setPreview] = useState<WorkbookImportPreviewResult | null>(null);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);

  const copy = p4Copy.curator;

  const handleExport = async () => {
    if (blindConflictLocked || exporting) return;
    setExporting(true);
    setFeedback(null);

    try {
      const result = await exportEditorialWorkbookAction(eventSlug);
      if (!result.ok) {
        setFeedback({ variant: "error", message: result.error.message });
        return;
      }
      triggerBase64XlsxDownload(result.data.fileName, result.data.base64);
      setFeedback({
        variant: "success",
        message: `${catalog.desk.curator.exportEditorWorkbook}（${result.data.fileName}）`,
      });
    } catch {
      setFeedback({
        variant: "error",
        message: catalog.errors.unexpectedErrorDescription,
      });
    } finally {
      setExporting(false);
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file || blindConflictLocked || previewing) return;

    setPreviewing(true);
    setFeedback(null);

    try {
      const formData = new FormData();
      formData.set("file", file);
      const result = await previewEditorialWorkbookImportAction(eventSlug, formData);
      if (!result.ok) {
        setFeedback({ variant: "error", message: result.error.message });
        return;
      }
      setPreview(result.data);
      setDialogOpen(true);
    } catch {
      setFeedback({
        variant: "error",
        message: catalog.errors.unexpectedErrorDescription,
      });
    } finally {
      setPreviewing(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const actionableCount = preview ? preview.counts.create + preview.counts.update : 0;

  const handleCommit = async () => {
    if (!preview || actionableCount === 0 || blindConflictLocked || committing) return;
    setCommitting(true);
    setFeedback(null);

    try {
      const result = await commitEditorialWorkbookImportAction({
        eventSlug,
        rows: preview.rows,
      });
      if (!result.ok) {
        setFeedback({ variant: "error", message: result.error.message });
        return;
      }
      setDialogOpen(false);
      setPreview(null);
      setFeedback({
        variant: "success",
        message: formatSiteCopy(copy.xlsxCommitSuccessTemplate, {
          created: result.data.created,
          updated: result.data.updated,
          skipped: result.data.skipped,
        }),
      });
      onImported();
    } catch {
      setFeedback({
        variant: "error",
        message: catalog.errors.unexpectedErrorDescription,
      });
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <SectionRule eyebrow={copy.xlsxHeading} spacingTop="none" />

      <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.65] text-[var(--ink-secondary)]">
        {copy.xlsxExportHint}
      </p>

      {blindConflictLocked ? (
        <StatusNotice variant="error">{catalog.desk.curator.conflictOfInterestBanner}</StatusNotice>
      ) : null}

      {feedback ? <StatusNotice variant={feedback.variant}>{feedback.message}</StatusNotice> : null}

      <div className="grid grid-cols-1 gap-5 border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-5 sm:grid-cols-2">
        <div className="flex flex-col justify-between gap-4 border-b border-[var(--border-hair)] pb-4 sm:border-r sm:border-b-0 sm:pr-5 sm:pb-0">
          <div className="space-y-1">
            <p className="m-0 font-[family-name:var(--font-display-serif)] text-[1rem] text-[var(--ink-primary)]">
              {catalog.desk.curator.exportEditorWorkbook}
            </p>
            <p className="m-0 font-[family-name:var(--font-mono)] text-[0.78rem] text-[var(--ink-muted)]">
              {eventSlug}-editorial-reviews.xlsx
            </p>
          </div>
          <div>
            <PaperButton
              variant="primary"
              busy={exporting}
              disabled={blindConflictLocked}
              onClick={() => void handleExport()}
            >
              <Icon name="download" size={14} />
              <span>{catalog.desk.curator.exportEditorWorkbook}</span>
            </PaperButton>
          </div>
        </div>

        <div className="flex flex-col justify-between gap-4">
          <div className="space-y-1.5">
            <label
              htmlFor={fileInputId}
              className="block font-[family-name:var(--font-display-serif)] text-[1rem] text-[var(--ink-primary)]"
            >
              {catalog.desk.curator.importEditorWorkbook}
            </label>
            <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
              {copy.xlsxUploadLabel}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={fileInputRef}
              id={fileInputId}
              type="file"
              accept=".xlsx"
              disabled={blindConflictLocked || previewing}
              onChange={(e) => void handleFileChange(e)}
              className="min-h-[44px] w-full cursor-pointer border-b border-[var(--border-control)] py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] file:mr-3 file:min-h-[36px] file:cursor-pointer file:border file:border-[var(--ink-primary)] file:bg-transparent file:px-3 file:py-1 file:font-[family-name:var(--font-ui)] file:text-[12px] file:font-medium file:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:border-dashed disabled:text-[var(--ink-muted)]"
            />
            {previewing ? (
              <span className="font-[family-name:var(--font-marginalia)] text-[0.88rem] text-[var(--ink-muted)]">
                「{catalog.chrome.status.loadingDelayed}」
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <PaperDialog
        open={dialogOpen && preview !== null}
        onClose={() => {
          if (!committing) setDialogOpen(false);
        }}
        title={copy.xlsxPreviewDialogTitle}
        eyebrow={eventSlug}
        closedBy={committing ? "none" : "closerequest"}
        maxWidthClass="max-w-[58rem]"
        footer={
          <>
            <PaperButton
              variant="secondary"
              disabled={committing}
              onClick={() => setDialogOpen(false)}
            >
              {catalog.chrome.nav.mobileDrawerClose}
            </PaperButton>
            <ArictiaButton
              type="button"
              tone="zone"
              disabled={blindConflictLocked || actionableCount === 0 || committing}
              onClick={() => void handleCommit()}
            >
              <Icon name="upload" size={14} />
              <span>
                {committing ? catalog.chrome.status.loadingDelayed : copy.xlsxCommitAction}
              </span>
            </ArictiaButton>
          </>
        }
      >
        {preview ? (
          <div className="space-y-4">
            <StatusNotice variant="info">
              <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium">
                {formatSiteCopy(copy.xlsxSummaryTemplate, {
                  total: preview.counts.total,
                  create: preview.counts.create,
                  update: preview.counts.update,
                  unchanged: preview.counts.unchanged,
                  errors: preview.counts.errors,
                })}
              </span>
            </StatusNotice>

            {preview.parseErrors.length > 0 ? (
              <StatusNotice variant="error">
                <ul className="m-0 list-disc space-y-1 pl-4">
                  {preview.parseErrors.map((err, index) => (
                    <li key={index}>{err}</li>
                  ))}
                </ul>
              </StatusNotice>
            ) : null}

            {preview.rows.length === 0 ? (
              <EmptyState message={catalog.empty.reviewsEventEmpty} showWatermark={false} />
            ) : (
              <div className="max-h-[56svh] space-y-3 overflow-y-auto pr-1">
                {preview.rows.map((row) => {
                  const diffSegments =
                    row.status === "update"
                      ? computeWordDiff(row.oldBodyMarkdown, row.newBodyMarkdown)
                      : null;

                  return (
                    <article
                      key={`${row.rowIndex}-${row.reviewRef}`}
                      className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)] pb-2.5">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span className="font-[family-name:var(--font-mono)] text-[12px] tabular-nums text-[var(--ink-muted)]">
                            #{row.rowIndex}
                          </span>
                          {renderStatusBadge(row.status, copy)}
                          <span className="font-[family-name:var(--font-display-serif)] text-[0.98rem] text-[var(--ink-primary)]">
                            {row.workTitle}
                          </span>
                          <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                            {row.trackName}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                          <span>{row.judgeDisplayName}</span>
                          <span>{formatPassVoteLabel(catalog, row.passVote)}</span>
                          <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
                            v{row.version}
                          </span>
                        </div>
                      </div>

                      {row.reason ? (
                        <p className="m-0 mt-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]">
                          {catalog.chrome.status.errorPrefix} {row.reason}
                        </p>
                      ) : null}

                      {diffSegments ? (
                        <div className="mt-3 whitespace-pre-wrap break-words bg-[var(--bg-whisper)] p-3 font-[family-name:var(--font-body-serif)] text-[0.9rem] leading-[1.75] text-[var(--ink-primary)]">
                          {diffSegments.map((seg, segIdx) => {
                            if (seg.kind === "del") {
                              return (
                                <del key={segIdx} className="ps-diff-del">
                                  {seg.text}
                                </del>
                              );
                            }
                            if (seg.kind === "ins") {
                              return (
                                <ins key={segIdx} className="ps-diff-ins">
                                  {seg.text}
                                </ins>
                              );
                            }
                            return <span key={segIdx}>{seg.text}</span>;
                          })}
                        </div>
                      ) : row.status === "create" ? (
                        <div className="mt-3 whitespace-pre-wrap break-words bg-[var(--bg-whisper)] p-3 font-[family-name:var(--font-body-serif)] text-[0.9rem] leading-[1.75] text-[var(--ink-secondary)]">
                          {row.newBodyMarkdown}
                        </div>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}
      </PaperDialog>
    </div>
  );
}
