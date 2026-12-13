"use client";

import { FORM_COPY } from "@/config/form-copy";

import { useSiteCopy } from "@/lib/ui/site-copy-context";
import { useState, type ReactNode, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  TOWER_TONE_KEYS,
  type ActionResult,
  type EventStatus,
  type UpsertEventInput,
  type TrackVariant,
  type EventCategory,
  type EventEmblemAssetKey,
} from "@powlshaw/contracts";
import type {
  CuratorDashboardData,
  CuratorEventDetailData,
  CuratorEventRecord,
} from "@/app/(editorial)/desk/curator/_data";
import {
  advanceCuratorEventAction,
  appendCuratorErratumAction,
  restoreCuratorEventAction,
  saveCuratorEventAction,
  setCuratorEventIntakeAction,
  takeDownCuratorEventAction,
} from "@/app/(editorial)/desk/curator/actions";
import {
  ArictiaButton,
  HairlineInput,
  HairlineSelect,
  HairlineTextarea,
  IndexTab,
  PaperButton,
  PaperDialog,
  RouteHeadingFocus,
  StatusNotice,
} from "@/components/primitives";
import { CuratorAdvancementPanel } from "./CuratorAdvancementPanel";
import { CuratorXlsxImportModal } from "./CuratorXlsxImportModal";
import { DeskAdminShell } from "./DeskAdminShell";
import { P4_UI_COPY } from "@/config/site-copy";
import { EVENT_COPY as c } from "@/config/event-copy";

const copy = P4_UI_COPY.curator;
const grid = "grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2";
type Filter = keyof typeof c.filters;
type Tab = "form" | "submit" | "workbook";
type Track = NonNullable<UpsertEventInput["tracks"]>[number];
type Judge = NonNullable<UpsertEventInput["judges"]>[number];
type Feedback = { variant: "success" | "error"; message: string };

function eventHref(row: CuratorEventRecord, status: EventStatus) {
  const base = row.category === "powlshaw_main" ? "/powlshaw" : "/events";
  if (status !== "archived") return `${base}/current?e=${encodeURIComponent(row.slug)}`;
  return `${base}/${row.category === "powlshaw_main" && row.editionNumber !== null ? row.editionNumber : encodeURIComponent(row.slug)}`;
}

function localTime(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return "";
  return new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0, -1);
}

function utc(value: string) {
  return value ? new Date(value + "+08:00").toISOString() : null;
}

function draft(row?: CuratorEventRecord, clone = false) {
  return {
    title: clone ? "" : (row?.title ?? ""),
    slug: clone ? "" : (row?.slug ?? ""),
    category: row?.category ?? ("powlshaw_main" as EventCategory),
    edition: row?.editionNumber?.toString() ?? "",
    round: row?.roundCode ?? "",
    cover: row?.coverNumeral ?? "",
    parent: clone ? "" : (row?.parentEventSlug ?? ""),
    emblem: row?.emblemAssetKey ?? ("vermilion" as EventEmblemAssetKey),
    writing: localTime(clone ? null : (row?.writingDeadlineAt ?? null)),
    review: localTime(clone ? null : (row?.reviewDeadlineAt ?? null)),
    thread: clone ? "" : (row?.talkSummaryThreadId ?? ""),
    manifesto: row?.manifestoMarkdown ?? "",
    keywords: row?.allowOfflineKeywordsDisplay ?? false,
    audit: row?.requireSubmissionAudit ?? false,
    pass: row?.enablePassTicket ?? true,
    tracks: (row
      ? row.tracks.map((t) => (clone ? { ...t, id: undefined } : t))
      : [{ slug: "main", name: c.mainTrack, trackVariant: "literary" }]) as Track[],
    judges: (clone ? [] : [...(row?.judges ?? [])]) as Judge[],
  };
}

function move<T>(items: T[], i: number, delta: number) {
  const next = items.slice();
  const [current] = next.splice(i, 1);
  if (delta && current) next.splice(i + delta, 0, current);
  return next;
}

