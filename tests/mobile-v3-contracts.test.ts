import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MOBILE_V3_ENDPOINTS,
  type MobileV3EndpointId,
  mobileResultV3Schema,
  type MobileResultV3,
  cursorPageRequestSchema,
  cursorPageResponseSchema,
  compositeCursorSchema,
  LEGACY_DEMO_FINGERPRINTS,
  canonicalizeLegacyDemoChapters,
  matchLegacyDemoFingerprint,
  matchLegacyDemoMemo,
  policyMaskSchema,
  sharedBookMetadataSchema,
  circleShareSaveInput,
  circleShareSchema,
  readingEssaySaveInput,
  readingSyncInput,
  readingTimeInput,
  readingBubbleCreateInput,
  readingBubbleReactInput,
  readingStatusOutput,
  readingStatusInput,
  profileAvatarInput,
  revocationEventSchema,
  readingBookStateSchema,
  readingOverviewOutput,
  powlshawLibraryWorkOutput,
  profileOutput,
  z,
} from "@powlshaw/contracts";

const device = { deviceLabel: "Desk", devicePlatform: "windows", appVersion: "3.0.0" };
const grant = {
  ...device,
  kind: "device",
  sessionRef: "session",
  opaqueAccountScope: "0123456789abcdef",
  expiresAt: "2026-12-25T01:00:00Z",
};
const credentials = { username: "reader", password: "long-password" };
const login = { ...grant, tokenType: "Bearer", token: "opaque-token" };
const write = { operationId: "op" };
const edit = { ...write, expectedRevision: 0 };
const page = { items: [], nextCursor: null };
const receipt = { id: "id", revision: 1 };
const reaction = { count: 1, active: true };
const profile = {
  nickname: "读者",
  bio: "",
  avatarUrl: "/api/avatar/a.webp",
  primaryPenName: "云",
  revision: 1,
};
const book = { bookSlug: "example" };
const overview = {
  ...book,
  bookRef: "ref",
  title: "Test",
  author: "A",
  status: "concluded",
  enrolled: false,
  contentRevision: 1,
  chapterCount: 5,
  description: "",
  softDeleted: false,
  chapters: page,
};
const locator = { chapterIndex: 2, paragraphIndex: 0, offsetUtf16: 0 };
const progress = {
  currentLocator: locator,
  furthestLocator: { ...locator, chapterIndex: 5 },
  chapterCompletions: [1, 5],
};
const intervals = [{ startEpochSec: 1800000000, endEpochSec: 1800000300 }];
const sync = { ...write, ...book, ...progress, readingTimeIntervals: intervals };
const bubble = {
  ...write,
  targetType: "book_chapter",
  targetRef: "chapter",
  authorSlug: null,
  paragraphIndex: -1,
  quoteExact: "",
  quotePrefix: "",
  quoteSuffix: "",
  charOffsetStart: 0,
  charOffsetEnd: 0,
  noteText: "笔记",
  visibility: "private_self",
};
const essay = {
  title: "读后",
  authorSlug: "poet",
  visibility: "public",
  hasSpoilerWarning: true,
  blocks: [{ kind: "quote", text: "字".repeat(1000) }],
  quotedOriginalWordsCount: 1000,
};
const state = { bookRef: "ref", status: "taken_down", revision: 2, canRead: false };
const subscription = {
  url: "wss://example.org/subscribe",
  ticket: "ticket",
  expiresAt: grant.expiresAt,
};
const share = { kind: "book", policyMask: 1, title: "Title" };
const list = {
  kind: "list",
  title: "Collection",
  visibility: "members_only",
  description: "",
  items: [
    { shareId: "a", recommendation: "First" },
    { shareId: "b", recommendation: "Second" },
  ],
};
const work = {
  slug: "story",
  title: "Story",
  penNames: ["A"],
  visibility: "published",
  revision: 3,
  allowBookshelf: false,
  chapterSlug: null,
  sanitizedHtml: "<p>正文</p>",
  hasHeimuSpoiler: true,
  toc: [],
  currentChapter: null,
  sidenotes: [],
  backlinks: [],
  adjacent: { prev: null, next: null },
  comments: [],
};
const post = {
  postRef: "post",
  kind: "note",
  title: null,
  author: "A",
  visibility: "public",
  createdAt: grant.expiresAt,
  revision: 1,
  bodyMarkdown: "Note",
  sanitizedHtml: "<p>Note</p>",
  likeCount: 0,
  viewerLiked: false,
  replies: page,
};
const summary = { unreadCount: 0 };

