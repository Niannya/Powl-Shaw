"use client";

import { useSiteCopy } from "@/lib/ui/site-copy-context";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { CuratorSubmissionRow } from "@/app/(editorial)/desk/curator/_data";
import { confirmSubmissionAdvancementAction } from "@/app/(editorial)/desk/curator/actions";
import {
  EmptyState,
  HairlineInput,
  HairlineSelect,
  Icon,
  PaperButton,
  PaperDialog,
  SectionRule,
  StatusNotice,
} from "@/components/primitives";
import { WorkDisclosureActions } from "@/components/desk/WorkDisclosureActions";
import { EVENT_COPY as c } from "@/config/event-copy";
import { P4_UI_COPY } from "@/config/site-copy";

export interface CuratorAdvancementPanelProps {
  readonly eventSlug: string;
  readonly submissions: readonly CuratorSubmissionRow[];
}

type AdvancementStatus = CuratorSubmissionRow["advancementStatus"];

const ADVANCEMENT_STATUS_LABELS: Record<AdvancementStatus, string> = {
  none: "未设置",
  passed: "通过",
  finalist: "入围",
  loss_once: "惜败一次",
  eliminated: "淘汰",
};

interface AdvancementDraft {
  readonly status: AdvancementStatus;
  readonly label: string;
}

interface FeedbackState {
  readonly variant: "success" | "error" | "info";
  readonly message: string;
}

