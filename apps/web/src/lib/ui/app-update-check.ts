import type { AppVersionPayload } from "../../app/api/app/version/route";
import { getNativeAppVersion, isCapacitorNative } from "./native-bridge";

const LAST_CHECK_KEY = "ps-app-update-last-check";
export const IGNORED_VERSION_KEY = "ps-app-update-ignored";
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export function compareSemver(a: string, b: string): number {
  const parse = (raw: string) => {
    const clean = raw.trim().replace(/^v/, "");
    const dashIdx = clean.indexOf("-");
    const core = dashIdx >= 0 ? clean.slice(0, dashIdx) : clean;
    const pre = dashIdx >= 0 ? clean.slice(dashIdx + 1) : "";
    const parts = core.split(".").map((n) => Number.parseInt(n, 10) || 0);
    return { parts, pre };
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa.parts[i] ?? 0) - (pb.parts[i] ?? 0);
    if (diff !== 0) return diff;
  }
  // Stable release > prerelease of same core version
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  return pa.pre.localeCompare(pb.pre);
}

type UpdateStatus = "updateCheckingStatus" | "updateLatestStatus" | "updateErrorStatus";

export function createAppUpdateCheck(
  notify: (status: UpdateStatus) => void,
  open: (payload: AppVersionPayload | null, installed: string | null) => void,
  signal: AbortSignal,
) {
  let pending: { manual: boolean } | null = null;
  return async (manual: boolean) => {
    if (signal.aborted) return;
    if (manual) notify("updateCheckingStatus");
    if (pending) {
      // A user joining a silent check must see its outcome, even for ignored releases.
      if (manual) pending.manual = true;
      return;
    }
    const native = isCapacitorNative();
    if (!manual) {
      if (!native) return;
      try {
        const last = Number(window.localStorage.getItem(LAST_CHECK_KEY) ?? "0");
        if (last > 0 && Date.now() - last < CHECK_INTERVAL_MS) return;
      } catch {
        /* Restricted storage. */
      }
    }
    const request = { manual };
    pending = request;
    try {
      const installed = native ? await getNativeAppVersion() : null;
      if (signal.aborted || (!request.manual && !installed)) return;
      const url = request.manual ? "/api/app/version?fresh=1&_t=" + Date.now() : "/api/app/version";
      const timeoutController = new AbortController();
      const timeoutMs = request.manual ? 10_000 : 8_000;
      const timeoutId = setTimeout(() => timeoutController.abort(), timeoutMs);
      const onParentAbort = () => timeoutController.abort();
      signal.addEventListener("abort", onParentAbort, { once: true });
      let response: Response;
      try {
        const fetchInit: RequestInit & { priority?: "high" | "low" | "auto" } = {
          cache: "no-store",
          signal: timeoutController.signal,
          priority: request.manual ? "auto" : "low",
        };
        response = await fetch(url, fetchInit);
      } finally {
        clearTimeout(timeoutId);
        signal.removeEventListener("abort", onParentAbort);
      }
      if (!response.ok) throw new Error("Version lookup failed");
      const payload = (await response.json()) as AppVersionPayload;
      if (signal.aborted) return;
      if (
        (payload.source !== "github" && payload.source !== "atom") ||
        !/^\d+\.\d+\.\d+$/.test(payload.latestVersion)
      ) {
        if (request.manual) notify("updateErrorStatus");
        return;
      }
      try {
        window.localStorage.setItem(LAST_CHECK_KEY, String(Date.now()));
      } catch {
        /* Restricted storage. */
      }
      if (installed && compareSemver(payload.latestVersion, installed) <= 0) {
        if (request.manual) {
          notify("updateLatestStatus");
          open(null, null);
        }
        return;
      }
      if (!request.manual) {
        try {
          if (window.localStorage.getItem(IGNORED_VERSION_KEY) === payload.latestVersion) return;
        } catch {
          /* Restricted storage. */
        }
      }
      open(payload, installed);
    } catch {
      if (request.manual && !signal.aborted) notify("updateErrorStatus");
    } finally {
      pending = null;
    }
  };
}