// Independent fixtures pin the exact method, relative path and both wire shapes.
const examples: Record<MobileV3EndpointId, readonly [unknown, unknown]> = {
  "POST auth/login": [{ ...write, ...device, ...credentials }, login],
  "POST auth/register": [
    {
      ...write,
      ...device,
      ...credentials,
      inviteCode: "invite",
      initialAuthorSlug: "reader",
      initialDisplayName: "云",
    },
    login,
  ],
  "POST auth/change-password": [
    { ...write, ...device, currentPassword: "old", newPassword: "another-secret" },
    login,
  ],
  "POST auth/reset-password": [
    {
      ...write,
      ...device,
      username: "reader",
      resetToken: "reset-token",
      newPassword: "another-secret",
    },
    login,
  ],
  "GET session/me": [{}, grant],
  "GET session/devices": [{}, page],
  "POST session/renew": [{ ...write, ...device }, login],
  "POST session/revoke": [{ ...write, sessionRef: "session" }, { revoked: true }],
  "POST session/logout": [write, { revoked: true }],
  "GET profile/get": [{}, profile],
  "PATCH profile/update": [{ ...edit, bio: "new" }, profile],
  "PUT profile/avatar": [
    { ...edit, contentType: "image/png", bytes: new Uint8Array([1]) },
    profile,
  ],
  "GET reading/lobby": [{}, page],
  "GET reading/overview": [book, overview],
  "GET reading/matrix": [book, page],
  "GET reading/bubbles": [{ ...book, chapterIndex: 1 }, page],
  "GET reading/essays": [book, page],
  "GET reading/essays/detail": [
    { essayRef: "e" },
    { ...essay, essayRef: "e", updatedAt: grant.expiresAt, revision: 1 },
  ],
  "GET reading/media": [{ ...book, mediaRef: "m" }, new Uint8Array([1])],
  "POST reading/enroll": [
    { ...write, ...book },
    { ...book, bookRef: "ref", enrolled: true },
  ],
  "POST reading/book": [
    { kind: "manifest", ...book },
    { kind: "manifest", ...page, bookRef: "ref", contentRevision: 1 },
  ],
  "POST reading/sync": [sync, { ...progress, ...book, revision: 1, creditedSeconds: 300 }],
  "POST reading/time": [
    { ...write, ...book, readingTimeIntervals: intervals },
    { ...book, creditedSeconds: 300 },
  ],
  "POST reading/status": [
    { books: [{ bookRef: "ref", revision: 1 }] },
    { books: [state], subscription },
  ],
  "POST reading/bubbles/create": [bubble, receipt],
  "POST reading/bubbles/withdraw": [{ ...edit, bubbleRef: "a" }, receipt],
  "POST reading/bubbles/reply": [{ ...write, bubbleRef: "a", noteText: "reply" }, receipt],
  "POST reading/bubbles/react": [
    { ...write, bubbleRef: "a", kind: "agree", desiredState: true },
    reaction,
  ],
  "POST reading/essays/save": [{ ...edit, ...book, ...essay }, receipt],
  "GET reading/bookmarks": [book, page],
  "POST reading/bookmarks": [
    { ...write, ...book, locator, desiredState: true },
    { bookmarked: true },
  ],
  "GET circle/feed": [{}, page],
  "POST circle/validate": [{ refs: [] }, { valid: [] }],
  "GET circle/shares": [{}, page],
  "POST circle/shares": [
    { ...edit, ...share, bookIdentity: "local" },
    { ...share, shareId: "share", revision: 1 },
  ],
  "GET circle/excerpts": [{}, page],
  "POST circle/excerpts": [
    { ...edit, shareId: "a", quoteText: "", noteText: "note", visibility: "private_self" },
    receipt,
  ],
  "POST circle/excerpts/reply": [{ ...write, excerptRef: "e", body: "reply" }, receipt],
  "POST circle/excerpts/react": [{ ...write, excerptRef: "e", desiredState: true }, reaction],
  "GET powlshaw/bulletins": [{}, page],
  "GET powlshaw/salon/list": [{}, page],
  "GET powlshaw/salon/detail": [{ postRef: "post" }, post],
  "GET powlshaw/library/catalog": [{}, page],
  "GET powlshaw/library/work": [{ slug: "story" }, work],
  "POST powlshaw/salon/notes": [
    { ...write, kind: "note", bodyMarkdown: "body", visibility: "members_only" },
    receipt,
  ],
  "POST powlshaw/salon/reply": [{ ...write, postRef: "post", bodyMarkdown: "reply" }, receipt],
  "GET inbox/summary": [{}, summary],
  "GET inbox/list": [{ filter: "unread" }, { ...page, ...summary }],
  "POST inbox/read": [{ ...write, all: true }, summary],
};

