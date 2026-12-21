"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import type { BoxDelivery, BoxGroup, BoxPage, BoxSignature } from "@powlshaw/contracts";
import { PublicSignature } from "@/components/editorial/PublicSignature";
import { EmptyState, SectionRule } from "@/components/primitives";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import { CopyLink, Paging, WorkTitle } from "./box-common";
import { boxHref, type BoxRoute } from "./box-route";
import { ArchiveBatch, ManageLetter } from "./AskboxManage";
import styles from "./askbox.module.css";

const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function Turn({
  author,
  at,
  answer = false,
  edited = false,
  children,
}: {
  author: BoxSignature;
  at: string;
  answer?: boolean;
  edited?: boolean;
  children: ReactNode;
}) {
  const copy = useExtraCopy("askbox");
  const date = new Date(at);
  return (
    <div className={styles.turn}>
      <div className={styles.attribution}>
        <PublicSignature
          name={author.name}
          publicProfile={author.profile}
          avatarSize={44}
          className={(author.profile ? styles.signed : styles.unsigned) ?? ""}
          nameClassName="min-w-0 text-balance"
          linkClassName="no-underline"
          overline={
            <span className={styles.role}>{answer ? copy.answerLabel : copy.askLabel}</span>
          }
        />
        <span className={styles.date}>
          <time dateTime={at}>{Number.isNaN(date.getTime()) ? at : dateFormat.format(date)}</time>
          {edited ? " · " + copy.edited : null}
        </span>
      </div>
      {children}
    </div>
  );
}

function LetterTitle({ group }: { group: BoxGroup }) {
  const copy = useExtraCopy("askbox");
  const { event, work, deliveries } = group;
  if (work) return <WorkTitle work={work} />;
  if (event)
    return (
      <Link href={boxHref({ event: event.slug, talk: true })} className="ps-sweep-link ps-tap-44">
        {copy.teamName(event.title)}
      </Link>
    );
  const recipient = deliveries[0]?.recipient;
  return recipient?.profile ? (
    <Link
      className="underline-offset-4 hover:underline"
      href={boxHref({ profile: recipient.profile.slug })}
    >
      {recipient.name}
    </Link>
  ) : (
    (recipient?.name ?? copy.title)
  );
}

function LetterLinks({ group, route }: { group: BoxGroup; route: BoxRoute }) {
  const copy = useExtraCopy("askbox");
  const { deliveries, event, work } = group;
  const recipient = deliveries[0]?.recipient;
  const ask = work
    ? { work: work.slug }
    : event
      ? { event: event.slug, talk: true }
      : recipient?.profile
        ? { profile: recipient.profile.slug }
        : null;
  const visible = deliveries.some((d) => d.status === "public");
  const permalink = boxHref({ ref: group.ref });
  return (
    <div className={`${styles.line} ${styles.foot}`}>
      {ask && route.tab !== "received" ? (
        <Link className={styles.action} href={boxHref(ask) + "#box-write"}>
          {copy.askAgain}
        </Link>
      ) : null}
      {visible && !route.ref ? (
        <Link className={styles.action} href={permalink}>
          {copy.detail}
        </Link>
      ) : null}
      {visible ? <CopyLink href={permalink} /> : null}
    </div>
  );
}

function keyOf(letter: BoxDelivery) {
  return letter.ref + "/" + letter.version;
}

function targetKindLabel(group: BoxGroup, copy: ReturnType<typeof useExtraCopy<"askbox">>): string {
  if (group.work) return copy.targetKindWork;
  if (group.event) return copy.targetKindEvent;
  return copy.targetKindPerson;
}

