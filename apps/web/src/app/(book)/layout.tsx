import type { ReactNode } from "react";
import { BookShellFrame } from "@/components/book/BookShellFrame";

/**
 * V6 `(book)` immersive inner-book shell (`00 §4.2`, `02 §2.1`, `D74`):
 * Strictly scoped to `/works/[slug]*` and `/reading/[slug]/[chapter]`.
 * Pointer-aware `.ps-system-ui` reading eyebrow (`34px` fine / `44px` coarse) + `58px` main bar;
 * `< 640px` merged `48px` single-bar header; zero `headers()` / `cookies()` calls in layout.
 */
export default function BookLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <BookShellFrame>{children}</BookShellFrame>;
}
