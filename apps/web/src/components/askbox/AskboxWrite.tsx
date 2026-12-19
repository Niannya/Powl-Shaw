"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import type { BoxPage, BoxPerson } from "@powlshaw/contracts";
import { ArictiaButton, HairlineSelect, HairlineTextarea } from "@/components/primitives";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import { DraftNotice, receiving, useBoxAction, useLetterDraft, type Viewer } from "./box-common";
import { boxHref, type BoxRoute } from "./box-route";
import styles from "./askbox.module.css";

interface Letter {
  body: string;
  to: string;
  signature: string;
  allowPublic: boolean;
  attempt?: { key: string; payload: string };
}

function label(person: BoxPerson) {
  return [...new Set([...person.bylines, person.nickname])].join(" · ");
}

export function AskboxWrite({
  page,
  route,
  viewer,
}: {
  page: BoxPage;
  route: BoxRoute;
  viewer: Viewer;
}) {
  const copy = useExtraCopy("askbox");
  const { work, person, event } = page;
  const { pending, run, feedback } = useBoxAction(route, viewer);
  const [sent, setSent] = useState(false);
  const available = (work?.recipients ?? (person ? [person] : [])).filter(
    (p) => p.enabled && !p.self,
  );
  const target = work
    ? "work/" + work.slug
    : person
      ? "person/" + person.slug
      : "team/" + event?.slug;
  const { draft, edit, clear, dirty } = useLetterDraft<Letter>(viewer.person.slug + "/" + target, {
    body: "",
    signature: "",
    allowPublic: true,
    to: available.length === 1 ? available[0]!.slug : "",
  });
  const anonymous = draft.signature === "anonymous";
  const all = draft.to === "*";
  const selected = available.filter((p) => all || p.slug === draft.to);
  const actual = selected.filter((p) => !anonymous || p.allowAnonymous);
  const skipped = selected.filter((p) => anonymous && !p.allowAnonymous);
  const names = actual.map(label).join("、");
  const invalid = !route.talk && (!actual.length || (all && available.length < 2));
  const chooseRecipient = available.length > 1 || draft.to !== available[0]?.slug;

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (invalid || !draft.signature || !draft.body.trim()) return;
    const isPen = draft.signature.startsWith("pen:");
    const input = {
      work: work?.slug ?? null,
      event: event?.slug ?? null,
      recipients: actual.map((p) => p.slug),
      all,
      pen: isPen ? draft.signature.slice(4) : null,
      question: draft.body,
      allowPublic: draft.allowPublic,
    };
    const identity = isPen ? "pen" : anonymous ? "anonymous" : "account";
    const payload = JSON.stringify({ ...input, identity });
    // An unanswered network request may already have committed. Reuse its key for the same letter.
    const key = draft.attempt?.payload === payload ? draft.attempt.key : crypto.randomUUID();
    edit({ attempt: { key, payload } });
    run({ op: "send", key, ...input, identity }, () => {
      clear();
      setSent(true);
    });
  }

  if (sent)
    return (
      <div className={styles.line}>
        <p role="status" className={styles.note}>
          {copy.sent}
        </p>
        <Link className={styles.action} href={boxHref({ tab: "sent" })}>
          {copy.tabs.sent}
        </Link>
        <button type="button" className={styles.action} onClick={() => setSent(false)}>
          {copy.askAgain}
        </button>
      </div>
    );

  return (
    <form method="post" autoComplete="off" onSubmit={submit}>
      <fieldset disabled={pending} className={styles.form}>
        {work ? (
          <>
            {chooseRecipient ? (
              <HairlineSelect
                label={copy.recipient}
                name="recipient"
                value={draft.to}
                required
                onChange={(e) => edit({ to: e.target.value })}
              >
                <option value="">{copy.chooseRecipient}</option>
                {available.map((p) => (
                  <option key={p.slug} value={p.slug}>
                    {label(p)} · {receiving(p, copy)}
                  </option>
                ))}
                {available.length > 1 ? <option value="*">{copy.everyone}</option> : null}
              </HairlineSelect>
            ) : null}
            <div aria-live="polite">
              {work.recipients
                .filter((p) => p.self || !p.enabled)
                .map((p) => (
                  <p className={styles.note} key={p.slug}>
                    {label(p)} · {p.self ? copy.unavailable.self : copy.unavailable.disabled}
                  </p>
                ))}
              {actual.length ? <p className={styles.note}>{copy.actualRecipients(names)}</p> : null}
              {actual.map((p) =>
                p.intro || !p.allowAnonymous ? (
                  <p key={p.slug} className={styles.note}>
                    {[p.nickname, !p.allowAnonymous && copy.signedOnly, p.intro]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                ) : null,
              )}
              {skipped.length ? (
                <p className={styles.note}>{copy.anonExcluded(skipped.map(label).join("、"))}</p>
              ) : null}
              {invalid && draft.to && !skipped.length ? (
                <p className={styles.note}>{copy.errors.changed}</p>
              ) : null}
            </div>
          </>
        ) : null}
        <HairlineTextarea
          name="question"
          label={copy.question}
          rows={4}
          required
          maxLength={1000}
          value={draft.body}
          onChange={(e) => edit({ body: e.target.value })}
        />
        <HairlineSelect
          name="identity"
          label={copy.identity}
          required
          value={draft.signature}
          onChange={(e) => edit({ signature: e.target.value })}
        >
          <option value="">{copy.chooseIdentity}</option>
          <option
            value="anonymous"
            disabled={
              !route.talk && !(selected.length ? selected : available).some((p) => p.allowAnonymous)
            }
          >
            {copy.anonymous}
          </option>
          <option value="account">{copy.account(viewer.person.nickname)}</option>
          {viewer.pens.map((p) => (
            <option value={"pen:" + p.slug} key={p.slug}>
              {copy.pen(p.name)}
            </option>
          ))}
        </HairlineSelect>
        <div className="flex flex-col items-start">
          <label className={styles.choice}>
            <input
              type="checkbox"
              name="allowPublic"
              checked={draft.allowPublic}
              onChange={(e) => edit({ allowPublic: e.target.checked })}
            />
            {copy.publicPermission}
          </label>
          {!draft.allowPublic ? <p className={styles.note}>{copy.privateQuestion}</p> : null}
          {all && anonymous && names ? (
            <label className={styles.choice} key={JSON.stringify(actual.map((p) => p.slug))}>
              <input name="confirm" type="checkbox" required />
              {copy.confirmAnonymous(names)}
            </label>
          ) : null}
        </div>
        {dirty ? <DraftNotice clear={clear} /> : null}
        {feedback}
        <div className={styles.line}>
          <span className={`${styles.note} mr-auto tabular-nums`}>
            {copy.chars(draft.body.length, 1000)}
          </span>
          <ArictiaButton type="submit" disabled={pending || !!(invalid && draft.to)}>
            {pending ? copy.sending : copy.send}
          </ArictiaButton>
        </div>
      </fieldset>
    </form>
  );
}
