"use server";

import { hasGrant } from "../auth/management.ts";

/**
 * P3 — 01 §5.1 / 09 §2.1–2.2 / D66 / D69 门廊与首页配置写动作。
 *
 * 三个管理写入口（门廊短句池 + 音轨、全站文案覆写、公告正文）全部遵循 V6 红线：
 * - 每次调用都直连数据库验 `getSessionActor`（`ps_session` Cookie），只信任
 *   `admin` / `curator`，绝不读取 `x-ps-internal-user`（I-03）；
 * - 失败一律返回 `ActionResult` 的 `{ ok: false, error }`，绝不向调用方抛出原始
 *   数据库异常或暴露校验细节之外的内部信息；
 * - 写入成功后再 `revalidateTag(tag, { expire: 0 })`（`prologue` / `site-copy` /
 *   `home`），缓存失效失败不回滚已提交内容；
 * - 公告正文与长文详情经 `sanitize-html` 双重清理：Markdown 轻量段落化 →
 *   标签/属性/协议白名单，`<script>`、事件属性、`javascript:` 全部丢弃；
 * - 作者身份静默记录为 `bulletins.author_user_id`，任何返回 DTO 都不含它。
 */

import { randomUUID } from "node:crypto";

import type {
  ActionResult,
  CopyOverridesMap,
  SiteSettingKey,
  SiteSettingValue,
} from "@powlshaw/contracts";
import {
  COPY_OVERRIDE_KEYS,
  copyOverridesSchema,
  prologueAudioAssetKeySchema,
  siteSettingSchemas,
  upsertBulletinInputSchema,
} from "@powlshaw/contracts";
import sanitizeHtml from "sanitize-html";

import { withWriteTransaction } from "../auth/identity.ts";
import { getSessionActor, SESSION_COOKIE, type SessionActor } from "../auth/session.ts";
import { getDatabase } from "../db/index.ts";
import type { LibsqlClient } from "../db/index.ts";

export interface PrologueSettingsInput {
  readonly epigraphs: readonly string[];
  readonly audioAssetKey: string | null;
}

export interface PrologueSettingsData {
  readonly epigraphs: readonly string[];
  readonly audioAssetKey: string | null;
}

export interface SaveBulletinInput {
  readonly id?: string;
  readonly bodyMarkdown: string;
  readonly detailMarkdown?: string | null;
  readonly isPinned: boolean;
  readonly publishedAt?: string | null;
}

export interface SavedBulletinData {
  readonly id: string;
  readonly bodyHtml: string;
  readonly detailHtml: string | null;
  readonly isPinned: boolean;
  readonly publishedAt: string;
}

interface ActionFailure {
  readonly ok: false;
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly fieldErrors?: Readonly<Record<string, readonly string[]>>;
  };
}

type ActorContext = { readonly ok: true; readonly actor: SessionActor } | ActionFailure;

type SiteConfigCacheTag = "prologue" | "site-copy" | "home";

type SqlExecutor = Pick<LibsqlClient, "execute">;

function fail(
  code: string,
  message: string,
  fieldErrors?: Readonly<Record<string, readonly string[]>>,
): ActionFailure {
  if (fieldErrors === undefined) return { ok: false, error: { code, message } };
  return { ok: false, error: { code, message, fieldErrors } };
}

function ok<T>(data: T): ActionResult<T> {
  return { ok: true, data };
}

/**
 * 管理写动作统一外壳：取库 → 验管理员/策展人 → 执行；任何异常收敛为
 * `server_error`，避免把原始 SQL / 连接串信息带出去。
 */
async function runStaffAction<T>(
  work: (client: LibsqlClient, actor: SessionActor) => Promise<ActionResult<T>>,
): Promise<ActionResult<T>> {
  try {
    const { client } = await getDatabase();
    const context = await resolveStaffActor(client);
    if (!context.ok) return context;
    return await work(client, context.actor);
  } catch {
    return fail("server_error", "配置写入失败，请稍后重试");
  }
}

async function resolveStaffActor(client: LibsqlClient): Promise<ActorContext> {
  let token: string | null = null;
  try {
    const { cookies } = await import("next/headers");
    const store = await cookies();
    const raw: string | undefined = store.get(SESSION_COOKIE)?.value;
    token = typeof raw === "string" && raw.length > 0 ? raw : null;
  } catch {
    token = null;
  }
  const actor = await getSessionActor(client, token);
  if (actor === null || !(await hasGrant(client, actor.id, "content"))) {
    return fail("forbidden", "需要管理员或策展人权限");
  }
  return { ok: true, actor };
}

interface PoolResult {
  readonly ok: true;
  readonly pool: string[];
}

interface PoolFailure {
  readonly ok: false;
  readonly messages: string[];
}

