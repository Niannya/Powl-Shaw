import type { Metadata } from "next";
import type { ReactNode } from "react";
import { TIME_MACHINE_COPY } from "@/config/time-machine-copy";
import "@/styles/time-machine.css";

export const metadata: Metadata = {
  title: {
    default: TIME_MACHINE_COPY.site.title,
    template: `%s – ${TIME_MACHINE_COPY.site.pageTitleSuffix}`,
  },
  description: TIME_MACHINE_COPY.site.description,
  robots: { index: false, follow: false },
};

/**
 * Isolated `(legacy-past)` layout shell (`docs/specs/time-machine/design.md`):
 * - Decoupled from `(editorial)` 58px masthead, V6 four-paper palette, and dark mode.
 * - Scoped strictly under `data-shell="time-machine"` (zero unregistered `data-zone`).
 */
export default function LegacyPastLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <div data-shell="time-machine">{children}</div>;
}
