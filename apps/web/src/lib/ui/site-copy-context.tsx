"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { CopyOverridesMap, SiteCopyCatalog } from "@powlshaw/contracts";
import { resolveSiteCopy, SITE_COPY } from "@/config/site-copy";

const SiteCopyContext = createContext<SiteCopyCatalog>(SITE_COPY);

// Only the sparse override map crosses the server/client boundary.
export function SiteCopyProvider({
  overrides,
  children,
}: {
  readonly overrides: CopyOverridesMap;
  readonly children: ReactNode;
}) {
  const catalog = useMemo(() => resolveSiteCopy(overrides), [overrides]);
  return <SiteCopyContext.Provider value={catalog}>{children}</SiteCopyContext.Provider>;
}

export function useSiteCopy(): SiteCopyCatalog {
  return useContext(SiteCopyContext);
}
