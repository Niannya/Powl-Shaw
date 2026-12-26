import { NextRequest } from "../apps/web/node_modules/next/server";
import { proxy } from "../apps/web/src/proxy";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createMemoryDatabase,
  migrate,
  type DatabaseHandle,
  type LibsqlClient,
} from "../packages/db/src/index";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import { evaluateGate, isFailClosedPath } from "../apps/web/src/server/proxy/gate";
import {
  isRetiredLabSubpath,
  resolveV6StaticRedirect,
} from "../apps/web/src/server/proxy/v6-redirects";
import {
  INTERNAL_REWRITE_HEADER,
  clearedSessionCookies,
  readRequestCookie,
  safeNextPath,
  signInternalRewrite,
  stripInternalHeaders,
  verifyInternalRewrite,
} from "../apps/web/src/server/proxy/internal-signature";

interface GateExpectation {
  kind: "pass" | "redirect" | "rewrite" | "deny";
  status?: number;
  target?: string;
  location?: string;
  reason?: string;
  private?: boolean;
  clearCookies?: boolean;
}

interface GateCase {
  name: string;
  path: string;
  actor: string;
  expect: GateExpectation;
}

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/flash-p1-proxy-matrix.json", import.meta.url), "utf8"),
) as { cases: GateCase[] };

const NOW_MS = Date.UTC(2026, 0, 1, 12, 0, 0);
const NOW = Math.floor(NOW_MS / 1000);
const ISO = new Date(NOW_MS).toISOString();
const LATER = new Date(NOW_MS + 3_600_000).toISOString();
const EARLIER = new Date(NOW_MS - 60_000).toISOString();
const TOKENS: Record<string, string> = {
  member: "tok-member",
  curator: "tok-curator",
  admin: "tok-admin",
  author: "tok-author",
  judgeAdmin: "tok-judge-admin",
  neutralAdmin: "tok-neutral-admin",
  outsider: "tok-outsider",
  suspended: "tok-suspended",
  expired: "tok-expired",
};

let handle: DatabaseHandle;
let client: LibsqlClient;

async function run(sql: string, args: Array<string | number | null> = []): Promise<void> {
  await client.execute({ sql, args });
}

