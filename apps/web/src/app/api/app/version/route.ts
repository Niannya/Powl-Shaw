import { connection, NextResponse } from "next/server";

const GITHUB_RELEASES_API =
  "https://api.github.com/repos/Tzimtzum414/PowlShaw/releases?per_page=10";
const RELEASES_PAGE_URL = "https://github.com/Tzimtzum414/PowlShaw/releases";
const CACHE_TTL_MS = 10 * 60 * 1000;

export interface AppVersionPayload {
  readonly latestVersion: string;
  readonly tagName: string;
  readonly title: string;
  readonly notesSummary: readonly string[];
  readonly releaseUrl: string;
  readonly androidApkUrl: string | null;
  readonly iosIpaUrl: string | null;
  readonly publishedAt: string | null;
  readonly source: "github" | "fallback";
}

interface GitHubReleaseAsset {
  readonly name?: string;
  readonly browser_download_url?: string;
}

interface GitHubReleaseItem {
  readonly tag_name?: string;
  readonly name?: string;
  readonly body?: string;
  readonly html_url?: string;
  readonly draft?: boolean;
  readonly prerelease?: boolean;
  readonly published_at?: string;
  readonly assets?: readonly GitHubReleaseAsset[];
}

const FALLBACK_PAYLOAD: AppVersionPayload = {
  latestVersion: "0.2.2",
  tagName: "app-v0.2.2",
  title: "破晓 PowlShaw App v0.2.2",
  notesSummary: [],
  releaseUrl: RELEASES_PAGE_URL,
  androidApkUrl: null,
  iosIpaUrl: null,
  publishedAt: null,
  source: "fallback",
};

function safeGithubReleaseUrl(url: string | undefined): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  return trimmed.startsWith("https://github.com/Tzimtzum414/PowlShaw/releases") ? trimmed : null;
}

let cached: { readonly at: number; readonly payload: AppVersionPayload } | null = null;

function extractSummaryLines(body: string): readonly string[] {
  const lines = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+/.test(line))
    .map((line) =>
      line
        .replace(/^[-*]\s+/, "")
        .replace(/\*\*/g, "")
        .slice(0, 96),
    );
  return lines.slice(0, 5);
}

async function fetchLatestAppRelease(): Promise<AppVersionPayload> {
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.payload;
  }
  try {
    const res = await fetch(GITHUB_RELEASES_API, {
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "PowlShaw-App-Version-Check",
      },
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (!res.ok) {
      return cached?.payload ?? FALLBACK_PAYLOAD;
    }
    const items = (await res.json()) as unknown;
    if (!Array.isArray(items)) {
      return cached?.payload ?? FALLBACK_PAYLOAD;
    }
    const match = (items as GitHubReleaseItem[]).find(
      (item) =>
        item &&
        !item.draft &&
        !item.prerelease &&
        typeof item.tag_name === "string" &&
        /^app-v\d+\.\d+\.\d+$/.test(item.tag_name),
    );
    if (!match || !match.tag_name) {
      return cached?.payload ?? FALLBACK_PAYLOAD;
    }
    const assets = Array.isArray(match.assets) ? match.assets : [];
    const apk = assets.find((a) => typeof a.name === "string" && a.name.endsWith(".apk"));
    const ipa = assets.find((a) => typeof a.name === "string" && a.name.endsWith(".ipa"));
    const payload: AppVersionPayload = {
      latestVersion: match.tag_name.replace(/^app-v/, ""),
      tagName: match.tag_name,
      title: match.name?.trim() || `破晓 PowlShaw App ${match.tag_name}`,
      notesSummary: typeof match.body === "string" ? extractSummaryLines(match.body) : [],
      releaseUrl: safeGithubReleaseUrl(match.html_url) ?? RELEASES_PAGE_URL,
      androidApkUrl: safeGithubReleaseUrl(apk?.browser_download_url),
      iosIpaUrl: safeGithubReleaseUrl(ipa?.browser_download_url),
      publishedAt: match.published_at ?? null,
      source: "github",
    };
    cached = { at: Date.now(), payload };
    return payload;
  } catch {
    return cached?.payload ?? FALLBACK_PAYLOAD;
  }
}

export async function GET(): Promise<Response> {
  await connection();
  const payload = await fetchLatestAppRelease();
  return new NextResponse(JSON.stringify(payload), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": "public, max-age=300, stale-while-revalidate=600",
    },
  });
}
