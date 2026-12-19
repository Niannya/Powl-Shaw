import type { Metadata } from "next";
import type { ReactNode } from "react";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";
import "@/styles/time-machine.css";

export async function generateMetadata(): Promise<Metadata> {
  const tmCopy = await getResolvedExtraCopyCached("timeMachine");
  return {
    title: {
      default: tmCopy.site.title,
      template: `%s – ${tmCopy.site.pageTitleSuffix}`,
    },
    description: tmCopy.site.description,
    robots: { index: false, follow: false },
  };
}

/**
 * Isolated `(legacy-past)` layout shell (`docs/specs/time-machine/design.md`):
 * - Decoupled from `(editorial)` 58px masthead, V6 four-paper palette, and dark mode.
 * - Scoped strictly under `data-shell="time-machine"` (zero unregistered `data-zone`).
 */
export default function LegacyPastLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <div data-shell="time-machine">{children}</div>;
}