async function seed(): Promise<void> {
  for (const mode of ["hidden", "teaser_gray_test", "public_open"] as const) {
    // overwritten per case, seeded once so the row always exists
    void mode;
  }
  const users: Array<[string, string, string, string]> = [
    ["u-member", "member", "member", "active"],
    ["u-curator", "curator", "curator", "active"],
    ["u-admin", "admin", "admin", "active"],
    ["u-author", "author", "member", "active"],
    ["u-judge-admin", "judge-admin", "admin", "active"],
    ["u-neutral-admin", "neutral-admin", "admin", "active"],
    ["u-outsider", "outsider", "member", "active"],
    ["u-suspended", "suspended", "member", "suspended"],
    ["u-expired", "expired", "member", "active"],
  ];
  for (const [id, username, role, status] of users) {
    await run(
      "INSERT INTO users (id, username, password_hash, role, status, is_active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)",
      [id, username, "hash", role, status, ISO],
    );
  }
  await run("INSERT INTO authors (id, slug, display_name, created_at) VALUES (?, ?, ?, ?)", [
    "a1",
    "author-one",
    "Author One",
    ISO,
  ]);
  await run("UPDATE authors SET claimed_by_user_id = ? WHERE id = ?", ["u-author", "a1"]);

  const sessions: Array<[string, string, string, string]> = [
    ["s-member", "u-member", TOKENS["member"]!, LATER],
    ["s-curator", "u-curator", TOKENS["curator"]!, LATER],
    ["s-admin", "u-admin", TOKENS["admin"]!, LATER],
    ["s-author", "u-author", TOKENS["author"]!, LATER],
    ["s-judge", "u-judge-admin", TOKENS["judgeAdmin"]!, LATER],
    ["s-neutral", "u-neutral-admin", TOKENS["neutralAdmin"]!, LATER],
    ["s-outsider", "u-outsider", TOKENS["outsider"]!, LATER],
    ["s-suspended", "u-suspended", TOKENS["suspended"]!, LATER],
    ["s-expired", "u-expired", TOKENS["expired"]!, EARLIER],
  ];
  for (const [id, userId, token, expiresAt] of sessions) {
    await run(
      "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
      [id, userId, hashSessionToken(token), expiresAt, ISO],
    );
  }

  const works: Array<[string, string, string]> = [
    ["w-pub", "w-pub", "published"],
    ["w-draft", "w-draft", "draft"],
    ["w-review", "w-review", "pending_review"],
    ["w-members", "w-members", "members_only"],
    ["w-sealed", "w-sealed", "submitted_sealed"],
    ["w-sealed-other", "w-sealed-other", "submitted_sealed"],
  ];
  for (const [id, slug, visibility] of works) {
    await run(
      "INSERT INTO works (id, slug, title, visibility, created_at) VALUES (?, ?, ?, ?, ?)",
      [id, slug, slug, visibility, ISO],
    );
  }
  await run(
    "INSERT INTO work_authors (id, work_id, author_id, sort_order, role) VALUES (?, ?, ?, 0, 'owner')",
    ["wa-draft", "w-draft", "a1"],
  );
  await run(
    "INSERT INTO work_authors (id, work_id, author_id, sort_order, role) VALUES (?, ?, ?, 0, 'owner')",
    ["wa-sealed", "w-sealed", "a1"],
  );
  await run(
    "INSERT INTO work_authors (id, work_id, author_id, sort_order, role) VALUES (?, ?, ?, 1, 'coauthor')",
    ["wa-pub", "w-pub", "a1"],
  );
  await run(
    "INSERT INTO work_chapters (id, work_id, slug, title, visibility, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ["ch-pub", "w-pub", "ch-pub", "Public Chapter", "published", ISO, ISO],
  );
  await run(
    "INSERT INTO work_chapters (id, work_id, slug, title, visibility, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ["ch-draft", "w-pub", "ch-draft", "Draft Chapter", "draft", ISO, ISO],
  );

  await run(
    "INSERT INTO events (id, slug, title, category, created_at) VALUES (?, ?, ?, 'powlshaw_main', ?)",
    ["e1", "event-one", "Event One", ISO],
  );
  await run("INSERT INTO event_tracks (id, event_id, slug, name) VALUES (?, ?, ?, ?)", [
    "t1",
    "e1",
    "t1",
    "Track One",
  ]);
  await run(
    "INSERT INTO event_submissions (id, event_id, track_id, work_id, initial_submitted_at) VALUES (?, ?, ?, ?, ?)",
    ["es1", "e1", "t1", "w-sealed-other", ISO],
  );
  await run(
    "INSERT INTO event_submissions (id, event_id, track_id, work_id, initial_submitted_at) VALUES (?, ?, ?, ?, ?)",
    ["es2", "e1", "t1", "w-sealed", ISO],
  );
  await run(
    "INSERT INTO event_judges (id, event_id, user_id, judge_persona_alias, created_at) VALUES (?, ?, ?, ?, ?)",
    ["ej1", "e1", "u-judge-admin", "Judge One", ISO],
  );

  const books: Array<[string, string, string, string]> = [
    ["b-open", "b-open", "active", "enrolled_only"],
    ["b-concluded", "b-concluded", "concluded", "concluded_members_readonly"],
    ["b-down", "b-down", "taken_down", "enrolled_only"],
  ];
  for (const [id, slug, status, accessMode] of books) {
    await run(
      `INSERT INTO reading_books (id, slug, title, book_author, copyright_basis, status, access_mode, uploaded_by_id, created_at)
       VALUES (?, ?, ?, 'Book Author', 'public_domain', ?, ?, 'u-admin', ?)`,
      [id, slug, slug, status, accessMode, ISO],
    );
  }
  await run(
    `INSERT INTO reading_enrollments (id, book_id, user_id, last_chapter_index, spoiler_lock_enabled, enrolled_at, updated_at)
     VALUES ('en1', 'b-open', 'u-member', 2, 1, ?, ?)`,
    [ISO, ISO],
  );
}

