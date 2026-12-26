"use client";

import { useCallback, useSyncExternalStore } from "react";

export const BINDERY_BASKET_STORAGE_KEY = "ps:bindery:basket" as const;
export const BINDERY_BASKET_MAX_ITEMS = 50 as const;
const BASKET_EVENT = "ps:bindery-basket-change";

const EMPTY_BASKET: readonly string[] = Object.freeze([]);
let cachedRaw: string | null = null;
let cachedParsed: readonly string[] = EMPTY_BASKET;

function readBasketSnapshot(): readonly string[] {
  if (typeof window === "undefined") return EMPTY_BASKET;
  try {
    const raw = window.localStorage.getItem(BINDERY_BASKET_STORAGE_KEY);
    if (raw === cachedRaw) return cachedParsed;
    cachedRaw = raw;
    if (!raw) {
      cachedParsed = EMPTY_BASKET;
      return cachedParsed;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      cachedParsed = EMPTY_BASKET;
      return cachedParsed;
    }
    const unique = Array.from(
      new Set(
        parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0),
      ),
    ).slice(0, BINDERY_BASKET_MAX_ITEMS);
    cachedParsed = Object.freeze(unique);
    return cachedParsed;
  } catch {
    return EMPTY_BASKET;
  }
}

function subscribeBasket(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === BINDERY_BASKET_STORAGE_KEY) {
      onStoreChange();
    }
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(BASKET_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(BASKET_EVENT, onStoreChange);
  };
}

function writeBasket(slugs: readonly string[]): void {
  try {
    const clamped = Array.from(new Set(slugs)).slice(0, BINDERY_BASKET_MAX_ITEMS);
    const serialized = JSON.stringify(clamped);
    window.localStorage.setItem(BINDERY_BASKET_STORAGE_KEY, serialized);
    cachedRaw = serialized;
    cachedParsed = Object.freeze(clamped);
    window.dispatchEvent(new Event(BASKET_EVENT));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export interface BinderyBasketController {
  readonly slugs: readonly string[];
  readonly count: number;
  readonly isFull: boolean;
  readonly has: (slug: string) => boolean;
  readonly toggle: (slug: string) => "added" | "removed" | "full";
  readonly addMany: (slugs: readonly string[]) => number;
  readonly clear: () => void;
}

/**
 * Shared `localStorage` Anthology Bindery Basket hook (`04 §3.2`, `09 §3 R2`, max 50 slugs).
 * Synchronizes immediately across `/works/[slug]`, `/authors/[slug]`, and `/search`.
 */
export function useBinderyBasket(): BinderyBasketController {
  const slugs = useSyncExternalStore(subscribeBasket, readBasketSnapshot, () => EMPTY_BASKET);

  const has = useCallback((slug: string) => slugs.includes(slug), [slugs]);

  const toggle = useCallback((slug: string): "added" | "removed" | "full" => {
    const current = readBasketSnapshot();
    if (current.includes(slug)) {
      writeBasket(current.filter((item) => item !== slug));
      return "removed";
    }
    if (current.length >= BINDERY_BASKET_MAX_ITEMS) {
      return "full";
    }
    writeBasket([...current, slug]);
    return "added";
  }, []);

  const addMany = useCallback((incoming: readonly string[]): number => {
    const current = readBasketSnapshot();
    const merged = Array.from(new Set([...current, ...incoming])).slice(
      0,
      BINDERY_BASKET_MAX_ITEMS,
    );
    writeBasket(merged);
    return merged.length - current.length;
  }, []);

  const clear = useCallback(() => {
    writeBasket([]);
  }, []);

  return {
    slugs,
    count: slugs.length,
    isFull: slugs.length >= BINDERY_BASKET_MAX_ITEMS,
    has,
    toggle,
    addMany,
    clear,
  };
}
