"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { CopyOverridesMap, SiteCopyCatalog } from "@powlshaw/contracts";
import { resolveSiteCopy, SITE_COPY } from "@/config/site-copy";
import {
  EXTENDED_COPY_SOURCES,
  resolveExtraCopy,
  type ExtendedCopyNamespace,
  type ExtendedCopyOverridesMap,
} from "@/config/copy-atlas";

const EMPTY_EXTRA_OVERRIDES: ExtendedCopyOverridesMap = {};
const SiteCopyContext = createContext<SiteCopyCatalog>(SITE_COPY);
const ExtraCopyContext = createContext<ExtendedCopyOverridesMap>(EMPTY_EXTRA_OVERRIDES);

// Only the sparse override maps cross the server/client boundary.
export function SiteCopyProvider({
  overrides,
  extraOverrides = EMPTY_EXTRA_OVERRIDES,
  children,
}: {
  readonly overrides: CopyOverridesMap;
  readonly extraOverrides?: ExtendedCopyOverridesMap;
  readonly children: ReactNode;
}) {
  const catalog = useMemo(() => resolveSiteCopy(overrides), [overrides]);
  return (
    <SiteCopyContext.Provider value={catalog}>
      <ExtraCopyContext.Provider value={extraOverrides}>{children}</ExtraCopyContext.Provider>
    </SiteCopyContext.Provider>
  );
}

export function useSiteCopy(): SiteCopyCatalog {
  return useContext(SiteCopyContext);
}

export function useExtraCopy<NS extends ExtendedCopyNamespace>(
  namespace: NS,
): (typeof EXTENDED_COPY_SOURCES)[NS] {
  const extraOverrides = useContext(ExtraCopyContext);
  return useMemo(
    () => resolveExtraCopy(extraOverrides, namespace, EXTENDED_COPY_SOURCES[namespace]),
    [extraOverrides, namespace],
  );
}
