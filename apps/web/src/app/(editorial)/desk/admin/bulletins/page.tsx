import { DeskNavigation } from "@/app/(editorial)/desk/DeskNavigation";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { siteSettingSchemas } from "@powlshaw/contracts";
import { requireDeskActor } from "@/app/(editorial)/desk/_data";
import {
  AdminBulletinsClient,
  type AdminBulletinItem,
} from "@/components/desk/AdminBulletinsClient";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { hasGrant } from "@/server/auth/management";
import { getDatabase } from "@/server/db";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const copy = await getResolvedSiteCopyCached();
  return {
    title: copy.desk.admin.bulletinsAndCharterHeading,
    robots: { index: false, follow: false },
  };
}

function str(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

function nullableStr(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function boolFromInt(row: Record<string, unknown>, key: string): boolean {
  const value = row[key];
  return Number(value ?? 0) === 1;
}

export default async function DeskAdminBulletinsPage() {
  const actor = await requireDeskActor("/desk/admin/bulletins");
  if (!(await hasGrant((await getDatabase()).client, actor.id, "content"))) {
    redirect("/home");
  }

  const handle = await getDatabase();
  const [bulletinsRes, charterRes] = await Promise.all([
    handle.client.execute({
      sql: `SELECT id, body_md, body_html, detail_markdown, detail_html,
                   is_pinned, published_at, created_at
              FROM bulletins
             ORDER BY is_pinned DESC, published_at DESC, id DESC`,
      args: [],
    }),
    handle.client.execute({
      sql: "SELECT value_json FROM site_settings WHERE key = ? LIMIT 1",
      args: ["about.charter_md"],
    }),
  ]);

  const initialBulletins: AdminBulletinItem[] = bulletinsRes.rows.map((row) => ({
    id: str(row, "id"),
    bodyMd: str(row, "body_md"),
    bodyHtml: str(row, "body_html"),
    detailMarkdown: nullableStr(row, "detail_markdown"),
    detailHtml: nullableStr(row, "detail_html"),
    isPinned: boolFromInt(row, "is_pinned"),
    publishedAt: str(row, "published_at"),
    createdAt: str(row, "created_at"),
  }));

  let initialCharterMd = "";
  const rawCharterJson = charterRes.rows[0]?.["value_json"];
  if (typeof rawCharterJson === "string") {
    try {
      const parsedJson = JSON.parse(rawCharterJson) as unknown;
      const validated = siteSettingSchemas["about.charter_md"].safeParse(parsedJson);
      if (validated.success) {
        initialCharterMd = validated.data;
      }
    } catch {
      initialCharterMd = "";
    }
  }

  return (
    <DeskNavigation actor={actor}>
      <AdminBulletinsClient
        actor={{ username: actor.username, role: actor.role }}
        initialBulletins={initialBulletins}
        initialCharterMd={initialCharterMd}
      />
    </DeskNavigation>
  );
}