/** 1–200 句、去空白后非空、互不重复、单句 ≤ 120 码点。 */
function normalizeEpigraphPool(value: unknown): PoolResult | PoolFailure {
  if (!Array.isArray(value)) return { ok: false, messages: ["短句池必须是字符串数组"] };
  if (value.length < 1 || value.length > 200) {
    return { ok: false, messages: ["短句池需包含 1–200 句"] };
  }
  const messages: string[] = [];
  const pool: string[] = [];
  const seen = new Set<string>();
  value.forEach((entry, index) => {
    if (typeof entry !== "string") {
      messages.push(`第 ${index + 1} 句不是字符串`);
      return;
    }
    const trimmed = entry.trim();
    if (trimmed.length === 0) {
      messages.push(`第 ${index + 1} 句为空`);
      return;
    }
    if (Array.from(trimmed).length > 120) {
      messages.push(`第 ${index + 1} 句超过 120 字`);
      return;
    }
    if (seen.has(trimmed)) {
      messages.push(`第 ${index + 1} 句重复`);
      return;
    }
    seen.add(trimmed);
    pool.push(trimmed);
  });
  if (messages.length > 0) return { ok: false, messages };
  return { ok: true, pool };
}

/**
 * 门廊配置：短句池 + 音轨。两键在同一写事务内 upsert，任何一个键失败都不落库。
 */
export async function savePrologueSettingsAction(
  input: PrologueSettingsInput,
): Promise<ActionResult<PrologueSettingsData>> {
  return runStaffAction(async (client, actor) => {
    const pool = normalizeEpigraphPool(input?.epigraphs);
    if (!pool.ok) {
      return fail("invalid_input", "门廊短句池校验失败", { epigraphs: pool.messages });
    }
    const registry = siteSettingSchemas["prologue.epigraph_pool"].safeParse(pool.pool);
    if (!registry.success) {
      return fail("invalid_input", "门廊短句池校验失败", {
        epigraphs: registry.error.issues.map((issue) => issue.message),
      });
    }
    const audio = prologueAudioAssetKeySchema.safeParse(input?.audioAssetKey);
    if (!audio.success) {
      return fail("invalid_input", "门廊音轨路径不合法", {
        audioAssetKey: audio.error.issues.map((issue) => issue.message),
      });
    }

    const now = new Date().toISOString();
    await withWriteTransaction(client, async (tx) => {
      await upsertSiteSetting(tx, "prologue.epigraph_pool", pool.pool, actor.id, now);
      await upsertSiteSetting(tx, "prologue.audio_asset_key", audio.data, actor.id, now);
    });
    await revalidateSiteConfigTags(["prologue", "site-copy"]);
    return ok({ epigraphs: pool.pool, audioAssetKey: audio.data });
  });
}

/**
 * 全站文案覆写：只接受 `site-copy-schema` 自动推导的点路径键，值 1–500 字；
 * 未知键、非普通对象、非字符串值一律 `invalid_input` 且不写库。
 */
export async function saveSiteCopyOverridesAction(
  overrides: CopyOverridesMap,
  baseline?: CopyOverridesMap,
): Promise<ActionResult<{ readonly overrides: CopyOverridesMap }>> {
  return runStaffAction(async (client, actor) => {
    const parsed = copyOverridesSchema.safeParse(overrides);
    if (!parsed.success) {
      return fail("invalid_input", "全站文案覆写校验失败", {
        overrides: parsed.error.issues.map((issue) => issue.message),
      });
    }
    const now = new Date().toISOString();
    if (baseline !== undefined && !copyOverridesSchema.safeParse(baseline).success) {
      return fail("invalid_input", "文案版本无效，请刷新后重试");
    }
    // Reconcile only the fields this editor changed inside the write transaction.
    const saved = await withWriteTransaction(client, async (tx) => {
      let next = parsed.data;
      if (baseline !== undefined) {
        const row = await tx.execute(
          "SELECT value_json FROM site_settings WHERE key='site.copy_overrides'",
        );
        const current = copyOverridesSchema.parse(
          JSON.parse(String(row.rows[0]?.["value_json"] ?? "{}")),
        );
        const merged = { ...current };
        for (const key of COPY_OVERRIDE_KEYS) {
          if (baseline[key] === parsed.data[key]) continue;
          if (baseline[key] !== current[key] && current[key] !== parsed.data[key]) return null;
          if (parsed.data[key] === undefined) delete merged[key];
          else merged[key] = parsed.data[key];
        }
        next = merged;
      }
      await upsertSiteSetting(tx, "site.copy_overrides", next, actor.id, now);
      return next;
    });
    if (!saved) return fail("version_conflict", "同一项文案已被修改，请保留草稿并刷新后重试");
    await revalidateSiteConfigTags(["site-copy"]);
    return ok({ overrides: saved });
  });
}