beforeAll(async () => {
  handle = await createMemoryDatabase();
  client = handle.client;
  await migrate(client);
  await seed();
});

afterAll(() => {
  client.close();
});

describe("internal signature primitives", () => {
  const secret = "test-secret";

  it("round-trips a rewrite signature", () => {
    const value = signInternalRewrite({ secret, targetPath: "/_forbidden", nowSeconds: NOW });
    expect(
      verifyInternalRewrite({ secret, value, expectedTargetPath: "/_forbidden", nowSeconds: NOW }),
    ).toBe(true);
  });

  it("rejects a rewrite signature for another path", () => {
    const value = signInternalRewrite({ secret, targetPath: "/_forbidden", nowSeconds: NOW });
    expect(
      verifyInternalRewrite({
        secret,
        value,
        expectedTargetPath: "/_forbidden/",
        nowSeconds: NOW,
      }),
    ).toBe(false);
  });

  it("rejects a rewrite signature outside the 5s window", () => {
    const value = signInternalRewrite({ secret, targetPath: "/_forbidden", nowSeconds: NOW - 6 });
    expect(
      verifyInternalRewrite({ secret, value, expectedTargetPath: "/_forbidden", nowSeconds: NOW }),
    ).toBe(false);
  });

  it("rejects a tampered rewrite signature", () => {
    const value = signInternalRewrite({ secret, targetPath: "/_forbidden", nowSeconds: NOW });
    const tampered = value.slice(0, -2) + (value.endsWith("aa") ? "bb" : "aa");
    expect(
      verifyInternalRewrite({
        secret,
        value: tampered,
        expectedTargetPath: "/_forbidden",
        nowSeconds: NOW,
      }),
    ).toBe(false);
  });

  it("rejects malformed rewrite headers", () => {
    for (const value of [null, "", "v1", "v2.1.a.b", "v1.abc.a.b", "v1.1..x"]) {
      expect(
        verifyInternalRewrite({
          secret,
          value,
          expectedTargetPath: "/_forbidden",
          nowSeconds: NOW,
        }),
      ).toBe(false);
    }
  });

  it("no longer signs or forwards an internal user header", () => {
    // The signed `x-ps-internal-user` header was retired with r2: it had no
    // consumer and a cacheable copy could replay another request's actor.
    const headers = new Headers({ "x-ps-internal-user": "forged" });
    stripInternalHeaders(headers);
    expect(headers.get("x-ps-internal-user")).toBeNull();
  });

  it("strips every internal header case-insensitively", () => {
    const headers = new Headers({
      "x-ps-internal-user": "a",
      "X-PS-INTERNAL-REWRITE": "b",
      "x-ps-internal-other": "c",
      "content-type": "text/html",
    });
    stripInternalHeaders(headers);
    expect(headers.get("x-ps-internal-user")).toBeNull();
    expect(headers.get(INTERNAL_REWRITE_HEADER)).toBeNull();
    expect(headers.get("x-ps-internal-other")).toBeNull();
    expect(headers.get("content-type")).toBe("text/html");
  });

  it("sanitizes post-login targets", () => {
    expect(safeNextPath("/desk/admin?tab=1")).toBe("/desk/admin?tab=1");
    expect(safeNextPath("//evil.example")).toBe("/home");
    expect(safeNextPath("/\\evil")).toBe("/home");
    expect(safeNextPath("https://evil.example")).toBe("/home");
    expect(safeNextPath("")).toBe("/home");
    expect(safeNextPath("/a\u0000b")).toBe("/home");
    expect(safeNextPath("/" + "a".repeat(3000))).toBe("/home");
  });

  it("clears both session cookies with Max-Age=0", () => {
    const cookies = clearedSessionCookies(true);
    expect(cookies.map((cookie) => cookie.name)).toEqual(["ps_session", "ps_logged_in"]);
    for (const cookie of cookies) {
      expect(cookie.maxAge).toBe(0);
      expect(cookie.path).toBe("/");
      expect(cookie.secure).toBe(true);
    }
    expect(cookies[0]?.httpOnly).toBe(true);
    expect(cookies[1]?.httpOnly).toBe(false);
  });

  it("parses cookie headers", () => {
    expect(readRequestCookie("a=1; ps_session=abc%20def; b=2", "ps_session")).toBe("abc def");
    expect(readRequestCookie("a=1", "ps_session")).toBeNull();
    expect(readRequestCookie(null, "ps_session")).toBeNull();
  });
});

