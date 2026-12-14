import type { Metadata } from "next";
import type { ReactNode } from "react";
import { askboxCopy as copy } from "@/config/askbox-copy";

export const metadata: Metadata = {
  title: copy.title,
  description: copy.eyebrow,
  robots: { index: false, follow: false },
};

export default function AskboxLayout({ children }: { children: ReactNode }) {
  return children;
}
