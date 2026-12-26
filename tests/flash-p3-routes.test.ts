import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { DatabaseHandle } from "../packages/db/src/index.js";
import { hashSessionToken } from "../apps/web/src/server/auth/session.js";
import {
  CLOCK_CORPUS_ENV,
  resetLiteraryClockCorpusCache,
} from "../apps/web/src/server/queries/literary-clock.js";
import { GET as literaryClockGET } from "../apps/web/src/app/api/literary-clock/route.js";
import { GET as ogGET } from "../apps/web/src/app/api/og/route.js";
import { GET as searchGET } from "../apps/web/src/app/api/search/route.js";
import {
  createP2Database,
  isoAt,
  seedAuthor,
  seedEvent,
  seedSession,
  seedUser,
  seedWork,
} from "./helpers/p2-db";

const mocks = vi.hoisted(() => ({ handle: null as unknown }));

vi.mock("next/og", () => {
  class FakeImageResponse extends Response {
    constructor() {
      super(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    }
  }
  return { ImageResponse: FakeImageResponse };
});

vi.mock("../apps/web/src/server/db", () => ({
  getDatabase: async () => mocks.handle,
}));

interface SearchBody {
  readonly query: string;
  readonly totalCount: number;
  readonly groups: Record<string, readonly unknown[]>;
  readonly myBubbles: readonly unknown[] | null;
}

interface ClockBody {
  readonly quotes: readonly Record<string, unknown>[];
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];

function request(url: string, cookie?: string): Request {
  return new Request(url, cookie === undefined ? undefined : { headers: { cookie } });
}

async function readMagic(response: Response): Promise<number[]> {
  const bytes = new Uint8Array(await response.arrayBuffer());
  return [...bytes.slice(0, 4)];
}

describe("routes — /api/search", () => {
  let handle: DatabaseHandle;
  let memberId: string;
  let token: string;

  beforeAll(async () => {
    handle = await createP2Database();
    mocks.handle = handle;
    memberId = await seedUser(handle.client, { username: "route-member" });
    token = "route-session-token";
    await seedSession(handle.client, {
      userId: memberId,
      tokenHash: hashSessionToken(token),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    const workId = await seedWork(handle.client, {
      slug: "route-public-work",
      title: "破晓之书",
      visibility: "published",
    });
    await handle.client.execute({
      sql: `INSERT INTO search_documents
              (rowid, doc_type, entity_id, related_work_id, visibility_scope,
               is_spoiler_zone, plain_excerpt_text, updated_at)
            VALUES (1, 'work', ?, ?, 'public', 0, '破晓之书：破晓时分，灯亮。', ?)`,
      args: [workId, workId, isoAt()],
    });
    await handle.client.execute({
      sql: `INSERT INTO margin_bubbles
              (id, target_type, target_id, user_id, display_name, quote_exact, note_text,
               visibility, paragraph_index, created_at, updated_at)
            VALUES ('route-bubble', 'work', ?, ?, '读者', '引文', '成员气泡笔记',
                    'co_reading_shared', 0, ?, ?)`,
      args: [workId, memberId, isoAt(), isoAt()],
    });
    await seedWork(handle.client, {
      slug: "route-sealed-work",
      title: "封存之书",
      visibility: "submitted_sealed",
    });
    await seedWork(handle.client, {
      slug: "route-member-work",
      title: "会员之书",
      visibility: "members_only",
    });
    await seedAuthor(handle.client, { slug: "route-author", displayName: "作者甲" });
    await seedEvent(handle.client, { slug: "route-event", title: "破晓祭" });
  });

  it("serves guests the 6 groups with the public 30s cache", async () => {
    const response = await searchGET(request("http://localhost/api/search?q="));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe(
      "public, s-maxage=30, stale-while-revalidate=120",
    );
    const body = (await response.json()) as SearchBody;
    expect(body.query).toBe("");
    expect(body.totalCount).toBe(0);
    expect(body.myBubbles).toBeNull();
    expect(Object.keys(body.groups).sort()).toEqual(
      ["authors", "book_chapters", "essays", "reviews", "salon", "works"].sort(),
    );
  });

  it("returns hits for a LIKE query against a published work title", async () => {
    const response = await searchGET(request("http://localhost/api/search?q=%E7%A0%B4"));
    const body = (await response.json()) as SearchBody;
    expect(body.groups.works?.length ?? 0).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(body.groups.works)).toContain("破晓之书");
  });

  it("serves members my_bubbles with private, no-store", async () => {
    const response = await searchGET(
      request("http://localhost/api/search?q=%E6%B0%94%E6%B3%A1", `ps_session=${token}`),
    );
    expect(response.headers.get("cache-control")).toContain("private");
    expect(response.headers.get("cache-control")).toContain("no-store");
    const body = (await response.json()) as SearchBody;
    expect(body.myBubbles?.length).toBe(1);
    expect(body.totalCount).toBe(1);
    expect(response.headers.get("vary")?.toLowerCase()).toContain("cookie");
  });

  it("never returns a lore group (D73)", async () => {
    const response = await searchGET(request("http://localhost/api/search?q=test&group=lore"));
    const body = (await response.json()) as SearchBody;
    expect(JSON.stringify(body)).not.toContain('"lore"');
    expect("lore" in body.groups).toBe(false);
  });
});

describe("routes — /api/literary-clock", () => {
  let handle: DatabaseHandle;
  let tempDir: string;

  beforeAll(async () => {
    handle = await createP2Database();
    mocks.handle = handle;
    tempDir = await mkdtemp(join(tmpdir(), "powlshaw-clock-route-"));
  });

  afterAll(async () => {
    delete process.env[CLOCK_CORPUS_ENV];
    await rm(tempDir, { recursive: true, force: true });
  });

  it("returns three DTO quotes for a valid hhmm with 60s cache", async () => {
    const response = await literaryClockGET(
      request("http://localhost/api/literary-clock?hhmm=0930"),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(
      "public, s-maxage=60, stale-while-revalidate=300",
    );
    const body = (await response.json()) as ClockBody;
    expect(body.quotes).toHaveLength(3);
    for (const quote of body.quotes) {
      expect(quote).toHaveProperty("kind");
      expect(quote).toHaveProperty("timeLabel");
      expect(quote).toHaveProperty("quoteBefore");
      expect(quote).toHaveProperty("matchedTimePhrase");
      expect(quote).toHaveProperty("quoteAfter");
      expect(quote).toHaveProperty("workTitle");
      expect(quote).toHaveProperty("workSlug");
      expect(quote).toHaveProperty("authorDisplayText");
    }
  });

  it("returns 400 JSON for an invalid hhmm", async () => {
    const response = await literaryClockGET(
      request("http://localhost/api/literary-clock?hhmm=2460"),
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await response.json()) as unknown).toEqual({ error: "invalid_hhmm" });
  });

  it("falls back to three static quotes on an empty corpus", async () => {
    const corpusPath = join(tempDir, "empty-corpus.json");
    await writeFile(corpusPath, "[]", "utf8");
    process.env[CLOCK_CORPUS_ENV] = corpusPath;
    resetLiteraryClockCorpusCache();
    const response = await literaryClockGET(
      request("http://localhost/api/literary-clock?hhmm=0930"),
    );
    const body = (await response.json()) as ClockBody;
    expect(body.quotes).toHaveLength(3);
    for (const quote of body.quotes) {
      expect(quote["kind"]).toBe("fallback");
      expect(quote["workSlug"]).toBeNull();
    }
    delete process.env[CLOCK_CORPUS_ENV];
    resetLiteraryClockCorpusCache();
  });
});

describe("routes — /api/og", () => {
  beforeAll(async () => {
    const handle = await createP2Database();
    mocks.handle = handle;
    await seedWork(handle.client, {
      slug: "og-public-work",
      title: "破晓之书",
      subtitleHook: "第一部",
      visibility: "published",
    });
    await seedWork(handle.client, {
      slug: "og-sealed-work",
      title: "封存之书",
      visibility: "submitted_sealed",
    });
    await seedWork(handle.client, {
      slug: "og-member-work",
      title: "会员之书",
      visibility: "members_only",
    });
    await seedAuthor(handle.client, { slug: "og-author", displayName: "作者甲" });
    await seedEvent(handle.client, { slug: "og-event", title: "破晓祭" });
  });

  it("renders a public work PNG with the one-day public cache", async () => {
    const response = await ogGET(request("http://localhost/api/og?type=work&slug=og-public-work"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe(
      "public, s-maxage=86400, stale-while-revalidate=604800",
    );
    expect(await readMagic(response)).toEqual(PNG_MAGIC);
  });

  it("renders public event and author titles", async () => {
    const eventResponse = await ogGET(request("http://localhost/api/og?type=event&slug=og-event"));
    expect(eventResponse.headers.get("cache-control")).toContain("s-maxage=86400");
    const authorResponse = await ogGET(
      request("http://localhost/api/og?type=author&slug=og-author"),
    );
    expect(authorResponse.headers.get("cache-control")).toContain("s-maxage=86400");
  });

  it("serves a generic no-store sheet for sealed works", async () => {
    const response = await ogGET(request("http://localhost/api/og?type=work&slug=og-sealed-work"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("private");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await readMagic(response)).toEqual(PNG_MAGIC);
  });

  it("serves a generic no-store sheet for members-only and missing works", async () => {
    const memberResponse = await ogGET(
      request("http://localhost/api/og?type=work&slug=og-member-work"),
    );
    const missingResponse = await ogGET(
      request("http://localhost/api/og?type=work&slug=does-not-exist"),
    );
    for (const response of [memberResponse, missingResponse]) {
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(await readMagic(response)).toEqual(PNG_MAGIC);
    }
  });

  it("never 500s when the database is unavailable", async () => {
    const previous = mocks.handle;
    mocks.handle = null;
    const response = await ogGET(request("http://localhost/api/og?type=work&slug=og-public-work"));
    mocks.handle = previous;
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await readMagic(response)).toEqual(PNG_MAGIC);
  });

  it("treats an unknown type as the generic sheet", async () => {
    const response = await ogGET(request("http://localhost/api/og?type=lab&slug=og-public-work"));
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
});
