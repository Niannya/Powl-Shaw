"use server";

import { cookies } from "next/headers";
import { siteSettingSchemas, type ActionResult } from "@powlshaw/contracts";
import { getSessionActor, SESSION_COOKIE } from "@/server/auth/session";
import { hasGrant } from "@/server/auth/management";
import { getDatabase } from "@/server/db";

const ABOUT_CHARTER_MAX_CHARS = 50_000;

export async function saveAboutCharterAction(
  markdown: string,
): Promise<ActionResult<{ readonly markdown: string }>> {
  try {
    const cookieStore = await cookies();
    const rawToken = cookieStore.get(SESSION_COOKIE)?.value;
    const token = typeof rawToken === "string" && rawToken.length > 0 ? rawToken : null;

    const handle = await getDatabase();
    const actor = await getSessionActor(handle.client, token);
    if (!actor || !(await hasGrant((await getDatabase()).client, actor.id, "content"))) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          message: "需要管理员或内容管理权限",
        },
      };
    }

    const parsed = siteSettingSchemas["about.charter_md"].safeParse(markdown);
    if (!parsed.success || parsed.data.length > ABOUT_CHARTER_MAX_CHARS) {
      return {
        ok: false,
        error: {
          code: "invalid_input",
          message: "正文内容须为字符串且不超过 50000 字",
          fieldErrors: {
            markdown: ["正文内容须为字符串且不超过 50000 字"],
          },
        },
      };
    }

    const now = new Date().toISOString();
    await handle.client.execute({
      sql: `INSERT INTO site_settings (key, value_json, updated_by_id, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(key) DO UPDATE
              SET value_json = excluded.value_json,
                  updated_by_id = excluded.updated_by_id,
                  updated_at = excluded.updated_at`,
      args: ["about.charter_md", JSON.stringify(parsed.data), actor.id, now],
    });

    try {
      const nextCache = await import("next/cache");
      nextCache.revalidateTag("about", { expire: 0 });
    } catch {
      // Ignore revalidateTag failures outside request cache scope; DB write already succeeded.
    }

    return {
      ok: true,
      data: { markdown: parsed.data },
    };
  } catch {
    return {
      ok: false,
      error: {
        code: "server_error",
        message: "配置写入失败，请稍后重试",
      },
    };
  }
}
