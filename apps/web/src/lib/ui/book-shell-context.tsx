"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

export interface BookShellActionSlot {
  readonly label: string;
  readonly compactLabel?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly pressed?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly onClick: () => void;
}

export interface BookShellOverrides {
  readonly mode?: "work" | "reading_room" | undefined;
  readonly backHref?: string | undefined;
  readonly backLabel?: string | undefined;
  readonly backCompactLabel?: string | undefined;
  readonly centerTitle?: string | undefined;
  readonly showStandardPaper?: boolean | undefined;
  readonly tocTrigger?: BookShellActionSlot | undefined;
  readonly spoilerLock?: BookShellActionSlot | undefined;
  readonly bubblesToggle?: BookShellActionSlot | undefined;
  readonly notesTrigger?: BookShellActionSlot | undefined;
  readonly offlineSave?: BookShellActionSlot | undefined;
  readonly bookmarkAction?: BookShellActionSlot | undefined;
  readonly quickShareAction?: BookShellActionSlot | undefined;
}

interface BookShellContextValue {
  readonly overrides: BookShellOverrides | null;
  readonly setOverrides: (next: BookShellOverrides | null) => void;
}

const BookShellContext = createContext<BookShellContextValue | null>(null);

export function BookShellControlsProvider({ children }: Readonly<{ children: ReactNode }>) {
  const [overrides, setOverridesState] = useState<BookShellOverrides | null>(null);
  const setOverrides = useCallback((next: BookShellOverrides | null) => {
    setOverridesState(next);
  }, []);
  const value = useMemo(() => ({ overrides, setOverrides }), [overrides, setOverrides]);
  return <BookShellContext.Provider value={value}>{children}</BookShellContext.Provider>;
}

export function useBookShellOverrides(): BookShellOverrides | null {
  return useContext(BookShellContext)?.overrides ?? null;
}

/**
 * Registers page-scoped reading eyebrow controls inside `(book)` (`BookShellFrame`).
 * Clears automatically on unmount so `/works/[slug]` and `/reading/[slug]/[chapter]`
 * never leak stale controls across client navigations.
 */
export function useRegisterBookShellOverrides(overrides: BookShellOverrides | null): void {
  const ctx = useContext(BookShellContext);
  const setOverrides = ctx?.setOverrides;
  const activeRef = useRef(false);

  useEffect(() => {
    if (!setOverrides) return;
    activeRef.current = true;
    setOverrides(overrides);
  }, [setOverrides, overrides]);

  useEffect(() => {
    if (!setOverrides) return;
    return () => {
      if (activeRef.current) {
        activeRef.current = false;
        setOverrides(null);
      }
    };
  }, [setOverrides]);
}
