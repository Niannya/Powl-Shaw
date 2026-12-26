"use client";

import Link from "next/link";
import { useState } from "react";
import type { BoxPage } from "@powlshaw/contracts";
import { ArictiaButton, EmptyState, HairlineInput, IndexTab } from "@/components/primitives";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import { CopyLink, useBoxAction, type Viewer } from "./box-common";
import { boxHref, loginHref, type BoxRoute } from "./box-route";
import { AskboxLetters } from "./AskboxLetters";
import { AskboxFind } from "./AskboxFind";
import styles from "./askbox.module.css";

function Settings({ viewer, route }: { viewer: Viewer; route: BoxRoute }) {
  const copy = useExtraCopy("askbox");
  const { run, pending, feedback } = useBoxAction(route, viewer);
  const [saved, setSaved] = useState(false);
  const { person, version } = viewer;
  return (
    <form
      method="post"
      autoComplete="off"
      className="border-b border-[var(--border-hair)] pb-6"
      onChange={() => setSaved(false)}
      onSubmit={(e) => {
        e.preventDefault();
        const values = new FormData(e.currentTarget);
        setSaved(false);
        run(
          {
            op: "settings",
            version,
            enabled: values.has("enabled"),
            allowAnonymous: values.has("anonymous"),
            intro: String(values.get("intro") ?? ""),
          },
          () => setSaved(true),
        );
      }}
    >
      <fieldset key={version} disabled={pending} className={styles.form}>
        <legend className={styles.heading}>{copy.settings}</legend>
        <div className={styles.line}>
          <label className={styles.choice}>
            <input type="checkbox" name="enabled" defaultChecked={person.enabled} />
            {copy.receive}
          </label>
          <label className={styles.choice}>
            <input type="checkbox" name="anonymous" defaultChecked={person.allowAnonymous} />
            {copy.acceptAnonymous}
          </label>
        </div>
        <p className={styles.note}>{copy.settingsHint}</p>
        <HairlineInput
          label={copy.intro}
          type="text"
          maxLength={120}
          name="intro"
          defaultValue={person.intro}
        />
        {feedback}
        <div className={styles.line}>
          <ArictiaButton type="submit" tone="ink" disabled={pending}>
            {pending ? copy.busy : copy.save}
          </ArictiaButton>
          <Link className={styles.action} href={boxHref({ ...route, settings: false })}>
            {copy.close}
          </Link>
          <span className={styles.note} role="status">
            {saved ? copy.saved : null}
          </span>
        </div>
      </fieldset>
    </form>
  );
}

export function Askbox({ page, route }: { page: BoxPage; route: BoxRoute }) {
  const copy = useExtraCopy("askbox");
  const { viewer } = page;
  const tab = route.tab ?? "public";
  const received = tab === "received";
  const settings = boxHref({
    ...(received ? route : { tab: "received" }),
    settings: !route.settings,
  });
  const gated = tab !== "public" && !viewer;

  return (
    <div className={`${styles.box} flex min-w-0 flex-col gap-4 sm:gap-6`}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 sm:border-b sm:border-[var(--border-hair)]">
        <nav
          aria-label={copy.title}
          className="flex w-full min-w-0 items-center gap-1 border-b border-[var(--border-hair)] sm:w-auto sm:border-b-0"
        >
          {(["public", "received", "sent"] as const).map((key) => (
            <IndexTab
              key={key}
              href={boxHref({ tab: key })}
              active={key === tab}
              className="whitespace-nowrap max-sm:px-1.5 max-sm:gap-1"
              {...(key === "received" && viewer?.pending ? { count: viewer.pending } : {})}
            >
              {copy.tabs[key]}
            </IndexTab>
          ))}
        </nav>
        {viewer ? (
          <div className={`${received ? "flex" : "hidden"} flex-wrap items-center gap-x-5 sm:flex`}>
            <CopyLink href={boxHref({ profile: viewer.person.slug })} label={copy.personal} />
            <Link
              className={`ps-sweep-link ${styles.option}`}
              href={settings}
              aria-expanded={!!route.settings}
            >
              {copy.settings}
            </Link>
          </div>
        ) : null}
      </div>
      {viewer && route.settings ? <Settings viewer={viewer} route={route} /> : null}
      {gated ? (
        <EmptyState
          message={copy.loginToView}
          action={<ArictiaButton href={loginHref(route)}>{copy.login}</ArictiaButton>}
        />
      ) : page.missing ? (
        <EmptyState
          message={route.item ? copy.empty.item : copy.empty.missing}
          action={
            <Link className={styles.action} href={boxHref({ tab })}>
              {copy.back}
            </Link>
          }
        />
      ) : (
        <>
          {tab === "public" ? (
            route.ref ? (
              <Link className={`${styles.action} self-start`} href={boxHref()}>
                {copy.returnToList}
              </Link>
            ) : (
              <AskboxFind page={page} route={route} />
            )
          ) : null}
          {route.item ? (
            <Link
              className={`${styles.action} self-start`}
              href={boxHref({ tab, filter: received ? "all" : undefined })}
            >
              {copy.returnToList}
            </Link>
          ) : null}
          <AskboxLetters key={boxHref(route)} page={page} route={route} />
        </>
      )}
    </div>
  );
}