describe("B0 mobile registry", () => {
  it("preserves omitted Salon sort and accepts only recent or reply", () => {
    const { input } = MOBILE_V3_ENDPOINTS.find((entry) => entry.id === "GET powlshaw/salon/list")!;
    expect(input.parse({})).toStrictEqual({});
    for (const sort of ["recent", "reply"]) expect(input.parse({ sort })).toEqual({ sort });
    for (const sort of ["", "popular", "REPLY", null, 1])
      expect(input.safeParse({ sort }).success).toBe(false);
  });

  it("freezes exactly 45 primary paths / 48 operations plus logout", () => {
    const primary = MOBILE_V3_ENDPOINTS.filter((e) => e.path !== "/api/mobile/session/logout");
    expect(Object.isFrozen(MOBILE_V3_ENDPOINTS)).toBe(true);
    expect(primary).toHaveLength(48);
    expect(new Set(primary.map((e) => e.path)).size).toBe(45);
    expect(MOBILE_V3_ENDPOINTS).toHaveLength(49);
    expect(new Set(MOBILE_V3_ENDPOINTS.map((e) => e.method + " " + e.path)).size).toBe(49);
    expect(MOBILE_V3_ENDPOINTS.map((e) => e.id).sort()).toEqual(Object.keys(examples).sort());
  });
  for (const entry of MOBILE_V3_ENDPOINTS) {
    it(entry.id, () => {
      const [input, data] = examples[entry.id];
      expect(Object.isFrozen(entry)).toBe(true);
      expect(entry.path).toBe("/api/mobile/" + entry.id.split(" ")[1]);
      expect(entry.path.split("/")[3]).toBe(entry.domain);
      expect(entry.method).toBe(entry.id.split(" ")[0]);
      expect(entry.cachePolicy).toBe("private, no-store");
      expect(entry.input.parse(input)).toEqual(input);
      const response = entry.id === "GET reading/media" ? data : { version: "v3", ok: true, data };
      expect(entry.output.parse(response)).toEqual(response);
      expect(
        entry.output.safeParse({
          version: "v3",
          ok: false,
          error: { code: "rate_limited", message: "Later", retryAfterSec: 2 },
        }).success,
      ).toBe(true);
      for (const key of ["reviewer_user_id", "reviewerUserId"]) {
        const tainted = { ...Object(data), [key]: "private" };
        expect(entry.output.safeParse({ version: "v3", ok: true, data: tainted }).success).toBe(
          false,
        );
      }
      if (
        entry.method !== "GET" &&
        !["POST reading/status", "POST reading/book", "POST circle/validate"].includes(entry.id)
      ) {
        expect(entry.idempotent).toBe(true);
        expect(entry.input.safeParse({ ...Object(input), operationId: undefined }).success).toBe(
          false,
        );
      }
    });
  }
});

