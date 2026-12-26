import { createHmac, randomBytes } from "node:crypto";
import { decodeHtmlEntities } from "../../lib/server/epub-splitter";
import {
  MOBILE_V3_ENDPOINTS,
  cacheTag,
  isCacheTag,
  mobileErrorCodeV3Schema,
  deviceMetadataSchema,
  readingEssaySchema,
  profileOutput,
  type MobileV3EndpointId,
  type MobileV3Request,
  type MobileErrorCodeV3,
  type MobileErrorV3,
  type CursorPageRequest,
  type ReadingSyncInputV3,
} from "@powlshaw/contracts";
import { getDatabase, type LibsqlClient } from "../db";
import {
  changePassword,
  login,
  registerWithInvite,
  resetPassword,
  withCommitHook,
  withScopedWrite,
  normalizeUsername,
} from "../auth/identity";
import { checkAuthRateLimit, recordAuthFailure, enforceActionRateLimit } from "../auth/rate-limit";
import { getLiveDevice, SESSION_TTL_MS, type DeviceSessionOptions } from "../auth/session-store";
import { getSessionActor, opaqueAccountScope } from "../auth/session";
import { clientIpFromHeaders, hashIp, sha256Hex } from "../auth/tokens";
import {
  getProfileSettings,
  updateOwnerAccountProfile,
  updateAccountAvatar,
  AccountAvatarValidationError,
} from "../auth/account-profile";
import {
  readingPublicSql,
  readingOverviewSql,
  readingInteractionSql,
  readingBodySql,
  readingLiveSql,
  findReaderBook,
  parseCompletedIndices,
} from "../reading/permissions";
import { enrollReadingBook, syncReadingProgress } from "../reading/enroll";
import { listMarginBubbles } from "../reading/bubble-queries";
import {
  createMarginBubble,
  withdrawMarginBubble,
  addMarginBubbleReply,
  toggleMarginBubbleReaction,
  WITHDRAWN_BUBBLE_PLACEHOLDER,
} from "../reading/bubbles";
import { upsertBookBookmark, deleteBookBookmark } from "../reading/bookmarks";
import { upsertReadingEssay, sanitizeReadingEssayHtml } from "../reading/essays";
import { loadPublicAccountBadges } from "../auth/public-badges";
import { schedulePendingTagDrain } from "../cache/drain";
import { mergePendingTagsInTransaction } from "../cache/pending-tags";
import { resolveBookMedia } from "../media/access";
import { getStorageProvider } from "../storage";
import { issueSubscription, retryRevocations } from "../reading/revocation-push";
import { publicCoverUrlFromSetting } from "../reading/covers";

type Device = NonNullable<Awaited<ReturnType<typeof getLiveDevice>>>;
type Row = Record<string, unknown>;
type Db = LibsqlClient;
type SqlArgs = (string | number | null)[];
const headers = {
  "Cache-Control": "private, no-store",
  Vary: "Authorization, Cookie",
  "X-Content-Type-Options": "nosniff",
};

class Failure extends Error {
  constructor(
    readonly code: MobileErrorCodeV3,
    readonly status: number,
    readonly details?: MobileErrorV3["details"],
    readonly retryAfterSec?: number,
  ) {
    super(code);
  }
}
function fail(code: MobileErrorCodeV3, status = 400): never {
  throw new Failure(code, status);
}
function missing(): never {
  return fail("not_found", 404);
}
function revision(actual: number, expected: number) {
  if (actual !== expected) throw new Failure("revision_conflict", 409, { currentRevision: actual });
}
function domain<
  T extends
    | { readonly ok: true }
    | {
        readonly ok: false;
        readonly status: number;
        readonly code: string;
        readonly retryAfterSeconds?: number;
      },
>(value: T): Extract<T, { ok: true }> {
  if (value.ok) return value as Extract<T, { ok: true }>;
  const codes: Record<string, MobileErrorCodeV3> = {
    invite_invalid: "invalid_invite",
    reset_token_invalid: "invalid_reset_token",
    version_conflict: "revision_conflict",
  };
  const fallback: Record<number, MobileErrorCodeV3> = {
    401: "unauthorized",
    403: "forbidden",
    404: "not_found",
    409: "conflict",
    429: "rate_limited",
  };
  throw new Failure(
    mobileErrorCodeV3Schema.safeParse(value.code).data ??
      codes[value.code] ??
      fallback[value.status] ??
      "invalid_input",
    value.status,
    undefined,
    value.retryAfterSeconds,
  );
}
async function one(db: Pick<Db, "execute">, sql: string, args: SqlArgs) {
  return (await db.execute({ sql, args })).rows[0];
}
function query(request: Request) {
  const params = new URL(request.url).searchParams;
  const value: Row = Object.fromEntries(params);
  for (const key of ["limit", "chapterIndex"])
    if (params.has(key)) value[key] = Number(params.get(key));
  if (params.has("cursor")) {
    try {
      value.cursor = JSON.parse(params.get("cursor")!);
    } catch {
      fail("invalid_cursor");
    }
  }
  return value;
}
async function inputBody(request: Request) {
  if (request.method === "GET") return query(request);
  if (request.method === "PUT") {
    if (Number(request.headers.get("content-length")) > 5 * 1024 * 1024 + 16384)
      fail("payload_too_large", 413);
    const form = await request.formData().catch(() => fail("invalid_input"));
    const file = form.get("file") ?? form.get("avatar") ?? form.get("bytes");
    if (!(file instanceof Blob) || !form.has("expectedRevision")) fail("invalid_input");
    if (file.size > 5 * 1024 * 1024) fail("payload_too_large", 413);
    return {
      operationId: form.get("operationId"),
      expectedRevision: Number(form.get("expectedRevision")),
      contentType: file.type,
      bytes: new Uint8Array(await file.arrayBuffer()),
    };
  }
  return request.json().catch(() => fail("invalid_input"));
}

type RouteId = Exclude<
  Extract<MobileV3EndpointId, `${string} ${"auth" | "session" | "profile" | "reading"}/${string}`>,
  "POST session/logout"