function Order({
  index,
  count,
  onChange,
}: {
  index: number;
  count: number;
  onChange: (delta: number) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <PaperButton
        type="button"
        variant="secondary"
        disabled={index === 0}
        onClick={() => onChange(-1)}
      >
        {c.up}
      </PaperButton>
      <PaperButton
        type="button"
        variant="secondary"
        disabled={index === count - 1}
        onClick={() => onChange(1)}
      >
        {c.down}
      </PaperButton>
      <PaperButton type="button" variant="secondary" onClick={() => onChange(0)}>
        {c.remove}
      </PaperButton>
    </div>
  );
}

function FormCard({ title, children }: Readonly<{ title: string; children: ReactNode }>) {
  return (
    <div className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-5 shadow-[var(--shadow-sheet-subtle)]">
      <h3 className="m-0 mb-4 border-b border-[var(--border-hair)] pb-2.5 font-[family-name:var(--font-ui)] text-[13px] font-medium tracking-[0.04em] text-[var(--ink-primary)]">
        {title}
      </h3>
      {children}
    </div>
  );
}

function TalkThreadSelector({
  value,
  salonThreads,
  disabled,
  onChange,
}: Readonly<{
  value: string;
  salonThreads: readonly { readonly id: string; readonly title: string }[];
  disabled: boolean;
  onChange: (nextValue: string) => void;
}>) {
  const catalog = useSiteCopy();

  const matchedOption = salonThreads.some((t) => t.id === value) ? value : "";

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <HairlineInput
        label={c.threadLabel}
        value={value}
        disabled={disabled}
        placeholder="thread-id"
        onChange={(e) => onChange(e.target.value)}
        className="font-[family-name:var(--font-mono)] text-[0.86rem]"
      />
      <HairlineSelect
        label={catalog.pages.salon.threadsHeading}
        value={matchedOption}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">—</option>
        {salonThreads.map((thread) => (
          <option key={thread.id} value={thread.id}>
            {thread.title} ({thread.id})
          </option>
        ))}
      </HairlineSelect>
    </div>
  );
}

export interface CuratorConsoleClientProps {
  readonly mode: "dashboard" | "detail";
  readonly dashboard: CuratorDashboardData;
  readonly detail?: CuratorEventDetailData;
}

export function CuratorConsoleClient({ dashboard, detail }: Readonly<CuratorConsoleClientProps>) {
  const catalog = useSiteCopy();
  const [filter, setFilter] = useState<Filter>(detail?.event.takenDownAt ? "deleted" : "all");
  const [search, setSearch] = useState("");
  const events = dashboard.events.filter((event) => {
    if (
      ![event.title, event.slug].some((x) => x.toLowerCase().includes(search.trim().toLowerCase()))
    )
      return false;
    if (filter === "deleted") return !!event.takenDownAt;
    return (
      !event.takenDownAt &&
      (filter === "all" || (filter === "archived") === (event.status === "archived"))
    );
  });
  return (
    <DeskAdminShell
      activeSection="curator"
      role={dashboard.actor.role}
      username={dashboard.actor.username}
      title={c.manage}
    >
      <RouteHeadingFocus targetId="desk-shell-heading" />
      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(11rem,1fr)_minmax(0,3fr)]">
        <aside className="min-w-0 border-t-2 border-[var(--accent-vermilion)] bg-[var(--bg-sheet)] p-3">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="m-0 font-[family-name:var(--font-display-serif)] text-lg font-normal">
              {c.list}
            </h2>
            <Link href="/desk/curator" className="ps-spine-action ps-tap-44">
              {c.create}
            </Link>
          </div>
          <HairlineInput
            label={c.search}
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div role="tablist" aria-label={c.list} className="flex flex-wrap">
            {(Object.keys(c.filters) as Filter[]).map((key) => (
              <IndexTab key={key} active={filter === key} onClick={() => setFilter(key)}>
                {c.filters[key]}
              </IndexTab>
            ))}
          </div>
          <div className="max-h-[36vh] overflow-y-auto lg:max-h-[70vh]">
            {events.map((row) => (
              <Link
                key={row.id}
                aria-current={row.id === detail?.event.id ? "page" : undefined}
                href={`/desk/curator/${encodeURIComponent(row.slug)}`}
                className="flex min-h-[44px] flex-col gap-1 border-t border-[var(--border-hair)] px-2 py-3 text-[var(--ink-primary)] no-underline hover:bg-[var(--bg-whisper)] aria-[current=page]:text-[var(--accent-vermilion-ink)]"
              >
                <span className="font-[family-name:var(--font-display-serif)] text-[15px] [overflow-wrap:anywhere]">
                  {row.title}
                </span>
                <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                  {c.stageLabels[row.status]} ·{" "}
                  {row.takenDownAt ? c.filters.deleted : row.intakeOpen ? c.open : c.closed}
                </span>
              </Link>
            ))}
            {!events.length ? <p>{catalog.empty.curatorEvents}</p> : null}
          </div>
        </aside>
        <EventEditor key={detail?.event.id ?? "new"} dashboard={dashboard} detail={detail} />
      </div>
    </DeskAdminShell>
  );
}

