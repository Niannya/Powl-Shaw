import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as disclosurePOST } from "../apps/web/src/app/api/works/[slug]/disclosure/route";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import { getDatabase } from "../apps/web/src/server/db";
import { runEventsTick } from "../apps/web/src/server/events/cron";
import { setWorkDisclosure } from "../apps/web/src/server/works/disclosure";
import {
  countRows,
  createP2Database,
  isoAt,
  jsonRequest,
  P2_NOW,
  seedAskboxItem,
  seedAuthor,
  seedEvent,
  seedSession,
  seedJudge,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

vi.mock("../apps/web/src/server/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../apps/web/src/server/db")>();
  return { ...actual, getDatabase: vi.fn() };
});

type Database = Awaited<ReturnType<typeof createP2Database>>;

let db: Database;

beforeEach(async () => {
  db = await createP2Database();
});

afterEach(async () => {
  vi.mocked(getDatabase).mockReset();
  await db.client.close();
});

async function sessionCookie(userId: string): Promise<string> {
  const token = `disclosure-session-${randomUUID()}`;
  await seedSession(db.client, {
    userId,
    tokenHash: hashSessionToken(token),
    createdAt: P2_NOW,
    expiresAt: "2027-12-01T00:00:00.000Z",
  });
  return `ps_session=${token}`;
}

async function ownedWork(options: {
  slug?: string;
  visibility?: "submitted_sealed" | "published" | "members_only";
  isRevealed?: 0 | 1;
  ownerStatus?: "active" | "suspended" | "deactivated";
}): Promise<{
  workId: string;
  slug: string;
  ownerId: string;
  ownerAuthorId: string;
}> {
  const slug = options.slug ?? `disclosure-${randomUUID().slice(0, 8)}`;
  const ownerId = await seedUser(db.client, {
    role: "member",
    status: options.ownerStatus ?? "active",
  });
  const ownerAuthorId = await seedAuthor(db.client, {
    slug: `pen-${slug}`,
    claimedByUserId: ownerId,
  });
  const workId = await seedWork(db.client, {
    slug,
    visibility: options.visibility ?? "submitted_sealed",
    version: 1,
  });
  await seedWorkAuthor(db.client, {
    workId,
    authorId: ownerAuthorId,
    role: "owner",
    isRevealed: options.isRevealed ?? 0,
  });
  return { workId, slug, ownerId, ownerAuthorId };
}

async function workRow(workId: string): Promise<Record<string, unknown>> {
  const result = await db.client.execute({
    sql: "SELECT visibility, version, needs_search_reindex, initial_published_at FROM works WHERE id = ?",
    args: [workId],
  });
  return result.rows[0] ?? {};
}

async function authorRevealed(workId: string): Promise<number> {
  const result = await db.client.execute({
    sql: "SELECT MIN(is_revealed) AS revealed FROM work_authors WHERE work_id = ?",
    args: [workId],
  });
  return Number(result.rows[0]?.["revealed"] ?? -1);
}

