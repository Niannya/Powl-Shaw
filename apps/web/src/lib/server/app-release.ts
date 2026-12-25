import release from "../../config/mobile-releases/3.0.1.json";

export const REPO_SLUG = "Tzimtzum414/PowlShaw";
export const GITHUB_RELEASES_API = `https://api.github.com/repos/${REPO_SLUG}/releases?per_page=10`;
export const GITHUB_RELEASES_ATOM = `https://github.com/${REPO_SLUG}/releases.atom`;
export const LATEST_RELEASE_PAGE_URL = `https://github.com/${REPO_SLUG}/releases/latest`;
const CACHE_TTL_MS = 30 * 1000;
const TAG_TARGET_CACHE_TTL_MS = 5 * 60 * 1000;

export const APP_TAG_RE = /^app-v(\d+\.\d+\.\d+)$/;
export const SAFE_ASSET_FILENAME_RE = /^[A-Za-z0-9._-]+\.(?:apk|ipa)$/;

export type AppDownloadPlatform = "android" | "ios";

export interface AppVersionPayload {
  readonly latestVersion: string;
  readonly tagName: string;
  readonly title: string;
  readonly notesSummary: readonly string[];
  readonly releaseUrl: string;
  readonly androidApkUrl: string | null;
  readonly iosIpaUrl: string | null;
  readonly directAndroidApkUrl: string | null;
  readonly directIosIpaUrl: string | null;
  readonly androidApkSizeBytes?: number | null;
  readonly iosIpaSizeBytes?: number | null;
  readonly publishedAt: string | null;
  readonly source: "github" | "atom" | "fallback";
}

export interface TaggedAssetTarget {
  readonly url: string;
  readonly fileName: string;
  readonly byteSize: number | null;
  readonly fingerprint: string | null;
}

interface GitHubReleaseAsset {
  readonly id?: number;
  readonly name?: string;
  readonly size?: number;
  readonly updated_at?: string;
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

export function buildDirectDownloadPath(tagName: string, platform: AppDownloadPlatform): string {
  return `/api/app/download/${encodeURIComponent(tagName)}/${platform}`;
}

export function resolveCanonicalDirectOrigin(requestUrl: string): string {
  let reqOrigin: URL;
  try {
    reqOrigin = new URL(requestUrl);
  } catch {
    return "https://powlshaw.com";
  }
  if (!reqOrigin.hostname.toLowerCase().endsWith(".vercel.app")) {
    return reqOrigin.origin;
  }
  const configured = process.env["NEXT_PUBLIC_SITE_URL"]?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === "https:" && !parsed.hostname.toLowerCase().endsWith(".vercel.app")) {
        return parsed.origin;
      }
    } catch {
      // Fall back to request origin when NEXT_PUBLIC_SITE_URL is malformed.
    }
  }
  return reqOrigin.origin;
}

export function sanitizeFingerprint(raw: string): string | null {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]+/g, "").slice(0, 64);
  return cleaned.length > 0 ? cleaned : null;
}

function buildGithubAssetFingerprint(asset: GitHubReleaseAsset | undefined): string | null {
  if (!asset) return null;
  const parts: string[] = [];
  if (typeof asset.id === "number" && Number.isSafeInteger(asset.id) && asset.id > 0) {
    parts.push(`gh${asset.id}`);
  }
  if (typeof asset.size === "number" && Number.isSafeInteger(asset.size) && asset.size > 0) {
    parts.push(`s${asset.size}`);
  }
  if (typeof asset.updated_at === "string" && asset.updated_at.trim().length > 0) {
    const epoch = Date.parse(asset.updated_at);
    if (Number.isFinite(epoch) && epoch > 0) {
      parts.push(`t${Math.floor(epoch / 1000)}`);
    }
  }
  return parts.length > 0 ? sanitizeFingerprint(parts.join("-")) : null;
}

function validAssetByteSize(asset: GitHubReleaseAsset | undefined): number | null {
  if (!asset || typeof asset.size !== "number") return null;
  return Number.isSafeInteger(asset.size) && asset.size > 0 ? asset.size : null;
}

export function canonicalAssetFileName(
  tagName: string,
  platform: AppDownloadPlatform,
): string | null {
  const match = APP_TAG_RE.exec(tagName);
  if (!match?.[1]) return null;
  const version = match[1];
  return platform === "android"
    ? `PowlShaw-v${version}-android-release.apk`
    : `PowlShaw-v${version}-ios-unsigned.ipa`;
}

export function safeGithubReleaseUrl(url: string | undefined): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  return trimmed.startsWith(`https://github.com/${REPO_SLUG}/releases`) ? trimmed : null;
}

