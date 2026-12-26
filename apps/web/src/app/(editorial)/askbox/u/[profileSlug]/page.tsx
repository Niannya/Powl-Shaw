import { AskboxScreen, type SearchProps } from "../../_screen";

export const instant = false;

export default function PersonalBoxPage({
  params,
  searchParams,
}: SearchProps & {
  params: Promise<{ profileSlug: string }>;
}) {
  return <AskboxScreen params={params} searchParams={searchParams} />;
}
