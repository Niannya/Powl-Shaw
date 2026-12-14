"use client";

import Link from "next/link";
import { boxHref } from "@/components/askbox/box-route";
import type { AskboxItemDto, PublicAccountBadgeDto } from "@powlshaw/contracts";
import { PublicSignature } from "@/components/editorial/PublicSignature";
import { EmptyState, Icon } from "@/components/primitives";
import { P2_UI_COPY, P4_UI_COPY } from "@/config/site-copy";
import { useSiteCopy } from "@/lib/ui/site-copy-context";

type WashiAskboxProps = {
  readonly publicItems: readonly (AskboxItemDto & {
    readonly publicProfile?: PublicAccountBadgeDto;
    readonly answeredAt?: string | null;
  })[];
  readonly id?: string;
} & (
  | {
      readonly scopeType: "author_room";
      readonly targetAuthorSlug: string;
      readonly targetAuthorDisplayName: string;
      readonly askboxEnabled: boolean;
      readonly isOwner: boolean;
    }
  | {
      readonly scopeType: "event_talk";
      readonly targetEventSlug: string;
      readonly targetEventTitle: string;
    }
);

/** The existing profile and event stationery previews link to the full mailbox. */
export function WashiAskbox(props: WashiAskboxProps) {
  const { id, publicItems, scopeType } = props;
  const catalog = useSiteCopy();
  const reviewCopy = catalog.pages.reviews;
  const askCopy = P4_UI_COPY.askbox;
  const p2Copy = P2_UI_COPY.authorProfile;
  const isEvent = scopeType === "event_talk";
  const title = isEvent ? props.targetEventTitle : props.targetAuthorDisplayName;
  const heading = title
    ? `${title} · ${reviewCopy.askboxTitle}`
    : isEvent
      ? askCopy.eventTalkHeading
      : askCopy.authorRoomHeading;
  const href = isEvent
    ? boxHref({ event: props.targetEventSlug })
    : boxHref({ profile: props.targetAuthorSlug });

  return (
    <section
      id={id}
      aria-label={heading}
      data-component="washi-askbox"
      className="mx-auto w-full max-w-[560px]"
    >
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hair)] pb-3">
        <div className="flex flex-col gap-0.5">
          <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.12em] text-[var(--ink-muted)]">
            {askCopy.sectionEyebrow}
          </span>
          <h2 className="m-0 font-[family-name:var(--font-display-serif)] text-[1.15rem] font-normal text-[var(--ink-primary)]">
            {isEvent ? (
              heading
            ) : (
              <Link
                href={href}
                className="ps-tap-44 inline-flex items-center text-inherit no-underline underline-offset-[0.2em] hover:underline"
              >
                {heading}
              </Link>
            )}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isEvent && props.isOwner ? (
            <Link
              href={boxHref({ tab: "received" })}
              className="inline-flex min-h-[44px] items-center gap-1.5 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] no-underline hover:border-[var(--accent-vermilion)]"
            >
              <Icon name="inbox" size={13} />
              <span>{askCopy.manageAction}</span>
            </Link>
          ) : isEvent || props.askboxEnabled ? (
            <Link
              href={href}
              className="inline-flex min-h-[44px] cursor-pointer items-center gap-1 border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--accent-vermilion-ink)] no-underline underline-offset-[0.2em] hover:underline"
            >
              <Icon name="feather" size={13} />
              <span>{catalog.pages.authorProfile.askboxComposeLink}</span>
            </Link>
          ) : (
            <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
              {reviewCopy.askboxClosedNotice}
            </span>
          )}
        </div>
      </div>

      {/* Public Answered Stationery Stream */}
      {publicItems.length === 0 ? (
        <EmptyState
          message={
            scopeType === "event_talk" ? catalog.empty.askboxPublic : catalog.empty.authorAskbox
          }
          showWatermark={false}
        />
      ) : (
        <div className="flex flex-col gap-3">
          {publicItems.map((item, idx) => (
            <article
              key={idx}
              className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-4 py-5"
            >
              <div className="flex gap-3">
                <span className="mt-1 shrink-0 font-[family-name:var(--font-display-serif)] text-[0.95rem] font-medium text-[var(--accent-vermilion-ink)]">
                  {p2Copy.askboxQuestionLabel}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="m-0 whitespace-pre-wrap font-[family-name:var(--font-body-serif)] text-[0.96rem] leading-[1.85] text-[var(--ink-primary)]">
                    {item.questionText}
                  </p>
                  <p className="m-0 mt-1 flex items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                    <span>
                      —{" "}
                      <PublicSignature
                        name={item.senderDisplayName ?? reviewCopy.askboxAnonymousDisplayName}
                        publicProfile={item.publicProfile}
                      />
                    </span>
                    {item.answeredAt ? (
                      <span className="font-[family-name:var(--font-mono)] text-[11px] tabular-nums">
                        {item.answeredAt.slice(0, 10)}
                      </span>
                    ) : null}
                  </p>
                </div>
              </div>

              {item.answerHtml ? (
                <div className="mt-4 flex gap-3 border-t border-dashed border-[var(--border-hair)] pt-4">
                  <span className="mt-1 shrink-0 font-[family-name:var(--font-display-serif)] text-[0.95rem] font-medium text-[var(--ink-secondary)]">
                    {p2Copy.askboxAnswerLabel}
                  </span>
                  <div
                    className="ps-prose min-w-0 flex-1 font-[family-name:var(--font-body-serif)] text-[0.95rem] leading-[1.88] text-[var(--ink-secondary)]"
                    dangerouslySetInnerHTML={{ __html: item.answerHtml }}
                  />
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
