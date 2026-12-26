import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMemoryDatabase, migrate, type DatabaseHandle } from "../packages/db/src/index.js";
import {
  getSessionActor,
  hashSessionToken,
  isStaff,
  readCookie,
  type SessionActor,
  type UserRole,
} from "../apps/web/src/server/auth/session";
import {
  isWorkAuthor,
  resolveBookMedia,
  resolveDrawerMedia,
  resolveWorkMedia,
  type MediaDecision,
} from "../apps/web/src/server/media/access";
import { mediaDenied, mediaRedirect } from "../apps/web/src/server/media/respond";
import { authorizeUploadTarget } from "../apps/web/src/server/uploads/authorize";
import {
  PROLOGUE_AUDIO_TTL_SECONDS,
  readPrologueAudioAssetKey,
  resolvePrologueAudio,
} from "../apps/web/src/server/media/prologue-audio";
import { LocalStorageProvider } from "../apps/web/src/server/storage/local-storage";
import { setStorageProvider } from "../apps/web/src/server/storage";

interface MatrixFixture {
  actors: Record<string, string | null>;
  cases: Array<{
    id: string;
    route: "works" | "books" | "drawer";
    ref: string;
    file: string;
    actor: string;
    expect: "allow" | "deny403" | "deny404";
  }>;
}

const now = "2026-01-01T00:00:00.000Z";
const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/flash-p1-media-matrix.json", import.meta.url), "utf8"),
) as MatrixFixture;