describe("explicit per-work disclosure", () => {
  it("lets an owner release a sealed body without revealing bylines or held answers", async () => {
    const work = await ownedWork({});
    const askboxId = await seedAskboxItem(db.client, {
      scopeType: "work",
      targetWorkId: work.workId,
      targetAuthorId: work.ownerAuthorId,
      senderUserId: await seedUser(db.client),
      answerHtml: "<p>答</p>",
      status: "answered_held",
    });

    const outcome = await setWorkDisclosure(db.client, {
      actorId: work.ownerId,
      workSlug: work.slug,
      action: "release_body",
      expectedVersion: 1,
      now: new Date(P2_NOW),
    });
    expect(outcome).toMatchObject({ ok: true, action: "release_body", version: 2 });
    const row = await workRow(work.workId);
    expect(row["visibility"]).toBe("published");
    expect(row["version"]).toBe(2);
    expect(Number(row["needs_search_reindex"])).toBe(1);
    expect(row["initial_published_at"]).toBe(P2_NOW);
    expect(await authorRevealed(work.workId)).toBe(0);
    const held = await db.client.execute({
      sql: "SELECT status FROM askbox_items WHERE id = ?",
      args: [askboxId],
    });
    expect(held.rows[0]?.["status"]).toBe("answered_held");
  });

  it("lets an owner reveal bylines on an already published work without changing the body", async () => {
    const work = await ownedWork({ visibility: "published" });
    const askboxId = await seedAskboxItem(db.client, {
      scopeType: "work",
      targetWorkId: work.workId,
      targetAuthorId: work.ownerAuthorId,
      senderUserId: await seedUser(db.client),
      answerHtml: "<p>答</p>",
      status: "answered_held",
    });

    const outcome = await setWorkDisclosure(db.client, {
      actorId: work.ownerId,
      workSlug: work.slug,
      action: "reveal_bylines",
      expectedVersion: 1,
      now: new Date(P2_NOW),
    });
    expect(outcome).toMatchObject({ ok: true, action: "reveal_bylines", visibility: "published" });
    const row = await workRow(work.workId);
    expect(row["visibility"]).toBe("published");
    expect(row["version"]).toBe(2);
    expect(await authorRevealed(work.workId)).toBe(1);
    const held = await db.client.execute({
      sql: "SELECT status FROM askbox_items WHERE id = ?",
      args: [askboxId],
    });
    expect(held.rows[0]?.["status"]).toBe("answered_public");
  });

  it("keeps the two disclosures independent across sequential calls", async () => {
    const work = await ownedWork({});
    const released = await setWorkDisclosure(db.client, {
      actorId: work.ownerId,
      workSlug: work.slug,
      action: "release_body",
      expectedVersion: 1,
      now: new Date(P2_NOW),
    });
    expect(released.ok).toBe(true);
    expect(await authorRevealed(work.workId)).toBe(0);

    const revealed = await setWorkDisclosure(db.client, {
      actorId: work.ownerId,
      workSlug: work.slug,
      action: "reveal_bylines",
      expectedVersion: 2,
      now: new Date(P2_NOW),
    });
    expect(revealed.ok).toBe(true);
    expect(await authorRevealed(work.workId)).toBe(1);
  });

  it("refuses an owner who would reveal a co-author's identity", async () => {
    const work = await ownedWork({ visibility: "published" });
    const coauthor = await seedAuthor(db.client, { slug: `pen-co-${work.slug}` });
    await seedWorkAuthor(db.client, {
      workId: work.workId,
      authorId: coauthor,
      role: "coauthor",
      isRevealed: 0,
    });

    const outcome = await setWorkDisclosure(db.client, {
      actorId: work.ownerId,
      workSlug: work.slug,
      action: "reveal_bylines",
      expectedVersion: 1,
    });
    expect(outcome).toMatchObject({ ok: false, code: "forbidden", status: 403 });
    expect(await authorRevealed(work.workId)).toBe(0);
  });

  it("lets an active admin reveal a multi-credit work, but not a sealed one", async () => {
    const work = await ownedWork({ visibility: "published" });
    const coauthor = await seedAuthor(db.client, { slug: `pen-co-${work.slug}` });
    await seedWorkAuthor(db.client, {
      workId: work.workId,
      authorId: coauthor,
      role: "coauthor",
      isRevealed: 0,
    });
    const admin = await seedUser(db.client, { role: "admin" });

    expect(
      await setWorkDisclosure(db.client, {
        actorId: admin,
        workSlug: work.slug,
        action: "reveal_bylines",
        expectedVersion: 1,
      }),
    ).toMatchObject({ ok: true, action: "reveal_bylines" });

    const sealed = await ownedWork({});
    expect(
      await setWorkDisclosure(db.client, {
        actorId: admin,
        workSlug: sealed.slug,
        action: "reveal_bylines",
        expectedVersion: 1,
      }),
    ).toMatchObject({ ok: false, code: "invalid_state", status: 409 });
  });

  it("forbids ordinary members and curators from disclosing another author's work", async () => {
    const work = await ownedWork({});
    const member = await seedUser(db.client, { role: "member" });
    const curator = await seedUser(db.client, { role: "curator" });
    for (const actorId of [member, curator]) {
      expect(
        await setWorkDisclosure(db.client, {
          actorId,
          workSlug: work.slug,
          action: "release_body",
          expectedVersion: 1,
        }),
      ).toMatchObject({ ok: false, code: "forbidden", status: 403 });
      expect(
        await setWorkDisclosure(db.client, {
          actorId,
          workSlug: work.slug,
          action: "reveal_bylines",
          expectedVersion: 1,
        }),
      ).toMatchObject({ ok: false, code: "forbidden", status: 403 });
    }
    expect((await workRow(work.workId))["visibility"]).toBe("submitted_sealed");
  });

  it("authorizes a neutral planner but excludes an engaged trustee at both disclosure steps", async () => {
    const { workId, slug } = await ownedWork({});
    const eventId = await seedEvent(db.client, { status: "writing" });
    const trackId = await seedTrack(db.client, { eventId });
    await seedSubmission(db.client, { eventId, trackId, workId });
    const trustee = await seedUser(db.client, { role: "admin" });
    const planner = await seedUser(db.client);
    await seedJudge(db.client, { eventId, userId: trustee });
    await db.client.execute({
      sql: "INSERT INTO user_grants(user_id,grant_key,granted_by_id,created_at) VALUES (?,'events',?,?)",
      args: [planner, trustee, P2_NOW],
    });
    for (const [action, expectedVersion] of [
      ["release_body", 1],
      ["reveal_bylines", 2],
    ] as const) {
      const params = { workSlug: slug, action, expectedVersion };
      expect(await setWorkDisclosure(db.client, { ...params, actorId: trustee })).toMatchObject({
        ok: false,
        code: "forbidden",
      });
      expect(await setWorkDisclosure(db.client, { ...params, actorId: planner })).toMatchObject({
        ok: true,
      });
      expect(await authorRevealed(workId)).toBe(expectedVersion - 1);
    }
  });

  it("denies an inactive owner before echoing any version", async () => {
    const work = await ownedWork({ ownerStatus: "suspended" });
    for (const expectedVersion of [1, 9]) {
      expect(
        await setWorkDisclosure(db.client, {
          actorId: work.ownerId,
          workSlug: work.slug,
          action: "release_body",
          expectedVersion,
        }),
      ).toMatchObject({ ok: false, code: "forbidden", status: 403, currentVersion: null });
    }
    expect((await workRow(work.workId))["visibility"]).toBe("submitted_sealed");
  });

  it("denies an inactive admin and an active stranger before any version feedback", async () => {
    const work = await ownedWork({});
    const suspendedAdmin = await seedUser(db.client, { role: "admin", status: "suspended" });
    const stranger = await seedUser(db.client, { role: "member" });
    for (const actorId of [suspendedAdmin, stranger]) {
      expect(
        await setWorkDisclosure(db.client, {
          actorId,
          workSlug: work.slug,
          action: "reveal_bylines",
          expectedVersion: 9,
        }),
      ).toMatchObject({ ok: false, code: "forbidden", status: 403, currentVersion: null });
    }
  });

  it("does not publish held askbox answers when every byline is already revealed", async () => {
    const work = await ownedWork({ visibility: "published", isRevealed: 1 });
    const askboxId = await seedAskboxItem(db.client, {
      scopeType: "work",
      targetWorkId: work.workId,
      targetAuthorId: work.ownerAuthorId,
      senderUserId: await seedUser(db.client),
      answerHtml: "<p>答</p>",
      status: "answered_held",
    });

    expect(
      await setWorkDisclosure(db.client, {
        actorId: work.ownerId,
        workSlug: work.slug,
        action: "reveal_bylines",
        expectedVersion: 1,
        now: new Date(P2_NOW),
      }),
    ).toMatchObject({ ok: true, action: "reveal_bylines", version: 2 });
    const held = await db.client.execute({
      sql: "SELECT status FROM askbox_items WHERE id = ?",
      args: [askboxId],
    });
    expect(held.rows[0]?.["status"]).toBe("answered_held");
    expect(await authorRevealed(work.workId)).toBe(1);
  });

  it("guards the version, the action and the work", async () => {
    const work = await ownedWork({});
    expect(
      await setWorkDisclosure(db.client, {
        actorId: work.ownerId,
        workSlug: work.slug,
        action: "release_body",
        expectedVersion: 9,
      }),
    ).toMatchObject({ ok: false, code: "version_conflict", status: 409, currentVersion: 1 });
    expect(
      await setWorkDisclosure(db.client, {
        actorId: work.ownerId,
        workSlug: work.slug,
        // @ts-expect-error deliberately invalid action reaches runtime validation
        action: "release_everything",
        expectedVersion: 1,
      }),
    ).toMatchObject({ ok: false, code: "invalid_input", status: 400 });
    expect(
      await setWorkDisclosure(db.client, {
        actorId: work.ownerId,
        workSlug: "missing-work",
        action: "release_body",
        expectedVersion: 1,
      }),
    ).toMatchObject({ ok: false, code: "not_found", status: 404 });
  });

  it("never discloses on the cron tick even when the event deadline has passed", async () => {
    const eventId = await seedEvent(db.client, {
      slug: "tick-closed",
      status: "writing",
      blindReleaseMode: "at_deadline",
    });
    const trackId = await seedTrack(db.client, { eventId });
    const workId = await seedWork(db.client, { visibility: "submitted_sealed" });
    const penId = await seedAuthor(db.client, {
      slug: "tick-pen",
      claimedByUserId: await seedUser(db.client),
    });
    await seedWorkAuthor(db.client, { workId, authorId: penId, isRevealed: 0 });
    await seedSubmission(db.client, { eventId, trackId, workId });
    await db.client.execute({
      sql: "UPDATE events SET writing_deadline_at = ? WHERE id = ?",
      args: [isoAt(-60_000), eventId],
    });

    const tick = await runEventsTick(db.client, { now: new Date(P2_NOW) });
    expect(tick.releasedSealedWorks).toBe(0);
    const row = await workRow(workId);
    expect(row["visibility"]).toBe("submitted_sealed");
    expect(await authorRevealed(workId)).toBe(0);
  });
});

