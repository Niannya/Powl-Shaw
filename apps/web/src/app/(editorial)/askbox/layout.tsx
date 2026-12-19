import type { Metadata } from "next";
import type { ReactNode } from "react";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";

export async function generateMetadata(): Promise<Metadata> {
  const copy = await getResolvedExtraCopyCached("askbox");
  return {
    title: copy.title,
    description: copy.eyebrow,
    robots: { index: false, follow: false },
  };
}

export default function AskboxLayout({ children }: { children: ReactNode }) {
  return children;
}
