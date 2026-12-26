import release from "../../config/mobile-releases/3.0.3.json";

export const REPO_SLUG = "Tzimtzum414/PowlShaw";
export const GITHUB_RELEASES_API = `https://api.github.com/repos/${REPO_SLUG}/releases?per_page=10`;
export const GITHUB_RELEASES_ATOM = `https://github.com/${REPO_SLUG}/releases.atom`;
export const LATEST_RELEASE_PAGE_URL = `https://github.com/${REPO_SLUG}/releases/latest`;
const CACHE_TTL_MS = 30 * 1000;
const PUBLIC_REFRESH_COOLDOWN_MS = 15 * 1000;
const MISSING_TAG_CACHE_TTL_MS = 60 * 1000;
const MAX_MISSING_TAG_CACHE_ENTRIES = 128;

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
  readonly state?: string;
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

// Native update_info parses three canonical unsigned 64-bit components.
function isUpdateTag(tag: string): boolean {
  const version = APP_TAG_RE.exec(tag)?.[1];
  return (
    !!version &&
    version
      .split(".")
      .every(
        (part) =>
          part.length <= 20 &&
          (part === "0" || !part.startsWith("0")) &&
          BigInt(part) <= 18446744073709551615n,
      )
  );
}

function compareAppTagSemver(aTag: string, bTag: string): number {
  const a = aTag.slice(5).split(".").map(BigInt);
  const b = bTag.slice(5).split(".").map(BigInt);
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i]! > b[i]! ? 1 : -1;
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
      if (!tagName || !isUpdateTag(tagName) || !href) continue;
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
      // Atom describes the release, but does not confirm either installer.
      directAndroidApkUrl: null,
      directIosIpaUrl: null,
      androidApkSizeBytes: null,
      iosIpaSizeBytes: null,
      publishedAt: best.publishedAt,
      source: "atom",
    };
  } catch {
    return null;
  }
}

type PlatformTargets = Readonly<Record<AppDownloadPlatform, TaggedAssetTarget | null>>;
interface CachedTargets {
  readonly at: number;
  readonly assets: PlatformTargets;
}
interface ReleaseSnapshot {
  readonly at: number;
  readonly payload: AppVersionPayload;
  readonly targets: Map<string, CachedTargets>;
}

let snapshot: ReleaseSnapshot = { at: 0, payload: FALLBACK_PAYLOAD, targets: new Map() };
let inFlight: Promise<AppVersionPayload> | null = null;
const pendingTags = new Map<string, Promise<PlatformTargets | undefined>>();
const missingTagCache = new Map<string, number>();
let lastPublicRefreshAt: number | null = null;

