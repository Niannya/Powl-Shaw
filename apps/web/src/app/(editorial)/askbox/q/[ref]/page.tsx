import { AskboxScreen, type SearchProps } from "../../_screen";

export const instant = false;

export default function QuestionPage({
  params,
  searchParams,
}: SearchProps & {
  params: Promise<{ ref: string }>;
}) {
  return <AskboxScreen params={params} searchParams={searchParams} />;
}
