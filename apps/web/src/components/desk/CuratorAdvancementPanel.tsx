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

// §§2.1, 3.6, 4.5: title and voting evidence first, editing actions together,
// then the decision fields with one save. Use --font-ui, --ink-secondary,
// --border-hair and 44px targets across both links and the withdrawal button.
const actionStyle =
  "inline-flex min-h-11 min-w-0 cursor-pointer items-center justify-center bg-transparent px-1 font-[family-name:var(--font-ui)] text-[0.82rem] leading-normal font-medium whitespace-nowrap text-[var(--ink-primary)] no-underline hover:bg-[var(--bg-whisper)] focus-visible:outline-offset-[-2px] disabled:cursor-not-allowed disabled:text-[var(--ink-muted)]";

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
  const [feedbackId, setFeedbackId] = useState<string | null>(null);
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
    if (feedbackId === submissionId) setFeedback(null);
    if (savedId === submissionId) {
      setSavedId(null);
    }
  };

  const handleSaveRow = async (row: CuratorSubmissionRow, withdraw = false) => {
    if (busyId !== null) return;
    const draft = getDraft(row);

    setBusyId(row.submissionId);
    setFeedbackId(row.submissionId);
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
        {copy.advancementHelp}
      </p>

      {feedback && !submissions.some((row) => row.submissionId === feedbackId) ? (
        <StatusNotice variant={feedback.variant}>{feedback.message}</StatusNotice>
      ) : null}

      {submissions.length === 0 ? (
        <EmptyState message={catalog.empty.eventTrackSubmissions} />
      ) : (
        <ul className="m-0 list-none divide-y divide-[var(--border-hair)] border-y border-[var(--border-hair)] p-0">
          {submissions.map((row) => {
            const draft = getDraft(row);
            const isSaving = busyId === row.submissionId;
            const isJustSaved = savedId === row.submissionId;
            const isDirty =
              draft.status !== row.advancementStatus || draft.label !== row.manualResultLabel;

            return (
              <li key={row.submissionId} className="@container min-w-0 space-y-3 py-5">
                <div className="grid items-start gap-3 @2xl:grid-cols-[minmax(0,1fr)_auto]">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                      <Link
                        href={`/works/${encodeURIComponent(row.workSlug)}`}
                        className="font-[family-name:var(--font-display-serif)] text-[1.05rem] leading-normal break-words text-[var(--ink-primary)] no-underline underline-offset-4 hover:underline"
                      >
                        {row.workTitle}
                      </Link>
                      <span className="font-[family-name:var(--font-ui)] text-[0.82rem] font-medium text-[var(--ink-secondary)]">
                        {row.authorDisplay}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                      <span>{row.trackName}</span>
                      <span className="font-[family-name:var(--font-mono)] break-all text-[var(--ink-muted)]">
                        {row.workSlug}
                      </span>
                    </div>
                  </div>
                  <div
                    role="group"
                    aria-label={row.workTitle + " · " + copy.actions}
                    className="grid grid-flow-col auto-cols-fr divide-x divide-[var(--border-hair)] border border-[var(--border-control)] @2xl:auto-cols-[minmax(8rem,1fr)]"
                  >
                    <Link
                      className={actionStyle}
                      href={`/reviews/${encodeURIComponent(eventSlug)}?work=${encodeURIComponent(row.workSlug)}`}
                      title={c.commentary}
                    >
                      <span className="@sm:hidden">{copy.shortCommentary}</span>
                      <span className="hidden @sm:inline">{c.commentary}</span>
                    </Link>
                    <button
                      type="button"
                      className={actionStyle}
                      disabled={busyId !== null}
                      onClick={() => setWithdrawing(row)}
                      title={c.withdraw}
                    >
                      <span className="@sm:hidden">{copy.shortWithdraw}</span>
                      <span className="hidden @sm:inline">{c.withdraw}</span>
                    </button>
                    {row.canEdit && (
                      <Link
                        className={actionStyle}
                        href={`/desk/editor/${encodeURIComponent(row.workId)}`}
                        title={c.editor}
                      >
                        <span className="@sm:hidden">{copy.shortEditor}</span>
                        <span className="hidden @sm:inline">{c.editor}</span>
                      </Link>
                    )}
                  </div>
                </div>
                {(row.canReleaseBody || row.canRevealBylines) && (
                  <WorkDisclosureActions
                    workSlug={row.workSlug}
                    version={row.workVersion}
                    canReleaseBody={row.canReleaseBody}
                    canRevealBylines={row.canRevealBylines}
                  />
                )}
                <div className="grid items-end gap-3 @sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] @xl:grid-cols-[minmax(8rem,1fr)_minmax(0,2fr)_auto] @3xl:grid-cols-[auto_minmax(8rem,1fr)_minmax(0,2fr)_auto]">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-[family-name:var(--font-ui)] text-[0.82rem] font-medium text-[var(--ink-secondary)] @sm:col-span-full @3xl:col-span-1 @3xl:block">
                    <span>
                      {copy.votes} · {copy.votesHint}
                    </span>
                    <div className="flex min-h-11 items-center gap-4 tabular-nums">
                      <span className="font-[family-name:var(--font-mono)] text-sm text-[var(--ink-primary)]">
                        {row.passVotes} / {row.failVotes} / {row.abstainVotes}
                      </span>
                      <span>
                        {copy.advancementColReviews} {row.reviewCount}
                      </span>
                    </div>
                  </div>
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
                    containerClassName="min-w-0"
                  >
                    <option value="none">{ADVANCEMENT_STATUS_LABELS.none}</option>
                    <option value="passed">{ADVANCEMENT_STATUS_LABELS.passed}</option>
                    <option value="finalist">{ADVANCEMENT_STATUS_LABELS.finalist}</option>
                    <option value="loss_once">{ADVANCEMENT_STATUS_LABELS.loss_once}</option>
                    <option value="eliminated">{ADVANCEMENT_STATUS_LABELS.eliminated}</option>
                  </HairlineSelect>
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
                    containerClassName="min-w-0"
                  />
                  <PaperButton
                    variant={isDirty ? "primary" : "secondary"}
                    busy={isSaving}
                    disabled={busyId !== null && !isSaving}
                    onClick={() => void handleSaveRow(row)}
                    className="whitespace-nowrap @sm:col-span-full @xl:col-span-1"
                  >
                    {isJustSaved ? <Icon name="check" size={14} /> : null}
                    <span className="whitespace-nowrap">{copy.advancementColAction}</span>
                  </PaperButton>
                </div>
                {feedback && feedbackId === row.submissionId && (
                  <StatusNotice variant={feedback.variant}>{feedback.message}</StatusNotice>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
