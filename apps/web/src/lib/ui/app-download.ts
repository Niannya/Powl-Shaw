export interface ResolvedDownloadTarget {
  readonly url: string;
  readonly directUrl: string;
  readonly relayUrl: string;
  readonly fileName: string;
  readonly byteSize: number | null;
  readonly delivery: "r2" | "relay";
}

const DEFAULT_CANONICAL_ORIGIN = "https://powlshaw.com";

function configuredCanonicalOrigin(override?: string): string {
  const candidate = (override ?? process.env["NEXT_PUBLIC_SITE_URL"] ?? "").trim();
  if (candidate) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === "https:" && !parsed.hostname.toLowerCase().endsWith(".vercel.app")) {
        return parsed.origin;
      }
    } catch {
      // Fall back to default canonical origin below.
    }
  }
  return DEFAULT_CANONICAL_ORIGIN;
}

/**
 * Resolves a relative `/api/app/download/...` path to an absolute URL, automatically
 * upgrading legacy `*.vercel.app` origins (throttled/reset in Mainland China) to the
 * canonical Cloudflare-proxied site origin (`https://powlshaw.com`), while leaving
 * `powlshaw.com`, custom mirror domains, and `localhost` untouched.
 */
export function resolveCanonicalDownloadUrl(
  targetUrl: string,
  currentOrigin?: string,
  configuredSiteUrl?: string,
): string {
  const trimmed = targetUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  const baseOrigin =
    currentOrigin ??
    (typeof window !== "undefined" ? window.location.origin : DEFAULT_CANONICAL_ORIGIN);
  let effectiveOrigin = baseOrigin;
  try {
    const parsed = new URL(baseOrigin);
    if (parsed.hostname.toLowerCase().endsWith(".vercel.app")) {
      effectiveOrigin = configuredCanonicalOrigin(configuredSiteUrl);
    }
  } catch {
    effectiveOrigin = configuredCanonicalOrigin(configuredSiteUrl);
  }
  return new URL(trimmed, effectiveOrigin).href;
}

export function isDirectDownloadApiPath(url: string | null | undefined): url is string {
  return typeof url === "string" && url.startsWith("/api/app/download/");
}

export function formatDownloadByteSize(bytes: number | null | undefined): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes >= 1_000_000) {
    return `${(bytes / 1_000_000).toFixed(2)} MB`;
  }
  if (bytes >= 1_000) {
    return `${Math.round(bytes / 1_000)} KB`;
  }
  return `${bytes} B`;
}

export function appendResolveQuery(path: string): string {
  return path.includes("?") ? `${path}&resolve=1` : `${path}?resolve=1`;
}

export async function resolveDirectDownloadTarget(
  directPath: string,
  signal?: AbortSignal,
): Promise<ResolvedDownloadTarget | null> {
  if (!isDirectDownloadApiPath(directPath)) return null;
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), 15_000);
  const onParentAbort = () => timeoutController.abort();
  signal?.addEventListener("abort", onParentAbort, { once: true });
  try {
    const res = await fetch(appendResolveQuery(directPath), {
      method: "GET",
      cache: "no-store",
      signal: timeoutController.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, unknown>;
    const url = typeof data["url"] === "string" ? data["url"].trim() : "";
    const directUrl = typeof data["directUrl"] === "string" ? data["directUrl"].trim() : "";
    const relayUrl = typeof data["relayUrl"] === "string" ? data["relayUrl"].trim() : "";
    const fileName = typeof data["fileName"] === "string" ? data["fileName"].trim() : "";
    const byteSize =
      typeof data["byteSize"] === "number" &&
      Number.isSafeInteger(data["byteSize"]) &&
      data["byteSize"] > 0
        ? data["byteSize"]
        : null;
    const delivery =
      data["delivery"] === "r2" ? "r2" : data["delivery"] === "relay" ? "relay" : null;
    if (!delivery || !fileName || !/^https?:\/\//i.test(url) || !/^https?:\/\//i.test(directUrl)) {
      return null;
    }
    return {
      url,
      directUrl,
      relayUrl: /^https?:\/\//i.test(relayUrl) ? relayUrl : `${directUrl}?relay=1`,
      fileName,
      byteSize,
      delivery,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onParentAbort);
  }
}

export function isDifferentOrigin(targetUrl: string, currentOrigin?: string): boolean {
  try {
    const base = currentOrigin ?? (typeof window !== "undefined" ? window.location.origin : "");
    if (!base) return false;
    return new URL(targetUrl, base).origin !== new URL(base).origin;
  } catch {
    return false;
  }
}

/**
 * Starts a direct file download in standard desktop/mobile browsers without opening
 * an orphaned blank `_blank` tab.
 */
export function triggerAnchorDownload(href: string, fileName?: string): void {
  if (typeof document === "undefined") return;
  const link = document.createElement("a");
  link.href = href;
  link.rel = "noopener noreferrer";
  link.dataset.psSystemBrowser = "1";
  if (fileName) {
    link.download = fileName;
  } else {
    link.setAttribute("download", "");
  }
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
}

function legacyCopyText(text: string): boolean {
  if (typeof document === "undefined") return false;
  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.cssText = "position:fixed;inset-block-start:0;opacity:0;pointer-events:none;";
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

export async function copyTextWithFallback(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to execCommand when WebView denies Async Clipboard.
    }
  }
  return legacyCopyText(text);
}