describe("first-byte gate matrix (fixture-driven)", () => {
  it.each(["/salon/threads/new", "/salon/folios/new"])(
    "allows only members to use %s before post lookup",
    async (pathname) => {
      const input = { client, pathname, nowSeconds: NOW };
      expect(isFailClosedPath(pathname)).toBe(true);
      expect(await evaluateGate({ ...input, sessionToken: null })).toMatchObject({
        kind: "redirect",
        location: "/login?next=" + encodeURIComponent(pathname),
      });
      expect(await evaluateGate({ ...input, sessionToken: TOKENS.member! })).toMatchObject({
        kind: "pass",
        privateNoStore: true,
      });
    },
  );
  it("distinguishes members chapters and private drafts on both public and members books", async () => {
    await client.execute(
      "INSERT INTO work_chapters (id, work_id, slug, title, visibility, created_at, updated_at) SELECT 'member-ch', 'w-pub', 'member-ch',title,'members_only',created_at,updated_at FROM work_chapters WHERE id='ch-pub'",
    );
    await client.execute(
      "INSERT INTO work_chapters (id, work_id, slug, title, visibility, created_at, updated_at) SELECT 'private-ch', 'w-members', 'private-ch',title,'draft',created_at,updated_at FROM work_chapters WHERE id='ch-pub'",
    );
    const gate = (pathname: string, sessionToken: string | null) =>
      evaluateGate({ client, pathname, sessionToken, nowSeconds: NOW });
    expect(await gate("/works/w-pub/member-ch", null)).toMatchObject({ status: 403 });
    expect(await gate("/works/w-pub/member-ch", TOKENS.member!)).toMatchObject({ kind: "pass" });
    expect(await gate("/works/w-members/private-ch", TOKENS.member!)).toMatchObject({
      status: 403,
    });
    expect(await gate("/works/w-members/private-ch", TOKENS.admin!)).toMatchObject({ status: 403 });
  });
  for (const testCase of fixture.cases) {
    it(testCase.name, async () => {
      const actor = testCase.actor;
      const token = actor === "anon" ? null : (TOKENS[actor] ?? null);
      const decision = await evaluateGate({
        client,
        pathname: testCase.path,
        sessionToken: token,
        nowSeconds: NOW,
      });
      expect(decision.kind).toBe(testCase.expect.kind);
      if (decision.kind === "pass") {
        expect(decision.privateNoStore).toBe(testCase.expect.private ?? actor !== "anon");
        if (testCase.expect.reason) expect(decision.reason).toBe(testCase.expect.reason);
      }
      if (decision.kind === "redirect") {
        expect(decision.location.startsWith(testCase.expect.location ?? "/login?next=")).toBe(true);
        expect(decision.location).toContain(encodeURIComponent(testCase.path));
      }
      if (decision.kind === "rewrite") {
        expect(decision.status).toBe(testCase.expect.status);
        expect(decision.targetPath).toBe(testCase.expect.target);
      }
      if (decision.kind === "deny") {
        expect(decision.status).toBe(testCase.expect.status);
      }
      if (testCase.expect.clearCookies) {
        expect("clearCookies" in decision && decision.clearCookies).toBe(true);
      }
    });
  }
});

