import type { ReactNode } from "react";
import { getResolvedExtraCopyCached } from "@/lib/ui/site-copy-server";
import type { PastSidebarData } from "@/server/queries/time-machine";
import { RetroHeaderNav } from "./RetroHeaderNav";
import { RetroSidebar } from "./RetroSidebar";

export interface RetroShellProps {
  readonly sidebar: PastSidebarData;
  readonly activeCategorySlug?: string | null;
  readonly searchQuery?: string;
  readonly children: ReactNode;
}

export async function RetroShell({
  sidebar,
  activeCategorySlug = null,
  searchQuery = "",
  children,
}: Readonly<RetroShellProps>) {
  const tmCopy = await getResolvedExtraCopyCached("timeMachine");
  return (
    <div className="wp-page-outer">
      <div className="wp-sheet-frame">
        <RetroHeaderNav
          mainEditions={sidebar.mainEditions}
          specialEvents={sidebar.specialEvents}
          uncategorizedNode={sidebar.uncategorizedNode}
        />

        <div className="wp-body-wrap">
          <div className="wp-layout-grid">
            <main className="wp-main-col min-w-0">{children}</main>
            <RetroSidebar
              sidebar={sidebar}
              activeCategorySlug={activeCategorySlug}
              searchQuery={searchQuery}
            />
          </div>
        </div>

        <footer className="wp-footer">
          <p>{tmCopy.site.colophon}</p>
        </footer>
      </div>
    </div>
  );
}