>;
type AuthId = Extract<RouteId, `POST auth/${string}`>;
type Operation = { [K in RouteId]: { id: K; input: MobileV3Request<K> } }[RouteId];
export function routeV3(id: RouteId) {
  const endpoint = MOBILE_V3_ENDPOINTS.find((entry) => entry.id === id)!;
  return async (request: Request): Promise<Response> => {
    try {
      // A progress pull must not trigger getLiveDevice's periodic last_seen_at write.
      const progressPull =
        id === "GET reading/overview" && new URL(request.url).searchParams.has("includeProgress");
      if (request.headers.has("cookie") && endpoint.auth !== "optional") fail("unauthorized", 401);
      const { client } = await getDatabase();
      const token = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(
        request.headers.get("authorization") ?? "",
      )?.[1];
      const device =
        !progressPull && endpoint.auth !== "none" && token
          ? await getLiveDevice(client, token)
          : null;
      if (!device && endpoint.auth === "required") fail("unauthorized", 401);
      const parsed = endpoint.input.safeParse(await inputBody(request));
      if (!parsed.success) {
        if (
          parsed.error.issues.some(
            (i) => i.path[0] === "quotedOriginalWordsCount" && i.code === "custom",
          )
        )
          throw new Failure("quote_limit_exceeded", 400, { limit: 1000 });
        fail(
          parsed.error.issues.some((i) => i.path[0] === "cursor")
            ? "invalid_cursor"
            : "invalid_input",
        );
      }
      if ("cursor" in parsed.data && parsed.data.cursor) {
        const numeric =
          id === "GET reading/overview" ||
          id === "GET reading/matrix" ||
          (id === "POST reading/book" && "kind" in parsed.data && parsed.data.kind === "manifest");
        if (typeof parsed.data.cursor.sortKey !== (numeric ? "number" : "string"))
          fail("invalid_cursor");
      }
      const operation = { id, input: parsed.data } as Operation;
      const execute = async (db: Db) => {
        const data =
          progressPull && operation.id === "GET reading/overview"
            ? await overview(
                db,
                (await getSessionActor(db, token ?? null, new Date(), "device"))?.id ?? null,
                operation.input,
              )
            : await dispatch(db, operation, device, request);
        if (data instanceof Response) return data;
        return endpoint.output.parse({ version: "v3", ok: true, data });
      };
      const input = parsed.data;
      const output =
        device && "operationId" in input && !id.startsWith("POST auth/")
          ? await withDeviceV3(client, device, id, input as { operationId: string }, execute)
          : await execute(client);
      if (
        device &&
        "operationId" in input &&
        (id.includes(" profile/") || id.startsWith("POST reading/"))
      )
        schedulePendingTagDrain();
      return output instanceof Response ? output : Response.json(output, { headers });
    } catch (error) {
      const e =
        error instanceof Failure
          ? error
          : error instanceof AccountAvatarValidationError
            ? new Failure(
                error.status === 413 ? "payload_too_large" : "invalid_input",
                error.status,
              )
            : new Failure("internal_error", 500);
      if (e.status === 500)
        console.error(
          "Mobile V3 request failed",
          id,
          error instanceof Error ? `${error.name}: ${error.message.slice(0, 160)}` : "unknown",
        );
      return Response.json(
        {
          version: "v3",
          ok: false,
          error: {
            code: e.code,
            message: e.message,
            details: e.details,
            retryAfterSec: e.retryAfterSec,
            retryable: e.status === 429 || e.status >= 500,
          },
        },
        {
          status: e.status,
          headers: {
            ...headers,
            ...(e.retryAfterSec ? { "Retry-After": String(e.retryAfterSec) } : {}),
          },
        },
      );
    }
  };
}

export function compatibleV3(
  id: "POST reading/book" | "POST reading/time" | "POST reading/sync",
  legacy: (request: Request) => Promise<Response>,
) {
  const v3 = routeV3(id);
  return async (request: Request) => {
    if (request.headers.get("X-PowlShaw-Client-Api") === "v3") return v3(request);
    const body = await request
      .clone()
      .json()
      .catch(() => null);
    return body &&
      typeof body === "object" &&
      [
        "kind",
        "currentLocator",
        "furthestLocator",
        "readingTimeIntervals",
        "chapterCompletions",
        "contentRevision",
      ].some((k) => k in body)
      ? v3(request)
      : legacy(request);
  };
}

const receiptSql =
  "SELECT digest,response_json FROM mobile_mutation_receipts WHERE user_id=? AND operation_id=?";
async function receipt(
  tx: Pick<Db, "execute">,
  uid: string,
  op: string,
  digest: string,
  output: unknown,
) {
  await tx.execute({
    sql: "INSERT INTO mobile_mutation_receipts(user_id,operation_id,digest,response_json,created_at) VALUES(?,?,?,?,?)",
    args: [uid, op, digest, JSON.stringify(output), new Date().toISOString()],
  });
}

// The operation and its validated response commit together. A retry never runs a toggle twice.
export async function withDeviceV3(
  db: Db,
  device: Device,
  id: RouteId,
  input: { operationId: string },
  execute: (client: Db) => Promise<unknown>,
) {
  const uid = device.actor.id;
  const digest = sha256Hex(
    JSON.stringify(
      [id, id.startsWith("POST session/") ? device.device["id"] : null, input],
      (_, v) => (v instanceof Uint8Array ? sha256Hex(Buffer.from(v)) : v),
    ),
  );
  const verify = async (tx: Db) => {
    if (
      !(await one(
        tx,
        "SELECT id FROM sessions WHERE id=? AND user_id=? AND session_kind='device' AND expires_at>?",
        [String(device.device["id"]), uid, new Date().toISOString()],
      ))
    )
      fail("unauthorized", 401);
  };
  if (id === "PUT profile/avatar") {
    const prior = await one(db, receiptSql, [uid, input.operationId]);
    if (prior) {
      if (prior["digest"] !== digest) fail("operation_conflict", 409);
      return JSON.parse(String(prior["response_json"]));
    }
    const scoped = withCommitHook(db, async (tx) => {
      await verify(tx);
      await invalidateProfile(tx, uid);
      const output = { version: "v3", ok: true, data: profileOutput.parse(await profile(tx, uid)) };
      await receipt(tx, uid, input.operationId, digest, output);
    });
    return execute(scoped);
  }
  return withScopedWrite(db, async (tx) => {
    await verify(tx);
    const prior = await one(tx, receiptSql, [uid, input.operationId]);
    if (prior) {
      if (prior["digest"] !== digest) fail("operation_conflict", 409);
      if (
        id.startsWith("POST reading/") &&
        "bookSlug" in input &&
        !(await findReaderBook(tx, String(input.bookSlug), uid))
      )
        missing();
      const saved = JSON.parse(String(prior["response_json"]));
      if (id === "POST session/renew") saved.data.token = device.token;
      return saved;
    }
    const output = await execute(tx);
    if (id === "POST session/renew") {
      const saved = structuredClone(output) as { data: { token?: string } };
      delete saved.data.token;
      await receipt(tx, uid, input.operationId, digest, saved);
    } else await receipt(tx, uid, input.operationId, digest, output);
    return output;
  });
}

const developmentKey = randomBytes(32);
function serverKey() {
  if (process.env.INTERNAL_REWRITE_SECRET) return process.env.INTERNAL_REWRITE_SECRET;
  if (process.env.NODE_ENV !== "production") return developmentKey;
  return fail("unavailable", 503);
}
function metadata(row: Row) {
  return {
    deviceLabel: row.device_label ?? "旧版设备",
    devicePlatform: row.device_platform ?? "android",
    appVersion: row.app_version ?? "legacy",
  };
}
function me(device: Device) {
  return {
    ...metadata(device.device),
    sessionRef: device.device["id"],
    kind: "device",
    opaqueAccountScope: opaqueAccountScope(device.actor.id),
    expiresAt: device.device["expires_at"],
  };
}