// The shared historical matrix predates author-only drafts and uniform admin access.
const expectedById: Record<string, MatrixFixture["cases"][number]["expect"]> = {
  "works-draft-admin": "deny404",
  "works-sealed-engaged-admin": "allow",
  "works-sealed-contestant-admin": "allow",
  "works-sealed-reviewer-admin": "allow",
};
describe("media authorization matrix (fixtures/flash-p1-media-matrix.json)", () => {
  let handle: DatabaseHandle;
  const actors = new Map<string, SessionActor>();

  beforeAll(async () => {
    handle = await createMemoryDatabase();
    await migrate(handle.client);

    const users: Array<[string, string, UserRole, string]> = [
      ["author1", "author-1", "member", "active"],
      ["admin1", "admin-1", "admin", "active"],
      ["judgeAdmin", "judge-admin", "admin", "active"],
      ["contestantAdmin", "contestant-admin", "admin", "active"],
      ["reviewerAdmin", "reviewer-admin", "admin", "active"],
      ["withdrawnAdmin", "withdrawn-admin", "admin", "active"],
      ["member1", "member-1", "member", "active"],
      ["curator1", "curator-1", "curator", "active"],
      ["outsider", "outsider", "member", "active"],
      ["suspended1", "suspended-1", "member", "suspended"],
    ];
    for (const [id, username, role, status] of users) {
      await handle.client.execute({
        sql: "INSERT INTO users (id, username, password_hash, role, status, created_at) VALUES (?, ?, 'x', ?, ?, ?)",
        args: [id, username, role, status, now],
      });
    }
    await handle.client.execute({
      sql: "INSERT INTO authors (id, slug, display_name, claimed_by_user_id, created_at) VALUES ('a1','a-1','A One','author1', ?)",
      args: [now],
    });

    const works: Array<[string, string, string]> = [
      ["w-pub", "pub-work", "published"],
      ["w-draft", "draft-work", "draft"],
      ["w-review", "review-work", "pending_review"],
      ["w-sealed", "sealed-work", "submitted_sealed"],
      ["w-members", "members-work", "members_only"],
    ];
    for (const [id, slug, visibility] of works) {
      await handle.client.execute({
        sql: "INSERT INTO works (id, slug, title, visibility, created_at) VALUES (?, ?, ?, ?, ?)",
        args: [id, slug, slug, visibility, now],
      });
    }
    await handle.client.execute({
      sql: "INSERT INTO work_authors (id, work_id, author_id) VALUES ('wa-draft','w-draft','a1'), ('wa-review','w-review','a1'), ('wa-sealed','w-sealed','a1'), ('wa-members','w-members','a1')",
      args: [],
    });
    // Event participation must not change an administrator’s access.
    await handle.client.execute({
      sql: "INSERT INTO authors (id, slug, display_name, claimed_by_user_id, created_at) VALUES ('a-contest','a-contest','Contest', 'contestantAdmin', ?), ('a-withdrawn','a-withdrawn','Withdrawn', 'withdrawnAdmin', ?)",
      args: [now, now],
    });
    await handle.client.execute({
      sql: "INSERT INTO works (id, slug, title, visibility, created_at) VALUES ('w-contest','contest-work','Contest','published', ?), ('w-withdrawn','withdrawn-work','Withdrawn','published', ?)",
      args: [now, now],
    });
    await handle.client.execute({
      sql: "INSERT INTO work_authors (id, work_id, author_id) VALUES ('wa-contest','w-contest','a-contest'), ('wa-withdrawn','w-withdrawn','a-withdrawn')",
      args: [],
    });
    await handle.client.execute({
      sql: "INSERT INTO events (id, slug, title, category, created_at) VALUES ('e1','e-1','Event One','powlshaw_main', ?)",
      args: [now],
    });
    await handle.client.execute({
      sql: "INSERT INTO event_tracks (id, event_id, slug, name) VALUES ('t1','e1','main','Main')",
      args: [],
    });
    await handle.client.execute({
      sql: "INSERT INTO event_submissions (id, event_id, track_id, work_id, initial_submitted_at) VALUES ('es1','e1','t1','w-sealed', ?)",
      args: [now],
    });
    await handle.client.execute({
      sql: "INSERT INTO event_judges (id, event_id, user_id, judge_persona_alias, created_at) VALUES ('ej1','e1','judgeAdmin','Judge', ?)",
      args: [now],
    });
    await handle.client.execute({
      sql: "INSERT INTO event_submissions (id, event_id, track_id, work_id, initial_submitted_at, advancement_status) VALUES ('es-contest','e1','t1','w-contest', ?, 'active'), ('es-withdrawn','e1','t1','w-withdrawn', ?, 'withdrawn')",
      args: [now, now],
    });
    await handle.client.execute({
      sql: `INSERT INTO reviews
              (id, event_id, track_id, submission_id, judge_id, reviewer_user_id,
               body_markdown, body_html, updated_at, created_at)
            VALUES ('r-reviewer','e1','t1','es1','ej1','reviewerAdmin','body','<p>body</p>', ?, ?)`,
      args: [now, now],
    });

    await handle.client.execute("UPDATE work_authors SET is_revealed=0 WHERE work_id='w-sealed'");
    const assets: Array<[string, string, string, string, string, number | null, string]> = [
      ["ma-pub", "work", "w-pub", "pub.webp", "published", null, "active"],
      ["ma-draft", "work", "w-draft", "draft.webp", "published", null, "active"],
      ["ma-review", "work", "w-review", "review.webp", "published", null, "active"],
      ["ma-sealed", "work", "w-sealed", "sealed.webp", "published", null, "active"],
      ["ma-members", "work", "w-members", "members.webp", "published", null, "active"],
      ["ma-members-draft", "work", "w-members", "members-draft.webp", "draft_only", null, "active"],
      ["ma-b1-2", "reading_book", "b1", "b1-2.webp", "published", 2, "active"],
      ["ma-b1-5", "reading_book", "b1", "b1-5.webp", "published", 5, "active"],
      ["ma-b2", "reading_book", "b2", "b2.webp", "published", 1, "active"],
      ["ma-b2-original", "reading_book", "b2", "original.webp", "published", null, "active"],
      ["ma-b3", "reading_book", "b3", "b3.webp", "published", null, "active"],
      ["ma-drawer", "private_drawer", "member1", "drawer.webp", "published", null, "active"],
    ];
    for (const [id, ownerType, ownerId, fileName, scope, chapterIndex, status] of assets) {
      await handle.client.execute({
        sql: `INSERT INTO media_assets
                (id, owner_type, owner_id, file_name, storage_key, mime_type, byte_size, sha256,
                 scope, chapter_index, status, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, 'image/webp', 10, 'sha', ?, ?, ?, ?, ?)`,
        args: [
          id,
          ownerType,
          ownerId,
          fileName,
          `cas/${ownerType}/${fileName}`,
          scope,
          chapterIndex,
          status,
          now,
          now,
        ],
      });
    }

    const books: Array<[string, string, string, string]> = [
      ["b1", "b-1", "active", "enrolled_only"],
      ["b2", "b-2", "concluded", "concluded_members_readonly"],
      ["b3", "b-3", "taken_down", "enrolled_only"],
    ];
    for (const [id, slug, status, accessMode] of books) {
      await handle.client.execute({
        sql: `INSERT INTO reading_books
                (id, slug, title, book_author, status, access_mode, copyright_basis, uploaded_by_id, created_at)
              VALUES (?, ?, 'Book', 'Author', ?, ?, 'licensed', 'member1', ?)`,
        args: [id, slug, status, accessMode, now],
      });
    }
    await handle.client.execute({
      sql: `INSERT INTO reading_enrollments
              (id, book_id, user_id, last_chapter_index, spoiler_lock_enabled, enrolled_at, updated_at)
            VALUES ('en1','b1','member1',2,1, ?, ?)`,
      args: [now, now],
    });

    for (const [key, username] of Object.entries(fixture.actors)) {
      if (username === null) continue;
      const row = users.find(([id]) => id === username);
      if (!row) throw new Error(`unknown fixture actor: ${username}`);
      actors.set(key, { id: row[0], username: row[1], role: row[2], status: "active" });
    }
  });

  afterAll(async () => {
    setStorageProvider(undefined);
    handle.client.close();
  });

  async function decide(entry: MatrixFixture["cases"][number]): Promise<MediaDecision> {
    const actor = actors.get(entry.actor) ?? null;
    switch (entry.route) {
      case "works":
        return resolveWorkMedia(handle.client, { workRef: entry.ref, fileName: entry.file, actor });
      case "books":
        return resolveBookMedia(handle.client, { bookId: entry.ref, fileName: entry.file, actor });
      case "drawer":
        return resolveDrawerMedia(handle.client, {
          userId: entry.ref,
          fileName: entry.file,
          actor,
        });
    }
  }

  it("defines at least 30 authorization cases", () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(30);
    expect(new Set(fixture.cases.map((entry) => entry.id)).size).toBe(fixture.cases.length);
  });

  it("covers every active media route", () => {
    expect(new Set(fixture.cases.map((entry) => entry.route))).toEqual(
      new Set(["works", "books", "drawer"]),
    );
  });

  for (const testCase of fixture.cases) {
    const entry = { ...testCase, expect: expectedById[testCase.id] ?? testCase.expect };
    it(`${entry.id}: ${entry.route} ${entry.ref}/${entry.file} as ${entry.actor} -> ${entry.expect}`, async () => {
      const decision = await decide(entry);
      if (entry.expect === "allow") {
        expect(decision.allow).toBe(true);
        if (decision.allow) expect(decision.storageKey).toContain(entry.file);
      } else {
        expect(decision.allow).toBe(false);
        if (!decision.allow) expect(decision.status).toBe(entry.expect === "deny403" ? 403 : 404);
      }
    });
  }
  it("denies non-author admin uploads to legacy sealed manuscripts while permitting event xlsx and denying strangers/drafts", async () => {
    const actor = actors.get("engagedAdmin")!;
    expect(await authorizeUploadTarget(handle.client, actor, "work_media", "w-sealed")).toEqual({
      ok: false,
      reason: "forbidden",
    });
    expect(await authorizeUploadTarget(handle.client, actor, "reviews_xlsx", "e1")).toEqual({
      ok: true,
    });
    expect(await authorizeUploadTarget(handle.client, actor, "work_media", "w-draft")).toEqual({
      ok: false,
      reason: "forbidden",
    });
    expect(
      await authorizeUploadTarget(handle.client, actors.get("member")!, "work_media", "w-sealed"),
    ).toEqual({ ok: false, reason: "forbidden" });
  });
  it("checks active status for member media and permits admins to access draft-only files on member works", async () => {
    const actor = actors.get("admin")!;
    expect(
      await resolveWorkMedia(handle.client, {
        workRef: "members-work",
        fileName: "members-draft.webp",
        actor,
      }),
    ).toMatchObject({ allow: true });
    expect(
      await resolveWorkMedia(handle.client, {
        workRef: "members-work",
        fileName: "members.webp",
        actor: { ...actor, status: "suspended" },
      }),
    ).toMatchObject({ allow: false, status: 403 });
  });

  it("distinguishes an author from an unrelated member", async () => {
    expect(await isWorkAuthor(handle.client, "w-sealed", "author1")).toBe(true);
    expect(await isWorkAuthor(handle.client, "w-sealed", "member1")).toBe(false);
  });
});

