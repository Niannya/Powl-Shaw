import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { DeskNavigation } from "@/app/(editorial)/desk/DeskNavigation";
import type { Metadata } from "next";
import { requireDeskActor } from "@/app/(editorial)/desk/_data";
import { InboxClient, type InboxAuthorMeta } from "@/components/inbox/InboxClient";
import { getDatabase } from "@/server/db";
import { loadInboxPage } from "@/server/notifications/inbox";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  return {
    title: catalog.pages.inbox.title,
    robots: { index: false, follow: false },
  };
}

export default async function InboxPage() {
  const actor = await requireDeskActor("/inbox");
  const handle = await getDatabase();

  const [initialInbox, authorsRes] = await Promise.all([
    loadInboxPage(handle.client, actor.id, { filter: "all", authorSlug: null }),
    handle.client.execute({
      sql: `SELECT slug, display_name, link_visibility,
                   CASE WHEN inbox_rss_token_hash IS NOT NULL AND inbox_rss_token_hash <> '' THEN 1 ELSE 0 END AS has_rss_token
              FROM authors
             WHERE claimed_by_user_id = ?
             ORDER BY display_name ASC, slug ASC`,
      args: [actor.id],
    }),
  ]);

  const authorMeta: InboxAuthorMeta[] = authorsRes.rows.map((row) => ({
    slug: typeof row["slug"] === "string" ? row["slug"] : "",
    displayName: typeof row["display_name"] === "string" ? row["display_name"] : "",
    hasRssToken: Number(row["has_rss_token"] ?? 0) === 1,
  }));

  const resolvedInbox = initialInbox.ok
    ? initialInbox
    : {
        filter: "all" as const,
        selectedAuthorSlug: null,
        ownAuthors: authorMeta.map((a) => ({ slug: a.slug, displayName: a.displayName })),
        unreadCount: 0,
        items: [],
        hasAccountRssToken: false,
      };

  return (
    <DeskNavigation actor={actor}>
      <InboxClient
        initialInbox={resolvedInbox}
        initialAuthors={authorMeta}
        actor={{ role: actor.role, username: actor.username }}
      />
    </DeskNavigation>
  );
}