export function safeTaggedAssetDownloadUrl(
  tagName: string,
  url: string | undefined,
): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  const prefix = `https://github.com/${REPO_SLUG}/releases/download/${tagName}/`;
  if (!trimmed.startsWith(prefix)) return null;
  const fileName = trimmed.slice(prefix.length);
  if (!SAFE_ASSET_FILENAME_RE.test(fileName)) return null;
  return trimmed;
}

const FALLBACK_PAYLOAD: AppVersionPayload = {
  latestVersion: release.version,
  tagName: `app-v${release.version}`,
  title: `破晓 PowlShaw App v${release.version}`,
  notesSummary: release.highlights,
  releaseUrl: LATEST_RELEASE_PAGE_URL,
  androidApkUrl: null,
  iosIpaUrl: null,
  directAndroidApkUrl: null,
  directIosIpaUrl: null,
  androidApkSizeBytes: null,
  iosIpaSizeBytes: null,
  publishedAt: null,
  source: "fallback",
};

const METADATA_BULLET_RE = /^(?:线上站点|应用包名|Android\s*签名状态|iOS\s*构建状态)[：:]/i;
const HIGHLIGHTS_HEADING_RE =
  /^#{2,4}\s*(?:核心更新亮点|更新亮点|更新内容|更新日志|主要更新|What's Changed)/i;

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
      androidApkUrl: null,
      iosIpaUrl: null,
      directAndroidApkUrl: buildDirectDownloadPath(best.tagName, "android"),
      directIosIpaUrl: buildDirectDownloadPath(best.tagName, "ios"),
      androidApkSizeBytes: null,
      iosIpaSizeBytes: null,
      publishedAt: best.publishedAt,
      source: "atom",
    };
  } catch {
    return null;
  }
}

let cached: { readonly at: number; readonly payload: AppVersionPayload } | null = null;
const cachedLatestTargets = new Map<string, TaggedAssetTarget>();
const tagTargetCache = new Map<
  string,
  { readonly at: number; readonly target: TaggedAssetTarget }
>();

let inFlight: Promise<AppVersionPayload> | null = null;

export async function fetchLatestAppRelease(bypassCache: boolean): Promise<AppVersionPayload> {
  if (!bypassCache && cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.payload;
  }
  if (inFlight) return inFlight;
  const lookup = lookupRelease();
  inFlight = lookup;
  try {
    const payload = await lookup;
    if (inFlight === lookup && payload.source !== "fallback") cached = { at: Date.now(), payload };
    return payload;
  } finally {
    if (inFlight === lookup) inFlight = null;
  }
}

function githubApiHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "PowlShaw-App-Version-Check",
  };
  const githubToken = process.env["GITHUB_TOKEN"]?.trim();
  if (githubToken) {
    headers["Authorization"] = `Bearer ${githubToken}`;
  }
  return headers;
}

function pickPreferredPlatformAsset(
  assets: readonly GitHubReleaseAsset[],
  platform: AppDownloadPlatform,
): GitHubReleaseAsset | undefined {
  if (platform === "android") {
    return (
      assets.find(
        (a) => typeof a.name === "string" && a.name.endsWith("-android-arm64-release.apk"),
      ) ?? assets.find((a) => typeof a.name === "string" && a.name.endsWith(".apk"))
    );
  }
  return assets.find((a) => typeof a.name === "string" && a.name.endsWith(".ipa"));
}