describe("POST /api/works/[slug]/disclosure", () => {
  it("releases with a fresh session cookie and ignores a body slug", async () => {
    const work = await ownedWork({});
    const cookie = await sessionCookie(work.ownerId);
    vi.mocked(getDatabase).mockResolvedValue(db);

    const response = await disclosurePOST(
      jsonRequest(
        "https://example.test/api/works/ignored/disclosure",
        { action: "release_body", expectedVersion: 1, slug: "ignored" },
        { headers: { cookie } },
      ),
      { params: Promise.resolve({ slug: work.slug }) },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("private");
    expect(response.headers.get("cache-control")).toContain("no-store");
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, action: "release_body", visibility: "published" });
    expect((await workRow(work.workId))["visibility"]).toBe("published");
  });

  it("returns 401 without a currentVersion for an inactive owner on the route", async () => {
    const work = await ownedWork({ ownerStatus: "deactivated" });
    vi.mocked(getDatabase).mockResolvedValue(db);
    const response = await disclosurePOST(
      jsonRequest(
        "https://example.test/api/works/x/disclosure",
        { action: "release_body", expectedVersion: 9 },
        { headers: { cookie: await sessionCookie(work.ownerId) } },
      ),
      { params: Promise.resolve({ slug: work.slug }) },
    );
    expect(response.status).toBe(401);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).not.toHaveProperty("currentVersion");
    expect((await workRow(work.workId))["visibility"]).toBe("submitted_sealed");
  });

  it("rejects an unsigned request, a curator and a malformed body", async () => {
    const work = await ownedWork({});
    vi.mocked(getDatabase).mockResolvedValue(db);

    const anonymous = await disclosurePOST(
      jsonRequest("https://example.test/api/works/x/disclosure", {
        action: "release_body",
        expectedVersion: 1,
      }),
      { params: Promise.resolve({ slug: work.slug }) },
    );
    expect(anonymous.status).toBe(401);

    const curator = await seedUser(db.client, { role: "curator" });
    const curatorResponse = await disclosurePOST(
      jsonRequest(
        "https://example.test/api/works/x/disclosure",
        { action: "release_body", expectedVersion: 1 },
        { headers: { cookie: await sessionCookie(curator) } },
      ),
      { params: Promise.resolve({ slug: work.slug }) },
    );
    expect(curatorResponse.status).toBe(403);

    const malformed = await disclosurePOST(
      jsonRequest(
        "https://example.test/api/works/x/disclosure",
        { action: "reveal_bylines" },
        { headers: { cookie: await sessionCookie(work.ownerId) } },
      ),
      { params: Promise.resolve({ slug: work.slug }) },
    );
    expect(malformed.status).toBe(400);
    expect(await countRows(db.client, "works", "visibility = 'published'")).toBe(0);
  });
});