describe("V6 permanent redirects and D73 lab boundary", () => {
  it("maps every retired route and preserves the query string", () => {
    expect(resolveV6StaticRedirect("/archive", "")).toBe("/search");
    expect(resolveV6StaticRedirect("/archive", "?page=2")).toBe("/search?page=2");
    expect(resolveV6StaticRedirect("/archive/print", "")).toBe("/bindery/print");
    expect(resolveV6StaticRedirect("/archive/print", "?date=2026-12-05")).toBe(
      "/bindery/print?date=2026-12-05",
    );
    expect(resolveV6StaticRedirect("/events/event-one/reviews", "")).toBe("/reviews/event-one");
    expect(resolveV6StaticRedirect("/events/event-one/reviews", "?from=2")).toBe(
      "/reviews/event-one?from=2",
    );
    expect(resolveV6StaticRedirect("/events/event-one/reviews/", "")).toBe("/reviews/event-one");
    expect(resolveV6StaticRedirect("/lore", "")).toBe("/lab");
    expect(resolveV6StaticRedirect("/lore/any/entry", "")).toBe("/lab");
  });

  it("leaves live routes alone and confines the 404 boundary to /lab/*", () => {
    for (const path of [
      "/",
      "/home",
      "/search",
      "/works/w-pub",
      "/reviews/event-one",
      "/lab",
      "/lorex",
      "/events/event-one/reviews/extra",
    ]) {
      expect(resolveV6StaticRedirect(path, ""), path).toBeNull();
    }
    expect(isRetiredLabSubpath("/lab")).toBe(false);
    expect(isRetiredLabSubpath("/lab/")).toBe(true);
    expect(isRetiredLabSubpath("/lab/catalog/1")).toBe(true);
  });
});

describe("gate failure policy", () => {
  const broken = {
    execute: async () => {
      throw new Error("db unavailable");
    },
  } as unknown as LibsqlClient;

  it("fails closed with 503 on private paths", async () => {
    expect(isFailClosedPath("/desk/admin")).toBe(true);
    expect(isFailClosedPath("/works/w-pub")).toBe(true);
    expect(isFailClosedPath("/api/media/works/w-pub/a.webp")).toBe(true);
    const decision = await evaluateGate({
      client: broken,
      pathname: "/desk",
      sessionToken: TOKENS["member"]!,
      nowSeconds: NOW,
    });
    expect(decision.kind).toBe("deny");
    if (decision.kind === "deny") expect(decision.status).toBe(503);
  });

  it("allows public paths through when the database is unavailable", async () => {
    expect(isFailClosedPath("/home")).toBe(false);
    const decision = await evaluateGate({
      client: broken,
      pathname: "/home",
      sessionToken: null,
      nowSeconds: NOW,
    });
    expect(decision.kind).toBe("pass");
  });
});

it("rejects mixed credentials before cookie resolution and ignores device rows with web hashes", async () => {
  const result = await proxy(
    new NextRequest("https://powlshaw.com/desk", {
      headers: { cookie: "ps_session=" + TOKENS.member, authorization: "Bearer device" },
    }),
  );
  expect(result.status).toBe(401);
  await client.execute({
    sql: "INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at,session_kind) VALUES ('wrong-kind','u-member',?,?,?,'device')",
    args: [hashSessionToken("wrong-kind"), LATER, ISO],
  });
  expect(
    await evaluateGate({ client, pathname: "/desk", sessionToken: "wrong-kind", nowSeconds: NOW }),
  ).toMatchObject({ kind: "redirect", clearCookies: true });
});