export function CuratorAdvancementPanel({
  eventSlug,
  submissions,
}: Readonly<CuratorAdvancementPanelProps>) {
  const catalog = useSiteCopy();

  const router = useRouter();
  const [draftOverrides, setDraftOverrides] = useState<Record<string, Partial<AdvancementDraft>>>(
    {},
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [withdrawing, setWithdrawing] = useState<CuratorSubmissionRow | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);

  const copy = P4_UI_COPY.curator;

  const getDraft = (row: CuratorSubmissionRow): AdvancementDraft => {
    const override = draftOverrides[row.submissionId];
    return {
      status: override?.status ?? row.advancementStatus,
      label: override?.label ?? row.manualResultLabel,
    };
  };

  const updateDraft = (submissionId: string, patch: Partial<AdvancementDraft>) => {
    setDraftOverrides((prev) => ({
      ...prev,
      [submissionId]: {
        ...prev[submissionId],
        ...patch,
      },
    }));
    if (savedId === submissionId) {
      setSavedId(null);
    }
  };

  const handleSaveRow = async (row: CuratorSubmissionRow, withdraw = false) => {
    if (busyId !== null) return;
    const draft = getDraft(row);

    setBusyId(row.submissionId);
    setSavedId(null);
    setFeedback(null);

    try {
      const result = await confirmSubmissionAdvancementAction({
        eventSlug,
        submissionId: row.submissionId,
        advancementStatus: withdraw ? "withdrawn" : draft.status,
        manualResultLabel: draft.label,
      });

      if (!result.ok) {
        setFeedback({ variant: "error", message: result.error.message });
        return;
      }

      setDraftOverrides((prev) => {
        const next = { ...prev };
        delete next[row.submissionId];
        return next;
      });
      setSavedId(row.submissionId);
      setFeedback({
        variant: "success",
        message: `${withdraw ? c.withdrawn : copy.advancementSavedNotice}（${row.workTitle}）`,
      });
      router.refresh();
    } catch {
      setFeedback({
        variant: "error",
        message: catalog.errors.unexpectedErrorDescription,
      });
    } finally {
      setBusyId(null);
      setWithdrawing(null);
    }
  };

  return (
    <div className="space-y-5">
      <PaperDialog
        open={!!withdrawing}
        onClose={() => setWithdrawing(null)}
        title={c.withdraw}
        footer={
          <PaperButton
            disabled={busyId !== null}
            onClick={() => {
              if (withdrawing) void handleSaveRow(withdrawing, true);
            }}
          >
            {c.withdraw}
          </PaperButton>
        }
      >
        <p>{withdrawing?.workTitle}</p>
        <p>{c.withdrawHint}</p>
      </PaperDialog>
      <SectionRule eyebrow={catalog.desk.curator.confirmAdvancementTitle} spacingTop="none" />

      <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.6] text-[var(--ink-secondary)]">
        {copy.advancementHeading}
      </p>

      {feedback ? <StatusNotice variant={feedback.variant}>{feedback.message}</StatusNotice> : null}

      {submissions.length === 0 ? (
        <EmptyState message={catalog.empty.eventTrackSubmissions} />
      ) : (
        <div className="overflow-x-auto border border-[var(--border-hair)] bg-[var(--bg-sheet)]">
          <table className="w-full min-w-[820px] border-collapse text-left">
            <thead>
              <tr className="border-b border-[var(--border-hair)] bg-[var(--bg-whisper)] font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                <th className="px-3.5 py-3 font-medium">{copy.advancementColWork}</th>
                <th className="px-3.5 py-3 font-medium">{copy.advancementColTrack}</th>
                <th className="px-3.5 py-3 font-medium">{copy.advancementColVotes}</th>
                <th className="px-3.5 py-3 font-medium">{copy.advancementColReviews}</th>
                <th className="px-3.5 py-3 font-medium">{copy.advancementColStatus}</th>
                <th className="px-3.5 py-3 font-medium">{copy.advancementColLabel}</th>
                <th className="px-3.5 py-3 font-medium text-right">{copy.advancementColAction}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hair)]">
              {submissions.map((row) => {
                const draft = getDraft(row);
                const isSaving = busyId === row.submissionId;
                const isJustSaved = savedId === row.submissionId;
                const isDirty =
                  draft.status !== row.advancementStatus || draft.label !== row.manualResultLabel;

                return (
                  <tr key={row.submissionId} className="align-top">
                    <td className="px-3.5 py-3.5">
                      <div className="space-y-1">
                        <Link
                          href={`/works/${row.workSlug}`}
                          className="font-[family-name:var(--font-body-serif)] text-[0.95rem] font-normal text-[var(--ink-primary)] no-underline underline-offset-[0.2em] hover:underline"
                        >
                          {row.workTitle}
                        </Link>
                        <div className="flex flex-wrap items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                          <span>{row.authorDisplay}</span>
                          <span className="font-[family-name:var(--font-mono)] text-[12px]">
                            {row.workSlug}
                          </span>
                          <Link
                            className="ps-spine-action ps-tap-44"
                            href={`/reviews/${encodeURIComponent(eventSlug)}?work=${encodeURIComponent(row.workSlug)}`}
                          >
                            {c.commentary}
                          </Link>
                          <button
                            type="button"
                            className="ps-spine-action ps-tap-44"
                            disabled={busyId !== null}
                            onClick={() => setWithdrawing(row)}
                          >
                            {c.withdraw}
                          </button>
                          {row.canEdit ? (
                            <Link
                              href={`/desk/editor/${encodeURIComponent(row.workId)}`}
                              className="inline-flex min-h-[44px] items-center text-[12px] font-medium text-[var(--ink-primary)] no-underline underline-offset-[0.2em] hover:underline"
                              title={c.editor}
                            >
                              {c.editor}
                            </Link>
                          ) : null}
                        </div>
                        {row.canReleaseBody || row.canRevealBylines ? (
                          <WorkDisclosureActions
                            workSlug={row.workSlug}
                            version={row.workVersion}
                            canReleaseBody={row.canReleaseBody}
                            canRevealBylines={row.canRevealBylines}
                          />
                        ) : null}
                      </div>
                    </td>

                    <td className="px-3.5 py-3.5 whitespace-nowrap">
                      <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium whitespace-nowrap text-[var(--ink-secondary)]">
                        {row.trackName}
                      </span>
                    </td>

                    <td className="px-3.5 py-3.5 font-[family-name:var(--font-mono)] text-[0.82rem] whitespace-nowrap tabular-nums text-[var(--ink-primary)]">
                      <span>{catalog.chrome.status.successPrefix} </span>
                      <span>{row.passVotes}</span>
                      <span className="mx-1 text-[var(--ink-muted)]">/</span>
                      <span>{catalog.chrome.status.dangerPrefix} </span>
                      <span>{row.failVotes}</span>
                      <span className="mx-1 text-[var(--ink-muted)]">/</span>
                      <span>— </span>
                      <span>{row.abstainVotes}</span>
                    </td>

                    <td className="px-3.5 py-3.5 font-[family-name:var(--font-ui)] text-[12px] font-medium whitespace-nowrap tabular-nums text-[var(--ink-secondary)]">
                      共 {row.reviewCount}
                    </td>

                    <td className="px-3.5 py-2.5 min-w-[190px]">
                      <HairlineSelect
                        label={copy.advancementColStatus}
                        aria-label={`${row.workTitle} ${copy.advancementColStatus}`}
                        disabled={isSaving}
                        value={draft.status}
                        onChange={(e) =>
                          updateDraft(row.submissionId, {
                            status: e.target.value as AdvancementStatus,
                          })
                        }
                        className="text-[12px] font-medium"
                        containerClassName="[&>label]:sr-only"
                      >
                        <option value="none">{ADVANCEMENT_STATUS_LABELS.none}</option>
                        <option value="passed">{ADVANCEMENT_STATUS_LABELS.passed}</option>
                        <option value="finalist">{ADVANCEMENT_STATUS_LABELS.finalist}</option>
                        <option value="loss_once">{ADVANCEMENT_STATUS_LABELS.loss_once}</option>
                        <option value="eliminated">{ADVANCEMENT_STATUS_LABELS.eliminated}</option>
                      </HairlineSelect>
                    </td>

                    <td className="px-3.5 py-2.5 min-w-[170px]">
                      <HairlineInput
                        label={copy.advancementColLabel}
                        aria-label={`${row.workTitle} ${copy.advancementColLabel}`}
                        maxLength={80}
                        disabled={isSaving}
                        value={draft.label}
                        placeholder="—"
                        onChange={(e) =>
                          updateDraft(row.submissionId, {
                            label: e.target.value,
                          })
                        }
                        className="text-[0.86rem]"
                        containerClassName="[&>label]:sr-only"
                      />
                    </td>

                    <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                      <PaperButton
                        variant={isDirty ? "primary" : "secondary"}
                        busy={isSaving}
                        disabled={busyId !== null && !isSaving}
                        onClick={() => void handleSaveRow(row)}
                        className="whitespace-nowrap"
                      >
                        {isJustSaved ? <Icon name="check" size={14} /> : null}
                        <span className="whitespace-nowrap">{copy.advancementColAction}</span>
                      </PaperButton>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
