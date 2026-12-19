import { connection, NextResponse } from "next/server";

const REPO_SLUG = "Tzimtzum414/PowlShaw";
const GITHUB_RELEASES_API = `https://api.github.com/repos/${REPO_SLUG}/releases?per_page=10`;
const GITHUB_RELEASES_ATOM = `https://github.com/${REPO_SLUG}/releases.atom`;
const LATEST_RELEASE_PAGE_URL = `https://github.com/${REPO_SLUG}/releases/latest`;
const CACHE_TTL_MS = 30 * 1000;

export interface AppVersionPayload {
  readonly latestVersion: string;
  readonly tagName: string;
  readonly title: string;
  readonly notesSummary: readonly string[];
  readonly releaseUrl: string;
  readonly androidApkUrl: string | null;
  readonly iosIpaUrl: string | null;
  readonly publishedAt: string | null;
  readonly source: "github" | "atom" | "fallback";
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
  latestVersion: "0.2.3",
  tagName: "app-v0.2.3",
  title: "破晓 PowlShaw App v0.2.3",
  notesSummary: [],
  releaseUrl: LATEST_RELEASE_PAGE_URL,
  androidApkUrl: null,
  iosIpaUrl: null,
  publishedAt: null,
  source: "fallback",
};

const METADATA_BULLET_RE = /^(?:线上站点|应用包名|Android\s*签名状态|iOS\s*构建状态)[：:]/i;
const HIGHLIGHTS_HEADING_RE =
  /^#{2,4}\s*(?:核心更新亮点|更新亮点|更新内容|更新日志|主要更新|What's Changed)/i;

function safeGithubReleaseUrl(url: string | undefined): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  return trimmed.startsWith(`https://github.com/${REPO_SLUG}/releases`) ? trimmed : null;
}

