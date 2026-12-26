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
import { dedupeWishRecords, sortWishRecords, type WishRecord } from "./wishSources";

export type WishMutation = (item: WishRecord, wished: boolean) => void | Promise<void>;

interface WishOverride {
  readonly item: WishRecord;
  readonly wished: boolean;
  readonly committed: boolean;
  readonly token: number;
}

export interface WishContextValue {
  readonly items: readonly WishRecord[];
  readonly isLoggedIn: boolean;
  readonly pendingKeys: ReadonlySet<string>;
  readonly isWished: (key: string) => boolean;
  readonly toggleWish: (item: WishRecord, wished?: boolean) => Promise<void>;
  readonly removeWish: (item: WishRecord) => Promise<void>;
}

export interface WishProviderProps {
  readonly items: readonly WishRecord[];
  readonly isLoggedIn: boolean;
  readonly onToggleWish: WishMutation;
  readonly onRequireLogin: () => void;
  readonly children: ReactNode;
}

const WishContext = createContext<WishContextValue | null>(null);

export function WishProvider({
  items,
  isLoggedIn,
  onToggleWish,
  onRequireLogin,
  children,
}: WishProviderProps) {
  const [overrides, setOverrides] = useState<Readonly<Record<string, WishOverride>>>({});
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(new Set());
  const tokenRef = useRef(0);
  const pendingRef = useRef<ReadonlySet<string>>(new Set());
  const loginStateRef = useRef(isLoggedIn);

  const baseItems = useMemo(() => dedupeWishRecords(items), [items]);

  const baseKeys = useMemo(() => new Set(baseItems.map(({ key }) => key)), [baseItems]);

  // Keep an optimistic value until the controlled list confirms it. This also
  // lets a parent refresh its account partition asynchronously after a write.
  useEffect(() => {
    setOverrides((current) => {
      let changed = false;
      const next: Record<string, WishOverride> = {};
      for (const [key, override] of Object.entries(current)) {
        if (override.committed && baseKeys.has(key) === override.wished) {
          changed = true;
          continue;
        }
        next[key] = override;
      }
      return changed ? next : current;
    });
  }, [baseKeys, overrides]);

  useEffect(() => {
    if (loginStateRef.current !== isLoggedIn || !isLoggedIn) {
      tokenRef.current += 1;
      pendingRef.current = new Set();
      setPendingKeys(new Set());
      setOverrides({});
    }
    loginStateRef.current = isLoggedIn;
  }, [isLoggedIn]);

  const effectiveItems = useMemo(() => {
    const byKey = new Map(baseItems.map((item) => [item.key, item] as const));
    if (!isLoggedIn) return sortWishRecords([...byKey.values()]);
    for (const override of Object.values(overrides)) {
      if (override.wished) byKey.set(override.item.key, override.item);
      else byKey.delete(override.item.key);
    }
    return sortWishRecords([...byKey.values()]);
  }, [baseItems, isLoggedIn, overrides]);

  const effectiveKeys = useMemo(
    () => new Set(effectiveItems.map(({ key }) => key)),
    [effectiveItems],
  );
  const isWished = useCallback((key: string) => effectiveKeys.has(key), [effectiveKeys]);

  const toggleWish = useCallback(
    async (item: WishRecord, requestedWished?: boolean) => {
      if (!isLoggedIn) {
        onRequireLogin();
        return;
      }
      if (pendingRef.current.has(item.key)) return;

      const wished = requestedWished ?? !isWished(item.key);
      const previousOverride = overrides[item.key];
      const token = ++tokenRef.current;
      const nextPending = new Set(pendingRef.current);
      nextPending.add(item.key);
      pendingRef.current = nextPending;
      setPendingKeys(nextPending);
      setOverrides((current) => ({
        ...current,
        [item.key]: { item, wished, committed: false, token },
      }));

      try {
        await onToggleWish(item, wished);
        setOverrides((current) => {
          const currentOverride = current[item.key];
          if (!currentOverride || currentOverride.token !== token) return current;
          return {
            ...current,
            [item.key]: { ...currentOverride, committed: true },
          };
        });
      } catch (error) {
        setOverrides((current) => {
          const currentOverride = current[item.key];
          if (!currentOverride || currentOverride.token !== token) return current;
          if (previousOverride) return { ...current, [item.key]: previousOverride };
          const next = { ...current };
          delete next[item.key];
          return next;
        });
        throw error;
      } finally {
        const nextPending = new Set(pendingRef.current);
        nextPending.delete(item.key);
        pendingRef.current = nextPending;
        setPendingKeys(nextPending);
      }
    },
    [isLoggedIn, isWished, onRequireLogin, onToggleWish, overrides],
  );

  const removeWish = useCallback((item: WishRecord) => toggleWish(item, false), [toggleWish]);

  const contextValue = useMemo<WishContextValue>(
    () => ({
      items: effectiveItems,
      isLoggedIn,
      pendingKeys,
      isWished,
      toggleWish,
      removeWish,
    }),
    [effectiveItems, isLoggedIn, isWished, pendingKeys, removeWish, toggleWish],
  );

  return <WishContext.Provider value={contextValue}>{children}</WishContext.Provider>;
}

export function useWishContext(): WishContextValue {
  const context = useContext(WishContext);
  if (!context) throw new Error("useWishContext must be used inside WishProvider");
  return context;
}

export interface WishActionProps {
  readonly item: WishRecord;
  readonly className?: string;
  readonly disabled?: boolean;
}

export function WishAction({ item, className = "", disabled = false }: WishActionProps) {
  const { isLoggedIn, isWished, pendingKeys, toggleWish } = useWishContext();
  const wished = isWished(item.key);
  const pending = pendingKeys.has(item.key);
  const label = wished ? "已加入想读" : "加入想读";

  return (
    <button
      type="button"
      aria-pressed={wished}
      aria-busy={pending}
      aria-label={label}
      disabled={disabled || pending}
      className={`ps-ui-label inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--ps-radius-control)] border px-3 py-2 text-[12px] text-[var(--ink-primary)] cursor-pointer ${
        wished
          ? "border-[var(--accent-vermilion)] bg-[var(--bg-whisper)]"
          : "border-[var(--ps-border-card)] bg-transparent"
      } disabled:cursor-wait disabled:opacity-60 ${className}`}
      onClick={() => void toggleWish(item).catch(() => undefined)}
    >
      {isLoggedIn || wished ? label : "加入想读"}
    </button>
  );
}