describe("prologue audio route logic (01 §3 / D66)", () => {
  let handle: DatabaseHandle;
  let root: string;
  let storage: LocalStorageProvider;
  const requestUrl = "http://localhost/api/media/prologue/audio";

  beforeAll(async () => {
    handle = await createMemoryDatabase();
    await migrate(handle.client);
    root = await mkdtemp(join(tmpdir(), "powlshaw-prologue-audio-"));
    storage = new LocalStorageProvider(root, "test-secret");
  });

  afterAll(async () => {
    handle.client.close();
    await rm(root, { recursive: true, force: true });
  });

  async function setKey(value: unknown): Promise<void> {
    await handle.client.execute({
      sql: "DELETE FROM site_settings WHERE key = 'prologue.audio_asset_key'",
      args: [],
    });
    if (value === undefined) return;
    await handle.client.execute({
      sql: "INSERT INTO site_settings (key, value_json, updated_at) VALUES ('prologue.audio_asset_key', ?, ?)",
      args: [JSON.stringify(value), now],
    });
  }

  it("reads only well-formed prologue audio keys", async () => {
    await setKey(undefined);
    expect(await readPrologueAudioAssetKey(handle.client)).toBeNull();
    await setKey("https://evil.example/audio/x.mp3");
    expect(await readPrologueAudioAssetKey(handle.client)).toBeNull();
    await setKey("audio/../escape.mp3");
    expect(await readPrologueAudioAssetKey(handle.client)).toBeNull();
    await setKey("audio/prologue-bird.mp3");
    expect(await readPrologueAudioAssetKey(handle.client)).toBe("audio/prologue-bird.mp3");
  });

  it("maps an absent setting to not_found", async () => {
    await setKey(undefined);
    expect(await resolvePrologueAudio(handle.client, { requestUrl, range: null }, storage)).toEqual(
      { kind: "not_found" },
    );
  });

  it("signs audio/* keys for media and forwards Range", async () => {
    await setKey("audio/prologue-bird.mp3");
    const decision = await resolvePrologueAudio(
      handle.client,
      { requestUrl, range: "bytes=0-1023" },
      storage,
    );
    expect(PROLOGUE_AUDIO_TTL_SECONDS).toBe(120);
    expect(decision.kind).toBe("redirect");
    if (decision.kind !== "redirect") return;
    expect(decision.location.startsWith("http://localhost/")).toBe(true);
    expect(decision.location).toContain("/api/internal/local-r2/media/audio/prologue-bird.mp3");
    expect(decision.location).toContain("sig=");
    expect(decision.location).toContain("range=bytes");
  });

  it("keeps same-origin /audio/* keys absolute and unsigned", async () => {
    await setKey("/audio/prologue-bird.ogg");
    expect(await resolvePrologueAudio(handle.client, { requestUrl, range: null }, storage)).toEqual(
      {
        kind: "redirect",
        location: "http://localhost/audio/prologue-bird.ogg",
      },
    );
  });

  it("maps storage and database failures to unavailable", async () => {
    await setKey("audio/prologue-bird.mp3");
    const failingStorage = {
      signGetUrl: async (): Promise<string> => {
        throw new Error("r2 down");
      },
    };
    expect(
      await resolvePrologueAudio(handle.client, { requestUrl, range: null }, failingStorage),
    ).toEqual({ kind: "unavailable" });
    const brokenClient = {
      execute: async (): Promise<never> => {
        throw new Error("db down");
      },
    } as unknown as DatabaseHandle["client"];
    expect(await resolvePrologueAudio(brokenClient, { requestUrl, range: null }, storage)).toEqual({
      kind: "unavailable",
    });
  });
});