async function lookupRelease(): Promise<AppVersionPayload> {
  try {
    const res = await fetch(GITHUB_RELEASES_API, {
      headers: githubApiHeaders(),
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
              APP_TAG_RE.test(item.tag_name),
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
          const apk = pickPreferredPlatformAsset(assets, "android");
          const ipa = pickPreferredPlatformAsset(assets, "ios");
          const androidApkUrl = safeGithubReleaseUrl(apk?.browser_download_url);
          const iosIpaUrl = safeGithubReleaseUrl(ipa?.browser_download_url);
          const androidVerified = safeTaggedAssetDownloadUrl(
            match.tag_name,
            apk?.browser_download_url,
          );
          if (androidVerified) {
            cachedLatestTargets.set(`${match.tag_name}:android`, {
              url: androidVerified,
              fileName: androidVerified.slice(androidVerified.lastIndexOf("/") + 1),
              byteSize: validAssetByteSize(apk),
              fingerprint: buildGithubAssetFingerprint(apk),
            });
          }
          const iosVerified = safeTaggedAssetDownloadUrl(match.tag_name, ipa?.browser_download_url);
          if (iosVerified) {
            cachedLatestTargets.set(`${match.tag_name}:ios`, {
              url: iosVerified,
              fileName: iosVerified.slice(iosVerified.lastIndexOf("/") + 1),
              byteSize: validAssetByteSize(ipa),
              fingerprint: buildGithubAssetFingerprint(ipa),
            });
          }
          return {
            latestVersion: match.tag_name.replace(/^app-v/, ""),
            tagName: match.tag_name,
            title: match.name?.trim() || `破晓 PowlShaw App ${match.tag_name}`,
            notesSummary: typeof match.body === "string" ? extractSummaryLines(match.body) : [],
            releaseUrl: safeGithubReleaseUrl(match.html_url) ?? LATEST_RELEASE_PAGE_URL,
            androidApkUrl,
            iosIpaUrl,
            directAndroidApkUrl: androidApkUrl
              ? buildDirectDownloadPath(match.tag_name, "android")
              : null,
            directIosIpaUrl: iosIpaUrl ? buildDirectDownloadPath(match.tag_name, "ios") : null,
            androidApkSizeBytes: validAssetByteSize(apk),
            iosIpaSizeBytes: validAssetByteSize(ipa),
            publishedAt: match.published_at ?? null,
            source: "github",
          };
        }
      }
    }
  } catch {
    // Fall through to rate-limit-free public Atom feed below
  }

  return (await fetchLatestFromAtomFeed()) ?? FALLBACK_PAYLOAD;
}

export async function resolveTaggedAssetTarget(
  tagName: string,
  platform: AppDownloadPlatform,
): Promise<TaggedAssetTarget | null> {
  if (!APP_TAG_RE.test(tagName)) return null;
  const ext = platform === "android" ? ".apk" : ".ipa";
  const cacheKey = `${tagName}:${platform}`;

  // Reuse recent tag target metadata to avoid exhausting unauthenticated GitHub API quota.
  const cachedEntry = tagTargetCache.get(cacheKey);
  if (cachedEntry && Date.now() - cachedEntry.at < TAG_TARGET_CACHE_TTL_MS) {
    return cachedEntry.target;
  }

  // Reuse in-memory latest release cache when the requested tag matches.
  if (cached && cached.payload.tagName === tagName) {
    const rich = cachedLatestTargets.get(cacheKey);
    if (rich) return rich;
    const candidate =
      platform === "android" ? cached.payload.androidApkUrl : cached.payload.iosIpaUrl;
    const verified = safeTaggedAssetDownloadUrl(tagName, candidate ?? undefined);
    if (verified) {
      const fileName = verified.slice(verified.lastIndexOf("/") + 1);
      return {
        url: verified,
        fileName,
        byteSize:
          platform === "android"
            ? (cached.payload.androidApkSizeBytes ?? null)
            : (cached.payload.iosIpaSizeBytes ?? null),
        fingerprint: null,
      };
    }
  }

  // Try exact tag lookup on GitHub Releases API to support custom asset filenames & fingerprinting.
  try {
    const tagApiUrl = `https://api.github.com/repos/${REPO_SLUG}/releases/tags/${encodeURIComponent(tagName)}`;
    const res = await fetch(tagApiUrl, {
      headers: githubApiHeaders(),
      signal: AbortSignal.timeout(4500),
      cache: "no-store",
    });
    if (res.ok) {
      const item = (await res.json()) as GitHubReleaseItem;
      if (item && !item.draft && !item.prerelease && Array.isArray(item.assets)) {
        const asset = pickPreferredPlatformAsset(item.assets, platform);
        const verified = safeTaggedAssetDownloadUrl(tagName, asset?.browser_download_url);
        if (verified) {
          const fileName = verified.slice(verified.lastIndexOf("/") + 1);
          const resolved: TaggedAssetTarget = {
            url: verified,
            fileName,
            byteSize: validAssetByteSize(asset),
            fingerprint: buildGithubAssetFingerprint(asset),
          };
          tagTargetCache.set(cacheKey, { at: Date.now(), target: resolved });
          return resolved;
        }
      }
      // If GitHub API confirmed the release exists without this platform asset, do not guess.
      if (res.status === 200) return null;
    } else if (res.status === 404) {
      return null;
    }
  } catch {
    // Fall back to deterministic canonical release asset URL when API is rate-limited or unreachable.
  }

  const canonical = canonicalAssetFileName(tagName, platform);
  if (!canonical) return null;
  return {
    url: `https://github.com/${REPO_SLUG}/releases/download/${tagName}/${canonical}`,
    fileName: canonical,
    byteSize: null,
    fingerprint: null,
  };
}