describe("legacy-demo-v1", () => {
  it("keeps IDs, identities, titles, prose and the seeded memo out of production source", async () => {
    const source = readFileSync(
      "packages/contracts/src/mobile/v3/legacy-demo-fingerprints.ts",
      "utf8",
    );
    expect(source).not.toMatch(
      /book_(glass_tower|anthology_10|proces_verbal)|三花猫娘|玻璃塔|第十届破晓杯|诉讼笔录|人物线索|守夜人|东石堤|记录员的阴影/u,
    );
    const { BUNDLED_GOLDEN_BOOKS: books } =
      await import("../apps/mobile/src/storage/golden-store.ts");
    expect(books).toHaveLength(3);
    for (const b of books) {
      for (const literal of [
        b.id,
        b.stableIdentity,
        b.title,
        ...b.chapters.flatMap((c) => c.paragraphs),
      ]) {
        if (literal) expect(source).not.toContain(literal);
      }
    }
    expect(LEGACY_DEMO_FINGERPRINTS).toHaveLength(3);
    for (const row of LEGACY_DEMO_FINGERPRINTS) {
      expect(Object.isFrozen(row)).toBe(true);
      for (const hash of Object.values(row))
        if (hash !== null) expect(hash).toMatch(/^[a-f0-9]{64}$/);
    }
  });
  it("matches all shipped books and rejects every altered factor or import", async () => {
    const { BUNDLED_GOLDEN_BOOKS: books } =
      await import("../apps/mobile/src/storage/golden-store.ts");
    for (const b of books) {
      expect(await matchLegacyDemoFingerprint(b)).toBe(true);
      for (const change of [
        { stableIdentity: b.stableIdentity + "-real" },
        { id: "different" },
        { chapters: [] },
        { chapters: b.chapters.map((c) => ({ ...c, paragraphs: [...c.paragraphs, " "] })) },
        { hasImportEvidence: true },
        { sourcePath: "user/file.epub" },
      ]) {
        expect(await matchLegacyDemoFingerprint({ ...b, ...change })).toBe(false);
      }
    }
  });
  it("recognizes only the exact memo on the associated book", async () => {
    const { BUNDLED_GOLDEN_BOOKS: books } =
      await import("../apps/mobile/src/storage/golden-store.ts");
    const source = readFileSync("apps/mobile/src/storage/golden-store.ts", "utf8");
    const match = source.match(/memos:\s*\{\s*(book_\w+):\s*"([^"]+)"/u);
    if (!match?.[2]) throw new Error("Missing legacy memo fixture");
    expect(books.some((b) => b.id === match[1])).toBe(true);
    for (const b of books) {
      expect(await matchLegacyDemoMemo(b, match[2])).toBe(b.id === match[1]);
      expect(await matchLegacyDemoMemo(b, match[2] + " ")).toBe(false);
    }
  });
  it("preserves order and whitespace while normalizing NFC and line breaks", () => {
    expect(
      canonicalizeLegacyDemoChapters([
        { id: "z", paragraphs: [" e\u0301\r\n a\rb "] },
        { id: "a", paragraphs: [] },
      ]),
    ).toBe(
      JSON.stringify([
        ["z", [" é\n a\nb "]],
        ["a", []],
      ]),
    );
  });
});

