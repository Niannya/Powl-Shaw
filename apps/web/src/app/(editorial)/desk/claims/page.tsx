import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { DeskNavigation } from "@/app/(editorial)/desk/DeskNavigation";
import { searchClaimableWorksAction } from "./actions";
import type { Metadata } from "next";
import { ClaimsFormClient } from "@/components/desk/ClaimsFormClient";
import { listOwnClaims, listOwnPenNames } from "@/server/auth/claims";
import { getDatabase } from "@/server/db";
import { requireDeskActor } from "../_data";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  return {
    title: catalog.desk.claims.title,
    robots: { index: false, follow: false },
  };
}

export default async function DeskClaimsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[]; author?: string }>;
}) {
  const { q, author } = await searchParams;
  const actor = await requireDeskActor("/desk/claims");
  const handle = await getDatabase();
  const query = (typeof q === "string" ? q : typeof author === "string" ? author : "")
    .trim()
    .slice(0, 200);
  const [results, claims, ownPenNames] = await Promise.all([
    query ? searchClaimableWorksAction(query) : null,
    listOwnClaims(handle.client, actor.id),
    listOwnPenNames(handle.client, actor.id),
  ]);

  const workIds = [...new Set(claims.flatMap((claim) => claim.targetWorkIds))];
  const workTitleById: Record<string, string> = {};
  const workSlugById: Record<string, string> = {};
  if (workIds.length > 0) {
    const placeholders = workIds.map(() => "?").join(", ");
    const titles = await handle.client.execute({
      sql: `SELECT id, slug, title FROM works WHERE visibility IN ('published','members_only') AND id IN (${placeholders})`,
      args: workIds,
    });
    for (const row of titles.rows) {
      const id = typeof row["id"] === "string" ? row["id"] : "";
      const slug = typeof row["slug"] === "string" ? row["slug"] : "";
      const title = typeof row["title"] === "string" ? row["title"] : "";
      if (id && title) workTitleById[id] = title;
      if (id && slug) workSlugById[id] = slug;
    }
  }

  return (
    <DeskNavigation actor={actor}>
      <ClaimsFormClient
        actor={{ role: actor.role, username: actor.username }}
        key={query}
        initialQuery={query}
        initialResults={results?.ok ? results : undefined}
        initialClaims={claims}
        initialOwnPenNames={ownPenNames}
        initialWorkTitlesById={workTitleById}
        initialWorkSlugsById={workSlugById}
      />
    </DeskNavigation>
  );
}
