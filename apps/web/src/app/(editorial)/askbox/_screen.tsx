import { Askbox } from "@/components/askbox/Askbox";
import { boxRoute, type BoxParams } from "@/components/askbox/box-route";
import { RoomHeading } from "@/components/editorial/RoomHeading";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";
import { loadAskboxPage } from "@/server/askbox/page";
import { getDatabase } from "@/server/db";
import { getOptionalServerActor } from "../desk/_data";

export type SearchProps = { searchParams: Promise<BoxParams> };
type ScreenProps = SearchProps & { params?: Promise<{ profileSlug: string } | { ref: string }> };

export async function AskboxScreen({ params, searchParams }: ScreenProps) {
  const [actor, query, target, copy] = await Promise.all([
    getOptionalServerActor(),
    searchParams,
    params,
    getResolvedExtraCopyCached("askbox"),
  ]);
  const { talk, settings, ...input } = boxRoute(query, target);
  const { client } = await getDatabase();
  const page = await loadAskboxPage(client, actor?.id ?? null, input);
  return (
    <div className="flex flex-col gap-4 pb-8">
      <RoomHeading title={copy.title} eyebrow={copy.eyebrow} id="askbox-page-heading" />
      <Askbox
        key={page.viewer?.person.slug ?? "visitor"}
        page={page}
        route={{ ...input, talk, settings }}
      />
    </div>
  );
}
