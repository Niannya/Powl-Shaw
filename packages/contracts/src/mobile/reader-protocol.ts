import { z } from "zod";
import type { ComicLocator } from "./comic-layout.ts";
import type { MarkColor } from "./extra-dim.ts";
import type { TextLocator } from "./text-locator.ts";

export interface ReaderEnvelope<T> {
  readonly protocol: 1;
  readonly sessionId: string;
  readonly generation: number;
  readonly seq: number;
  readonly ackSeq?: number;
  readonly appearanceRevision?: number;
  readonly payload: T;
}

// Footnotes cross the port as literal text runs. No markup or resource fields.
export const pureFootnoteRunSchema = z.union([
  z.strictObject({ type: z.literal("break") }),
  z.strictObject({
    type: z.enum(["text", "em", "strong", "sup", "sub"]),
    text: z.string().refine((text) => !/<\/?[a-z!][^>]*>/iu.test(text)),
  }),
]);
export type PureFootnoteRun = z.infer<typeof pureFootnoteRunSchema>;

export type ReaderPosition = { spineItemId: string; locator: TextLocator } | ComicLocator;
export type ReaderCommand =
  | { type: "open"; bookId: string; contentRevision: number; position?: ReaderPosition }
  | { type: "navigate"; position: ReaderPosition }
  | { type: "turn"; direction: "previous" | "next" }
  | { type: "layout"; fontSize: number; lineHeight: number; paper: string; columns: 1 | 2 }
  | {
      type: "marks";
      marks: readonly {
        id: string;
        locator: TextLocator;
        color: MarkColor;
        style: "highlight" | "underline" | "wavy";
      }[];
    }
  | {
      type: "annotations";
      annotations: readonly { id: string; paragraphIndex: number; locator?: TextLocator }[];
    }
  | { type: "suspend" }
  | { type: "resume" }
  | { type: "destroy" };

export type ReaderEvent =
  | { type: "ready" }
  | { type: "opened" }
  | { type: "layoutApplied" }
  | { type: "position"; position: ReaderPosition }
  | { type: "selection"; locator: TextLocator; text: string }
  | { type: "footnoteTap"; runs: readonly PureFootnoteRun[] }
  | { type: "imageTap"; assetHandle: string }
  | { type: "intent"; intent: "showControls" | "back" | "showAnnotations" }
  | { type: "externalLink"; url: string }
  | { type: "error"; code: string };

/** The renderer accepts only increasing commands in its current generation. */
export function isNewerLayout(
  current: Pick<
    ReaderEnvelope<ReaderCommand>,
    "sessionId" | "generation" | "seq" | "appearanceRevision"
  >,
  next: ReaderEnvelope<ReaderCommand>,
): boolean {
  return (
    next.payload.type === "layout" &&
    next.sessionId === current.sessionId &&
    next.generation === current.generation &&
    next.seq > current.seq &&
    next.appearanceRevision !== undefined &&
    next.appearanceRevision >= (current.appearanceRevision ?? 0)
  );
}

/** Compare against the latest sent layout, never apply appearance from a reply. */
export function isCurrentLayoutAck(
  sent: ReaderEnvelope<ReaderCommand>,
  reply: ReaderEnvelope<ReaderEvent>,
): boolean {
  return (
    sent.payload.type === "layout" &&
    reply.payload.type === "layoutApplied" &&
    sent.sessionId === reply.sessionId &&
    sent.generation === reply.generation &&
    sent.appearanceRevision !== undefined &&
    sent.appearanceRevision === reply.appearanceRevision &&
    sent.seq === reply.ackSeq
  );
}

export function opticalFontSize(baseSize: number, opticalScale: number): number {
  return Math.round(baseSize * opticalScale * 10) / 10;
}
