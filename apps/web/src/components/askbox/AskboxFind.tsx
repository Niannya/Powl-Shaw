"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Form from "next/form";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type {
  BoxEventDirectoryItem,
  BoxPage,
  BoxPenOption,
  BoxPerson,
  BoxWorkDirectoryItem,
} from "@powlshaw/contracts";
import { PublicSignature } from "@/components/editorial/PublicSignature";
import { ArictiaButton } from "@/components/primitives";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import { CopyLink, Paging, receiving, WorkTitle } from "./box-common";
import { boxHref, loginHref, type BoxRoute } from "./box-route";
import { AskboxWrite } from "./AskboxWrite";
import styles from "./askbox.module.css";

type WorkCategoryKey = "powlshaw_main" | "special_event" | "standalone";

function Person({ person }: { person: BoxPerson }) {
  const copy = useExtraCopy("askbox");
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <PublicSignature
        name={person.nickname}
        publicProfile={person}
        avatarSize={44}
        className="max-w-full"
        nameClassName="min-w-0 font-[family-name:var(--font-display-serif)] text-[1rem] leading-[1.6]"
      />
      <p className={styles.note}>
        {[person.bylines.join("、"), receiving(person, copy)].filter(Boolean).join(" · ")}
      </p>
      {person.intro ? (
        <p className="m-0 text-[0.9rem] text-[var(--ink-secondary)]">{person.intro}</p>
      ) : null}
    </div>
  );
}

function formatNicknameOption(person: BoxPerson, ownLabel: string, pausedLabel: string): string {
  const statusSuffix = person.self ? ` · ${ownLabel}` : !person.enabled ? ` · ${pausedLabel}` : "";
  return `${person.nickname}${statusSuffix}`;
}

function formatPenOption(
  pen: BoxPenOption,
  duplicateNames: ReadonlySet<string>,
  ownLabel: string,
  pausedLabel: string,
): string {
  const disambiguator = duplicateNames.has(pen.penName.trim().toLowerCase())
    ? `（${pen.ownerNickname}）`
    : "";
  const statusSuffix = pen.self ? ` · ${ownLabel}` : !pen.enabled ? ` · ${pausedLabel}` : "";
  return `${pen.penName}${disambiguator}${statusSuffix}`;
}

function formatEventOption(ev: BoxEventDirectoryItem): string {
  const parentPrefix =
    ev.parentTitle && !ev.title.includes(ev.parentTitle) ? `${ev.parentTitle} · ` : "";
  const countSuffix = ev.workCount > 0 ? `（${ev.workCount} 篇）` : "";
  return `${parentPrefix}${ev.title}${countSuffix}`;
}

type AskboxCopy = ReturnType<typeof useExtraCopy<"askbox">>;

function unavailableMessage(
  reason: NonNullable<BoxWorkDirectoryItem["unavailable"]>,
  copy: AskboxCopy,
) {
  return reason === "self" || reason === "unclaimed" || reason === "disabled"
    ? copy.unavailable[reason]
    : copy.errors.unavailable;
}

function formatWorkOption(work: BoxWorkDirectoryItem, copy: AskboxCopy): string {
  const bylineSuffix = work.bylines.length > 0 ? ` · ${work.bylines.slice(0, 3).join("、")}` : "";
  const title = `《${work.title}》${bylineSuffix}`;
  if (!work.unavailable) return title;
  const status =
    work.unavailable === "unclaimed"
      ? "未认领"
      : work.unavailable === "disabled"
        ? copy.pickPersonPaused
        : unavailableMessage(work.unavailable, copy).replace(/。$/u, "");
  return `${title} 〔${status}〕`;
}

