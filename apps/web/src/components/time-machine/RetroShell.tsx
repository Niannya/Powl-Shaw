import type { ReactNode } from "react";
import { TIME_MACHINE_COPY } from "@/config/time-machine-copy";
import type { PastSidebarData } from "@/server/queries/time-machine";
import { RetroHeaderNav } from "./RetroHeaderNav";
import { RetroSidebar } from "./RetroSidebar";

export interface RetroShellProps {
  readonly sidebar: PastSidebarData;
  readonly activeCategorySlug?: string | null;
  readonly searchQuery?: string;
  readonly children: ReactNode;
}

export function RetroShell({
  sidebar,
  activeCategorySlug = null,
  searchQuery = "",
  children,
}: Readonly<RetroShellProps>) {
  return (
    <>
      <RetroHeaderNav
        mainEditions={sidebar.mainEditions}
        specialEvents={sidebar.specialEvents}
        uncategorizedNode={sidebar.uncategorizedNode}
      />

      <div className="wp-body-wrap">
        <div className="wp-container wp-layout-grid">
          <main className="min-w-0">{children}</main>
          <RetroSidebar
            sidebar={sidebar}
            activeCategorySlug={activeCategorySlug}
            searchQuery={searchQuery}
          />
        </div>
      </div>

      <footer className="wp-footer">
        <div className="wp-container">
          <p>{TIME_MACHINE_COPY.site.colophon}</p>
          <p>{TIME_MACHINE_COPY.site.colophonNote}</p>
        </div>
      </footer>
    </>
  );
}
