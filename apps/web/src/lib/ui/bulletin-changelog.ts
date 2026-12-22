const SHANGHAI_YMD = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Formats an ISO timestamp as `YYYY-MM-DD` in Asia/Shanghai timezone. */
export function formatShanghaiDate(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) {
    return iso.slice(0, 10);
  }
  const parts = SHANGHAI_YMD.formatToParts(new Date(parsed));
  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;
  if (year && month && day) return `${year}-${month}-${day}`;
  return iso.slice(0, 10);
}

export interface ParsedChangelogVersion {
  readonly version: string;
  readonly dateLabel: string | null;
  readonly extraTitle: string;
  readonly contentHtml: string;
}

const VERSION_H3_RE = /<h3[^>]*>([\s\S]*?)<\/h3>/gi;
const VERSION_TOKEN_RE = /^(v\d+\.\d+(?:\.\d+)?)(?:\s*[（(]([^）)]+)[）)])?(.*)$/i;
const SUMMARY_VERSION_SUFFIX_RE = /[（(]\s*(?:截至|至)\s*(v\d+\.\d+(?:\.\d+)?)\s*[）)]/i;

function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .trim();
}

/**
 * Splits sanitized changelog HTML containing `<h3>vX.Y.Z（YYYY-MM-DD）</h3><ul>...</ul>`
 * blocks into structured version segments so every release is visually distinct.
 * Returns `null` when the bulletin detail is not a versioned changelog.
 */
export function parseChangelogVersions(detailHtml: string | null): ParsedChangelogVersion[] | null {
  if (!detailHtml) return null;
  const matches = [...detailHtml.matchAll(VERSION_H3_RE)];
  if (matches.length === 0) return null;

  const versions: ParsedChangelogVersion[] = [];
  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i]!;
    const rawHeading = stripTags(match[1] ?? "");
    const parsed = VERSION_TOKEN_RE.exec(rawHeading);
    if (!parsed?.[1]) return null;

    const startIdx = (match.index ?? 0) + match[0].length;
    const endIdx =
      i + 1 < matches.length ? (matches[i + 1]!.index ?? detailHtml.length) : detailHtml.length;
    const contentHtml = detailHtml.slice(startIdx, endIdx).trim();

    versions.push({
      version: parsed[1],
      dateLabel: parsed[2]?.trim() || null,
      extraTitle: parsed[3]?.trim() || "",
      contentHtml,
    });
  }

  return versions.length > 0 ? versions : null;
}

/**
 * Extracts concise B2-H2 header metadata (latest version tag + cleaned title HTML without
 * redundant trailing `(截至 vX.Y.Z)` when the version badge is displayed on the right).
 */
export function extractBulletinHeaderMeta(
  bodyHtml: string,
  detailHtml: string | null,
): {
  readonly latestVersion: string | null;
  readonly versionCount: number;
  readonly cleanSummaryHtml: string;
} {
  const parsed = parseChangelogVersions(detailHtml);
  const versionFromDetail = parsed?.[0]?.version ?? null;
  const versionFromBody = SUMMARY_VERSION_SUFFIX_RE.exec(bodyHtml)?.[1] ?? null;
  const latestVersion = versionFromDetail ?? versionFromBody;
  const cleanSummaryHtml = latestVersion
    ? bodyHtml
        .replace(SUMMARY_VERSION_SUFFIX_RE, "")
        .replace(/\s+<\/p>/g, "</p>")
        .trim()
    : bodyHtml;

  return {
    latestVersion,
    versionCount: parsed?.length ?? 0,
    cleanSummaryHtml,
  };
}