describe("V3 invariants", () => {
  it("parses exclusive success/error branches and rejects private error details", () => {
    const schema = mobileResultV3Schema(z.string());
    const ok: MobileResultV3<string> = { version: "v3", ok: true, data: "ready" };
    const fail: MobileResultV3<string> = {
      version: "v3",
      ok: false,
      error: {
        code: "revision_conflict",
        message: "Conflict",
        retryable: true,
        retryAfterSec: 1,
        details: { currentRevision: 2 },
      },
    };
    expect(schema.parse(ok)).toEqual(ok);
    expect(schema.parse(fail)).toEqual(fail);
    for (const invalid of [
      { ...ok, version: "v2" },
      { ...ok, error: fail.error },
      { ...fail, data: "extra" },
      { ...fail, error: { ...fail.error, retryAfterSec: -1 } },
      { ...fail, error: { ...fail.error, details: { reviewer_user_id: "id" } } },
    ]) {
      expect(schema.safeParse(invalid).success).toBe(false);
    }
  });
  it("requires a stable tie-breaker and caps page sizes", () => {
    const cursor = { sortKey: 12, id: "a" };
    expect(compositeCursorSchema.parse(cursor)).toEqual(cursor);
    expect(cursorPageRequestSchema.safeParse({ cursor: { sortKey: 12 } }).success).toBe(false);
    expect(cursorPageRequestSchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(
      cursorPageResponseSchema(z.string()).parse({ items: ["a"], nextCursor: cursor }).nextCursor,
    ).toEqual(cursor);
  });
  it("keeps device tokens and private fields out of public profile data", () => {
    expect(profileOutput.safeParse({ ...profile, token: "secret" }).success).toBe(false);
    expect(profileOutput.safeParse({ ...profile, avatarUrl: "javascript:alert(1)" }).success).toBe(
      false,
    );
  });
  it("matches the avatar service's 5 MiB input budget", () => {
    const avatar = { ...edit, contentType: "image/webp" };
    const bytes = new Uint8Array(5 * 1024 * 1024 + 1);
    expect(profileAvatarInput.safeParse({ ...avatar, bytes }).success).toBe(false);
    expect(profileAvatarInput.safeParse({ ...avatar, bytes: bytes.subarray(1) }).success).toBe(
      true,
    );
    expect(profileAvatarInput.safeParse({ ...avatar, bytes: bytes.subarray(0, 0) }).success).toBe(
      false,
    );
  });
  it("D93 enforces the total public quote cap even when underreported", () => {
    const save = { ...essay, ...edit, ...book };
    expect(readingEssaySaveInput.parse(save).hasSpoilerWarning).toBe(true);
    const tooLong = {
      ...save,
      quotedOriginalWordsCount: 0,
      blocks: [...essay.blocks, { kind: "quote", text: "字" }],
    };
    expect(readingEssaySaveInput.safeParse(tooLong).success).toBe(false);
    expect(
      readingEssaySaveInput.safeParse({ ...save, quotedOriginalWordsCount: 1001 }).success,
    ).toBe(false);
    expect(
      readingEssaySaveInput.safeParse({ ...tooLong, visibility: "members_only" }).success,
    ).toBe(true);
    expect(readingEssaySaveInput.safeParse({ ...save, spoilerLockEnabled: true }).success).toBe(
      false,
    );
  });
  it("supports whole-chapter private notes and desired-state reactions", () => {
    expect(readingBubbleCreateInput.parse(bubble).paragraphIndex).toBe(-1);
    expect(readingBubbleCreateInput.safeParse({ ...bubble, quoteExact: "invalid" }).success).toBe(
      false,
    );
    expect(
      readingBubbleReactInput.safeParse({
        ...write,
        bubbleRef: "a",
        kind: "agree",
        action: "toggle",
      }).success,
    ).toBe(false);
  });
  it("preserves sparse completions and separates time-only uploads", () => {
    expect(readingSyncInput.parse(sync).chapterCompletions).toEqual([1, 5]);
    expect(readingTimeInput.safeParse(sync).success).toBe(false);
    expect(
      readingSyncInput.safeParse({
        ...sync,
        readingTimeIntervals: [{ startEpochSec: 1800000000, endEpochSec: 1800000000 }],
      }).success,
    ).toBe(false);
    expect(readingSyncInput.safeParse({ ...sync, chapterCompletions: [1, 1] }).success).toBe(false);
  });
  it("rejects ambiguous status batches even at different revisions", () => {
    const known = { bookRef: state.bookRef, revision: 1 };
    expect(
      readingStatusInput.safeParse({ books: [known, { ...known, revision: 2 }] }).success,
    ).toBe(false);
    const live = {
      ...state,
      status: "active",
      enrolled: true,
      softDeleted: false,
      canRead: true,
      revision: 3,
    };
    expect(readingStatusOutput.safeParse({ books: [state, live], subscription }).success).toBe(
      false,
    );
  });
  it("D94 distinguishes soft deletion, concluded enrollment and immediate removal", () => {
    expect(
      readingOverviewOutput.safeParse({ ...overview, softDeleted: true, enrolled: true }).success,
    ).toBe(true);
    expect(readingOverviewOutput.safeParse({ ...overview, softDeleted: true }).success).toBe(false);
    expect(readingOverviewOutput.safeParse({ ...overview, status: "taken_down" }).success).toBe(
      false,
    );
    expect(readingBookStateSchema.safeParse({ ...state, canRead: true }).success).toBe(false);
    const live = {
      ...state,
      status: "concluded",
      softDeleted: true,
      canRead: true,
      enrolled: true,
    };
    expect(readingBookStateSchema.safeParse(live).success).toBe(true);
    expect(readingBookStateSchema.safeParse({ ...live, enrolled: false }).success).toBe(false);
    const restored = { bookRef: "ref", revision: 3, status: "restored" };
    expect(revocationEventSchema.parse(restored)).toEqual(restored);
    expect(revocationEventSchema.safeParse({ ...restored, bookSlug: "slug" }).success).toBe(false);
    expect(readingStatusOutput.safeParse({ books: [restored], subscription }).success).toBe(false);
    expect(
      readingStatusOutput.safeParse({
        books: [state],
        subscription: { ...subscription, url: "ws://example.org" },
      }).success,
    ).toBe(false);
  });
  it("checks all seven share bits, including nested list cards", () => {
    for (const value of [-1, 128, 1.5, "1"])
      expect(policyMaskSchema.safeParse(value).success).toBe(false);
    expect(policyMaskSchema.parse(127)).toBe(127);
    expect(policyMaskSchema.parse(0)).toBe(0);
    for (const [index, [key, value]] of Object.entries({
      title: "a",
      author: "a",
      publisher: "p",
      isbn: "1",
      progress: 0,
      readingSeconds: 0,
      finishedAt: grant.expiresAt,
    }).entries()) {
      expect(
        sharedBookMetadataSchema.safeParse({ policyMask: 1 << index, [key]: value }).success,
      ).toBe(true);
      expect(
        sharedBookMetadataSchema.safeParse({ policyMask: 127 ^ (1 << index), [key]: value })
          .success,
      ).toBe(false);
    }
    expect(circleShareSaveInput.parse({ ...edit, ...list }).kind).toBe("list");
    expect(
      circleShareSaveInput.safeParse({ ...edit, ...list, items: [{ shareId: "a" }] }).success,
    ).toBe(false);
    const card = {
      ...list,
      listId: "l",
      revision: 1,
      items: list.items.map((i) => ({ ...i, book: { policyMask: 0, title: "private" } })),
    };
    expect(circleShareSchema.safeParse(card).success).toBe(false);
  });
  it("D85 rejects nested reviewer identity and never allows library shelving", () => {
    expect(powlshawLibraryWorkOutput.safeParse({ ...work, allowBookshelf: true }).success).toBe(
      false,
    );
    const endpoint = MOBILE_V3_ENDPOINTS.find((e) => e.id === "GET powlshaw/library/catalog")!;
    const item = {
      slug: "test",
      title: "Story",
      penNames: ["A"],
      revision: 1,
      visibility: "published",
    };
    const result = { version: "v3", ok: true, data: { ...page, items: [item] } };
    expect(endpoint.output.safeParse(result).success).toBe(true);
    expect(
      endpoint.output.safeParse({
        ...result,
        data: { ...page, items: [{ ...item, reviewer_user_id: "private" }] },
      }).success,
    ).toBe(false);
  });
});
