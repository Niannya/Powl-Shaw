import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { DeskNavigation } from "@/app/(editorial)/desk/DeskNavigation";
import type { Metadata } from "next";
import { loadDeskOverviewData, requireDeskActor } from "@/app/(editorial)/desk/_data";
import {
  PrivateDrawerClient,
  type PrivateDrawerSourceMeta,
} from "@/components/desk/PrivateDrawerClient";
import { getDatabase } from "@/server/db";
import { loadPrivateDrawer } from "@/server/reading/drawer";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  return {
    title: catalog.desk.drawer.title,
    robots: { index: false, follow: false },
  };
}

export default async function DeskDrawerPage() {
  const actor = await requireDeskActor("/desk/drawer");
  const handle = await getDatabase();
  const [overview, drawer, sourceRows] = await Promise.all([
    loadDeskOverviewData(actor),
    loadPrivateDrawer(handle.client, actor.id),
    handle.client.execute({
      sql: `SELECT m.id, m.target_type,
                   CASE WHEN rb.status <> 'taken_down' THEN rb.slug END AS book_slug,
                   rc.chapter_index,
                   rb.title AS book_title,
                   w.slug AS work_slug,
                   w.title AS work_title
              FROM margin_bubbles m
              LEFT JOIN reading_chapters rc
                ON m.target_type = 'book_chapter' AND rc.id = m.target_id
              LEFT JOIN reading_books rb ON rb.id = rc.book_id
              LEFT JOIN work_chapters wc
                ON m.target_type = 'work_chapter' AND wc.id = m.target_id
              LEFT JOIN works w
                ON (m.target_type = 'work' AND w.id = m.target_id)
                OR (m.target_type = 'work_chapter' AND w.id = wc.work_id)
             WHERE m.user_id = ?`,
      args: [actor.id],
    }),
  ]);

  const bubbleSources: Record<string, PrivateDrawerSourceMeta> = {};
  for (const row of sourceRows.rows) {
    const id = typeof row["id"] === "string" ? row["id"] : "";
    if (!id) continue;
    const targetType = typeof row["target_type"] === "string" ? row["target_type"] : "";
    if (targetType === "book_chapter") {
      const bookSlug = typeof row["book_slug"] === "string" ? row["book_slug"] : "";
      const chapterIndex = Number(row["chapter_index"]);
      const title = typeof row["book_title"] === "string" ? row["book_title"] : "";
      bubbleSources[id] = {
        title: title || "共读书目",
        href:
          bookSlug && Number.isInteger(chapterIndex)
            ? `/reading/${encodeURIComponent(bookSlug)}/${chapterIndex}`
            : null,
      };
    } else {
      const workSlug = typeof row["work_slug"] === "string" ? row["work_slug"] : "";
      const title = typeof row["work_title"] === "string" ? row["work_title"] : "";
      bubbleSources[id] = {
        title: title || "作品",
        href: workSlug ? `/works/${encodeURIComponent(workSlug)}` : null,
      };
    }
  }

  const workDrafts = overview.works
    .filter(
      (work): work is typeof work & { visibility: "draft" | "pending_review" } =>
        work.visibility === "draft" || work.visibility === "pending_review",
    )
    .map((work) => ({
      id: work.id,
      title: work.title,
      motifTag: work.motifTag,
      wordCount: work.wordCount,
      visibility: work.visibility,
      updatedAt: work.updatedAt,
    }));

  const authors = overview.authors.map((author) => ({
    slug: author.slug,
    displayName: author.displayName,
  }));

  return (
    <DeskNavigation actor={actor}>
      <PrivateDrawerClient
        workDrafts={workDrafts}
        drawer={drawer}
        authors={authors}
        bubbleSources={bubbleSources}
        actor={{ role: actor.role, username: actor.username }}
      />
    </DeskNavigation>
  );
}