function compareAppTagSemver(aTag: string, bTag: string): number {
  const parse = (tag: string) =>
    tag
      .replace(/^app-v/, "")
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const pa = parse(aTag);
  const pb = parse(bTag);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function cleanBulletText(raw: string): string {
  return raw
    .replace(/^[-*]\s+/, "")
    .replace(/\*\*/g, "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

function extractSummaryLines(body: string): readonly string[] {
  const rawLines = body.split(/\r?\n/).map((line) => line.trim());

  // Prefer the dedicated highlights/changelog section so metadata bullets don't crowd out real updates.
  const sectionIdx = rawLines.findIndex((line) => HIGHLIGHTS_HEADING_RE.test(line));
  if (sectionIdx >= 0) {
    const sectionBullets: string[] = [];
    for (let i = sectionIdx + 1; i < rawLines.length; i += 1) {
      const line = rawLines[i] ?? "";
      if (/^#{1,4}\s+/.test(line)) break;
      if (!/^[-*]\s+/.test(line)) continue;
      const cleaned = cleanBulletText(line);
      if (cleaned && !METADATA_BULLET_RE.test(cleaned)) {
        sectionBullets.push(cleaned);
      }
      if (sectionBullets.length >= 8) break;
    }
    if (sectionBullets.length > 0) return sectionBullets;
  }

  return rawLines
    .filter((line) => /^[-*]\s+/.test(line))
    .map(cleanBulletText)
    .filter((line) => line.length > 0 && !METADATA_BULLET_RE.test(line))
    .slice(0, 8);
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function stripHtmlTags(html: string): string {
  return decodeHtmlEntities(
    html.replace(/<\/?(?:strong|b|em|i|code|a|span)\b[^>]*>/gi, "").replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

function extractSummaryLinesFromAtomHtml(rawContent: string): readonly string[] {
  const html = decodeHtmlEntities(rawContent);
  // Scope to highlights section if present in rendered GitHub release HTML.
  const headingMatch =
    /<h[2-4][^>]*>[^<]*(?:核心更新亮点|更新亮点|更新内容|更新日志|主要更新|What's Changed)[^<]*<\/h[2-4]>([\s\S]*?)(?:<h[2-4]\b|$)/i.exec(
      html,
    );
  const scope = headingMatch?.[1] ?? html;
  const bullets: string[] = [];
  const liRe = /<li[^>]*>([\s\S]*?)<\/li>/gi;
  let m: RegExpExecArray | null;
  while ((m = liRe.exec(scope)) !== null) {
    const text = stripHtmlTags(m[1] ?? "").slice(0, 240);
    if (!text || METADATA_BULLET_RE.test(text)) continue;
    bullets.push(text);
    if (bullets.length >= 8) break;
  }
  return bullets;
}

async function fetchLatestFromAtomFeed(): Promise<AppVersionPayload | null> {
  try {
    const res = await fetch(GITHUB_RELEASES_ATOM, {
      headers: {
        accept: "application/atom+xml, application/xml, text/xml",
        "user-agent": "PowlShaw-App-Version-Check",
      },
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const xml = await res.text();
    const entryRe = /<entry>([\s\S]*?)<\/entry>/gi;
    const candidates: Array<{
      tagName: string;
      title: string;
      releaseUrl: string;
      publishedAt: string | null;
      notesSummary: readonly string[];
    }> = [];
    let match: RegExpExecArray | null;
    while ((match = entryRe.exec(xml)) !== null) {
      const entry = match[1] ?? "";
      const linkMatch = /<link[^>]+href="([^"]*\/releases\/tag\/(app-v\d+\.\d+\.\d+))"/i.exec(
        entry,
      );
      const tagName = linkMatch?.[2];
      const href = safeGithubReleaseUrl(linkMatch?.[1]);
      if (!tagName || !href) continue;
      const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(entry);
      const updatedMatch = /<updated[^>]*>([\s\S]*?)<\/updated>/i.exec(entry);
      const contentMatch = /<content[^>]*>([\s\S]*?)<\/content>/i.exec(entry);
      candidates.push({
        tagName,
        title: titleMatch?.[1] ? stripHtmlTags(titleMatch[1]) : `破晓 PowlShaw App ${tagName}`,
        releaseUrl: href,
        publishedAt: updatedMatch?.[1]?.trim() || null,
        notesSummary: contentMatch?.[1] ? extractSummaryLinesFromAtomHtml(contentMatch[1]) : [],
      });
    }
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => compareAppTagSemver(b.tagName, a.tagName));
    const best = candidates[0]!;
    const latestVersion = best.tagName.replace(/^app-v/, "");
    return {
      latestVersion,
      tagName: best.tagName,
      title: best.title,
      notesSummary: best.notesSummary,
      releaseUrl: best.releaseUrl,
      androidApkUrl: `https://github.com/${REPO_SLUG}/releases/download/${best.tagName}/PowlShaw-v${latestVersion}-android-release.apk`,
      iosIpaUrl: `https://github.com/${REPO_SLUG}/releases/download/${best.tagName}/PowlShaw-v${latestVersion}-ios-unsigned.ipa`,
      publishedAt: best.publishedAt,
      source: "atom",
    };
  } catch {
    return null;
  }
}

let cached: { readonly at: number; readonly payload: AppVersionPayload } | null = null;

async function fetchLatestAppRelease(bypassCache: boolean): Promise<AppVersionPayload> {
  if (!bypassCache && cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.payload;
  }
  try {
    const headers: Record<string, string> = {
      accept: "application/vnd.github+json",
      "user-agent": "PowlShaw-App-Version-Check",
    };
    const githubToken = process.env["GITHUB_TOKEN"]?.trim();
    if (githubToken) {
      headers["Authorization"] = `Bearer ${githubToken}`;
    }
    const res = await fetch(GITHUB_RELEASES_API, {
      headers,
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (res.ok) {
      const items = (await res.json()) as unknown;
      if (Array.isArray(items)) {
        const valid = (items as GitHubReleaseItem[]).filter(
          (item): item is GitHubReleaseItem & { readonly tag_name: string } =>
            Boolean(
              item &&
              !item.draft &&
              !item.prerelease &&
              typeof item.tag_name === "string" &&
              /^app-v\d+\.\d+\.\d+$/.test(item.tag_name),
            ),
        );
        valid.sort((a, b) => {
          const semverDiff = compareAppTagSemver(b.tag_name, a.tag_name);
          if (semverDiff !== 0) return semverDiff;
          return (b.published_at ?? "").localeCompare(a.published_at ?? "");
        });
        const match = valid[0];
        if (match) {
          const assets = Array.isArray(match.assets) ? match.assets : [];
          const apk = assets.find((a) => typeof a.name === "string" && a.name.endsWith(".apk"));
          const ipa = assets.find((a) => typeof a.name === "string" && a.name.endsWith(".ipa"));
          const payload: AppVersionPayload = {
            latestVersion: match.tag_name.replace(/^app-v/, ""),
            tagName: match.tag_name,
            title: match.name?.trim() || `破晓 PowlShaw App ${match.tag_name}`,
            notesSummary: typeof match.body === "string" ? extractSummaryLines(match.body) : [],
            releaseUrl: safeGithubReleaseUrl(match.html_url) ?? LATEST_RELEASE_PAGE_URL,
            androidApkUrl: safeGithubReleaseUrl(apk?.browser_download_url),
            iosIpaUrl: safeGithubReleaseUrl(ipa?.browser_download_url),
            publishedAt: match.published_at ?? null,
            source: "github",
          };
          cached = { at: Date.now(), payload };
          return payload;
        }
      }
    }
  } catch {
    // Fall through to rate-limit-free public Atom feed below
  }

  const atomPayload = await fetchLatestFromAtomFeed();
  if (atomPayload) {
    cached = { at: Date.now(), payload: atomPayload };
    return atomPayload;
  }

  return cached?.payload ?? FALLBACK_PAYLOAD;
}

export async function GET(request?: Request): Promise<Response> {
  await connection();
  let fresh = false;
  if (request?.url) {
    try {
      fresh = new URL(request.url).searchParams.get("fresh") === "1";
    } catch {
      fresh = false;
    }
  }
  const payload = await fetchLatestAppRelease(fresh);
  return new NextResponse(JSON.stringify(payload), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": fresh
        ? "no-store, max-age=0"
        : "public, max-age=30, stale-while-revalidate=60",
    },
  });
}
