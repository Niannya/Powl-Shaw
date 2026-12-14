import { Suspense } from "react";
import { Askbox } from "@/components/askbox/Askbox";
import { boxRoute, type BoxParams } from "@/components/askbox/box-route";
import { RoomHeading } from "@/components/editorial/RoomHeading";
import { DelayedLoadingText } from "@/components/primitives";
import { askboxCopy as copy } from "@/config/askbox-copy";
import { loadAskboxPage } from "@/server/askbox/page";
import { getDatabase } from "@/server/db";
import { getOptionalServerActor } from "../desk/_data";

export type SearchProps = { searchParams: Promise<BoxParams> };
type ScreenProps = SearchProps & { params?: Promise<{ profileSlug: string } | { ref: string }> };

async function Contents({ params, searchParams }: ScreenProps) {
  const [actor, query, target] = await Promise.all([
    getOptionalServerActor(),
    searchParams,
    params,
  ]);
  const { talk, settings, ...input } = boxRoute(query, target);
  const { client } = await getDatabase();
  const page = await loadAskboxPage(client, actor?.id ?? null, input);
  return (
    <Askbox
      key={page.viewer?.person.slug ?? "visitor"}
      page={page}
      route={{ ...input, talk, settings }}
    />
  );
}

export function AskboxScreen(props: ScreenProps) {
  return (
    <div className="flex flex-col gap-4 pb-8">
      <RoomHeading title={copy.title} eyebrow={copy.eyebrow} id="askbox-page-heading" />
      <Suspense fallback={<DelayedLoadingText />}>
        <Contents {...props} />
      </Suspense>
    </div>
  );
}