function PersonSeparatedPickers({
  peopleDirectory,
  penDirectory,
}: {
  peopleDirectory: readonly BoxPerson[];
  penDirectory: readonly BoxPenOption[];
}) {
  const copy = useExtraCopy("askbox");
  const router = useRouter();
  const [pickedNicknameSlug, setPickedNicknameSlug] = useState("");
  const [pickedPenProfileSlug, setPickedPenProfileSlug] = useState("");

  const duplicatePenNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const pen of penDirectory) {
      const key = pen.penName.trim().toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [k, v] of counts) {
      if (v > 1) dups.add(k);
    }
    return dups;
  }, [penDirectory]);

  const handleNicknameSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!pickedNicknameSlug) return;
    router.push(boxHref({ profile: pickedNicknameSlug, mode: "person" }));
  };

  const handlePenSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!pickedPenProfileSlug) return;
    router.push(boxHref({ profile: pickedPenProfileSlug, mode: "person" }));
  };

  if (peopleDirectory.length === 0 && penDirectory.length === 0) return null;

  return (
    <div className="space-y-3 border-t border-[var(--border-hair)] pt-4">
      <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.04em] text-[var(--ink-muted)]">
        {copy.pickPersonLabel}
      </p>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {peopleDirectory.length > 0 ? (
          <form
            onSubmit={handleNicknameSubmit}
            aria-label={copy.pickNicknameLabel}
            className="flex min-w-0 flex-col gap-2 border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-3.5"
          >
            <label
              htmlFor="askbox-nickname-picker"
              className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]"
            >
              {copy.pickNicknameLabel}
              <span className="ml-1.5 font-[family-name:var(--font-mono)] text-[11px] text-[var(--ink-muted)] tabular-nums">
                ({peopleDirectory.length})
              </span>
            </label>
            <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
              <select
                id="askbox-nickname-picker"
                name="profile"
                value={pickedNicknameSlug}
                onChange={(e) => setPickedNicknameSlug(e.target.value)}
                className={styles.select}
              >
                <option value="">{copy.pickNicknamePlaceholder}</option>
                {peopleDirectory.map((candidate) => (
                  <option key={candidate.slug} value={candidate.slug}>
                    {formatNicknameOption(candidate, copy.own, copy.pickPersonPaused)}
                  </option>
                ))}
              </select>
              <ArictiaButton
                type="submit"
                tone="ink"
                disabled={!pickedNicknameSlug}
                className="shrink-0"
              >
                {copy.pickPersonGo}
              </ArictiaButton>
            </div>
          </form>
        ) : null}

        {penDirectory.length > 0 ? (
          <form
            onSubmit={handlePenSubmit}
            aria-label={copy.pickPenLabel}
            className="flex min-w-0 flex-col gap-2 border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-3.5"
          >
            <label
              htmlFor="askbox-pen-picker"
              className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]"
            >
              {copy.pickPenLabel}
              <span className="ml-1.5 font-[family-name:var(--font-mono)] text-[11px] text-[var(--ink-muted)] tabular-nums">
                ({penDirectory.length})
              </span>
            </label>
            <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
              <select
                id="askbox-pen-picker"
                name="penProfile"
                value={pickedPenProfileSlug}
                onChange={(e) => setPickedPenProfileSlug(e.target.value)}
                className={styles.select}
              >
                <option value="">{copy.pickPenPlaceholder}</option>
                {penDirectory.map((pen) => (
                  <option key={pen.penSlug} value={pen.profileSlug}>
                    {formatPenOption(pen, duplicatePenNames, copy.own, copy.pickPersonPaused)}
                  </option>
                ))}
              </select>
              <ArictiaButton
                type="submit"
                tone="ink"
                disabled={!pickedPenProfileSlug}
                className="shrink-0"
              >
                {copy.pickPersonGo}
              </ArictiaButton>
            </div>
          </form>
        ) : null}
      </div>
    </div>
  );
}

