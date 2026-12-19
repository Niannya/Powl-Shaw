"use client";

import { useSyncExternalStore } from "react";
import { deleteNativeDataFile, isCapacitorNative, writeNativeDataUtf8 } from "./native-bridge";

const ACCOUNT_SCOPE_STORAGE_KEY = "ps:client-account-scope:v1";
const ACCOUNT_SCOPE_PATTERN = /^[a-f0-9]{16}$/u;
const NATIVE_SESSION_PATH = "offline-library/session.json";

function mirrorNativeSessionScope(scope: string | null): void {
  if (!isCapacitorNative()) return;
  if (scope) {
    void writeNativeDataUtf8(NATIVE_SESSION_PATH, JSON.stringify({ activeScope: scope }));
  } else {
    void deleteNativeDataFile(NATIVE_SESSION_PATH);
  }
}

function subscribeAuthCookie(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onChange = () => onStoreChange();
  window.addEventListener("focus", onChange);
  window.addEventListener("ps-auth-change", onChange);
  return () => {
    window.removeEventListener("focus", onChange);
    window.removeEventListener("ps-auth-change", onChange);
  };
}

export function getIsLoggedInClient(): boolean {
  if (typeof document === "undefined") return false;
  return /(?:^|;\s*)ps_logged_in=1(?:;|$)/.test(document.cookie);
}

function getIsLoggedInServer(): boolean {
  return false;
}

export function clearClientAccountScope(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(ACCOUNT_SCOPE_STORAGE_KEY);
  } catch {
    // Ignore storage restrictions
  }
  mirrorNativeSessionScope(null);
}

export function syncClientAccountScope(scope: string | null | undefined): void {
  if (typeof window === "undefined") return;
  try {
    if (scope && ACCOUNT_SCOPE_PATTERN.test(scope)) {
      if (window.localStorage.getItem(ACCOUNT_SCOPE_STORAGE_KEY) !== scope) {
        window.localStorage.setItem(ACCOUNT_SCOPE_STORAGE_KEY, scope);
      }
      mirrorNativeSessionScope(scope);
    } else if (!getIsLoggedInClient()) {
      window.localStorage.removeItem(ACCOUNT_SCOPE_STORAGE_KEY);
      mirrorNativeSessionScope(null);
    }
  } catch {
    // Ignore storage restrictions
  }
}

export function getClientAccountScope(): string | null {
  if (typeof window === "undefined") return null;
  if (!getIsLoggedInClient()) {
    clearClientAccountScope();
    return null;
  }
  try {
    const raw = window.localStorage.getItem(ACCOUNT_SCOPE_STORAGE_KEY);
    return raw && ACCOUNT_SCOPE_PATTERN.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

function getAccountScopeServer(): string | null {
  return null;
}

/**
 * Hydration-safe read of the non-HttpOnly `ps_logged_in=1` presence cookie (`01 §4`, `03 §4`).
 */
export function useAuthCookie(): boolean {
  return useSyncExternalStore(subscribeAuthCookie, getIsLoggedInClient, getIsLoggedInServer);
}

export function useAccountScope(): string | null {
  return useSyncExternalStore(subscribeAuthCookie, getClientAccountScope, getAccountScopeServer);
}
