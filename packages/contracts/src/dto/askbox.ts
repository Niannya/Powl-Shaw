import { z } from "zod";
import { hasVisibleText } from "../text-validation.ts";
import type { PublicAccountBadgeDto } from "./identity.ts";

export interface BoxQuery {
  tab?: "public" | "received" | "sent" | undefined;
  filter?: "pending" | "answered" | "archived" | "all" | undefined;
  work?: string | undefined;
  event?: string | undefined;
  profile?: string | undefined;
  ref?: string | undefined;
  q?: string | undefined;
  mode?: "work" | "person" | undefined;
  page?: number | undefined;
  searchPage?: number | undefined;
  item?: string | undefined;
}
export type BoxPerson = PublicAccountBadgeDto & {
  enabled: boolean;
  allowAnonymous: boolean;
  intro: string;
  self: boolean;
  bylines: string[];
};
/** Individual publicly-linked pen name entry separated from account nicknames in `/askbox?mode=person`. */
export interface BoxPenOption {
  readonly penSlug: string;
  readonly penName: string;
  readonly profileSlug: string;
  readonly ownerNickname: string;
  readonly enabled: boolean;
  readonly self: boolean;
}
/** Live event selectable as a level-1 category or direct whole-event askbox target. */
export interface BoxEventDirectoryItem {
  readonly slug: string;
  readonly title: string;
  readonly category: "powlshaw_main" | "special_event";
  readonly editionNumber: number | null;
  readonly roundCode: string | null;
  readonly parentTitle: string | null;
  readonly workCount: number;
}
/** Work item returned by `/api/askbox/works` for cascading level-2 selection. */
export interface BoxWorkDirectoryItem {
  readonly slug: string;
  readonly title: string;
  readonly bylines: readonly string[];
  readonly eventSlug: string | null;
  readonly eventTitle: string | null;
  readonly membersOnly: boolean;
  readonly unavailable: BoxWork["unavailable"];
}
export interface BoxWork {
  slug: string;
  title: string;
  bylines: string[];
  eventTitle: string | null;
  membersOnly: boolean;
  recipients: BoxPerson[];
  unavailable: "unrevealed" | "unclaimed" | "disabled" | "self" | null;
}
export interface BoxSignature {
  name: string;
  profile?: PublicAccountBadgeDto | undefined;
}
export interface BoxDelivery {
  ref: string;
  version: number;
  recipient: BoxSignature | null;
  status: "pending" | "private" | "public" | "withdrawn" | "held";
  answer: null | {
    author: BoxSignature;
    html: string;
    markdown?: string | undefined;
    at: string;
    edited: boolean;
  };
  archived: boolean;
  requested: boolean;
  listed: boolean;
  canPublish: boolean;
  answerPens: { slug: string; name: string }[];
  capabilities: BoxOperation[];
}
export interface BoxGroup {
  ref: string;
  question: string;
  sender: BoxSignature;
  createdAt: string;
  work: { slug: string; title: string; membersOnly: boolean } | null;
  event: { slug: string; title: string } | null;
  legacy: boolean;
  allowPublic: boolean;
  deliveries: BoxDelivery[];
}
export interface BoxPage {
  viewer: null | {
    person: BoxPerson;
    pens: { slug: string; name: string }[];
    pending: number;
    version: number;
  };
  work: BoxWork | null;
  person: BoxPerson | null;
  event: { slug: string; title: string } | null;
  search: null | { works: BoxWork[]; people: BoxPerson[]; more: boolean };
  /** All active public-profile members selectable via the `/askbox?mode=person` nickname dropdown. */
  peopleDirectory?: readonly BoxPerson[];
  /** Publicly-linked pen names separated from account nicknames for `/askbox?mode=person`. */
  penDirectory?: readonly BoxPenOption[];
  /** Hierarchical work/event picker metadata (`正赛` / `活动` / `独立作品`) for `/askbox` work mode. */
  workCatalog?: {
    readonly events: readonly BoxEventDirectoryItem[];
    readonly standaloneCount: number;
    readonly preloadedEventSlug?: string | null;
    readonly preloadedWorks?: readonly BoxWorkDirectoryItem[];
  };
  groups: BoxGroup[];
  more: boolean;
  missing: boolean;
}

const slug = z.string().min(1).max(255);
const change = z.object({ ref: slug, version: z.number().int().positive() });
const ops = z.enum([
  "withdraw",
  "unpublish",
  "request",
  "approve",
  "reject",
  "list",
  "mute",
  "restore",
]);
export type BoxOperation = z.infer<typeof ops> | "archive" | "reply";
export const boxActionSchema = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("send"),
    key: z.string().uuid(),
    work: slug.nullable(),
    event: slug.nullable(),
    recipients: z.array(slug).max(100),
    all: z.boolean(),
    identity: z.enum(["anonymous", "account", "pen"]),
    pen: slug.nullable(),
    question: z.string().trim().min(1).max(1000).refine(hasVisibleText),
    allowPublic: z.boolean(),
  }),
  change.extend({
    op: z.literal("reply"),
    markdown: z.string().trim().min(1).max(20000).refine(hasVisibleText),
    publish: z.boolean(),
    pen: slug.nullable(),
  }),
  change.extend({ op: ops }),
  z.strictObject({ op: z.literal("archive"), items: z.array(change).min(1).max(100) }),
  z.strictObject({
    op: z.literal("settings"),
    version: z.number().int().nonnegative(),
    enabled: z.boolean(),
    allowAnonymous: z.boolean(),
    intro: z
      .string()
      .trim()
      .max(120)
      .regex(/^[^\r\n]*$/u),
  }),
]);
export type BoxAction = z.infer<typeof boxActionSchema>;
export type BoxResult =
  | { ok: true }
  | {
      ok: false;
      code:
        | "invalid"
        | "forbidden"
        | "changed"
        | "unavailable"
        | "conflict"
        | "unauthorized"
        | "rate_limited"
        | "error";
    };