function EventEditor({
  dashboard,
  detail,
}: {
  dashboard: CuratorDashboardData;
  detail: CuratorEventDetailData | undefined;
}) {
  const catalog = useSiteCopy();

  const event = detail?.event;
  const router = useRouter();
  const [form, setForm] = useState(() => draft(event));
  const [version, setVersion] = useState(event?.version ?? 1);
  const [stage, setStage] = useState<EventStatus>(event?.status ?? "prep");
  const [intake, setIntake] = useState(event?.intakeOpen ?? false);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>("form");
  const [dialog, setDialog] = useState<"archive" | "delete" | null>(null);
  const [titleCheck, setTitleCheck] = useState("");
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [reason, setReason] = useState("");
  const [summary, setSummary] = useState("");
  const [savedVersion, setSavedVersion] = useState<number | null>(null);
  if (event && savedVersion !== null && event.version >= savedVersion) {
    setForm(draft(event));
    setSavedVersion(null);
  }
  const fields = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const updateTrack = (index: number, patch: Partial<Track>) =>
    fields({ tracks: form.tracks.map((t, i) => (i === index ? { ...t, ...patch } : t)) });
  const updateJudge = (index: number, patch: Partial<Judge>) =>
    fields({ judges: form.judges.map((j, i) => (i === index ? { ...j, ...patch } : j)) });
  const options = { eventSlug: event?.slug ?? "", expectedVersion: version };

  async function run<T extends { version: number }>(
    write: () => Promise<ActionResult<T>>,
    done: (data: T) => void,
    message: string = c.saved,
  ) {
    if (busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await write();
      if (!result.ok) {
        setFeedback({ variant: "error", message: result.error.message });
        return;
      }
      setVersion(result.data.version);
      setFeedback({ variant: "success", message: `${message} · v${result.data.version}` });
      done(result.data);
      router.refresh();
    } catch {
      setFeedback({ variant: "error", message: catalog.errors.unexpectedErrorDescription });
    } finally {
      setBusy(false);
      setDialog(null);
    }
  }
  function chooseStage(next: EventStatus, confirmed = false) {
    if (next === stage) return;
    if (next === "archived" && !confirmed) {
      setDialog("archive");
      return;
    }
    if (!event) {
      setStage(next);
      setDialog(null);
      return;
    }
    void run(
      () => advanceCuratorEventAction({ ...options, targetStatus: next }),
      (data) => setStage(data.status),
    );
  }
  function toggleIntake(enabled: boolean) {
    if (!event) {
      setIntake(enabled);
      return;
    }
    void run(
      () => setCuratorEventIntakeAction({ ...options, enabled }),
      () => setIntake(enabled),
    );
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void run(
      () =>
        saveCuratorEventAction({
          mode: event ? "update" : "create",
          ...(event ? { eventId: event.id, expectedVersion: version } : {}),
          title: form.title.trim(),
          slug: form.slug.trim(),
          category: form.category,
          status: stage,
          acceptingSubmissions: intake,
          editionNumber: form.edition ? Number(form.edition) : null,
          roundCode: form.round.trim() || null,
          coverNumeral: form.cover.trim() || null,
          parentEventSlug: form.parent || null,
          emblemAssetKey: form.emblem,
          writingDeadlineAt: utc(form.writing),
          reviewDeadlineAt: utc(form.review),
          capabilities: {
            visibilityMode: "public_signed",
            allowOfflineKeywordsDisplay: form.keywords,
            talkSummaryThreadId: form.thread.trim() || null,
          },
          requireSubmissionAudit: form.audit,
          enablePassTicket: form.pass,
          manifestoMarkdown: form.manifesto,
          tracks: form.tracks,
          judges: form.judges,
        }),
      (data) => {
        setStage(data.status);
        if (event?.slug !== data.eventSlug)
          router.replace(`/desk/curator/${encodeURIComponent(data.eventSlug)}`);
        else setSavedVersion(data.version);
      },
    );
  }
  const locked = busy || savedVersion !== null;
  const notice = feedback ? (
    <StatusNotice variant={feedback.variant}>
      {feedback.message}
      {feedback.variant === "error" ? (
        <button
          type="button"
          className="ps-spine-action ps-tap-44 ml-2"
          onClick={() => window.location.reload()}
        >
          {c.retry}
        </button>
      ) : null}
    </StatusNotice>
  ) : null;
  if (event?.takenDownAt)
    return (
      <FormCard title={event.title}>
        <p>{c.deletionHint}</p>
        {notice}
        <ArictiaButton
          disabled={busy}
          onClick={() =>
            void run(
              () => restoreCuratorEventAction(options),
              () => setIntake(event.intakeOpen),
              c.restored,
            )
          }
        >
          {c.restore}
        </ArictiaButton>
      </FormCard>
    );
  return (
    <section className="min-w-0 space-y-5 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-secondary)]">
      <div className="space-y-3 border-t-2 border-[var(--accent-vermilion)] bg-[var(--bg-sheet)] p-5">
        <h2 className="m-0 font-[family-name:var(--font-display-serif)] text-[22px] leading-snug font-normal text-[var(--ink-primary)] [overflow-wrap:anywhere]">
          {event?.title ?? c.create}
        </h2>
        <div role="tablist" aria-label={c.status} className="flex flex-wrap">
          {(Object.keys(c.stageLabels) as EventStatus[]).map((key) => (
            <IndexTab
              key={key}
              disabled={locked}
              active={stage === key}
              onClick={() => chooseStage(key)}
            >
              {c.stageLabels[key]}
            </IndexTab>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-x-4">
          <label className="inline-flex min-h-[44px] items-center gap-2">
            <input
              type="checkbox"
              checked={intake}
              disabled={locked}
              onChange={(e) => toggleIntake(e.target.checked)}
            />
            {c.intake}
          </label>
          {event ? (
            <>
              <Link className="ps-spine-action ps-tap-44" href={eventHref(event, stage)}>
                {c.view}
              </Link>
              <Link
                className="ps-spine-action ps-tap-44"
                href={`/reviews/${encodeURIComponent(event.slug)}`}
              >
                {c.reviews}
              </Link>
              <Link
                className="ps-spine-action ps-tap-44"
                href={`/desk/curator/${encodeURIComponent(event.slug)}/intake`}
              >
                {c.intakePage}
              </Link>
            </>
          ) : null}
        </div>
        {event ? (
          <div className="flex flex-wrap" role="tablist" aria-label={c.detail}>
            {(["form", "submit", "workbook"] as const).map((key) => (
              <IndexTab active={tab === key} key={key} onClick={() => setTab(key)}>
                {c[key]}
              </IndexTab>
            ))}
          </div>
        ) : null}
        {notice}
      </div>
      {tab === "form" ? (
        <>
          <form onSubmit={save} className="space-y-4">
            <fieldset disabled={locked} className="m-0 min-w-0 space-y-4 border-none p-0">
              <FormCard title={c.form}>
                <div className={grid}>
                  {!event ? (
                    <HairlineSelect
                      label={c.template}
                      defaultValue=""
                      onChange={(e) =>
                        setForm(
                          draft(
                            dashboard.events.find((row) => row.id === e.target.value),
                            true,
                          ),
                        )
                      }
                    >
                      <option value="">{c.reset}</option>
                      {dashboard.events
                        .filter((row) => !row.takenDownAt)
                        .map((row) => (
                          <option key={row.id} value={row.id}>
                            {row.title}
                          </option>
                        ))}
                    </HairlineSelect>
                  ) : null}
                  <HairlineInput
                    required
                    maxLength={160}
                    label={c.name}
                    value={form.title}
                    onChange={(e) => fields({ title: e.target.value })}
                  />
                  <HairlineInput
                    required
                    minLength={2}
                    maxLength={80}
                    pattern="[a-z0-9\-]+"
                    title={FORM_COPY.slug}
                    label={c.slug}
                    value={form.slug}
                    onChange={(e) => fields({ slug: e.target.value })}
                  />
                  <HairlineSelect
                    label={copy.categoryLabel}
                    value={form.category}
                    onChange={(e) => fields({ category: e.target.value as EventCategory })}
                  >
                    <option value="powlshaw_main">{copy.categoryMain}</option>
                    <option value="special_event">{copy.categorySpecial}</option>
                  </HairlineSelect>
                  <HairlineInput
                    type="number"
                    min={1}
                    max={999}
                    label={c.edition}
                    value={form.edition}
                    onChange={(e) => fields({ edition: e.target.value })}
                  />
                  <HairlineInput
                    maxLength={32}
                    label={copy.roundCodeLabel}
                    value={form.round}
                    onChange={(e) => fields({ round: e.target.value })}
                  />
                  <HairlineInput
                    maxLength={8}
                    label={copy.coverNumeralLabel}
                    value={form.cover}
                    onChange={(e) => fields({ cover: e.target.value })}
                  />
                  <HairlineSelect
                    label={copy.parentSlugLabel}
                    value={form.parent}
                    onChange={(e) => fields({ parent: e.target.value })}
                  >
                    <option value="">—</option>
                    {dashboard.events
                      .filter(
                        (row) =>
                          row.id !== event?.id && (!row.takenDownAt || row.slug === form.parent),
                      )
                      .map((row) => (
                        <option key={row.id} value={row.slug}>
                          {row.title}
                        </option>
                      ))}
                  </HairlineSelect>
                  <HairlineSelect
                    label={copy.emblemLabel}
                    value={form.emblem}
                    onChange={(e) => fields({ emblem: e.target.value as EventEmblemAssetKey })}
                  >
                    {TOWER_TONE_KEYS.map((tone) => (
                      <option key={tone} value={tone}>
                        {copy.emblemNames[tone]}
                      </option>
                    ))}
                  </HairlineSelect>
                </div>
                {event && form.slug !== event.slug ? (
                  <StatusNotice variant="info">{c.slugWarning}</StatusNotice>
                ) : null}
                <div className="my-4 grid gap-4 sm:grid-cols-2">
                  <HairlineInput
                    label={c.writingDeadline}
                    type="datetime-local"
                    step="any"
                    value={form.writing}
                    onChange={(e) => fields({ writing: e.target.value })}
                  />
                  <HairlineInput
                    label={c.reviewDeadline}
                    type="datetime-local"
                    step="any"
                    value={form.review}
                    onChange={(e) => fields({ review: e.target.value })}
                  />
                </div>
                <p>{c.deadlineHint}</p>
                <HairlineTextarea
                  label={copy.manifestoLabel}
                  rows={5}
                  maxLength={20000}
                  value={form.manifesto}
                  onChange={(e) => fields({ manifesto: e.target.value })}
                />
                <div className="my-3 flex flex-wrap gap-x-4">
                  {(
                    [
                      ["keywords", copy.allowOfflineKeywordsLabel],
                      ["audit", copy.requireSubmissionAuditLabel],
                      ["pass", copy.enablePassTicketLabel],
                    ] as const
                  ).map(([key, label]) => (
                    <label key={key} className="inline-flex min-h-[44px] items-center gap-2">
                      <input
                        type="checkbox"
                        checked={form[key]}
                        onChange={(e) => fields({ [key]: e.target.checked })}
                      />
                      {label}
                    </label>
                  ))}
                </div>
                <TalkThreadSelector
                  value={form.thread}
                  onChange={(thread) => fields({ thread })}
                  disabled={locked}
                  salonThreads={dashboard.salonThreads}
                />
              </FormCard>
              <FormCard title={c.tracks}>
                {form.tracks.map((track, i) => (
                  <div
                    key={track.id ?? i}
                    className="mb-4 space-y-2 border-b border-[var(--border-hair)] pb-4"
                  >
                    <div className={grid}>
                      <HairlineInput
                        label={c.trackName}
                        required
                        maxLength={100}
                        value={track.name}
                        onChange={(e) => updateTrack(i, { name: e.target.value })}
                      />
                      <HairlineInput
                        label={c.trackSlug}
                        required
                        maxLength={80}
                        value={track.slug}
                        onChange={(e) => updateTrack(i, { slug: e.target.value })}
                      />
                      <HairlineSelect
                        label={c.variant}
                        value={track.trackVariant ?? "special"}
                        onChange={(e) =>
                          updateTrack(i, { trackVariant: e.target.value as TrackVariant })
                        }
                      >
                        {(Object.keys(c.variants) as TrackVariant[]).map((v) => (
                          <option key={v} value={v}>
                            {c.variants[v]}
                          </option>
                        ))}
                      </HairlineSelect>
                      <div className="flex flex-wrap gap-4">
                        <label className="inline-flex min-h-[44px] items-center gap-2">
                          <input
                            type="checkbox"
                            checked={!!track.isOutOfCompBucket}
                            onChange={(e) =>
                              updateTrack(i, { isOutOfCompBucket: e.target.checked })
                            }
                          />
                          {c.outside}
                        </label>
                        <label className="inline-flex min-h-[44px] items-center gap-2">
                          <input
                            type="checkbox"
                            checked={!!track.isTeaRoom}
                            onChange={(e) => updateTrack(i, { isTeaRoom: e.target.checked })}
                          />
                          {c.tea}
                        </label>
                      </div>
                    </div>
                    <Order
                      index={i}
                      count={form.tracks.length}
                      onChange={(dir) => fields({ tracks: move(form.tracks, i, dir) })}
                    />
                  </div>
                ))}
                <PaperButton
                  type="button"
                  variant="secondary"
                  onClick={() =>
                    fields({
                      tracks: [...form.tracks, { name: "", slug: "", trackVariant: "special" }],
                    })
                  }
                >
                  {c.addTrack}
                </PaperButton>
              </FormCard>
              <FormCard title={c.judges}>
                {form.judges.map((judge, i) => (
                  <div
                    key={judge.id ?? i}
                    className="mb-4 space-y-2 border-b border-[var(--border-hair)] pb-4"
                  >
                    <div className={grid}>
                      <HairlineInput
                        label={c.alias}
                        value={judge.judgePersonaAlias}
                        maxLength={80}
                        required
                        onChange={(e) => updateJudge(i, { judgePersonaAlias: e.target.value })}
                      />
                      <HairlineSelect
                        label={c.account}
                        value={judge.userId ?? ""}
                        onChange={(e) =>
                          updateJudge(i, { userId: e.target.value || null, authorId: null })
                        }
                      >
                        <option value="">{c.unbound}</option>
                        {dashboard.accounts.map((account) => (
                          <option key={account.id} value={account.id}>
                            {account.label}
                          </option>
                        ))}
                      </HairlineSelect>
                    </div>
                    <Order
                      index={i}
                      count={form.judges.length}
                      onChange={(dir) => fields({ judges: move(form.judges, i, dir) })}
                    />
                  </div>
                ))}
                <PaperButton
                  type="button"
                  variant="secondary"
                  onClick={() =>
                    fields({ judges: [...form.judges, { judgePersonaAlias: "", userId: null }] })
                  }
                >
                  {c.addJudge}
                </PaperButton>
              </FormCard>
              <div className="flex flex-wrap items-center gap-4">
                <ArictiaButton type="submit" disabled={locked}>
                  {event ? c.save : c.create}
                </ArictiaButton>
                {notice}
              </div>
            </fieldset>
          </form>
          {event && stage === "archived" ? (
            <FormCard title={c.errata}>
              {event.errata.map((entry, i) => (
                <p key={i}>
                  {entry.reason} · {entry.changesSummary}
                </p>
              ))}
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(
                    () =>
                      appendCuratorErratumAction({ ...options, reason, changesSummary: summary }),
                    () => {
                      setReason("");
                      setSummary("");
                    },
                  );
                }}
              >
                <HairlineInput
                  label={c.why}
                  value={reason}
                  required
                  minLength={2}
                  maxLength={500}
                  onChange={(e) => setReason(e.target.value)}
                />
                <HairlineTextarea
                  label={c.change}
                  value={summary}
                  required
                  minLength={2}
                  maxLength={1000}
                  onChange={(e) => setSummary(e.target.value)}
                />
                <PaperButton type="submit" disabled={locked}>
                  {copy.errataAppendAction}
                </PaperButton>
              </form>
            </FormCard>
          ) : null}
          {event ? (
            <FormCard title={c.danger}>
              <p>{c.deletionHint}</p>
              <PaperButton
                type="button"
                variant="secondary"
                disabled={locked}
                onClick={() => {
                  setTitleCheck("");
                  setDialog("delete");
                }}
              >
                {c.delete}
              </PaperButton>
            </FormCard>
          ) : null}
        </>
      ) : detail?.blindConflictLocked ? (
        <StatusNotice variant="info">{c.legacyLock}</StatusNotice>
      ) : detail && tab === "submit" ? (
        <CuratorAdvancementPanel eventSlug={detail.event.slug} submissions={detail.submissions} />
      ) : detail ? (
        <CuratorXlsxImportModal
          eventSlug={detail.event.slug}
          blindConflictLocked={detail.blindConflictLocked}
          onImported={() => router.refresh()}
        />
      ) : null}
      <PaperDialog
        open={dialog !== null}
        title={dialog === "delete" ? c.delete : c.archive}
        onClose={() => {
          if (!busy) setDialog(null);
        }}
        footer={
          <>
            <PaperButton disabled={busy} variant="secondary" onClick={() => setDialog(null)}>
              {c.cancel}
            </PaperButton>
            {dialog === "delete" ? (
              <PaperButton
                disabled={busy || titleCheck !== event?.title}
                onClick={() =>
                  void run(
                    () => takeDownCuratorEventAction({ ...options, reason: titleCheck }),
                    () => {},
                    c.removed,
                  )
                }
              >
                {c.delete}
              </PaperButton>
            ) : (
              <PaperButton disabled={busy} onClick={() => chooseStage("archived", true)}>
                {c.confirm}
              </PaperButton>
            )}
          </>
        }
      >
        {dialog === "delete" ? (
          <>
            <p>{c.deletionHint}</p>
            <p>{event?.title}</p>
            <HairlineInput
              label={c.deletionPrompt}
              value={titleCheck}
              error={titleCheck && titleCheck !== event?.title ? FORM_COPY.titleConfirmation : null}
              onChange={(e) => setTitleCheck(e.target.value)}
            />
          </>
        ) : (
          <p>{c.archiveHint}</p>
        )}
      </PaperDialog>
    </section>
  );
}
