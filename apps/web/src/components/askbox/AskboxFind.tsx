"use client";

import { useState, type FormEvent } from "react";
import Form from "next/form";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { BoxPage, BoxPerson } from "@powlshaw/contracts";
import { PublicSignature } from "@/components/editorial/PublicSignature";
import { ArictiaButton } from "@/components/primitives";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import { CopyLink, Paging, receiving, WorkTitle } from "./box-common";
import { boxHref, loginHref, type BoxRoute } from "./box-route";
import { AskboxWrite } from "./AskboxWrite";
import styles from "./askbox.module.css";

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

function formatPickerOption(
  person: BoxPerson,
  ownLabel: string,
  pausedLabel: string,
  bylinesPrefix: string,
): string {
  const extraBylines = person.bylines.filter(
    (name) => name.trim().toLowerCase() !== person.nickname.trim().toLowerCase(),
  );
  const bylineSuffix =
    extraBylines.length > 0 ? `（${bylinesPrefix}${extraBylines.slice(0, 3).join("、")}）` : "";
  const statusSuffix = person.self
    ? ` · ${ownLabel}`
    : !person.enabled
      ? ` · ${pausedLabel}`
      : "";
  return `${person.nickname}${bylineSuffix}${statusSuffix}`;
}

function FindForm({
  route,
  peopleDirectory,
}: {
  route: BoxRoute;
  peopleDirectory?: readonly BoxPerson[] | undefined;
}) {
  const copy = useExtraCopy("askbox");
  const router = useRouter();
  const [pickedSlug, setPickedSlug] = useState("");
  const people = route.mode === "person";
  const label = people ? copy.personQuery : copy.workQuery;
  const selectablePeople = peopleDirectory ?? [];

  const handlePickSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!pickedSlug) return;
    router.push(boxHref({ profile: pickedSlug, mode: "person" }));
  };

  return (
    <search className="flex flex-col gap-3.5">
      <Form
        action="/askbox"
        aria-label={copy.find}
        className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 pr-1.5 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:gap-x-8"
      >
        {route.event ? (
          <input type="hidden" name="event" value={route.event} />
        ) : (
          <div className={`${styles.options} col-span-2 sm:col-auto`}>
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
        )}
        {people ? <input type="hidden" name="mode" value="person" /> : null}
        <input
          key={label + route.q}
          type="search"
          aria-label={label}
          placeholder={label}
          autoComplete="off"
          name="q"
          defaultValue={route.q ?? ""}
          maxLength={1024}
          required={people}
          pattern={people ? ".*\\S.*" : undefined}
          className={`ps-hairline-field min-h-[44px] w-full border-0 border-b border-[var(--border-control)] bg-transparent py-1.5 font-[family-name:var(--font-body-serif)] text-[0.96rem] placeholder:text-[var(--ink-muted)] focus:border-b-2 focus:border-[var(--ink-primary)] max-sm:text-[16px] ${route.event ? "sm:col-span-2" : ""}`}
        />
        <ArictiaButton type="submit" tone="zone">
          {copy.find}
        </ArictiaButton>
      </Form>

      {people && !route.event && selectablePeople.length > 0 ? (
        <form
          onSubmit={handlePickSubmit}
          aria-label={copy.pickPersonLabel}
          className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-4 gap-y-2 border-t border-[var(--border-hair)] pt-3 pr-1.5 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center sm:gap-x-6"
        >
          <label
            htmlFor="askbox-person-picker"
            className="col-span-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] sm:col-auto"
          >
            {copy.pickPersonLabel}
          </label>
          <select
            id="askbox-person-picker"
            name="profile"
            value={pickedSlug}
            onChange={(event) => setPickedSlug(event.target.value)}
            className="min-h-[44px] w-full min-w-0 appearance-none border border-[var(--border-control)] bg-[var(--bg-sheet)] py-2 pr-8 pl-2.5 font-[family-name:var(--font-body-serif)] text-[0.94rem] text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-vermilion)] max-sm:text-[16px]"
          >
            <option value="">{copy.pickPersonPlaceholder}</option>
            {selectablePeople.map((candidate) => (
              <option key={candidate.slug} value={candidate.slug}>
                {formatPickerOption(
                  candidate,
                  copy.own,
                  copy.pickPersonPaused,
                  copy.pickPersonBylinesPrefix,
                )}
              </option>
            ))}
          </select>
          <ArictiaButton type="submit" tone="ink" disabled={!pickedSlug}>
            {copy.pickPersonGo}
          </ArictiaButton>
        </form>
      ) : null}
    </search>
  );
}

function Results({ search, route }: { search: NonNullable<BoxPage["search"]>; route: BoxRoute }) {
  const copy = useExtraCopy("askbox");
  const select = (target: BoxRoute) => boxHref({ ...route, ...target, page: undefined });
  return (
    <section id="box-results" aria-label={copy.results}>
      {search.people.length || search.works.length ? (
        <ul className="m-0 list-none divide-y divide-[var(--border-hair)] border-y border-[var(--border-hair)] p-0">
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
                  <p className={styles.note}>{copy.unavailable[work.unavailable]}</p>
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
        <p role="status" className={styles.note}>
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
        <div className={`${styles.line} ${styles.event}`}>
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
          <FindForm route={route} peopleDirectory={page.peopleDirectory} />
          {search ? <Results search={search} route={route} /> : null}
        </>
      ) : (
        <section id="box-write" className={styles.sheet} aria-label={copy.recipient}>
          <div className={`${styles.measure} ${styles.form}`}>
            {!route.talk ? (
              <div className="flex flex-wrap items-start justify-between gap-x-4">
                {work ? (
                  <div>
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
            ) : null}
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
                {copy.unavailable[blocked]}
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