function WorkCascadingPicker({
  route,
  workCatalog,
}: {
  route: BoxRoute;
  workCatalog: NonNullable<BoxPage["workCatalog"]>;
}) {
  const copy = useExtraCopy("askbox");
  const router = useRouter();

  const mainEvents = useMemo(
    () => workCatalog.events.filter((e) => e.category === "powlshaw_main"),
    [workCatalog.events],
  );
  const specialEvents = useMemo(
    () => workCatalog.events.filter((e) => e.category === "special_event"),
    [workCatalog.events],
  );

  const initialCategory: WorkCategoryKey = useMemo(() => {
    if (route.event) {
      const matched = workCatalog.events.find((e) => e.slug === route.event);
      if (matched) return matched.category;
    }
    if (mainEvents.length > 0) return "powlshaw_main";
    if (specialEvents.length > 0) return "special_event";
    return "standalone";
  }, [mainEvents.length, route.event, specialEvents.length, workCatalog.events]);

  const [category, setCategory] = useState<WorkCategoryKey>(initialCategory);
  const [selectedEventSlug, setSelectedEventSlug] = useState<string>(route.event ?? "");
  const [pickedWorkSlug, setPickedWorkSlug] = useState<string>("");

  const [worksCache, setWorksCache] = useState<Record<string, readonly BoxWorkDirectoryItem[]>>(
    () =>
      workCatalog.preloadedEventSlug && workCatalog.preloadedWorks
        ? { [`event:${workCatalog.preloadedEventSlug}`]: workCatalog.preloadedWorks }
        : {},
  );
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const activeScopeKey =
    category === "standalone"
      ? "standalone"
      : selectedEventSlug
        ? `event:${selectedEventSlug}`
        : null;

  const activeWorks = activeScopeKey ? (worksCache[activeScopeKey] ?? null) : null;
  const loadError = activeScopeKey && failedKey === activeScopeKey ? copy.pickWorkLoadError : null;
  const isLoading = activeScopeKey !== null && activeWorks === null && loadError === null;

  useEffect(() => {
    if (!activeScopeKey) return;
    if (worksCache[activeScopeKey] !== undefined) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const url =
      activeScopeKey === "standalone"
        ? "/api/askbox/works?scope=standalone"
        : `/api/askbox/works?scope=event&event=${encodeURIComponent(activeScopeKey.slice(6))}`;

    void fetch(url, { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { works?: readonly BoxWorkDirectoryItem[] };
        if (controller.signal.aborted) return;
        setFailedKey((cur) => (cur === activeScopeKey ? null : cur));
        setWorksCache((prev) => ({ ...prev, [activeScopeKey]: data.works ?? [] }));
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (controller.signal.aborted) return;
        setFailedKey(activeScopeKey);
      });

    return () => controller.abort();
  }, [activeScopeKey, worksCache]);

  const visibleEvents = category === "powlshaw_main" ? mainEvents : specialEvents;
  const selectedEventObj = useMemo(
    () => workCatalog.events.find((e) => e.slug === selectedEventSlug) ?? null,
    [selectedEventSlug, workCatalog.events],
  );
  const pickedWorkObj = useMemo(
    () => activeWorks?.find((w) => w.slug === pickedWorkSlug) ?? null,
    [activeWorks, pickedWorkSlug],
  );

  const handleWorkSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!pickedWorkSlug) return;
    router.push(
      boxHref({
        work: pickedWorkSlug,
        ...(category !== "standalone" && selectedEventSlug ? { event: selectedEventSlug } : {}),
      }),
    );
  };

  const categoryButtons: readonly {
    key: WorkCategoryKey;
    label: string;
    count: number;
  }[] = [
    { key: "powlshaw_main", label: copy.categoryMain, count: mainEvents.length },
    { key: "special_event", label: copy.categoryEvent, count: specialEvents.length },
    { key: "standalone", label: copy.categoryStandalone, count: workCatalog.standaloneCount },
  ];

  const isLockedToRouteEvent = Boolean(route.event);

  return (
    <div className="space-y-3.5 border-t border-[var(--border-hair)] pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.04em] text-[var(--ink-muted)]">
          {copy.pickWorkHeading}
        </p>
        {!isLockedToRouteEvent ? (
          <div
            role="group"
            aria-label={copy.pickWorkHeading}
            className="flex flex-wrap items-center gap-1.5"
          >
            {categoryButtons.map((item) => {
              const active = category === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setCategory(item.key);
                    setSelectedEventSlug("");
                    setPickedWorkSlug("");
                    setFailedKey(null);
                  }}
                  className={`inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 border px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium transition-colors duration-[120ms] [@media(pointer:coarse)]:min-h-[44px] ${
                    active
                      ? "border-[var(--accent-vermilion)] bg-[var(--bg-page)] text-[var(--accent-vermilion-ink)]"
                      : "border-[var(--border-hair)] bg-[var(--bg-whisper)] text-[var(--ink-secondary)] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <span>{item.label}</span>
                  <span className="font-[family-name:var(--font-mono)] text-[11px] opacity-75 tabular-nums">
                    {item.count}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      <form
        onSubmit={handleWorkSubmit}
        aria-label={copy.pickWorkHeading}
        className="space-y-3 border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-3.5 sm:p-4"
      >
        <div
          className={`grid grid-cols-1 gap-3 ${
            category !== "standalone" && !isLockedToRouteEvent ? "lg:grid-cols-2" : ""
          }`}
        >
          {category !== "standalone" && !isLockedToRouteEvent ? (
            <div className="flex min-w-0 flex-col gap-1.5">
              <label
                htmlFor="askbox-event-picker"
                className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]"
              >
                {copy.pickEventLabel}
              </label>
              <select
                id="askbox-event-picker"
                name="eventSlug"
                value={selectedEventSlug}
                onChange={(e) => {
                  setSelectedEventSlug(e.target.value);
                  setPickedWorkSlug("");
                  setFailedKey(null);
                }}
                className={styles.select}
              >
                <option value="">{copy.pickEventPlaceholder}</option>
                {visibleEvents.map((ev) => (
                  <option key={ev.slug} value={ev.slug}>
                    {formatEventOption(ev)}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div className="flex min-w-0 flex-col gap-1.5">
            <label
              htmlFor="askbox-work-picker"
              className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]"
            >
              {copy.pickWorkLabel}
              {activeWorks ? (
                <span className="ml-1.5 font-[family-name:var(--font-mono)] text-[11px] text-[var(--ink-muted)] tabular-nums">
                  ({activeWorks.length})
                </span>
              ) : null}
            </label>
            <select
              id="askbox-work-picker"
              name="workSlug"
              value={pickedWorkSlug}
              disabled={
                (category !== "standalone" && !selectedEventSlug) ||
                isLoading ||
                !activeWorks ||
                activeWorks.length === 0
              }
              onChange={(e) => setPickedWorkSlug(e.target.value)}
              className={styles.select}
            >
              <option value="">
                {category !== "standalone" && !selectedEventSlug
                  ? copy.pickWorkSelectEventFirst
                  : isLoading
                    ? copy.pickWorkLoading
                    : activeWorks && activeWorks.length === 0
                      ? copy.pickWorkEmpty
                      : copy.pickWorkPlaceholder}
              </option>
              {(activeWorks ?? []).map((w) => (
                <option key={w.slug} value={w.slug}>
                  {formatWorkOption(w, copy)}
                </option>
              ))}
            </select>
          </div>
        </div>

        {loadError ? (
          <p
            role="alert"
            className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]"
          >
            {loadError}
          </p>
        ) : null}

        {pickedWorkObj?.unavailable ? (
          <p role="status" className={styles.note}>
            {unavailableMessage(pickedWorkObj.unavailable, copy)}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hair)] pt-3">
          {selectedEventObj && !isLockedToRouteEvent ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
              <span className={styles.note}>{copy.wholeEventHint}</span>
              <Link
                href={boxHref({ event: selectedEventObj.slug, talk: true })}
                className="ps-btn-editorial-rule inline-flex min-h-[36px] items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium [@media(pointer:coarse)]:min-h-[44px]"
              >
                {copy.askWholeEventGo}
                <span aria-hidden="true" className="ml-1">
                  →
                </span>
              </Link>
            </div>
          ) : (
            <span aria-hidden="true" />
          )}

          <ArictiaButton type="submit" tone="ink" disabled={!pickedWorkSlug}>
            {copy.pickWorkGo}
          </ArictiaButton>
        </div>
      </form>
    </div>
  );
}

function FindForm({
  route,
  peopleDirectory,
  penDirectory,
  workCatalog,
}: {
  route: BoxRoute;
  peopleDirectory?: readonly BoxPerson[] | undefined;
  penDirectory?: readonly BoxPenOption[] | undefined;
  workCatalog?: BoxPage["workCatalog"] | undefined;
}) {
  const copy = useExtraCopy("askbox");
  const people = route.mode === "person";
  const label = people ? copy.personQuery : copy.workQuery;

  return (
    <section
      aria-label={copy.find}
      className="border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] p-4 sm:p-6"
    >
      {!route.event ? (
        <div className="mb-4 flex flex-col gap-1.5 border-b border-[var(--border-hair)] pb-3.5 sm:flex-row sm:items-baseline sm:justify-between">
          <div className={styles.options} role="navigation" aria-label={copy.find}>
            <Link
              className={`ps-sweep-link ${styles.option}`}
              href={boxHref()}
              aria-current={!people ? "page" : undefined}
            >
              {copy.byWork}
            </Link>
            <Link
              className={`ps-sweep-link ${styles.option}`}
              href={boxHref({ mode: "person" })}
              aria-current={people ? "page" : undefined}
            >
              {copy.byPerson}
            </Link>
          </div>
          <p className={styles.note}>
            {people ? copy.finderSubtitlePerson : copy.finderSubtitleWork}
          </p>
        </div>
      ) : null}

      <search className="flex flex-col gap-4">
        <Form
          action="/askbox"
          aria-label={copy.find}
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 sm:gap-x-5"
        >
          {route.event ? <input type="hidden" name="event" value={route.event} /> : null}
          {people ? <input type="hidden" name="mode" value="person" /> : null}
          <input
            key={label + (route.q ?? "")}
            type="search"
            aria-label={label}
            placeholder={label}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="search"
            name="q"
            defaultValue={route.q ?? ""}
            maxLength={1024}
            required={people}
            pattern={people ? ".*\\S.*" : undefined}
            className="ps-hairline-field min-h-[44px] w-full border-0 border-b border-[var(--border-control)] bg-transparent py-1.5 font-[family-name:var(--font-body-serif)] text-[0.96rem] placeholder:text-[var(--ink-muted)] focus:border-b-2 focus:border-[var(--ink-primary)] max-sm:text-[16px]"
          />
          <ArictiaButton type="submit" tone="zone">
            {copy.find}
          </ArictiaButton>
        </Form>

        {people && !route.event ? (
          <PersonSeparatedPickers
            peopleDirectory={peopleDirectory ?? []}
            penDirectory={penDirectory ?? []}
          />
        ) : null}

        {!people && workCatalog ? (
          <WorkCascadingPicker route={route} workCatalog={workCatalog} />
        ) : null}
      </search>
    </section>
  );
}

function Results({ search, route }: { search: NonNullable<BoxPage["search"]>; route: BoxRoute }) {
  const copy = useExtraCopy("askbox");
  const select = (target: BoxRoute) => boxHref({ ...route, ...target, page: undefined });
  return (
    <section
      id="box-results"
      aria-label={copy.results}
      className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-5 py-4 sm:px-6"
    >
      <p className="m-0 mb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.08em] text-[var(--ink-muted)]">
        {copy.results}
      </p>
      {search.people.length || search.works.length ? (
        <ul className="m-0 list-none divide-y divide-[var(--border-hair)] border-t border-[var(--border-hair)] p-0">
          {search.works.map((work) => (
            <li key={work.slug} className="flex items-center justify-between gap-4 py-4">
              <div className="min-w-0">
                <h3 className={styles.heading}>
                  <WorkTitle work={work} />
                </h3>
                <p className={styles.note}>
                  {[work.bylines.join("、"), work.eventTitle].filter(Boolean).join(" · ")}
                </p>
                {work.unavailable ? (
                  <p className={styles.note}>{unavailableMessage(work.unavailable, copy)}</p>
                ) : null}
              </div>
              {!work.unavailable ? (
                <Link className={`${styles.action} shrink-0`} href={select({ work: work.slug })}>
                  {copy.ask}
                </Link>
              ) : null}
            </li>
          ))}
          {search.people.map((person) => (
            <li key={person.slug} className="flex items-center justify-between gap-4 py-4">
              <Person person={person} />
              <Link className={`${styles.action} shrink-0`} href={select({ profile: person.slug })}>
                {person.self ? copy.own : person.enabled ? copy.ask : copy.tabs.public}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status" className={`${styles.note} py-3`}>
          {route.mode === "person" ? copy.empty.people : copy.empty.search}
        </p>
      )}
      <Paging route={route} more={search.more} search />
    </section>
  );
}

export function AskboxFind({ page, route }: { page: BoxPage; route: BoxRoute }) {
  const copy = useExtraCopy("askbox");
  const { work, person, event, search, viewer } = page;
  const selected = work || person || (event && route.talk);
  const blocked = work?.unavailable || (person && !person.enabled ? "disabled" : null);
  const reselect = boxHref({
    q: route.q,
    mode: route.mode,
    searchPage: route.searchPage,
    event: route.event,
  });
  return (
    <>
      {event ? (
        <div
          className={`${styles.line} ${styles.event} border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-4 py-2`}
        >
          <h2 className={styles.heading}>{event.title}</h2>
          <Link
            className={`ps-sweep-link ${styles.option}`}
            href={boxHref({ event: event.slug })}
            aria-current={!route.talk ? "page" : undefined}
          >
            {copy.author}
          </Link>
          <Link
            className={`ps-sweep-link ${styles.option}`}
            href={boxHref({ event: event.slug, talk: true })}
            aria-current={route.talk ? "page" : undefined}
          >
            {copy.team}
          </Link>
          <Link className={`${styles.action} sm:ml-auto`} href={boxHref()}>
            {copy.back}
          </Link>
        </div>
      ) : null}
      {!selected ? (
        <>
          <FindForm
            route={route}
            peopleDirectory={page.peopleDirectory}
            penDirectory={page.penDirectory}
            workCatalog={page.workCatalog}
          />
          {search ? <Results search={search} route={route} /> : null}
        </>
      ) : (
        <section
          id="box-write"
          className={`${styles.sheet} border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)]`}
          aria-label={copy.recipient}
        >
          <div className={`${styles.measure} ${styles.form}`}>
            {!route.talk ? (
              <div className="flex flex-wrap items-start justify-between gap-x-4 border-b border-[var(--border-hair)] pb-4">
                {work ? (
                  <div>
                    <p className="m-0 mb-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]">
                      {copy.targetKindWork}
                    </p>
                    <h2 className={styles.heading}>
                      <WorkTitle work={work} />
                    </h2>
                    <p className={styles.note}>
                      {[work.bylines.join("、"), work.eventTitle].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                ) : person ? (
                  <Person person={person} />
                ) : null}
                <Link className={styles.action} href={reselect}>
                  {copy.reselect}
                </Link>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-x-4 border-b border-[var(--border-hair)] pb-3">
                <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]">
                  {copy.targetKindEvent} · {event?.title}
                </p>
                <Link className={styles.action} href={boxHref()}>
                  {copy.reselect}
                </Link>
              </div>
            )}
            {work?.membersOnly ? <p className={styles.note}>{copy.members}</p> : null}
            {route.talk ? <p className={styles.note}>{copy.teamHelp}</p> : null}
            {person?.self ? (
              <div className={styles.line}>
                <Link className={styles.action} href={boxHref({ tab: "received" })}>
                  {copy.manage}
                </Link>
                <CopyLink href={boxHref({ profile: person.slug })} />
              </div>
            ) : blocked ? (
              <p role="status" className={styles.note}>
                {unavailableMessage(blocked, copy)}
              </p>
            ) : viewer ? (
              <AskboxWrite
                key={JSON.stringify([work?.slug, person?.slug, event?.slug])}
                viewer={viewer}
                page={page}
                route={route}
              />
            ) : (
              <div>
                <ArictiaButton href={loginHref(route)}>{copy.loginToAsk}</ArictiaButton>
              </div>
            )}
          </div>
        </section>
      )}
    </>
  );
}