// A grant receipt contains only a random session reference. Reproducing its
// token requires the original request, the server key and a live session.
async function authenticate(
  db: Db,
  id: AuthId,
  input: MobileV3Request<AuthId>,
  device: Device | null,
  request: Request,
) {
  const mac = (data: string) => createHmac("sha256", serverKey()).update(data).digest("base64url");
  const digest = mac(JSON.stringify(["grant.v3", id, input]));
  const prepareToken = (ref: string) => mac("device.v3." + ref + "." + digest);
  const fields = deviceMetadataSchema.parse({
    deviceLabel: input.deviceLabel,
    devicePlatform: input.devicePlatform,
    appVersion: input.appVersion,
  });
  const contextIp = hashIp(clientIpFromHeaders(request.headers));
  const options: DeviceSessionOptions = {
    kind: "device",
    ...fields,
    prepareToken,
    recordIssue: (tx, uid, session) =>
      receipt(tx, uid, input.operationId, digest, { sessionRef: session.sessionId }),
  };
  const username = "username" in input ? normalizeUsername(input.username) : device?.actor.username;
  if (!username) fail("unauthorized", 401);
  const replay = async () => {
    const prior = await one(
      db,
      `SELECT r.digest,r.response_json FROM mobile_mutation_receipts r JOIN users u ON u.id=r.user_id WHERE u.username=? AND r.operation_id=?`,
      [username, input.operationId],
    );
    if (prior) {
      const attempt = { username, ipHash: contextIp };
      const limit = await checkAuthRateLimit(db, attempt);
      if (!limit.allowed)
        throw new Failure("rate_limited", 429, undefined, limit.retryAfterSeconds);
      if (prior["digest"] !== digest) {
        await recordAuthFailure(db, attempt);
        fail("operation_conflict", 409);
      }
      const token = prepareToken(JSON.parse(String(prior["response_json"])).sessionRef);
      const live = await getLiveDevice(db, token);
      if (!live) fail("session_revoked", 401);
      return { ...me(live), tokenType: "Bearer", token };
    }
  };
  const previous = await replay();
  if (previous) return previous;
  const context = { ipHash: contextIp, device: options };
  async function issue() {
    return domain(
      id === "POST auth/login"
        ? await login(db, input, context)
        : id === "POST auth/register"
          ? await registerWithInvite(db, input, context)
          : id === "POST auth/reset-password"
            ? await resetPassword(db, input, context)
            : "currentPassword" in input && device
              ? await changePassword(db, input, {
                  ...context,
                  userId: device.actor.id,
                  currentToken: device.token,
                  currentPassword: input.currentPassword,
                  newPassword: input.newPassword,
                })
              : fail("invalid_input"),
    );
  }
  // Two requests may both pass the preflight before the first one commits.
  // The unique receipt rolls back any second grant. Return the winning grant.
  const account = await issue().catch(async (error) => {
    if (error instanceof Failure && error.status === 429) throw error;
    const winner = await replay();
    if (winner) return winner;
    throw error;
  });
  if ("tokenType" in account) return account;
  const session = account.session;
  if (!session) fail("internal_error", 500);
  return {
    ...fields,
    kind: "device",
    sessionRef: session.sessionId,
    opaqueAccountScope: opaqueAccountScope("actor" in account ? account.actor.id : account.userId),
    tokenType: "Bearer",
    token: session.token,
    expiresAt: session.expiresAt.toISOString(),
  };
}

async function page<T>(
  db: Db,
  input: CursorPageRequest,
  sql: string,
  args: SqlArgs,
  map: (r: Row) => T,
  descending = false,
) {
  const { cursor } = input,
    limit = input.limit ?? 40;
  const order = descending ? "DESC" : "ASC";
  const rows = (
    await db.execute({
      sql: `SELECT * FROM (${sql}) ${cursor ? `WHERE (sk,rid) ${descending ? "<" : ">"} (?,?)` : ""} ORDER BY sk ${order},rid ${order} LIMIT ?`,
      args: [...args, ...(cursor ? [cursor.sortKey, cursor.id] : []), limit + 1],
    })
  ).rows;
  const last = rows[limit - 1];
  return {
    items: rows.slice(0, limit).map(map),
    nextCursor: rows.length > limit && last ? { sortKey: last["sk"], id: last["rid"] } : null,
  };
}

async function invalidateProfile(db: Db, uid: string) {
  const pens = await db.execute({
    sql: "SELECT slug FROM authors WHERE claimed_by_user_id=?",
    args: [uid],
  });
  const tags = pens.rows.flatMap(({ slug }) =>
    isCacheTag("author:" + String(slug)) ? [cacheTag.author(String(slug))] : [],
  );
  // The account service already enqueues publicProfiles, user and salon:folios.
  if (tags.length) await mergePendingTagsInTransaction(db, tags, new Date());
}

async function invalidateReading(db: Db, slug: string) {
  await mergePendingTagsInTransaction(
    db,
    [cacheTag.reading(slug), cacheTag.readingIndex()],
    new Date(),
  );
}

async function profile(db: Db, uid: string, patch?: MobileV3Request<"PATCH profile/update">) {
  const settings = await getProfileSettings(db, uid);
  if (!settings) missing();
  const key = "mobile.primary-pen." + opaqueAccountScope(uid);
  const identity = await one(
    db,
    "SELECT u.username,u.role,s.value_json FROM users u LEFT JOIN site_settings s ON s.key=? AND s.updated_by_id=u.id WHERE u.id=?",
    [key, uid],
  );
  if (!identity) missing();
  let pen = identity["value_json"]
    ? settings.pens.find((p) => p.slug === JSON.parse(String(identity["value_json"])))
    : settings.pens[0];
  const { nickname, signature, avatarUrl } = settings.profile;
  if (patch) {
    revision(settings.version, patch.expectedRevision);
    if (patch.primaryPenName !== undefined) {
      pen = settings.pens.find((p) => p.name === patch.primaryPenName);
      if (patch.primaryPenName !== null && !pen) fail("forbidden", 403);
      await db.execute({
        sql: `INSERT INTO site_settings(key,value_json,updated_by_id,updated_at) VALUES(?,?,?,?)
 ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at,updated_by_id=excluded.updated_by_id`,
        args: [key, JSON.stringify(pen?.slug ?? null), uid, new Date().toISOString()],
      });
    }
    domain(
      await updateOwnerAccountProfile(db, uid, {
        nickname: patch.nickname ?? nickname,
        bio: patch.bio ?? settings.bio,
        signature,
        expectedVersion: patch.expectedRevision,
      }),
    );
    await invalidateProfile(db, uid);
  }
  return {
    username: identity["username"],
    role: identity["role"],
    authorSlug: pen?.slug ?? null,
    nickname: patch?.nickname ?? nickname,
    bio: patch?.bio ?? settings.bio,
    avatarUrl,
    primaryPenName: pen?.name ?? null,
    revision: settings.version + (patch ? 1 : 0),
  };
}

const viewerJoin = `LEFT JOIN users viewer ON viewer.id=? LEFT JOIN reading_enrollments enr ON enr.book_id=b.id AND enr.user_id=viewer.id`;
// Shared by the lobby, manifests, feed and both checks around the object-store read.
const summaryColumns = `b.id,b.slug,b.title,b.book_author,b.status,b.total_chapters,b.content_revision,
  b.intro_markdown,b.deleted_at,enr.id AS membership,
  (SELECT value_json FROM site_settings WHERE key='reading.cover.'||b.id LIMIT 1) AS cover_setting_json,
  (SELECT COUNT(*) FROM reading_enrollments e WHERE e.book_id=b.id) AS enrolled_count,
  (SELECT COUNT(*) FROM reading_chapters ch JOIN margin_bubbles m ON m.target_type='book_chapter'
    AND m.target_id=ch.id WHERE ch.book_id=b.id AND m.visibility='co_reading_shared' AND m.note_text<>?) AS bubble_count,
  (SELECT COUNT(*) FROM reading_essays e WHERE e.book_id=b.id AND (e.visibility='public' OR
    (e.visibility='members_only' AND viewer.status='active' AND viewer.is_active=1))) AS essay_count,
  (SELECT COUNT(*)+1 FROM (SELECT created_at,id FROM reading_books b WHERE ${readingPublicSql()}) prior
    WHERE (prior.created_at,prior.id)<(b.created_at,b.id)) AS edition_no`;
