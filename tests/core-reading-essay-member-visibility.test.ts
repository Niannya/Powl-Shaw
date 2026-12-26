/**
 * Core audit fix P1-1 — `members_only` reading essays must be readable by any
 * signed-in member.
 *
 * The writer accepts `visibility = 'members_only'` (`upsertReadingEssay`), the
 * search projection returns those rows to a signed-in member, and the only
 * content read path is `GET /api/reading/[slug]/essays?essayRef=` behind a
 * session. The predicate used to allow only `public` or the essay's own author,
 * so every member's search hit answered 404 forever.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DatabaseHandle } from "../packages/db/src/client";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import { randomUrlSafeToken } from "../apps/web/src/server/auth/tokens";
import { getDatabase } from "../apps/web/src/server/db";
import {
  listPublicReadingEssays,
  loadExpandedReadingEssay,
} from "../apps/web/src/server/reading/essays";
import { GET as essayRoute } from "../apps/web/src/app/api/reading/[slug]/essays/route";
import {
  createP2Database,
  seedAuthor,
  seedReadingBook,
  seedReadingEssay,
  seedSession,
  seedUser,
} from "./helpers/p2-db";

vi.mock("../apps/web/src/server/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../apps/web/src/server/db")>()),
  getDatabase: vi.fn(),
}));

const BOOK_SLUG = "member-essay-book";
const MEMBERS_BODY = "成员可见正文";
const PUBLIC_BODY = "公开正文";

let handle: DatabaseHandle;
let authorUserId: string;
let memberUserId: string;
let authorId: string;
let bookId: string;
let memberEssayId: string;
let publicEssayId: string;
let memberToken: string;
let authorToken: string;

beforeEach(async () => {
  handle = await createP2Database();
  vi.mocked(getDatabase).mockResolvedValue(handle);
  authorUserId = await seedUser(handle.client, { username: "essay-author" });
  memberUserId = await seedUser(handle.client, { username: "essay-member" });
  authorId = await seedAuthor(handle.client, {
    slug: "essay-pen",
    displayName: "执笔人",
    claimedByUserId: authorUserId,
  });
  bookId = await seedReadingBook(handle.client, { slug: BOOK_SLUG, uploadedById: authorUserId });
  memberEssayId = await seedReadingEssay(handle.client, {
    bookId,
    authorId,
    title: "成员札记",
    contentHtml: `<p>${MEMBERS_BODY}</p>`,
    visibility: "members_only",
  });
  publicEssayId = await seedReadingEssay(handle.client, {
    bookId,
    authorId,
    title: "公开札记",
    contentHtml: `<p>${PUBLIC_BODY}</p>`,
    visibility: "public",
  });
  memberToken = randomUrlSafeToken(32);
  authorToken = randomUrlSafeToken(32);
  await seedSession(handle.client, {
    userId: memberUserId,
    tokenHash: hashSessionToken(memberToken),
  });
  await seedSession(handle.client, {
    userId: authorUserId,
    tokenHash: hashSessionToken(authorToken),
  });
});

afterEach(async () => {
  await handle.client.close();
  vi.clearAllMocks();
});

function essayRequest(token: string | null, essayRef: string): Request {
  const headers = new Headers();
  if (token !== null) headers.set("cookie", `ps_session=${token}`);
  return new Request(
    `http://localhost/api/reading/${BOOK_SLUG}/essays?essayRef=${encodeURIComponent(essayRef)}`,
    { headers },
  );
}

function essayContext(): { params: Promise<{ slug: string }> } {
  return { params: Promise.resolve({ slug: BOOK_SLUG }) };
}

describe("members-only reading essay visibility", () => {
  it("keeps guests out (the route's documented guest answer is 401)", async () => {
    const response = await essayRoute(essayRequest(null, memberEssayId), essayContext());
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain(MEMBERS_BODY);
  });

  it("serves a members-only essay body to a signed-in non-author member", async () => {
    const response = await essayRoute(essayRequest(memberToken, memberEssayId), essayContext());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const body = (await response.json()) as { contentHtml?: string };
    expect(body.contentHtml).toContain(MEMBERS_BODY);
  });

  it("still serves the author's own members-only essay", async () => {
    const response = await essayRoute(essayRequest(authorToken, memberEssayId), essayContext());
    expect(response.status).toBe(200);
    expect(((await response.json()) as { contentHtml?: string }).contentHtml).toContain(
      MEMBERS_BODY,
    );
  });

  it("still serves a public essay to a member", async () => {
    const response = await essayRoute(essayRequest(memberToken, publicEssayId), essayContext());
    expect(response.status).toBe(200);
    expect(((await response.json()) as { contentHtml?: string }).contentHtml).toContain(
      PUBLIC_BODY,
    );
  });

  it("blocks both essays once the book is taken down", async () => {
    await handle.client.execute({
      sql: "UPDATE reading_books SET status = 'taken_down', taken_down_at = ? WHERE id = ?",
      args: [new Date().toISOString(), bookId],
    });
    for (const essayRef of [memberEssayId, publicEssayId]) {
      const response = await essayRoute(essayRequest(memberToken, essayRef), essayContext());
      expect(response.status).toBe(404);
    }
    expect(
      await loadExpandedReadingEssay(handle.client, memberUserId, BOOK_SLUG, memberEssayId),
    ).toBe(null);
  });

  it("keeps members-only rows out of the public projection", async () => {
    const essays = await listPublicReadingEssays(handle.client, BOOK_SLUG);
    expect(essays).toHaveLength(1);
    expect(essays[0]?.title).toBe("公开札记");
    expect(JSON.stringify(essays)).not.toContain(MEMBERS_BODY);
  });
});
