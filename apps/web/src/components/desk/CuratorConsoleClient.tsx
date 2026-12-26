"use client";

// V6 §2, Refactoring UI §2.1 / §3.6. Prioritize the selected round, then
// publishing controls, then configuration. Save is the primary form action.
// Use --bg-sheet, --border-hair, --font-ui, ink tiers, 44px control targets
// and the existing gap-2 / gap-4 / gap-6 scale. Reserve vermilion for focus.

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import { useId, useState, type ReactNode, type FormEvent } from "react";
import { IndexTab, IndexTabPanel } from "@/components/primitives/IndexTab";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  TOWER_TONE_KEYS,
  type ActionResult,
  type EventStatus,
  type UpsertEventInput,
  TRACK_VARIANTS,
  TRACK_CATEGORY_LIMIT,
  customTrackVariant,
  customTrackName,
  type TrackVariant,
  type BuiltinTrackVariant,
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
  setCuratorEventReviewAction,
  takeDownCuratorEventAction,
} from "@/app/(editorial)/desk/curator/actions";
import {
  ArictiaButton,
  HairlineInput,
  HairlineSelect,
  HairlineTextarea,
  PaperButton,
  PaperDialog,
  RouteHeadingFocus,
  StatusNotice,
} from "@/components/primitives";
import { CuratorAdvancementPanel } from "./CuratorAdvancementPanel";
import { CuratorXlsxImportModal } from "./CuratorXlsxImportModal";
import { DeskAdminShell } from "./DeskAdminShell";
import type { EXTENDED_COPY_SOURCES } from "@/config/copy-atlas";
type EventsExtraCopy = (typeof EXTENDED_COPY_SOURCES)["eventsExtra"];

const grid = "grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2";
type Filter = keyof EventsExtraCopy["filters"];
type Tab = "form" | "submit" | "workbook";
type Track = NonNullable<UpsertEventInput["tracks"]>[number] & { categoryName: string };
function categoryLabel(key: TrackVariant, c: EventsExtraCopy) {
  return customTrackName(key) ?? c.variants[key as BuiltinTrackVariant] ?? "";
}
function categoryKey(name: string, c: EventsExtraCopy) {
  const label = name.trim();
  return TRACK_VARIANTS.find((key) => c.variants[key] === label) ?? customTrackVariant(label);
}
type Judge = NonNullable<UpsertEventInput["judges"]>[number];
type Feedback = { variant: "success" | "error"; message: string };

type Stage = keyof EventsExtraCopy["stageLabels"];
const stages: readonly Stage[] = ["prep", "writing", "archived"];

function visibleStage(status: EventStatus): Stage {
  return status === "review" || status === "talk" ? "writing" : status;
}

function eventTitle(row: CuratorEventRecord) {
  if (!row.roundCode) return row.title;
  return row.title.includes(row.roundCode) ? row.title : row.title + "·" + row.roundCode;
}

function inCurrentPeriod(row: CuratorEventRecord, allEvents?: readonly CuratorEventRecord[]) {
  if (row.category === "powlshaw_main") return row.editionActive;
  if (row.status !== "archived") return true;
  if (!allEvents) return false;
  const rootSlug = row.parentEventSlug ?? row.slug;
  return allEvents.some(
    (other) =>
      !other.takenDownAt &&
      other.category === "special_event" &&
      other.status !== "archived" &&
      (other.slug === rootSlug || other.parentEventSlug === rootSlug),
  );
}

function eventHref(row: CuratorEventRecord, current: boolean) {
  const base = row.category === "powlshaw_main" ? "/powlshaw" : "/events";
  if (current) return base + "/current?e=" + encodeURIComponent(row.slug);
  return (
    base +
    "/" +
    (row.category === "powlshaw_main" && row.editionNumber !== null
      ? row.editionNumber
      : encodeURIComponent(row.slug))
  );
}

function curatorHref(row: CuratorEventRecord) {
  return "/desk/curator/" + encodeURIComponent(row.slug);
}