export async function fetchLatestAppRelease(
  bypassCache: boolean,
  options: { readonly publicRefresh?: boolean } = {},
): Promise<AppVersionPayload> {
  if (bypassCache && options.publicRefresh) {
    if (inFlight) return inFlight;
    const now = Date.now();
    if (lastPublicRefreshAt !== null && now - lastPublicRefreshAt < PUBLIC_REFRESH_COOLDOWN_MS) {
      return snapshot.payload;
    }
    lastPublicRefreshAt = now;
  }
  if (
    !bypassCache &&
    snapshot.payload.source !== "fallback" &&
    Date.now() - snapshot.at < CACHE_TTL_MS
  ) {
    return snapshot.payload;
  }
  if (inFlight) return inFlight;
  const lookup = lookupRelease().then((next) => {
    // Publish the manifest and its complete asset set together, only on success.
    if (next) {
      snapshot = next;
      pendingTags.clear();
      for (const tagName of snapshot.targets.keys()) missingTagCache.delete(tagName);
    }
    return next?.payload ?? FALLBACK_PAYLOAD;
  });
  inFlight = lookup;
  try {
    return await lookup;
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

function platformTargets(tag: string, item: GitHubReleaseItem): PlatformTargets {
  let android: TaggedAssetTarget | null = null;
  let ios: TaggedAssetTarget | null = null;
  if (!item || item.draft || item.prerelease || !Array.isArray(item.assets))
    return { android, ios };
  for (const asset of item.assets) {
    const url = safeTaggedAssetDownloadUrl(tag, asset?.browser_download_url);
    if (!url) continue;
    if (asset.state !== undefined && asset.state !== "uploaded") continue;
    if (asset.size !== undefined && validAssetByteSize(asset) === null) continue;
    const fileName = url.slice(url.lastIndexOf("/") + 1);
    if (asset.name !== fileName) continue;
    const target = {
      url,
      fileName,
      byteSize: validAssetByteSize(asset),
      fingerprint: buildGithubAssetFingerprint(asset),
    };
    if (fileName.endsWith(".ipa")) ios ??= target;
    else if (!android || fileName.endsWith("-android-arm64-release.apk")) android = target;
  }
  return { android, ios };
}

async function lookupRelease(): Promise<ReleaseSnapshot | null> {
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
              isUpdateTag(item.tag_name),
            ),
        );
        valid.sort((a, b) => {
          const semverDiff = compareAppTagSemver(b.tag_name, a.tag_name);
          if (semverDiff !== 0) return semverDiff;
          return (b.published_at ?? "").localeCompare(a.published_at ?? "");
        });
        const at = Date.now();
        const targets = new Map<string, CachedTargets>();
        // Record known absences as well as downloads. A withdrawn platform must
        // not fall through to an older exact-tag fingerprint or a guessed URL.
        for (const item of valid) {
          targets.set(item.tag_name, { at, assets: platformTargets(item.tag_name, item) });
        }
        for (const match of valid) {
          const { android, ios } = targets.get(match.tag_name)!.assets;
          if (!android && !ios) continue;
          const payload: AppVersionPayload = {
            latestVersion: match.tag_name.replace(/^app-v/, ""),
            tagName: match.tag_name,
            title: match.name?.trim() || `破晓 PowlShaw App ${match.tag_name}`,
            notesSummary: typeof match.body === "string" ? extractSummaryLines(match.body) : [],
            releaseUrl: safeGithubReleaseUrl(match.html_url) ?? LATEST_RELEASE_PAGE_URL,
            androidApkUrl: android?.url ?? null,
            iosIpaUrl: ios?.url ?? null,
            directAndroidApkUrl: android
              ? buildDirectDownloadPath(match.tag_name, "android")
              : null,
            directIosIpaUrl: ios ? buildDirectDownloadPath(match.tag_name, "ios") : null,
            androidApkSizeBytes: android?.byteSize ?? null,
            iosIpaSizeBytes: ios?.byteSize ?? null,
            publishedAt: match.published_at ?? null,
            source: "github",
          };
          return { at, payload, targets };
        }
        return { at, payload: FALLBACK_PAYLOAD, targets };
      }
    }
  } catch {
    // Fall through to rate-limit-free public Atom feed below
  }

  const payload = await fetchLatestFromAtomFeed();
  return payload ? { at: Date.now(), payload, targets: new Map() } : null;
}

export async function resolveTaggedAssetTarget(
  tagName: string,
  platform: AppDownloadPlatform,
): Promise<TaggedAssetTarget | null> {
  if (!APP_TAG_RE.test(tagName)) return null;
  const current = snapshot;
  const entry = current.targets.get(tagName);
  if (entry && Date.now() - entry.at < CACHE_TTL_MS) return entry.assets[platform];
  const missingAt = missingTagCache.get(tagName);
  if (missingAt !== undefined) {
    if (Date.now() - missingAt < MISSING_TAG_CACHE_TTL_MS) return null;
    missingTagCache.delete(tagName);
  }

  // Both platforms belong to the same upstream response. Share the request
  // until a new release snapshot supersedes this one.
  const lookup = pendingTags.get(tagName) ?? lookupTaggedAssets(tagName, current);
  pendingTags.set(tagName, lookup);
  let assets: PlatformTargets | undefined;
  try {
    assets = await lookup;
  } finally {
    if (pendingTags.get(tagName) === lookup) pendingTags.delete(tagName);
  }
  const newer = snapshot.targets.get(tagName);
  if (newer && newer !== entry && Date.now() - newer.at < CACHE_TTL_MS)
    return newer.assets[platform];
  if (assets) return assets[platform];

  const canonical = canonicalAssetFileName(tagName, platform);
  if (!canonical) return null;
  return {
    url: `https://github.com/${REPO_SLUG}/releases/download/${tagName}/${canonical}`,
    fileName: canonical,
    byteSize: null,
    fingerprint: null,
  };
}

async function lookupTaggedAssets(
  tagName: string,
  current: ReleaseSnapshot,
): Promise<PlatformTargets | undefined> {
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
      if (item?.tag_name !== undefined && item.tag_name !== tagName)
        return { android: null, ios: null };
      const assets = platformTargets(tagName, item);
      missingTagCache.delete(tagName);
      if (current === snapshot) current.targets.set(tagName, { at: Date.now(), assets });
      return assets;
    } else if (res.status === 404) {
      if (missingTagCache.size >= MAX_MISSING_TAG_CACHE_ENTRIES && !missingTagCache.has(tagName)) {
        const oldest = missingTagCache.keys().next().value;
        if (typeof oldest === "string") missingTagCache.delete(oldest);
      }
      missingTagCache.set(tagName, Date.now());
      return { android: null, ios: null };
    }
  } catch {
    // Fall back to a canonical URL only when the API could not confirm availability.
  }

  return undefined;
}