describe("session verification", () => {
  let handle: DatabaseHandle;
  beforeAll(async () => {
    handle = await createMemoryDatabase();
    await migrate(handle.client);
    await handle.client.execute({
      sql: "INSERT INTO users (id, username, password_hash, role, status, created_at) VALUES ('u1','one','x','member','active', ?), ('u2','two','x','member','suspended', ?)",
      args: [now, now],
    });
    await handle.client.execute({
      sql: "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES ('s1','u1', ?, '2099-01-01T00:00:00.000Z', ?), ('s2','u2', ?, '2099-01-01T00:00:00.000Z', ?), ('s3','u1', ?, '2020-01-01T00:00:00.000Z', ?)",
      args: [
        hashSessionToken("valid-token"),
        now,
        hashSessionToken("suspended-token"),
        now,
        hashSessionToken("expired-token"),
        now,
      ],
    });
  });
  afterAll(() => handle.client.close());

  it("resolves a valid session against the database", async () => {
    expect(await getSessionActor(handle.client, "valid-token")).toEqual({
      id: "u1",
      username: "one",
      role: "member",
      status: "active",
    });
  });

  it("rejects missing, expired and suspended sessions", async () => {
    expect(await getSessionActor(handle.client, null)).toBeNull();
    expect(await getSessionActor(handle.client, "expired-token")).toBeNull();
    expect(await getSessionActor(handle.client, "suspended-token")).toBeNull();
  });

  it("parses cookies and hashes tokens as sha256", () => {
    expect(readCookie("a=1; ps_session=abc%3Ddef; b=2", "ps_session")).toBe("abc=def");
    expect(readCookie(null, "ps_session")).toBeNull();
    expect(hashSessionToken("x")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("detects staff roles", () => {
    expect(isStaff({ id: "u1", username: "one", role: "admin", status: "active" })).toBe(true);
    expect(isStaff({ id: "u1", username: "one", role: "curator", status: "active" })).toBe(true);
    expect(isStaff({ id: "u1", username: "one", role: "member", status: "active" })).toBe(false);
    expect(isStaff(null)).toBe(false);
  });
});

describe("media responses", () => {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "powlshaw-respond-"));
    setStorageProvider(new LocalStorageProvider(root, "test-secret"));
  });
  afterAll(async () => {
    setStorageProvider(undefined);
    await rm(root, { recursive: true, force: true });
  });

  it("denies with the exact status and a JSON error", async () => {
    const response = mediaDenied({ allow: false, status: 403, reason: "forbidden" });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "forbidden" });
    expect(mediaDenied({ allow: false, status: 404, reason: "not_found" }).status).toBe(404);
  });

  it("redirects 307 to a signed URL with private no-store headers", async () => {
    const response = await mediaRedirect(
      { allow: true, storageKey: "cas/work/x.webp", fileName: "x.webp" },
      new Request("http://localhost/api/media/works/pub-work/x.webp"),
    );
    expect(response.status).toBe(307);
    expect(response.headers.get("cache-control")).toContain("private");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("pragma")).toBe("no-cache");
    expect(response.headers.get("vary")).toBe("Cookie");
    const location = response.headers.get("location") ?? "";
    expect(location).toContain("/api/internal/local-r2/media/cas/work/x.webp");
    expect(location).toContain("sig=");
    expect(location.startsWith("http://localhost/")).toBe(true);
  });
});
