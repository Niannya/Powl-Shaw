import { AskboxScreen, type SearchProps } from "./_screen";

export const instant = false;

export default function AskboxPage({ searchParams }: SearchProps) {
  return <AskboxScreen searchParams={searchParams} />;
}