/**
 * 公告新增/更新。`bodyMarkdown` 1–500 字，`detailMarkdown` 可空（≤ 20000 字）；
 * 空详情归一化为 `detail_html = NULL`。更新不存在的 id 返回 `not_found`。
 */
export async function saveBulletinAction(
  input: SaveBulletinInput,
): Promise<ActionResult<SavedBulletinData>> {
  return runStaffAction(async (client, actor) => {
    const rawId: unknown = input?.id;
    let bulletinId: string | undefined;
    if (rawId !== undefined) {
      if (typeof rawId !== "string" || rawId.trim().length === 0) {
        return fail("invalid_input", "公告编号不合法", { id: ["公告编号不能为空"] });
      }
      bulletinId = rawId.trim();
    }

    const bodyMarkdown = typeof input?.bodyMarkdown === "string" ? input.bodyMarkdown.trim() : "";
    if (bodyMarkdown.length === 0) {
      return fail("invalid_input", "公告正文不能为空", { bodyMarkdown: ["公告正文不能为空"] });
    }
    const detailSource =
      typeof input?.detailMarkdown === "string" ? input.detailMarkdown.trim() : "";
    const detailMarkdown = detailSource.length > 0 ? detailSource : null;
    if (typeof input?.isPinned !== "boolean") {
      return fail("invalid_input", "置顶标记必须是布尔值", { isPinned: ["置顶标记必须是布尔值"] });
    }
    const publishedAt = parsePublishedAt(input?.publishedAt);
    if (!publishedAt.ok) {
      return fail("invalid_input", "公告发布时间不合法", {
        publishedAt: ["发布时间必须是可解析的 ISO 时间"],
      });
    }

    const parsed = upsertBulletinInputSchema.safeParse({
      ...(bulletinId === undefined ? {} : { bulletinId }),
      bodyMd: bodyMarkdown,
      ...(detailMarkdown === null ? {} : { detailMarkdown }),
      isPinned: input.isPinned,
    });
    if (!parsed.success) {
      return fail("invalid_input", "公告内容校验失败", toFieldErrors(parsed.error.issues));
    }

    const bodyHtml = sanitizeBulletinHtml(markdownLiteToHtml(bodyMarkdown));
    if (bodyHtml.length === 0) {
      return fail("invalid_input", "公告正文在清理后为空", {
        bodyMarkdown: ["公告正文在清理后为空"],
      });
    }
    const detailHtml =
      detailMarkdown === null ? null : sanitizeBulletinHtml(markdownLiteToHtml(detailMarkdown));

    const isPinned = input.isPinned;
    if (bulletinId !== undefined) {
      const updated = await client.execute({
        sql: `UPDATE bulletins
                 SET body_md = ?, body_html = ?, detail_markdown = ?, detail_html = ?,
                     author_user_id = ?, is_pinned = ?, published_at = COALESCE(?, published_at)
               WHERE id = ?`,
        args: [
          bodyMarkdown,
          bodyHtml,
          detailMarkdown,
          detailHtml,
          actor.id,
          isPinned ? 1 : 0,
          publishedAt.iso,
          bulletinId,
        ],
      });
      if (updated.rowsAffected !== 1) return fail("not_found", "公告不存在");
      const stored = await client.execute({
        sql: "SELECT published_at FROM bulletins WHERE id = ? LIMIT 1",
        args: [bulletinId],
      });
      const storedPublishedAt = stored.rows[0]?.["published_at"];
      await revalidateSiteConfigTags(["home"]);
      return ok({
        id: bulletinId,
        bodyHtml,
        detailHtml,
        isPinned,
        publishedAt:
          typeof storedPublishedAt === "string" ? storedPublishedAt : new Date().toISOString(),
      });
    }

    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const publishedAtIso = publishedAt.iso ?? createdAt;
    await client.execute({
      sql: `INSERT INTO bulletins
              (id, body_md, body_html, detail_markdown, detail_html, author_user_id,
               is_pinned, published_at, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        id,
        bodyMarkdown,
        bodyHtml,
        detailMarkdown,
        detailHtml,
        actor.id,
        isPinned ? 1 : 0,
        publishedAtIso,
        createdAt,
      ],
    });
    await revalidateSiteConfigTags(["home"]);
    return ok({ id, bodyHtml, detailHtml, isPinned, publishedAt: publishedAtIso });
  });
}

/** 删除公告；不存在的 id 返回 `not_found`，成功后失效首页缓存。 */
export async function deleteBulletinAction(
  id: string,
): Promise<ActionResult<{ readonly id: string }>> {
  return runStaffAction(async (client) => {
    const bulletinId = typeof id === "string" ? id.trim() : "";
    if (bulletinId.length === 0) {
      return fail("invalid_input", "公告编号不能为空", { id: ["公告编号不能为空"] });
    }
    const deleted = await client.execute({
      sql: "DELETE FROM bulletins WHERE id = ?",
      args: [bulletinId],
    });
    if (deleted.rowsAffected !== 1) return fail("not_found", "公告不存在");
    await revalidateSiteConfigTags(["home"]);
    return ok({ id: bulletinId });
  });
}

async function upsertSiteSetting<K extends SiteSettingKey>(
  executor: SqlExecutor,
  key: K,
  value: SiteSettingValue<K>,
  actorId: string,
  updatedAt: string,
): Promise<void> {
  await executor.execute({
    sql: `INSERT INTO site_settings (key, value_json, updated_by_id, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(key) DO UPDATE
            SET value_json = excluded.value_json,
                updated_by_id = excluded.updated_by_id,
                updated_at = excluded.updated_at`,
    args: [key, JSON.stringify(value), actorId, updatedAt],
  });
}

/**
 * 缓存失效：Server Action 无 `after()` 上下文，失败只静默跳过；内容已提交，
 * 过期由下一次写或 cron drain 兜底。
 */
async function revalidateSiteConfigTags(tags: readonly SiteConfigCacheTag[]): Promise<void> {
  let nextCache: typeof import("next/cache");
  try {
    nextCache = await import("next/cache");
  } catch {
    return;
  }
  for (const tag of tags) {
    try {
      nextCache.revalidateTag(tag, { expire: 0 });
    } catch {
      // 在无缓存作用域（如单测）调用时忽略：数据已经落库。
    }
  }
}

function toFieldErrors(
  issues: readonly { readonly path?: readonly PropertyKey[]; readonly message: string }[],
): Record<string, string[]> {
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of issues) {
    const path = issue.path ?? [];
    const key = path.length > 0 ? path.map((segment) => String(segment)).join(".") : "input";
    const list = fieldErrors[key];
    if (list) list.push(issue.message);
    else fieldErrors[key] = [issue.message];
  }
  return fieldErrors;
}

interface PublishedAtResult {
  readonly ok: true;
  readonly iso: string | null;
}

function parsePublishedAt(value: unknown): PublishedAtResult | { readonly ok: false } {
  if (value === undefined || value === null) return { ok: true, iso: null };
  if (typeof value !== "string" || value.trim().length === 0) return { ok: false };
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return { ok: false };
  return { ok: true, iso: new Date(time).toISOString() };
}

const BULLETIN_BLOCK_HTML_PATTERN =
  /<(?:p|div|blockquote|ul|ol|li|h[1-6]|pre|table|figure|hr|section|article)\b/i;

/**
 * 轻量 Markdown：不引入渲染依赖，纯文本按空行分 `<p>`、单换行转 `<br>`；
 * 已带块级 HTML 的输入原样交给白名单清理。所有输出都会被再次 sanitize。
 */
function markdownLiteToHtml(markdown: string): string {
  const normalized = markdown.replace(/\r\n?/g, "\n").trim();
  if (normalized.length === 0) return "";
  if (BULLETIN_BLOCK_HTML_PATTERN.test(normalized)) return normalized;
  return normalized
    .split(/\n{2,}/)
    .map((block) => {
      const lines = block
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      return `<p>${lines.join("<br>")}</p>`;
    })
    .join("");
}

const BULLETIN_ALLOWED_TAGS: readonly string[] = [
  "a",
  "blockquote",
  "br",
  "code",
  "del",
  "em",
  "h3",
  "h4",
  "hr",
  "ins",
  "li",
  "mark",
  "ol",
  "p",
  "pre",
  "strong",
  "ul",
];

const BULLETIN_SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [...BULLETIN_ALLOWED_TAGS],
  allowedAttributes: { a: ["href", "rel"] },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesAppliedToAttributes: ["href"],
  allowProtocolRelative: false,
  enforceHtmlBoundary: true,
  disallowedTagsMode: "discard",
  transformTags: {
    a: (tagName, attribs) => {
      const href = typeof attribs["href"] === "string" ? attribs["href"].trim() : "";
      const safeHref = /^https?:\/\//i.test(href) || /^mailto:/i.test(href) || href.startsWith("#");
      const out: sanitizeHtml.Attributes = {};
      if (safeHref) out["href"] = href;
      out["rel"] = "noopener noreferrer nofollow";
      return { tagName, attribs: out };
    },
  },
};

/** 公告 HTML 白名单清理（`<script>`/事件属性/`javascript:` 一律丢弃）。 */
function sanitizeBulletinHtml(html: string): string {
  return sanitizeHtml(html, BULLETIN_SANITIZE_OPTIONS).trim();
}
