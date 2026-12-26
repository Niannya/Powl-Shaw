"use client";

import { useEffect, useRef, useState } from "react";
import type { BoxDelivery, BoxOperation } from "@powlshaw/contracts";
import {
  ArictiaButton,
  HairlineSelect,
  HairlineTextarea,
  PaperDialog,
} from "@/components/primitives";
import type { askboxCopy } from "@/config/askbox-copy";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import { DraftNotice, useBoxAction, useLetterDraft, type Viewer } from "./box-common";
import type { BoxRoute } from "./box-route";
import styles from "./askbox.module.css";

type ManageProps = {
  viewer: Viewer;
  route: BoxRoute;
  onDone: () => void;
};

function change({ ref, version }: BoxDelivery) {
  return { ref, version };
}

export function ArchiveBatch({
  viewer,
  route,
  items,
  onDone,
}: ManageProps & { items: BoxDelivery[] }) {
  const copy = useExtraCopy("askbox");
  const { pending, run, feedback } = useBoxAction(route, viewer);
  return (
    <>
      <button
        type="button"
        disabled={!items.length || pending}
        className={styles.action}
        onClick={() => run({ op: "archive", items: items.map(change) }, onDone)}
      >
        {pending ? copy.busy : copy.batch(items.length)}
      </button>
      {feedback}
    </>
  );
}

function ReplyForm({
  viewer,
  route,
  letter,
  onDone,
  onClose,
}: ManageProps & { letter: BoxDelivery; onClose: () => void }) {
  const copy = useExtraCopy("askbox");
  const { answer, answerPens, canPublish, version } = letter;
  const { pending, run, feedback } = useBoxAction(route, viewer);
  const { draft, dirty, edit, clear } = useLetterDraft(
    `${viewer.person.slug}/reply/${letter.ref}`,
    {
      body: answer?.markdown ?? "",
      version,
      pen: answerPens[0]?.slug ?? null,
      publish: false,
    },
  );
  const stale = draft.version !== version;
  const publicAnswer = letter.status === "public";
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    form.current?.querySelector("textarea")?.focus();
  }, []);
  return (
    <form
      method="post"
      autoComplete="off"
      ref={form}
      onSubmit={(e) => {
        e.preventDefault();
        if (stale || !draft.body.trim()) return;
        run(
          {
            op: "reply",
            ...change(letter),
            markdown: draft.body,
            pen: answer ? null : draft.pen,
            publish: answer ? publicAnswer : canPublish && draft.publish,
          },
          () => {
            clear();
            onDone();
          },
        );
      }}
    >
      <fieldset disabled={pending} className={styles.form}>
        <HairlineTextarea
          label={copy.answer}
          name="answer"
          required
          rows={8}
          maxLength={20000}
          value={draft.body}
          onChange={(e) => edit({ body: e.target.value })}
        />
        {!answer && answerPens.length > 1 ? (
          <HairlineSelect
            label={copy.answeredBy}
            name="answerPen"
            value={draft.pen ?? ""}
            required
            onChange={(e) => edit({ pen: e.target.value })}
          >
            {answerPens.map((pen) => (
              <option value={pen.slug} key={pen.slug}>
                {pen.name}
              </option>
            ))}
          </HairlineSelect>
        ) : (
          <p className={styles.note}>
            {copy.answeredBy} ·{" "}
            {answer?.author.name ?? answerPens[0]?.name ?? viewer.person.nickname}
          </p>
        )}
        {!answer && canPublish ? (
          <label className={styles.choice}>
            <input
              type="checkbox"
              name="publish"
              checked={draft.publish}
              onChange={(e) => edit({ publish: e.target.checked })}
            />
            {copy.publish}
          </label>
        ) : null}
        {answer && (publicAnswer || letter.requested) ? (
          <p className={styles.note}>{publicAnswer ? copy.editPublic : copy.editRequest}</p>
        ) : null}
        {dirty ? <DraftNotice clear={clear} /> : null}
        {feedback}
        {stale ? (
          <div className={styles.line}>
            <p role="alert" className={styles.note}>
              {copy.versionChanged}
            </p>
            <button
              type="button"
              className={styles.action}
              onClick={() => edit({ version, publish: false, pen: answerPens[0]?.slug ?? null })}
            >
              {copy.resume}
            </button>
          </div>
        ) : null}
        <div className={styles.line}>
          <span className={`${styles.note} mr-auto tabular-nums`}>
            {copy.chars(draft.body.length, 20000)}
          </span>
          <button type="button" className={styles.action} onClick={onClose}>
            {copy.close}
          </button>
          <ArictiaButton type="submit" disabled={pending || stale}>
            {pending ? copy.sending : answer ? copy.saveAnswer : copy.submitAnswer}
          </ArictiaButton>
        </div>
      </fieldset>
    </form>
  );
}

type SimpleAction = Exclude<BoxOperation, "reply">;
type Confirmation = keyof typeof askboxCopy.confirm;

export function ManageLetter({
  viewer,
  route,
  letter,
  onDone,
}: ManageProps & { letter: BoxDelivery }) {
  const copy = useExtraCopy("askbox");
  const { pending, run, feedback } = useBoxAction(route, viewer);
  const [dialog, setConfirm] = useState<{ op: Confirmation; version: number }>();
  const confirm = dialog?.version === letter.version ? dialog.op : undefined;
  const [reply, setReply] = useState(false);

  function perform(op: SimpleAction) {
    setConfirm(undefined);
    run(op === "archive" ? { op, items: [change(letter)] } : { op, ...change(letter) }, onDone);
  }

  function select(op: BoxOperation) {
    if (op === "reply") setReply(true);
    else if (Object.hasOwn(copy.confirm, op))
      setConfirm({ op: op as Confirmation, version: letter.version });
    else perform(op);
  }

  return (
    <>
      {letter.requested ? (
        <p className={styles.note}>{route.tab === "sent" ? copy.approval : copy.requested}</p>
      ) : null}
      {reply && letter.capabilities.includes("reply") ? (
        <ReplyForm
          viewer={viewer}
          route={route}
          letter={letter}
          onClose={() => setReply(false)}
          onDone={() => {
            setReply(false);
            onDone();
          }}
        />
      ) : (
        <div className={styles.line}>
          {letter.capabilities.map((op) => (
            <button
              key={op}
              type="button"
              className={
                op === "reply" || op === "approve"
                  ? `ps-sweep-link ${styles.primary}`
                  : styles.action
              }
              disabled={pending}
              aria-haspopup={Object.hasOwn(copy.confirm, op) ? "dialog" : undefined}
              aria-expanded={op === "reply" ? reply : undefined}
              onClick={() => select(op)}
            >
              {op === "reply" && letter.answer ? copy.edit : copy.operations[op]}
            </button>
          ))}
        </div>
      )}
      {feedback}
      {confirm ? (
        <PaperDialog
          open
          title={copy.operations[confirm]}
          onClose={() => setConfirm(undefined)}
          closedBy="closerequest"
          footer={
            <>
              <button
                type="button"
                className={styles.action}
                data-dialog-autofocus=""
                onClick={() => setConfirm(undefined)}
              >
                {copy.cancel}
              </button>
              <ArictiaButton tone="ink" onClick={() => perform(confirm)}>
                {copy.operations[confirm]}
              </ArictiaButton>
            </>
          }
        >
          {copy.confirm[confirm]}
        </PaperDialog>
      ) : null}
    </>
  );
}