// Keep rounds in their public order, even when the newest row is an appended round.
function groupEvents(events: readonly CuratorEventRecord[]) {
  const groups = new Map<string, CuratorEventRecord[]>();
  for (const row of events) {
    const key =
      row.category === "powlshaw_main" && row.editionNumber !== null
        ? "edition-" + row.editionNumber
        : row.category === "special_event"
          ? "special-" + (row.parentEventSlug ?? row.slug)
          : "event-" + row.id;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return Array.from(groups.values()).flatMap((group) =>
    group.sort(
      (a, b) =>
        Number(a.parentEventSlug !== null) - Number(b.parentEventSlug !== null) ||
        a.sortOrder - b.sortOrder,
    ),
  );
}

function localTime(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return "";
  return new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0, -1);
}

function utc(value: string) {
  return value ? new Date(value + "+08:00").toISOString() : null;
}

function draft(c: EventsExtraCopy, row?: CuratorEventRecord, clone = false) {
  return {
    title: clone ? "" : (row?.title ?? ""),
    slug: clone ? "" : (row?.slug ?? ""),
    category: row?.category ?? ("powlshaw_main" as EventCategory),
    edition: clone ? "" : (row?.editionNumber?.toString() ?? ""),
    round:
      !row || clone
        ? (row?.category ?? "powlshaw_main") === "powlshaw_main"
          ? (c.initialRound as string)
          : ""
        : (row.roundCode ?? ""),
    additionalRounds: [] as string[],
    cover: clone ? "" : (row?.coverNumeral ?? ""),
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
      ? row.tracks.map((t) => ({
          ...t,
          ...(clone ? { id: undefined } : {}),
          categoryName: categoryLabel(t.trackVariant, c),
        }))
      : [{ slug: "main", name: c.mainTrack, categoryName: c.variants.literary }]) as Track[],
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
  const c = useExtraCopy("eventsExtra");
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
    <div className="min-w-0 border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-4 sm:p-5">
      <h3 className="m-0 mb-4 border-b border-[var(--border-hair)] pb-3 font-[family-name:var(--font-display-serif)] text-lg font-normal text-[var(--ink-primary)]">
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
  const c = useExtraCopy("eventsExtra");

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
  const c = useExtraCopy("eventsExtra");
  const [filter, setFilter] = useState<Filter>(detail?.event.takenDownAt ? "deleted" : "all");
  const [search, setSearch] = useState("");
  const events = groupEvents(dashboard.events).filter((event) => {
    if (
      ![eventTitle(event), event.slug, event.coverNumeral ?? ""].some((x) =>
        x.toLowerCase().includes(search.trim().toLowerCase()),
      )
    )
      return false;
    if (filter === "deleted") return !!event.takenDownAt;
    return (
      !event.takenDownAt &&
      (filter === "all" || (filter === "live") === inCurrentPeriod(event, dashboard.events))
    );
  });
  return (
    <DeskAdminShell
      activeSection="curator"
      role={dashboard.actor.role}
      username={dashboard.actor.username}
      title={c.manage}
      headerActions={
        <Link href="/desk/curator#curator-settings" className="ps-spine-action ps-tap-44">
          {c.create}
        </Link>
      }
    >
      <RouteHeadingFocus targetId="desk-shell-heading" />
      <details
        open={!detail}
        className="min-w-0 border-y border-[var(--border-hair)] bg-[var(--bg-sheet)] px-4 font-[family-name:var(--font-ui)] text-sm text-[var(--ink-primary)]"
      >
        <summary className="min-h-[44px] cursor-pointer py-3 font-medium">
          {detail ? c.choose : c.list}
        </summary>
        <div className="grid items-end gap-3 border-y border-[var(--border-hair)] py-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-6">
          <div role="group" aria-label={c.list} className="flex flex-wrap">
            {(Object.keys(c.filters) as Filter[]).map((key) => (
              <IndexTab
                mode="filter"
                key={key}
                active={filter === key}
                onClick={() => setFilter(key)}
              >
                {c.filters[key]}
              </IndexTab>
            ))}
          </div>
          <HairlineInput
            label={c.search}
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <nav
          aria-label={c.list}
          className="my-2 grid max-h-[36vh] grid-cols-1 gap-x-4 overflow-y-auto sm:grid-cols-2 xl:grid-cols-3"
        >
          {events.map((row) => (
            <Link
              key={row.id}
              aria-current={row.id === detail?.event.id ? "page" : undefined}
              href={curatorHref(row)}
              className="flex min-h-[44px] min-w-0 flex-col gap-1 border-b border-[var(--border-hair)] px-2 py-3 text-[var(--ink-primary)] no-underline hover:bg-[var(--bg-whisper)] aria-[current=page]:text-[var(--accent-vermilion-ink)]"
            >
              <span className="font-[family-name:var(--font-display-serif)] text-base [overflow-wrap:anywhere]">
                {eventTitle(row)}
              </span>
              <span className="text-xs font-medium leading-relaxed text-[var(--ink-secondary)]">
                {row.takenDownAt
                  ? c.filters.deleted
                  : [
                      c.stageLabels[visibleStage(row.status)],
                      row.intakeOpen ? c.open : c.closed,
                      row.reviewOpen ? c.requestReview : c.pauseReview,
                    ].join(" · ")}
              </span>
            </Link>
          ))}
          {!events.length ? <p role="status">{catalog.empty.curatorEvents}</p> : null}
        </nav>
      </details>
      <EventEditor key={detail?.event.id ?? "new"} dashboard={dashboard} detail={detail} />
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
  const c = useExtraCopy("eventsExtra");
  const p4Copy = useExtraCopy("p4");
  const copy = p4Copy.curator;
  const formCopy = useExtraCopy("forms");

  const event = detail?.event;
  const router = useRouter();
  const activeEdition = dashboard.events.find(
    (row) => !row.takenDownAt && row.category === "powlshaw_main" && row.editionActive,
  );
  const [form, setForm] = useState(() => {
    const initial = draft(c, event);
    if (!event && activeEdition) {
      initial.category = "special_event";
      initial.round = "";
    }
    return initial;
  });
  const main = form.category === "powlshaw_main";
  const siblings =
    event && main && event.editionNumber !== null
      ? dashboard.events
          .filter(
            (row) =>
              row.category === "powlshaw_main" &&
              row.editionNumber === event.editionNumber &&
              !row.takenDownAt,
          )
          .sort((a, b) => a.sortOrder - b.sortOrder)
      : event && !main
        ? (() => {
            const rootSlug = event.parentEventSlug ?? event.slug;
            return dashboard.events
              .filter(
                (row) =>
                  row.category === "special_event" &&
                  !row.takenDownAt &&
                  (row.slug === rootSlug || row.parentEventSlug === rootSlug),
              )
              .sort(
                (a, b) =>
                  Number(a.parentEventSlug !== null) - Number(b.parentEventSlug !== null) ||
                  a.sortOrder - b.sortOrder,
              );
          })()
        : [];
  const otherActive = siblings.some((row) => row.id !== event?.id && row.status !== "archived");
  const hasAdditional = form.additionalRounds.length > 0;
  const parentCandidates = dashboard.events.filter(
    (row) =>
      !row.takenDownAt &&
      row.category === "special_event" &&
      row.parentEventSlug === null &&
      row.id !== event?.id,
  );
  const categories = new Set<string>(Object.values(c.variants));
  for (const row of dashboard.events)
    for (const track of row.tracks) categories.add(categoryLabel(track.trackVariant, c));
  for (const t of form.tracks) if (t.categoryName.trim()) categories.add(t.categoryName.trim());
  const rounds = [form.round, ...form.additionalRounds].map((value) => value.trim());
  const usedNames = new Set(
    siblings.filter((row) => row.id !== event?.id).map((row) => row.roundCode),
  );
  const nameErrors = rounds.map((name) => {
    if (!name) return null;
    if (usedNames.has(name)) return c.duplicate;
    usedNames.add(name);
    return null;
  });
  const existingEdition =
    !event &&
    main &&
    form.edition &&
    dashboard.events.find(
      (row) => row.category === "powlshaw_main" && row.editionNumber === Number(form.edition),
    );
  const [version, setVersion] = useState(event?.version ?? 1);
  const [stage, setStage] = useState<Stage>(() => visibleStage(event?.status ?? "prep"));
  const [reviewOpen, setReviewOpen] = useState(event?.reviewOpen ?? false);
  const [intake, setIntake] = useState(event?.intakeOpen ?? false);
  const [busy, setBusy] = useState(false);
  const tabBaseId = useId();
  const [tab, setTab] = useState<Tab>("form");
  const [dialog, setDialog] = useState<"archive" | "delete" | null>(null);
  const [titleCheck, setTitleCheck] = useState("");
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [reason, setReason] = useState("");
  const [summary, setSummary] = useState("");
  const [savedVersion, setSavedVersion] = useState<number | null>(null);
  if (event && savedVersion !== null && event.version >= savedVersion) {
    setForm(draft(c, event));
    setStage(visibleStage(event.status));
    setIntake(event.intakeOpen);
    setReviewOpen(event.reviewOpen);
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
  function chooseStage(next: Stage, confirmed = false) {
    if (next === stage) return;
    if (event && next === "archived" && !confirmed) {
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
      (data) => setStage(visibleStage(data.status)),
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
  function toggleReview(enabled: boolean) {
    if (!event) {
      setReviewOpen(enabled);
      return;
    }
    void run(
      () => setCuratorEventReviewAction({ ...options, enabled }),
      () => setReviewOpen(enabled),
    );
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const duplicate = nameErrors.findIndex(Boolean);
    if ((main && existingEdition) || duplicate >= 0) {
      const target = e.currentTarget.elements.namedItem(
        main && existingEdition ? "edition" : "round-" + duplicate,
      );
      if (target instanceof HTMLInputElement) target.focus();
      return;
    }
    if (main && !event && activeEdition && (stage !== "archived" || hasAdditional)) {
      setFeedback({ variant: "error", message: c.newMainConflict });
      return;
    }
    void run(
      () =>
        saveCuratorEventAction({
          mode: event ? "update" : "create",
          ...(event ? { eventId: event.id, expectedVersion: version } : {}),
          title: form.title.trim(),
          slug: form.slug.trim(),
          category: form.category,
          // Preserve fine-grained `review` / `talk` DB stages unless the curator explicitly switched stage.
          status: event && stage === visibleStage(event.status) ? event.status : stage,
          acceptingSubmissions: intake,
          reviewOpen,
          editionNumber: main ? Number(form.edition) : (event?.editionNumber ?? null),
          roundCode: form.round.trim() || null,
          ...(hasAdditional ? { additionalRounds: rounds.slice(1) } : {}),
          coverNumeral: main ? (event?.coverNumeral ?? null) : form.cover.trim(),
          parentEventSlug: main ? null : form.parent || null,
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
          tracks: form.tracks.map(({ categoryName, ...track }) => ({
            ...track,
            trackVariant: categoryKey(categoryName, c),
          })),
          judges: form.judges,
        }),
      (data) => {
        setStage(visibleStage(data.status));
        if (event?.slug !== data.eventSlug)
          router.replace(`/desk/curator/${encodeURIComponent(data.eventSlug)}`);
        else setSavedVersion(data.version);
      },
    );
  }
  const locked = busy || savedVersion !== null;
  const current = stage !== "archived" || otherActive;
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
      <FormCard title={eventTitle(event)}>
        <p>{c.deletionHint}</p>
        {notice}
        <ArictiaButton
          disabled={busy}
          onClick={() =>
            void run(
              () => restoreCuratorEventAction(options),
              (data) => setSavedVersion(data.version),
              c.restored,
            )
          }
        >
          {c.restore}
        </ArictiaButton>
      </FormCard>
    );
  return (
    <section
      id="curator-settings"
      className="min-w-0 space-y-5 font-[family-name:var(--font-ui)] text-sm leading-relaxed text-[var(--ink-secondary)]"
    >
      <div className="space-y-4 border-t-2 border-[var(--accent-vermilion)] bg-[var(--bg-sheet)] p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 className="m-0 min-w-0 font-[family-name:var(--font-display-serif)] text-[22px] leading-snug font-normal text-[var(--ink-primary)] [overflow-wrap:anywhere]">
            {event ? eventTitle(event) : c.create}
          </h2>
          {event ? (
            <nav
              aria-label={c.links}
              className="flex flex-wrap items-center gap-x-4 text-[13px] font-medium"
            >
              <Link className="ps-spine-action ps-tap-44" href={eventHref(event, current)}>
                {c.view}
              </Link>
              <Link
                className="ps-spine-action ps-tap-44"
                href={"/reviews/" + encodeURIComponent(event.slug)}
              >
                {c.reviews}
              </Link>
              <Link className="ps-spine-action ps-tap-44" href={curatorHref(event) + "/intake"}>
                {c.intakePage}
              </Link>
            </nav>
          ) : null}
        </div>
        {!event ? (
          <div className={grid}>
            <HairlineSelect
              label={copy.categoryLabel}
              disabled={locked}
              value={form.category}
              onChange={(e) => {
                const nextCat = e.target.value as EventCategory;
                fields({
                  category: nextCat,
                  ...(nextCat === "special_event" && form.round === c.initialRound
                    ? { round: "" }
                    : nextCat === "powlshaw_main" && !form.round
                      ? { round: c.initialRound }
                      : {}),
                });
                setFeedback(null);
              }}
            >
              <option value="powlshaw_main">{copy.categoryMain}</option>
              <option value="special_event">{copy.categorySpecial}</option>
            </HairlineSelect>
            <HairlineSelect
              label={c.template}
              disabled={locked}
              defaultValue=""
              key={form.category}
              onChange={(e) => {
                setForm({
                  ...draft(
                    c,
                    dashboard.events.find((row) => row.id === e.target.value),
                    true,
                  ),
                  category: form.category,
                });
                setFeedback(null);
              }}
            >
              <option value="">{c.reset}</option>
              {dashboard.events
                .filter((row) => !row.takenDownAt && row.category === form.category)
                .map((row) => (
                  <option key={row.id} value={row.id}>
                    {eventTitle(row)}
                  </option>
                ))}
            </HairlineSelect>
          </div>
        ) : null}
        {!event && main && activeEdition ? (
          <StatusNotice variant="info">
            {c.newMainConflict}{" "}
            <Link className="ps-spine-action ps-tap-44" href={curatorHref(activeEdition)}>
              {activeEdition.title}
            </Link>
          </StatusNotice>
        ) : null}
        {siblings.length > 1 ? (
          <nav
            aria-label={c.roundOrder}
            className="flex flex-wrap items-center gap-2 border-t border-[var(--border-hair)] pt-3"
          >
            {siblings.map((row) => (
              <Link
                key={row.id}
                href={curatorHref(row)}
                aria-current={row.id === event?.id ? "page" : undefined}
                className="inline-flex min-h-[44px] min-w-0 flex-wrap items-center gap-x-2 border-l-2 border-transparent px-3 py-1 text-[var(--ink-primary)] no-underline hover:bg-[var(--bg-whisper)] aria-[current=page]:border-[var(--accent-vermilion)] aria-[current=page]:bg-[var(--bg-whisper)] aria-[current=page]:text-[var(--accent-vermilion-ink)]"
              >
                <span className="font-medium [overflow-wrap:anywhere]">
                  {row.roundCode ?? row.title}
                </span>
                <span className="text-xs font-medium text-[var(--ink-secondary)]">
                  {c.stageLabels[row.id === event?.id ? stage : visibleStage(row.status)]}
                </span>
              </Link>
            ))}
          </nav>
        ) : null}
        <div className="border-y border-[var(--border-hair)] py-3">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <div
              role="group"
              aria-label={main ? c.period : c.status}
              className="flex flex-wrap items-center gap-x-1"
            >
              {stages.map((key) => (
                <button
                  key={key}
                  type="button"
                  disabled={locked}
                  aria-pressed={stage === key}
                  onClick={() => chooseStage(key)}
                  className="min-h-[44px] cursor-pointer border-b-2 border-transparent bg-transparent px-3 text-sm font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] aria-pressed:border-[var(--accent-vermilion)] aria-pressed:text-[var(--accent-vermilion-ink)] disabled:cursor-wait"
                >
                  {c.stageLabels[key]}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-x-5 font-medium text-[var(--ink-primary)]">
              <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={intake}
                  disabled={locked}
                  onChange={(e) => toggleIntake(e.target.checked)}
                />
                {c.intake}
              </label>
              <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={reviewOpen}
                  disabled={locked}
                  onChange={(e) => toggleReview(e.target.checked)}
                />
                {c.review}
              </label>
            </div>
          </div>
          {event || main ? (
            <p className="m-0 mt-2 text-[13px] font-medium">
              {event ? c.currentHint : c.initialHint}
            </p>
          ) : null}
        </div>
        {event ? (
          <div className="flex flex-wrap" role="tablist" aria-label={c.detail}>
            {(["form", "submit", "workbook"] as const).map((key) => (
              <IndexTab
                mode="tabs"
                tabId={`${tabBaseId}-${key}`}
                active={tab === key}
                key={key}
                onClick={() => setTab(key)}
              >
                {c[key]}
              </IndexTab>
            ))}
          </div>
        ) : null}
        {notice}
      </div>
      <IndexTabPanel tabId={event ? `${tabBaseId}-form` : undefined} active={tab === "form"}>
        <div className="space-y-5">
          <form onSubmit={save} className="space-y-4">
            <fieldset disabled={locked} className="m-0 min-w-0 space-y-4 border-none p-0">
              <FormCard title={c.form}>
                <div className={grid}>
                  <HairlineInput
                    required
                    maxLength={160}
                    label={main ? c.editionTitle : c.name}
                    value={form.title}
                    onChange={(e) => fields({ title: e.target.value })}
                  />
                  <HairlineInput
                    required
                    minLength={2}
                    maxLength={80}
                    pattern="[a-z0-9\-]+"
                    title={formCopy.slug}
                    label={c.slug}
                    value={form.slug}
                    onChange={(e) => fields({ slug: e.target.value })}
                  />
                  {main ? (
                    <HairlineInput
                      type="number"
                      name="edition"
                      required
                      readOnly={!!event && event.editionNumber !== null}
                      min={1}
                      max={999}
                      label={c.edition}
                      error={existingEdition ? c.errors.edition_exists : null}
                      value={form.edition}
                      onChange={(e) => fields({ edition: e.target.value })}
                    />
                  ) : (
                    <HairlineInput
                      required
                      maxLength={8}
                      label={c.cover}
                      placeholder={c.season}
                      value={form.cover}
                      onChange={(e) => fields({ cover: e.target.value })}
                    />
                  )}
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
                {event && main && form.title !== event.title ? (
                  <StatusNotice variant="info">{c.editionHint}</StatusNotice>
                ) : null}
                <div className="mt-6 space-y-3 border-y border-[var(--border-hair)] py-4">
                  {!main ? (
                    <div className="space-y-1.5">
                      <HairlineSelect
                        label={c.seriesParentLabel}
                        value={form.parent}
                        onChange={(e) => fields({ parent: e.target.value })}
                      >
                        <option value="">{c.seriesParentNone}</option>
                        {parentCandidates.map((candidate) => (
                          <option key={candidate.id} value={candidate.slug}>
                            {eventTitle(candidate)} ({candidate.slug})
                          </option>
                        ))}
                      </HairlineSelect>
                      <p className="m-0 text-[12px] font-medium text-[var(--ink-muted)]">
                        {c.seriesParentHint}
                      </p>
                    </div>
                  ) : null}
                  <HairlineInput
                    label={main ? (event ? c.round : c.firstRound) : c.specialRoundLabel}
                    required={main ? !event || !!event.roundCode || hasAdditional : hasAdditional}
                    name="round-0"
                    maxLength={32}
                    value={form.round}
                    error={nameErrors[0] ?? null}
                    onChange={(e) => fields({ round: e.target.value })}
                  />
                  <p className="m-0 text-[13px] font-medium">
                    {main ? (event ? c.appendHint : c.roundHint) : c.specialRoundHint}
                  </p>
                  {form.additionalRounds.map((name, i) => (
                    <div
                      key={i}
                      className="grid items-end gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto]"
                    >
                      <HairlineInput
                        label={c.additionalRound + " " + (i + 1)}
                        name={"round-" + (i + 1)}
                        maxLength={32}
                        required
                        autoComplete="off"
                        value={name}
                        error={nameErrors[i + 1] ?? null}
                        onChange={(e) =>
                          fields({
                            additionalRounds: form.additionalRounds.map((value, index) =>
                              index === i ? e.target.value : value,
                            ),
                          })
                        }
                      />
                      <Order
                        index={i}
                        count={form.additionalRounds.length}
                        onChange={(dir) =>
                          fields({ additionalRounds: move(form.additionalRounds, i, dir) })
                        }
                      />
                    </div>
                  ))}
                  <PaperButton
                    type="button"
                    variant="secondary"
                    onClick={() => fields({ additionalRounds: [...form.additionalRounds, ""] })}
                  >
                    {c.addRound}
                  </PaperButton>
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
                <datalist id="track-categories">
                  {[...categories].map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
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
                      <HairlineInput
                        label={c.variant}
                        hint={c.variantHint}
                        list="track-categories"
                        name={"category-" + i}
                        required
                        pattern=".*\S.*"
                        maxLength={TRACK_CATEGORY_LIMIT}
                        error={!track.categoryName.trim() && track.categoryName ? c.required : null}
                        value={track.categoryName}
                        onChange={(e) => updateTrack(i, { categoryName: e.target.value })}
                      />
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
                      tracks: [...form.tracks, { name: "", slug: "", categoryName: "" }],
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
                  {event
                    ? main
                      ? c.saveRound
                      : c.saveChanges
                    : main
                      ? c.createEdition
                      : c.createActivity}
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
        </div>
      </IndexTabPanel>
      {detail ? (
        <>
          <IndexTabPanel tabId={`${tabBaseId}-submit`} active={tab === "submit"}>
            <CuratorAdvancementPanel
              eventSlug={detail.event.slug}
              submissions={detail.submissions}
            />
          </IndexTabPanel>
          <IndexTabPanel tabId={`${tabBaseId}-workbook`} active={tab === "workbook"}>
            <CuratorXlsxImportModal
              eventSlug={detail.event.slug}
              onImported={() => router.refresh()}
            />
          </IndexTabPanel>
        </>
      ) : null}
      <PaperDialog
        open={dialog !== null}
        title={dialog === "delete" ? c.delete : main ? c.archiveRound : c.archive}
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
              error={titleCheck && titleCheck !== event?.title ? formCopy.titleConfirmation : null}
              onChange={(e) => setTitleCheck(e.target.value)}
            />
          </>
        ) : (
          <>
            <p>{event ? eventTitle(event) : null}</p>
            <p>
              {main ? (otherActive ? c.archiveRoundHint : c.archiveEditionHint) : c.archiveHint}
            </p>
            <p>{c.editionUndo}</p>
          </>
        )}
      </PaperDialog>
    </section>
  );
}