export function AskboxLetters({ page, route }: { page: BoxPage; route: BoxRoute }) {
  const copy = useExtraCopy("askbox");
  const { groups, viewer, work, person, event } = page;
  const { tab, filter, item } = route;
  const received = tab === "received";
  const sent = tab === "sent";
  const [selected, setSelected] = useState<string[]>([]);
  const [notice, setNotice] = useState(0);
  const eligible = received
    ? groups.flatMap((g) => g.deliveries.filter((d) => d.capabilities.includes("archive")))
    : [];
  const batch = eligible.filter((d) => selected.includes(keyOf(d)));
  const empty = item
    ? copy.empty.item
    : sent
      ? copy.empty.sent
      : received
        ? filter && filter !== "all"
          ? copy.empty[filter]
          : copy.empty.received
        : copy.empty.public;
  const scopedLabel = work
    ? copy.work(work.title)
    : person
      ? person.nickname
      : event
        ? route.talk
          ? copy.teamName(event.title)
          : event.title
        : null;
  const sectionEyebrow =
    received || sent
      ? copy.tabs[tab ?? "public"]
      : scopedLabel
        ? copy.lettersSectionScoped(scopedLabel)
        : copy.lettersSectionPublic;
  function done() {
    setNotice((n) => n + 1);
  }

  return (
    <section
      id="box-letters"
      aria-label={sectionEyebrow}
      className="flex min-w-0 flex-col gap-4"
    >
      {!received && !sent ? <SectionRule eyebrow={sectionEyebrow} spacingTop="none" /> : null}
      {received && !item ? (
        <div className="flex flex-wrap items-center justify-between gap-x-6">
          <nav className={styles.options} aria-label={copy.tabs.received}>
            {(["pending", "answered", "archived", "all"] as const).map((key) => (
              <Link
                key={key}
                className={`ps-sweep-link ${styles.option}`}
                aria-current={key === filter ? "page" : undefined}
                href={boxHref({ tab, filter: key })}
              >
                {copy.filters[key]}
              </Link>
            ))}
          </nav>
          {viewer && eligible.length > 1 ? (
            <div className={styles.line}>
              <label className={styles.choice}>
                <input
                  type="checkbox"
                  checked={batch.length === eligible.length}
                  onChange={(e) => setSelected(e.target.checked ? eligible.map(keyOf) : [])}
                />
                {copy.selectPage}
              </label>
              <ArchiveBatch
                viewer={viewer}
                route={route}
                items={batch}
                onDone={() => {
                  setSelected([]);
                  done();
                }}
              />
            </div>
          ) : null}
        </div>
      ) : null}
      {notice ? (
        <p role="status" key={notice} className={styles.note}>
          {copy.processed}
        </p>
      ) : null}
      {groups.length ? (
        <div className={`${styles.reader} flex flex-col gap-4`}>
          {groups.map((group) => (
            <article
              key={group.ref}
              className={`${styles.sheet} border border-[var(--border-hair)]`}
            >
              <div className={styles.measure}>
                <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5 border-b border-[var(--border-hair)] pb-3.5">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-2.5">
                    <span className="shrink-0 border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                      {targetKindLabel(group, copy)}
                    </span>
                    <h2 className={styles.heading}>
                      <LetterTitle group={group} />
                    </h2>
                  </div>
                  {group.legacy || group.work?.membersOnly ? (
                    <div className="flex flex-wrap items-center gap-2">
                      {group.legacy ? <span className={styles.note}>{copy.historical}</span> : null}
                      {group.work?.membersOnly ? (
                        <span className={styles.note}>{copy.members}</span>
                      ) : null}
                    </div>
                  ) : null}
                </header>
                <Turn author={group.sender} at={group.createdAt}>
                  <p className={`${styles.prose} whitespace-pre-wrap`}>{group.question}</p>
                </Turn>
                {group.deliveries.map((letter) => {
                  const { answer } = letter;
                  const id = keyOf(letter);
                  return (
                    <div key={letter.ref} className="border-t border-[var(--row-rule-l3)]">
                      {answer ? (
                        <Turn at={answer.at} author={answer.author} answer edited={answer.edited}>
                          <div
                            className={`ps-prose ${styles.prose}`}
                            dangerouslySetInnerHTML={{ __html: answer.html }}
                          />
                        </Turn>
                      ) : null}
                      {viewer && (received || sent) ? (
                        <div className="flex flex-col gap-2 py-3">
                          <div className={styles.line}>
                            {eligible.length > 1 && letter.capabilities.includes("archive") ? (
                              <label className={styles.choice}>
                                <input
                                  type="checkbox"
                                  checked={selected.includes(id)}
                                  onChange={(e) =>
                                    setSelected(
                                      e.target.checked
                                        ? [...selected, id]
                                        : selected.filter((v) => v !== id),
                                    )
                                  }
                                />
                                {copy.select}
                              </label>
                            ) : null}
                            <span className={styles.note}>
                              {[
                                group.work && !answer && letter.recipient?.name,
                                received && letter.status === "pending"
                                  ? copy.filters.pending
                                  : copy.status[letter.status],
                                received && letter.archived && copy.filters.archived,
                                !answer &&
                                  letter.status === "pending" &&
                                  (!group.allowPublic
                                    ? copy.privateQuestion
                                    : received
                                      ? copy.defaultPrivate
                                      : copy.publicPermission),
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </span>
                          </div>
                          <ManageLetter
                            viewer={viewer}
                            route={route}
                            letter={letter}
                            onDone={done}
                          />
                        </div>
                      ) : null}
                    </div>
                  );
                })}
                <LetterLinks group={group} route={route} />
              </div>
            </article>
          ))}
        </div>
      ) : (
        <EmptyState message={empty} />
      )}
      <Paging route={route} more={page.more} />
    </section>
  );
}
