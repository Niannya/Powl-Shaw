import type { Metadata } from "next";
import { cacheLife, cacheTag } from "next/cache";
import { connection } from "next/server";
import { CACHE_TAGS } from "@powlshaw/contracts";
import { RouteHeadingFocus } from "@/components/primitives/RouteHeadingFocus";
import { BreadcrumbBar } from "@/components/editorial/BreadcrumbBar";
import { getResolvedExtraCopyCached, getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { getDatabase } from "@/server/db";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const copy = await getResolvedSiteCopyCached();
  return {
    title: copy.pages.about.title,
    description: copy.pages.about.lead,
    robots: { index: true, follow: true },
  };
}

async function getAboutMarkdownCached(): Promise<string> {
  "use cache";
  cacheLife("days");
  cacheTag(CACHE_TAGS.about());
  try {
    const handle = await getDatabase();
    const res = await handle.client.execute({
      sql: "SELECT value_json FROM site_settings WHERE key = ? LIMIT 1",
      args: ["about.charter_md"],
    });
    const raw = res.rows[0]?.["value_json"];
    if (typeof raw !== "string") return "";
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "string" ? parsed.trim() : "";
  } catch {
    return "";
  }
}

interface MarkdownBlock {
  readonly kind: "h2" | "h3" | "ul" | "p";
  readonly lines: readonly string[];
}

function parseSimpleMarkdownBlocks(source: string): MarkdownBlock[] {
  const normalized = source.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];
  const rawBlocks = normalized.split(/\n{2,}/);
  const result: MarkdownBlock[] = [];
  for (const raw of rawBlocks) {
    const lines = raw
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) continue;
    const first = lines[0] ?? "";
    if (first.startsWith("### ")) {
      result.push({ kind: "h3", lines: [first.slice(4).trim()] });
      if (lines.length > 1) {
        result.push({ kind: "p", lines: lines.slice(1) });
      }
      continue;
    }
    if (first.startsWith("## ")) {
      result.push({ kind: "h2", lines: [first.slice(3).trim()] });
      if (lines.length > 1) {
        result.push({ kind: "p", lines: lines.slice(1) });
      }
      continue;
    }
    if (lines.every((line) => /^[-*]\s+/.test(line))) {
      result.push({
        kind: "ul",
        lines: lines.map((line) => line.replace(/^[-*]\s+/, "")),
      });
      continue;
    }
    result.push({ kind: "p", lines });
  }
  return result;
}

function renderInlineEmphasis(text: string): Array<string | { bold?: string; code?: string }> {
  const parts: Array<string | { bold?: string; code?: string }> = [];
  const tokenRegex = /\*\*([^*]+)\*\*|`([^`]+)`/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null = tokenRegex.exec(text);
  while (match !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    if (match[1] !== undefined) {
      parts.push({ bold: match[1] });
    } else if (match[2] !== undefined) {
      parts.push({ code: match[2] });
    }
    lastIndex = match.index + match[0].length;
    match = tokenRegex.exec(text);
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

/**
 * `/about` (`09 §2.5`):
 * Freely editable via `/desk/admin/bulletins` (`site_settings['about.charter_md']`).
 * Remains intentionally blank and quiet until curated content is saved by the editorial team.
 */
export default async function AboutPage() {
  await connection();
  const [copy, p3, markdown] = await Promise.all([
    getResolvedSiteCopyCached(),
    getResolvedExtraCopyCached("p3"),
    getAboutMarkdownCached(),
  ]);
  const blocks = parseSimpleMarkdownBlocks(markdown);

  return (
    <article
      aria-labelledby="about-page-heading"
      className="mx-auto min-h-[52vh] w-full max-w-[42rem] border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-6 py-8 sm:px-10"
    >
      <RouteHeadingFocus targetId="about-page-heading" />
      <BreadcrumbBar
        items={[
          { label: "首页", href: "/home" },
          { label: copy.pages.about.eyebrow || p3.about.pageTitle },
        ]}
      />

      <header className="border-b border-[var(--border-hair)] pb-5">
        <h1
          id="about-page-heading"
          tabIndex={-1}
          className="m-0 font-[family-name:var(--font-display-serif)] text-[clamp(1.6rem,2.6vw,2.1rem)] leading-[1.3] font-normal tracking-[0.04em] text-[var(--ink-primary)] outline-none"
        >
          {copy.pages.about.eyebrow || p3.about.pageTitle}
        </h1>
      </header>

      {blocks.length > 0 ? (
        <div className="ps-prose mt-8 flex flex-col gap-5 font-[family-name:var(--font-body-serif)] text-[1rem] leading-[1.92] text-[var(--ink-primary)]">
          {blocks.map((block, bIdx) => {
            if (block.kind === "h2") {
              return (
                <h2
                  key={bIdx}
                  className="m-0 mt-4 border-b border-[var(--border-hair)] pb-2 font-[family-name:var(--font-display-serif)] text-[1.25rem] font-normal tracking-[0.03em] text-[var(--ink-primary)]"
                >
                  {block.lines[0]}
                </h2>
              );
            }
            if (block.kind === "h3") {
              return (
                <h3
                  key={bIdx}
                  className="m-0 mt-2 font-[family-name:var(--font-display-serif)] text-[1.08rem] font-medium text-[var(--ink-primary)]"
                >
                  {block.lines[0]}
                </h3>
              );
            }
            if (block.kind === "ul") {
              return (
                <ul key={bIdx} className="m-0 flex list-disc flex-col gap-2.5 pl-5">
                  {block.lines.map((line, lIdx) => (
                    <li key={lIdx} className="text-[var(--ink-primary)]">
                      {renderInlineEmphasis(line).map((part, pIdx) => {
                        if (typeof part === "string") return <span key={pIdx}>{part}</span>;
                        if (part.bold) {
                          return (
                            <strong key={pIdx} className="font-semibold text-[var(--ink-primary)]">
                              {part.bold}
                            </strong>
                          );
                        }
                        return (
                          <code
                            key={pIdx}
                            className="bg-[var(--bg-whisper)] px-1 font-[family-name:var(--font-mono)] text-[0.86em]"
                          >
                            {part.code}
                          </code>
                        );
                      })}
                    </li>
                  ))}
                </ul>
              );
            }
            return (
              <p key={bIdx} className="m-0 text-[var(--ink-primary)]">
                {block.lines.map((line, lIdx) => (
                  <span key={lIdx}>
                    {lIdx > 0 ? <br /> : null}
                    {renderInlineEmphasis(line).map((part, pIdx) => {
                      if (typeof part === "string") return <span key={pIdx}>{part}</span>;
                      if (part.bold) {
                        return (
                          <strong key={pIdx} className="font-semibold text-[var(--ink-primary)]">
                            {part.bold}
                          </strong>
                        );
                      }
                      return (
                        <code
                          key={pIdx}
                          className="bg-[var(--bg-whisper)] px-1 font-[family-name:var(--font-mono)] text-[0.86em]"
                        >
                          {part.code}
                        </code>
                      );
                    })}
                  </span>
                ))}
              </p>
            );
          })}
        </div>
      ) : null}
    </article>
  );
}