function summary(r: Row) {
  return {
    bookRef: r.id,
    bookSlug: r.slug,
    title: r.title,
    author: r.book_author,
    status: r.status,
    enrolled: !!r.membership,
    contentRevision: r.content_revision,
    chapterCount: r.total_chapters,
    description: String(r.intro_markdown ?? "").trim(),
    editionNo: "NO. " + String(r.edition_no).padStart(2, "0"),
    // Chapter images have no separate grant for public cover use.
    coverMediaRef: null,
    coverUrl: publicCoverUrlFromSetting(String(r.slug), r.cover_setting_json),
    enrolledCount: Number(r.enrolled_count),
    bubbleCount: Number(r.bubble_count),
    essayCount: Number(r.essay_count),
  };
}
const chapterColumns = `c.chapter_index,c.title,(SELECT COUNT(*) FROM margin_bubbles m WHERE m.target_type='book_chapter' AND m.target_id=c.id AND m.visibility='co_reading_shared' AND m.note_text<>?) AS bubble_count`;
function chapter(r: Row) {
  return { chapterIndex: r.chapter_index, title: r.title, bubbleCount: r.bubble_count };
}
async function overview(
  db: Db,
  uid: string | null,
  input: MobileV3Request<"GET reading/overview">,
  manifest = false,
) {
  const gate = manifest ? readingBodySql() : readingOverviewSql();
  const includeProgress = !manifest && uid !== null && input.includeProgress === "1";
  const columns = manifest
    ? "b.id,b.content_revision"
    : includeProgress
      ? `${summaryColumns},${readingInteractionSql()} AS can_view_progress,
         enr.current_chapter_index,enr.current_scroll_paragraph,enr.current_scroll_ratio,
         enr.last_chapter_index,enr.last_scroll_paragraph,enr.completed_chapters_json,
         enr.reading_seconds,enr.updated_at AS progress_updated_at`
      : summaryColumns;
  const row = await one(
    db,
    `SELECT ${columns} FROM reading_books b ${viewerJoin} WHERE b.slug=? AND ${gate}`,
    [...(manifest ? [] : [WITHDRAWN_BUBBLE_PLACEHOLDER]), uid, input.bookSlug],
  );
  if (!row) missing();
  const chapters = await page(
    db,
    input,
    `SELECT c.chapter_index AS sk,c.id AS rid,${chapterColumns} FROM reading_chapters c JOIN reading_books b ON b.id=c.book_id ${viewerJoin} WHERE b.id=? AND b.content_revision=? AND ${gate}`,
    [WITHDRAWN_BUBBLE_PLACEHOLDER, uid, String(row["id"]), Number(row["content_revision"])],
    chapter,
  );
  if (
    !chapters.items.length &&
    !(await one(
      db,
      `SELECT b.id FROM reading_books b ${viewerJoin} WHERE b.id=? AND b.content_revision=? AND ${gate}`,
      [uid, String(row["id"]), Number(row["content_revision"])],
    ))
  )
    missing();
  if (manifest)
    return {
      kind: "manifest",
      coverMediaRef: null,
      bookRef: row["id"],
      contentRevision: row["content_revision"],
      ...chapters,
    };
  return {
    ...summary(row),
    softDeleted: !!row["deleted_at"],
    ...(includeProgress && row["can_view_progress"]
      ? {
          viewerProgress: {
            currentLocator: {
              chapterIndex: Number(row["current_chapter_index"]),
              paragraphIndex: Number(row["current_scroll_paragraph"]),
              offsetUtf16: 0,
              scrollRatio: Number(row["current_scroll_ratio"]),
            },
            furthestLocator: {
              chapterIndex: Number(row["last_chapter_index"]),
              paragraphIndex: Number(row["last_scroll_paragraph"]),
              offsetUtf16: 0,
            },
            chapterCompletions: parseCompletedIndices(String(row["completed_chapters_json"])),
            readingSeconds: Number(row["reading_seconds"]),
            revision: Date.parse(String(row["progress_updated_at"])),
          },
        }
      : {}),
    chapters,
  };
}
async function book(db: Db, uid: string, input: MobileV3Request<"POST reading/book">) {
  if (input.kind === "shelf")
    return {
      kind: "shelf",
      ...(await page(
        db,
        input,
        `SELECT enr.enrolled_at AS sk,b.id AS rid,${summaryColumns} FROM reading_books b JOIN reading_enrollments enr ON enr.book_id=b.id JOIN users viewer ON viewer.id=enr.user_id WHERE viewer.id=? AND ${readingInteractionSql()}`,
        [WITHDRAWN_BUBBLE_PLACEHOLDER, uid],
        summary,
        true,
      )),
    };
  if (input.kind === "manifest") return overview(db, uid, input, true);
  const row = await one(
    db,
    `SELECT ${chapterColumns},b.id,b.content_revision,c.sanitized_html FROM reading_chapters c JOIN reading_books b ON b.id=c.book_id ${viewerJoin} WHERE b.slug=? AND c.chapter_index=? AND ${readingBodySql()}`,
    [WITHDRAWN_BUBBLE_PLACEHOLDER, uid, input.bookSlug, input.chapterIndex],
  );
  if (!row) missing();
  revision(Number(row["content_revision"]), input.contentRevision);
  const refs = new Set<string>();
  const sanitizedHtml = String(row["sanitized_html"]).replace(
    /\/api\/private\/media\/books\/([^/\s"']+)\/([^?"'\s<>]+)/g,
    (_path, id, file) => {
      if (decodeURIComponent(id) !== row["id"]) return "";
      const ref = decodeURIComponent(file);
      refs.add(ref);
      return (
        "/api/mobile/reading/media?bookSlug=" +
        encodeURIComponent(input.bookSlug) +
        "&amp;mediaRef=" +
        encodeURIComponent(ref)
      );
    },
  );
  return {
    ...chapter(row),
    kind: "chapter",
    coverMediaRef: null,
    bookRef: row["id"],
    contentRevision: row["content_revision"],
    sanitizedHtml,
    mediaRefs: [...refs],
  };
}

async function status(db: Db, device: Device, input: MobileV3Request<"POST reading/status">) {
  const refs = input.books.map((b) => b.bookRef);
  // A Hub retry may wait for the network. Read the authoritative states last.
  await retryRevocations(db, refs);
  const rows = (
    await db.execute({
      sql: `SELECT b.id,b.status,b.deleted_at,b.content_revision,${readingLiveSql} AS live,${readingBodySql()} AS readable,enr.id AS membership FROM json_each(?) j JOIN reading_books b ON b.id=j.value ${viewerJoin} ORDER BY j.key`,
      args: [JSON.stringify(refs), device.actor.id],
    })
  ).rows;
  if (rows.length !== refs.length) missing();
  const books = rows.map((row) => {
    const base = { bookRef: row["id"], revision: row["content_revision"] };
    return row["live"]
      ? {
          ...base,
          status: row["status"],
          softDeleted: !!row["deleted_at"],
          enrolled: !!row["membership"],
          canRead: !!row["readable"],
        }
      : { ...base, status: "taken_down", canRead: false };
  });
  const subscription = await issueSubscription(
    String(device.device["id"]),
    opaqueAccountScope(device.actor.id),
    refs,
  ).catch(() => fail("unavailable", 503));
  return { books, subscription };
}

async function boundedImage(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.byteLength;
    if (size > 32 * 1024 * 1024) {
      await reader.cancel();
      fail("payload_too_large", 413);
    }
    chunks.push(value);
  }
}

async function media(
  db: Db,
  device: Device | null,
  input: MobileV3Request<"GET reading/media">,
  request: Request,
) {
  if (!device) fail("unauthorized", 401);
  const book = await one(
    db,
    `SELECT b.id FROM reading_books b WHERE b.slug=? AND ${readingLiveSql}`,
    [input.bookSlug],
  );
  if (!book) missing();
  const authorize = () =>
    resolveBookMedia(db, {
      actor: device.actor,
      bookId: String(book["id"]),
      fileName: input.mediaRef,
    });
  const decision = await authorize();
  if (!decision.allow) fail(decision.status === 403 ? "forbidden" : "not_found", decision.status);
  if (input.kind === "cover" && !/^image\/(png|jpeg|webp|gif)$/.test(decision.mimeType)) missing();
  const storage = getStorageProvider();
  let body: ReadableStream<Uint8Array> | null;
  if (storage.mode === "r2") {
    // The upstream capability is private to this request. Never forward a Location or upstream headers.
    const url = await storage.signGetUrl("media", decision.storageKey, 10);
    const upstream = await fetch(url, {
      redirect: "error",
      cache: "no-store",
      signal: request.signal,
    });
    if (!upstream.ok) missing();
    body = upstream.body;
  } else {
    const bytes = await storage.getObject("media", decision.storageKey);
    if (!bytes) missing();
    body = new Blob([new Uint8Array(bytes)]).stream();
  }
  if (input.kind === "thumbnail") {
    if (!body) missing();
    const bytes = await boundedImage(body);
    const { default: sharp } = await import("sharp");
    const image = sharp(bytes, { limitInputPixels: 32_000_000, pages: 1 }).rotate();
    const { data, info } = await image
      .resize({ width: Number(input.width), height: 8192, fit: "inside" })
      .png()
      .toBuffer({ resolveWithObject: true });
    if (info.width !== Number(input.width) || data.length > 8 * 1024 * 1024) missing();
    body = new Blob([new Uint8Array(data)]).stream();
  }
  const latest = await authorize().catch(async (error: unknown) => {
    await body?.cancel();
    throw error;
  });
  if (
    !latest.allow ||
    latest.storageKey !== decision.storageKey ||
    latest.mimeType !== decision.mimeType
  ) {
    await body?.cancel();
    missing();
  }
  return new Response(body, {
    headers: {
      ...headers,
      "Content-Type": input.kind === "thumbnail" ? "image/png" : decision.mimeType,
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}

function readerRef(bookId: string, userId: string) {
  return createHmac(
    "sha256",
    process.env.NODE_ENV === "production"
      ? serverKey()
      : process.env.INTERNAL_REWRITE_SECRET || "development-only",
  )
    .update(JSON.stringify(["reading-filter", bookId, userId]))
    .digest("base64url")
    .slice(0, 22);
}
async function matrix(db: Db, uid: string, input: MobileV3Request<"GET reading/matrix">) {
  const target = await findReaderBook(db, input.bookSlug, uid);
  if (!target) missing();
  if (!target.canInteract) fail("not_enrolled", 403);
  const result = await page(
    db,
    input,
    `SELECT COALESCE(member.current_chapter_index,member.last_chapter_index) AS sk,member.id AS rid,member.user_id,member.reading_seconds,member.completed_chapters_json,
 COALESCE(NULLIF(a.display_name,''),NULLIF(u.profile_nickname,''),'共读成员') AS display_name
 FROM reading_books b ${viewerJoin} JOIN reading_enrollments member ON member.book_id=b.id JOIN users u ON u.id=member.user_id LEFT JOIN authors a ON a.id=member.author_id WHERE b.id=? AND ${readingInteractionSql()}`,
    [uid, target.id],
    (r) => r,
    true,
  );
  const badges = await loadPublicAccountBadges(
    db,
    result.items.map((r) => String(r.user_id)),
  );
  return {
    ...result,
    items: result.items.map((r) => {
      const completedChapterIndices = parseCompletedIndices(String(r.completed_chapters_json));
      return {
        readerRef: readerRef(target.id, String(r.user_id)),
        avatarUrl: badges.get(String(r.user_id))?.avatarUrl ?? null,
        completedChapterIndices,
        totalMinutes: Math.floor(Number(r.reading_seconds) / 60),
        displayName: r.display_name,
        chapterIndex: r.sk,
        completed: completedChapterIndices.includes(Number(r.sk)),
        readingSeconds: r.reading_seconds,
      };
    }),
  };
}

async function sync(
  db: Db,
  uid: string,
  input: ReadingSyncInputV3 | MobileV3Request<"POST reading/time">,
) {
  const { bookSlug, readingTimeIntervals } = input;
  const before = await one(
    db,
    `SELECT enr.reading_seconds FROM reading_books b ${viewerJoin} WHERE b.slug=? AND ${readingInteractionSql()}`,
    [uid, bookSlug],
  );
  const current = "currentLocator" in input ? input.currentLocator : null;
  const furthest = "furthestLocator" in input ? input.furthestLocator : null;
  const result = domain(
    await syncReadingProgress(db, uid, {
      bookSlug,
      readingIntervals: readingTimeIntervals,
      timeOnly: !current,
      lastChapterIndex: furthest?.chapterIndex ?? 1,
      lastScrollParagraph: furthest?.paragraphIndex ?? 0,
      currentChapterIndex: current?.chapterIndex ?? 1,
      currentScrollParagraph: current?.paragraphIndex ?? 0,
      currentScrollRatio: current?.scrollRatio ?? 0,
      completedChapterIndices: "chapterCompletions" in input ? input.chapterCompletions : [],
    }),
  );
  const base = {
    bookSlug,
    creditedSeconds: Math.max(0, result.readingSeconds - Number(before?.["reading_seconds"] ?? 0)),
  };
  if (!current || !furthest) return base;
  return {
    ...base,
    currentLocator: {
      ...current,
      chapterIndex: result.currentChapterIndex,
      paragraphIndex: result.currentScrollParagraph,
      scrollRatio: result.currentScrollRatio,
    },
    furthestLocator:
      furthest.chapterIndex === result.lastChapterIndex
        ? furthest
        : {
            chapterIndex: result.lastChapterIndex,
            paragraphIndex: result.lastScrollParagraph,
            offsetUtf16: 0,
          },
    chapterCompletions: result.completedChapterIndices,
    revision: Date.parse(result.updatedAt),
  };
}

async function bubbles(db: Db, uid: string, input: MobileV3Request<"GET reading/bubbles">) {
  const { bubbles } = domain(await listMarginBubbles(db, uid, input));
  const target = await one(
    db,
    `SELECT c.id,b.id AS book_id FROM reading_chapters c JOIN reading_books b ON b.id=c.book_id ${viewerJoin} WHERE b.slug=? AND c.chapter_index=? AND ${readingInteractionSql()}`,
    [uid, input.bookSlug, input.chapterIndex],
  );
  if (!target) missing();
  const rows = new Map<
    string,
    {
      noteText: string;
      displayName: string;
      authorSlug: string | null;
      parentRef: string | null;
      visibility: string;
      paragraphIndex: number;
      charOffsetStart: number;
      charOffsetEnd: number;
      quoteExact: string;
      quotePrefix: string;
      quoteSuffix: string;
      authorAvatarUrl: string | null;
      isMine: boolean;
      viewerLiked: boolean;
      likeCount: number;
      rootRef: string;
      cleverCount: number;
      agreeCount: number;
      revision: number;
    }
  >();
  for (const b of bubbles) {
    const anchor = {
      visibility: b.visibility,
      paragraphIndex: b.anchor.paragraphIndex,
      charOffsetStart: b.anchor.start,
      charOffsetEnd: b.anchor.end,
      quoteExact: b.anchor.exact,
      quotePrefix: b.anchor.prefix,
      quoteSuffix: b.anchor.suffix,
    };
    rows.set(b.bubbleRef, {
      ...anchor,
      noteText: b.noteText,
      authorSlug: b.authorSlug,
      displayName: b.displayName,
      parentRef: null,
      rootRef: b.bubbleRef,
      isMine: b.isMine,
      authorAvatarUrl: b.publicProfile?.avatarUrl ?? null,
      likeCount: b.reactions.agreeCount,
      viewerLiked: b.reactions.myAgree,
      cleverCount: b.reactions.cleverCount,
      agreeCount: b.reactions.agreeCount,
      revision: b.isWithdrawnPlaceholder ? 2 : 1,
    });
    for (const reply of b.replies)
      rows.set(reply.replyRef, {
        ...anchor,
        noteText: reply.contentText,
        authorSlug: reply.authorSlug,
        displayName: reply.displayName,
        parentRef: reply.parentReplyRef ?? b.bubbleRef,
        rootRef: b.bubbleRef,
        authorAvatarUrl: reply.publicProfile?.avatarUrl ?? null,
        isMine: reply.isMine,
        likeCount: 0,
        viewerLiked: false,
        cleverCount: 0,
        agreeCount: 0,
        revision: 1,
      });
  }
  // Only hydrate IDs returned by the domain's privacy-filtered projection.
  const ids = JSON.stringify([...rows.keys()]);
  const timestamps = await db.execute({
    sql: `WITH visible AS (SELECT value AS id FROM json_each(?) WHERE EXISTS (
 SELECT 1 FROM reading_books b ${viewerJoin} WHERE b.id=? AND ${readingInteractionSql()}))
 SELECT m.id,m.created_at,m.user_id FROM visible v JOIN margin_bubbles m ON m.id=v.id
 UNION ALL SELECT r.id,r.created_at,r.user_id FROM visible v JOIN margin_bubble_replies r ON r.id=v.id ORDER BY 2,1`,
    args: [ids, uid, String(target["book_id"])],
  });
  const items = timestamps.rows
    .map((r) => ({
      bubbleRef: String(r["id"]),
      targetType: "book_chapter",
      targetRef: target["id"],
      readerRef: readerRef(String(target["book_id"]), String(r["user_id"])),
      createdAt: String(r["created_at"]),
      ...rows.get(String(r["id"])),
    }))
    .filter((r) => !input.readerRef || r.readerRef === input.readerRef);
  const { cursor, limit = 40 } = input;
  const remaining = items.filter(
    (r) =>
      !cursor ||
      r.createdAt > String(cursor.sortKey) ||
      (r.createdAt === cursor.sortKey && r.bubbleRef > cursor.id),
  );
  const last = remaining[limit - 1];
  return {
    items: remaining.slice(0, limit),
    nextCursor:
      remaining.length > limit && last ? { id: last.bubbleRef, sortKey: last.createdAt } : null,
  };
}

async function bookmark(db: Db, uid: string, input: MobileV3Request<"POST reading/bookmarks">) {
  const { bookSlug, locator, desiredState } = input;
  const target = await findReaderBook(db, bookSlug, uid);
  if (!target?.canRead) missing();
  const prior = await one(
    db,
    `SELECT bm.id FROM reading_bookmarks bm JOIN reading_chapters c ON c.id=bm.chapter_id WHERE bm.book_id=? AND bm.user_id=? AND c.chapter_index=? AND bm.paragraph_index=?`,
    [target.id, uid, locator.chapterIndex, locator.paragraphIndex],
  );
  if (prior && !desiredState)
    domain(await deleteBookBookmark(db, uid, bookSlug, String(prior["id"])));
  if (!prior && desiredState)
    domain(
      await upsertBookBookmark(db, uid, bookSlug, {
        chapterIndex: locator.chapterIndex,
        paragraphIndex: locator.paragraphIndex,
        charOffset: locator.offsetUtf16,
      }),
    );
  return { bookmarked: desiredState };
}

type Save = MobileV3Request<"POST reading/essays/save">;
function escapeText(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
function render(blocks: Save["blocks"]) {
  return blocks
    .map((b) => {
      const tag = b.kind === "quote" ? "blockquote" : "p";
      return "<" + tag + ">" + escapeText(b.text) + "</" + tag + ">";
    })
    .join("");
}
function quoted(blocks: Save["blocks"]) {
  return blocks.reduce(
    (total, b) => total + (b.kind === "quote" ? Array.from(b.text).length : 0),
    0,
  );
}
function essayHeader(row: Row) {
  return {
    essayRef: row.rid,
    title: row.title,
    visibility: row.visibility,
    authorSlug: row.author_slug,
    hasSpoilerWarning: !!row.has_spoiler_warning,
    updatedAt: row.sk,
    revision: Date.parse(String(row.sk)),
  };
}
const essaysSql = `SELECT a.claimed_by_user_id AS owner,a.display_name AS author_name,e.content_html,e.content_doc_json,e.id AS rid,e.updated_at AS sk,e.title,e.visibility,e.has_spoiler_warning,a.slug AS author_slug`;
const essaySource = `FROM reading_essays e JOIN authors a ON a.id=e.author_id JOIN reading_books b ON b.id=e.book_id ${viewerJoin}
 WHERE ${readingOverviewSql()} AND (e.visibility='public' OR (e.visibility='members_only' AND viewer.status='active' AND viewer.is_active=1))`;
// 0016 has no private visibility in reading_essays. Keep a single owner-scoped
// draft per book and pen outside Web publication, search and member feeds.
// Bind the draft to the base publication revision to prevent lost Web edits.
const draftPrefix = "mobile.essay-draft.";
const draftSource = `FROM site_settings s
 JOIN reading_books b ON b.id=json_extract(s.value_json,'$.bookId')
 JOIN authors a ON a.id=json_extract(s.value_json,'$.authorId') AND a.claimed_by_user_id=s.updated_by_id
 ${viewerJoin} WHERE s.updated_by_id=viewer.id AND ${readingOverviewSql()}`;
function draftScope(uid: string) {
  return draftPrefix + opaqueAccountScope(uid) + ".";
}
function essayText(blocks: Save["blocks"]) {
  const body = blocks.map((block) => block.text).join("\n");
  return {
    body,
    excerpt: Array.from(body).slice(0, 100).join(""),
    quoteCountChars: quoted(blocks),
  };
}
async function essays(db: Db, uid: string | null, input: MobileV3Request<"GET reading/essays">) {
  const args: SqlArgs = [uid, input.bookSlug];
  let sql = `${essaysSql} ${essaySource} AND b.slug=?`;
  if (uid) {
    sql += ` UNION ALL SELECT a.claimed_by_user_id,a.display_name,NULL,json_extract(s.value_json,'$.doc'),json_extract(s.value_json,'$.ref'),s.updated_at,
 json_extract(s.value_json,'$.doc.title'),'draft',json_extract(s.value_json,'$.doc.hasSpoilerWarning'),a.slug
 ${draftSource} AND s.key GLOB ? AND b.slug=?`;
    args.push(uid, draftScope(uid) + "*", input.bookSlug);
  }
  const result = await page(db, input, sql, args, (r) => r, true);
  const badges = await loadPublicAccountBadges(
    db,
    result.items.map((r) => (r.owner ? String(r.owner) : null)),
  );
  return {
    ...result,
    items: result.items.map((row) => {
      const blocks =
        row.visibility === "draft"
          ? readingEssaySchema.parse(JSON.parse(String(row.content_doc_json))).blocks
          : essayBlocks(row);
      return {
        ...essayHeader(row),
        ...essayText(blocks),
        authorName: String(row.author_name),
        authorAvatarUrl: badges.get(String(row.owner))?.avatarUrl ?? null,
      };
    }),
  };
}
async function detail(db: Db, uid: string | null, ref: string) {
  if (ref.startsWith("draft-")) {
    if (!uid) missing();
    const draft = await one(
      db,
      `SELECT s.value_json,s.updated_at,b.id AS book_ref,a.display_name AS author_name ${draftSource} AND s.key=?`,
      [uid, draftScope(uid) + ref],
    );
    if (!draft) missing();
    const doc = readingEssaySchema.parse(JSON.parse(String(draft["value_json"])).doc);
    return {
      ...doc,
      ...essayText(doc.blocks),
      authorName: String(draft["author_name"]),
      authorAvatarUrl: (await loadPublicAccountBadges(db, [uid])).get(uid)?.avatarUrl ?? null,
      bookRef: draft["book_ref"],
      essayRef: ref,
      updatedAt: draft["updated_at"],
      revision: Date.parse(String(draft["updated_at"])),
    };
  }
  const row = await one(db, `${essaysSql},b.id AS book_ref ${essaySource} AND e.id=?`, [uid, ref]);
  if (!row) missing();
  const blocks = essayBlocks(row);
  const owner = String(row["owner"] ?? "");
  return {
    ...essayHeader(row),
    ...essayText(blocks),
    authorName: String(row["author_name"]),
    authorAvatarUrl: (await loadPublicAccountBadges(db, [owner])).get(owner)?.avatarUrl ?? null,
    bookRef: row["book_ref"],
    blocks,
    quotedOriginalWordsCount: quoted(blocks),
  };
}
function essayBlocks(row: Row) {
  const html = sanitizeReadingEssayHtml(String(row["content_html"]));
  // Old Web essays may contain rich markup instead of native blocks.
  let blocks: Save["blocks"] = [];
  try {
    const parsed = readingEssaySchema.safeParse(JSON.parse(String(row["content_doc_json"])));
    if (parsed.success && sanitizeReadingEssayHtml(render(parsed.data.blocks)) === html)
      blocks = parsed.data.blocks;
  } catch {
    /* Fall through to the sanitized Web projection. */
  }
  if (!blocks.length) {
    let depth = 0;
    for (const token of html.split(/(<[^>]*>)/g)) {
      if (/^<blockquote\b/i.test(token)) depth++;
      else if (/^<\/blockquote/i.test(token)) depth--;
      else if (token && !token.startsWith("<"))
        blocks.push({ kind: depth > 0 ? "quote" : "paragraph", text: decodeHtmlEntities(token) });
    }
    if (!blocks.length) blocks.push({ kind: "paragraph", text: "" });
  }
  return blocks;
}
async function save(db: Db, uid: string, input: Save) {
  const book = await findReaderBook(db, input.bookSlug, uid);
  if (!book) missing();
  const draftRef = "draft-" + sha256Hex(JSON.stringify([uid, book.id, input.authorSlug]));
  const draftKey = draftScope(uid) + draftRef;
  const fromDraft = input.essayRef === draftRef;
  let essayId = input.essayRef ?? null;
  let expected = input.expectedRevision;
  if (fromDraft || input.visibility === "draft") {
    const draft = await one(
      db,
      `SELECT updated_at,json_extract(value_json,'$.base') AS base,
              json_extract(value_json,'$.essayId') AS essay_id
         FROM site_settings WHERE key=? AND updated_by_id=?`,
      [draftKey, uid],
    );
    if (fromDraft && !draft) missing();
    if (draft && !fromDraft) fail("revision_conflict", 409);
    if (draft) {
      revision(Date.parse(String(draft["updated_at"])), input.expectedRevision);
      expected = Number(draft["base"]);
      essayId = typeof draft["essay_id"] === "string" ? draft["essay_id"] : null;
    }
  }
  const { rows } = await db.execute({
    sql: `SELECT e.id,e.updated_at FROM reading_essays e JOIN authors a ON a.id=e.author_id
          WHERE e.book_id=? AND a.slug=? AND a.claimed_by_user_id=? AND (? IS NULL OR e.id=?)
          ORDER BY e.updated_at DESC,e.id DESC LIMIT 2`,
    args: [book.id, input.authorSlug, uid, essayId, essayId],
  });
  const prior = rows[0];
  // Older drafts only recorded a base revision. Never guess between two possible targets.
  if (essayId && !prior) fail("revision_conflict", 409);
  if (!essayId && prior && (!fromDraft || !expected || rows.length > 1))
    fail("revision_conflict", 409);
  const previous = prior ? Date.parse(String(prior["updated_at"])) : 0;
  revision(previous, expected);
  const now = new Date(Math.max(Date.now(), input.expectedRevision + 1, previous + 1));
  const { title, blocks, visibility, hasSpoilerWarning, authorSlug, bookSlug } = input;
  const quotedOriginalWordsCount = Math.max(input.quotedOriginalWordsCount, quoted(blocks));
  const doc = {
    title,
    blocks,
    visibility,
    hasSpoilerWarning,
    authorSlug,
    quotedOriginalWordsCount,
  };
  if (visibility === "draft") {
    const pen = await one(db, "SELECT id FROM authors WHERE slug=? AND claimed_by_user_id=?", [
      authorSlug,
      uid,
    ]);
    if (!pen) fail("forbidden", 403);
    const budget = await enforceActionRateLimit(db, {
      scopeKey: "reading_essay:" + uid,
      actionType: "reading_essay",
      limit: 30,
      windowMs: 600000,
    });
    if (!budget.allowed)
      throw new Failure("rate_limited", 429, undefined, budget.retryAfterSeconds);
    const value = JSON.stringify({
      doc,
      bookId: book.id,
      authorId: pen["id"],
      base: previous,
      essayId: prior?.["id"] ?? null,
      ref: draftRef,
    });
    await db.execute({
      sql: `INSERT INTO site_settings(key,value_json,updated_by_id,updated_at) VALUES(?,?,?,?)
 ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at WHERE updated_by_id=excluded.updated_by_id`,
      args: [draftKey, value, uid, now.toISOString()],
    });
    return { id: draftRef, revision: now.getTime() };
  }
  const result = domain(
    await upsertReadingEssay(
      db,
      uid,
      {
        ...doc,
        bookSlug,
        visibility,
        contentDocJson: JSON.stringify(doc),
        contentHtml: render(blocks),
        maxSpoilerChapterIndex: null,
      },
      now,
      prior ? { essayId: String(prior["id"]), revision: String(prior["updated_at"]) } : null,
    ),
  );
  if (fromDraft)
    await db.execute({
      sql: "DELETE FROM site_settings WHERE key=? AND updated_by_id=?",
      args: [draftKey, uid],
    });
  return { id: result.essayRef, revision: now.getTime() };
}

async function dispatch(db: Db, op: Operation, device: Device | null, request: Request) {
  const viewer = device?.actor.id ?? null;
  const { id, input } = op;
  switch (id) {
    case "POST auth/login":
    case "POST auth/register":
    case "POST auth/change-password":
    case "POST auth/reset-password":
      return authenticate(db, id, input, device, request);
    case "GET reading/media":
      return media(db, device, input, request);
    case "GET reading/lobby":
      return page(
        db,
        input,
        `SELECT b.created_at AS sk,b.id AS rid,${summaryColumns} FROM reading_books b ${viewerJoin} WHERE ${readingPublicSql()} ${input.status ? "AND b.status=?" : ""}`,
        [WITHDRAWN_BUBBLE_PLACEHOLDER, viewer, ...(input.status ? [input.status] : [])],
        summary,
        true,
      );
    case "GET reading/overview":
      return overview(db, viewer, input);
    case "GET reading/essays":
      return essays(db, viewer, input);
    case "GET reading/essays/detail":
      return detail(db, viewer, input.essayRef);
  }
  if (!device) fail("unauthorized", 401);
  const uid = device.actor.id;
  const current = String(device.device["id"]);
  switch (id) {
    case "GET session/me":
      return { ...me(device), ...(await profile(db, uid)) };
    case "GET session/devices":
      return page(
        db,
        input,
        `SELECT id AS rid,created_at AS sk,device_label,device_platform,app_version,last_seen_at,expires_at FROM sessions WHERE user_id=? AND session_kind='device' AND expires_at>?`,
        [uid, new Date().toISOString()],
        (r) => ({
          ...metadata(r),
          sessionRef: r.rid,
          isCurrent: r.rid === current,
          lastSeenAt: r.last_seen_at,
          expiresAt: r.expires_at,
        }),
        true,
      );
    case "POST session/renew": {
      const { deviceLabel, devicePlatform, appVersion } = input;
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
      const updated = await db.execute({
        sql: "UPDATE sessions SET device_label=?,device_platform=?,app_version=?,expires_at=? WHERE id=? AND user_id=? AND session_kind='device' AND expires_at>?",
        args: [
          deviceLabel,
          devicePlatform,
          appVersion,
          expiresAt,
          current,
          uid,
          new Date().toISOString(),
        ],
      });
      if (!updated.rowsAffected) fail("session_expired", 401);
      return {
        ...me(device),
        expiresAt,
        deviceLabel,
        devicePlatform,
        appVersion,
        tokenType: "Bearer",
        token: device.token,
      };
    }
    case "POST session/revoke": {
      const ref = input.sessionRef;
      const revoked = await db.execute({
        sql: "DELETE FROM sessions WHERE id=? AND user_id=? AND session_kind='device'",
        args: [ref, uid],
      });
      if (!revoked.rowsAffected) missing();
      return { revoked: true };
    }
    case "GET profile/get":
      return profile(db, uid);
    case "PATCH profile/update":
      return profile(db, uid, input);
    case "PUT profile/avatar":
      domain(await updateAccountAvatar(db, uid, input.bytes, input.expectedRevision));
      return profile(db, uid);
    case "POST reading/enroll": {
      domain(await enrollReadingBook(db, uid, { bookSlug: input.bookSlug, authorSlug: null }));
      const target = await findReaderBook(db, input.bookSlug, uid);
      if (!target?.canInteract) missing();
      await invalidateReading(db, input.bookSlug);
      return { bookRef: target.id, bookSlug: input.bookSlug, enrolled: true };
    }
    case "POST reading/status":
      return status(db, device, input);
    case "POST reading/book":
      return book(db, uid, input);
    case "GET reading/matrix":
      return matrix(db, uid, input);
    case "GET reading/bubbles":
      return bubbles(db, uid, input);
    case "POST reading/bubbles/create": {
      // Native manifests expose chapter numbers, while existing Web anchors
      // use chapter IDs. Resolve a slug:index reference before the domain gate.
      const pair = /^([a-z0-9-]+):([1-9][0-9]*)$/.exec(input.targetRef);
      let targetRef = input.targetRef;
      if (pair) {
        const chapter = await one(
          db,
          `SELECT c.id FROM reading_chapters c JOIN reading_books b ON b.id=c.book_id ${viewerJoin} WHERE b.slug=? AND c.chapter_index=? AND ${readingInteractionSql()}`,
          [uid, pair[1]!, Number(pair[2])],
        );
        if (!chapter) missing();
        targetRef = String(chapter["id"]);
      }
      const result = domain(await createMarginBubble(db, uid, { ...input, targetRef }));
      const parent = await one(
        db,
        `SELECT b.slug FROM reading_chapters c JOIN reading_books b ON b.id=c.book_id WHERE c.id=? AND ${readingLiveSql}`,
        [targetRef],
      );
      if (!parent) missing();
      await invalidateReading(db, String(parent["slug"]));
      return { id: result.bubbleRef, revision: 1 };
    }
    case "POST reading/bubbles/withdraw":
    case "POST reading/bubbles/reply":
    case "POST reading/bubbles/react": {
      const root = await one(
        db,
        `SELECT m.id,m.note_text,b.slug FROM margin_bubbles m JOIN reading_chapters c ON c.id=m.target_id JOIN reading_books b ON b.id=c.book_id ${viewerJoin}
 WHERE m.id=? AND m.target_type='book_chapter' AND (m.visibility='co_reading_shared' OR m.user_id=viewer.id) AND ${readingInteractionSql()}`,
        [uid, input.bubbleRef],
      );
      if (!root) missing();
      // Queue in the same transaction as the mutation and receipt. A failed write rolls both back.
      await invalidateReading(db, String(root["slug"]));
      if (id === "POST reading/bubbles/withdraw") {
        revision(
          root["note_text"] === WITHDRAWN_BUBBLE_PLACEHOLDER ? 2 : 1,
          input.expectedRevision,
        );
        domain(await withdrawMarginBubble(db, uid, input.bubbleRef));
        return { id: input.bubbleRef, revision: 2 };
      }
      if (id === "POST reading/bubbles/reply") {
        const result = domain(await addMarginBubbleReply(db, uid, input.bubbleRef, input.noteText));
        return { id: result.replyRef, revision: 1 };
      }
      const result = domain(
        await toggleMarginBubbleReaction(db, uid, {
          bubbleRef: input.bubbleRef,
          kind: input.kind,
          action: input.desiredState ? "add" : "remove",
        }),
      );
      return {
        active: result.active,
        count: input.kind === "clever" ? result.cleverCount : result.agreeCount,
      };
    }
    case "POST reading/essays/save": {
      const saved = await save(db, uid, input);
      await invalidateReading(db, input.bookSlug);
      return saved;
    }
    case "POST reading/sync":
    case "POST reading/time":
      return sync(db, uid, input);
    case "POST reading/bookmarks":
      return bookmark(db, uid, input);
    case "GET reading/bookmarks":
      return page(
        db,
        input,
        `SELECT bm.id AS rid,bm.created_at AS sk,c.chapter_index,bm.paragraph_index,bm.char_offset FROM reading_bookmarks bm JOIN reading_chapters c ON c.id=bm.chapter_id AND c.book_id=bm.book_id JOIN reading_books b ON b.id=c.book_id ${viewerJoin} WHERE b.slug=? AND bm.user_id=viewer.id AND ${readingBodySql()}`,
        [uid, input.bookSlug],
        (r) => ({
          bookmarkRef: r.rid,
          createdAt: r.sk,
          locator: {
            chapterIndex: r.chapter_index,
            paragraphIndex: r.paragraph_index,
            offsetUtf16: r.char_offset,
          },
        }),
        true,
      );
  }
}
