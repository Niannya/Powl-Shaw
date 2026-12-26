/*
 * Refactoring UI Step 1-3 Constraint Brief (Ritual Plates & 6 Non-Ideal States):
 * - Anthology Frontispiece (3 honest variants): Top masthead rule -> Edition/Title hero -> Dot-leader TOC -> Single ArictiaButton CTA
 * - 3:4 Ex-Libris Colophon Card: 24px paperIndex mat -> 1px inner frame (zero corner ornaments) -> FINIS + sun BrandMark -> 0.42 optical whitespace -> 3-cell personal colophon
 * - Non-Ideal States: Zero shimmer skeletons, zero red panic banners, safety-first `两版都保留` conflict merge
 */
import { useState } from "react";
import {
  ArictiaButton,
  BrandMark,
  DotLeader,
  Icon,
  MistTowerPlate,
  Stamp,
} from "@/components/primitives";
import { GhostImportCover } from "@/components/BunkoCover";
import { computePaperIndex } from "@/lib/mobile-tokens";
import { renderExLibrisPng, saveOrDownloadBlob } from "@/stats/exlibris-export";

export type FrontispieceVariant = "contest-current" | "event-archive" | "salon-collection";

export interface FrontispieceData {
  readonly variant: FrontispieceVariant;
  readonly stableIdentity: string;
  readonly editionNumber?: string;
  readonly periodLabel: string;
  readonly title: string;
  readonly keywords?: string;
  readonly editorNote?: string;
  readonly tracks: readonly { readonly name: string; readonly count: number }[];
  readonly collectedDate: string;
}

/**
 * Opening Ritual: Anthology Virtual Tobira Frontispiece (`V-17 / A4`).
 * - Current contest locks `BrandMark(phase="sun")`; archive locks `phase="moon"`.
 * - Automatically splits into 2 columns on short landscape viewports (`compactLandscape`).
 */
export function AnthologyFrontispiece({
  data,
  compactLandscape = false,
  onStartReading,
  onOpenToc,
}: Readonly<{
  data: FrontispieceData;
  compactLandscape?: boolean;
  onStartReading?: () => void;
  onOpenToc?: () => void;
}>) {
  const isSalon = data.variant === "salon-collection";
  const isCurrent = data.variant === "contest-current";
  const topColor = isSalon ? "var(--zone-salon-accent)" : "var(--accent-vermilion)";
  const phase: "sun" | "moon" = isCurrent ? "sun" : "moon";

  const mastheadAndHero = (
    <div className="flex flex-col">
      {isSalon ? (
        <div className="flex flex-col gap-[3px]">
          <div className="h-[2px] w-full" style={{ backgroundColor: topColor }} />
          <div className="h-[1px] w-full" style={{ backgroundColor: topColor }} />
        </div>
      ) : (
        <div className="h-[2px] w-full" style={{ backgroundColor: topColor }} />
      )}
      <div className="flex items-center justify-between border-b border-[var(--border-hair)] py-2 text-[var(--ink-muted)]">
        <span className="ps-latin-eyebrow">POWLSHAW · EST. 2017</span>
        <span className="ps-latin-eyebrow">{isSalon ? "COLLECTION" : "ANTHOLOGY"}</span>
      </div>

      <div className="mt-5 flex items-start justify-between gap-4">
        {data.variant === "contest-current" && data.editionNumber ? (
          <div
            className="ps-tabular font-[family-name:var(--font-en)] font-normal leading-[0.9] tracking-[-0.02em] text-[var(--ink-primary)]"
            style={{ fontSize: compactLandscape ? "52px" : "68px" }}
          >
            {data.editionNumber}
          </div>
        ) : (
          <div className="ps-ui-micro tracking-[0.06em] text-[var(--ink-muted)]">
            {data.periodLabel}
          </div>
        )}
        <BrandMark phase={phase} size={32} />
      </div>

      <div className="mt-4 flex flex-col gap-2">
        <div>
          <Stamp variant="solid" tone={isSalon ? "salon" : "ink"}>
            {isSalon ? "展厅合集" : "合订卷"}
          </Stamp>
        </div>
        <h1
          className="ps-display-title m-0 font-normal tracking-[0.02em] text-[var(--ink-primary)]"
          style={{ fontSize: compactLandscape ? "24px" : "30px", lineHeight: 1.3 }}
        >
          {data.title}
        </h1>
        {data.keywords ? (
          <p className="ps-ui-micro m-0 text-[var(--ink-muted)]">{data.keywords}</p>
        ) : null}
        {data.editorNote ? (
          <p className="m-0 font-[family-name:var(--font-marginalia)] text-[14px] leading-[1.65] text-[var(--ink-secondary)]">
            {data.editorNote}
          </p>
        ) : null}
      </div>
    </div>
  );

  const tocAndActions = (
    <div className="flex flex-col justify-between gap-6">
      <div className="flex flex-col gap-2.5 border-t border-dashed border-[var(--border-hair)] pt-4">
        {data.tracks.map((track) => (
          <div key={track.name} className="flex items-center gap-2 text-[14px]">
            <span className="font-[family-name:var(--font-body-serif)] text-[var(--ink-primary)]">
              {track.name}
            </span>
            <DotLeader />
            <span className="ps-tabular font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
              {track.count} 篇
            </span>
          </div>
        ))}
        <div className="mt-1 ps-ui-micro text-[var(--ink-muted)]">收录于 {data.collectedDate}</div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
        <ArictiaButton tone="zone" leadingGlyph="✥" onClick={onStartReading}>
          开始阅读
        </ArictiaButton>
        <button type="button" onClick={onOpenToc} className="ps-spine-action">
          <span>查看目录</span>
          <span aria-hidden="true">→</span>
        </button>
      </div>
    </div>
  );

  return (
    <section
      aria-label="合订卷扉页"
      className="mx-auto w-full border border-[var(--border-hair)] bg-[var(--bg-sheet)]"
      style={{
        maxWidth: compactLandscape ? "760px" : "520px",
        padding: compactLandscape ? "20px 24px" : "clamp(24px, 6vw, 40px)",
      }}
    >
      {compactLandscape ? (
        <div className="grid grid-cols-2 items-stretch gap-6">
          {mastheadAndHero}
          {tocAndActions}
        </div>
      ) : (
        <div className="flex flex-col gap-7">
          {mastheadAndHero}
          {tocAndActions}
        </div>
      )}
    </section>
  );
}

/**
 * Closing Ritual: 3:4 Portrait Pure Letterpress Ex-Libris Colophon Card (`V-15 / A4`).
 * - 24px `paperIndex` mat + single 1px inner frame (zero corner ornaments)
 * - `FINIS` + `BrandMark(phase="sun")`
 * - 0.42 optical center whitespace, zero highlight by default; optional sticky toggle to attach 1 quote
 */
export function ExLibrisColophonPreview({
  stableIdentity,
  title,
  author,
  finishedDate,
  readingDays,
  totalDuration,
  sampleQuote,
  compactLandscape = false,
}: Readonly<{
  stableIdentity: string;
  title: string;
  author: string;
  finishedDate: string;
  readingDays: number;
  totalDuration?: string;
  sampleQuote: string;
  compactLandscape?: boolean;
}>) {
  const [attachQuote, setAttachQuote] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<"idle" | "saved" | "cancelled" | "error">(
    "idle",
  );
  const paperIndex = computePaperIndex(stableIdentity);

  const cardNode = (
    <div
      className="ps-exlibris-stage"
      style={{
        height: compactLandscape ? "300px" : "420px",
      }}
    >
      <div
        data-paper-index={paperIndex}
        className="ps-exlibris-card p-6"
        style={{
          backgroundColor: "var(--cover-bg)",
          boxShadow: "var(--shadow-sheet-subtle)",
          border: "1px solid var(--border-subtle-strong)",
        }}
      >
        <div className="flex h-full w-full flex-col justify-between border border-[var(--border-control)] bg-[var(--bg-sheet)] p-4">
          {/* Top Masthead: FINIS + Sun BrandMark */}
          <div className="flex items-center justify-between">
            <span className="ps-latin-eyebrow text-[var(--ink-muted)]">F I N I S</span>
            <BrandMark phase="sun" variant="vermilion" size={24} />
          </div>

          {/* 0.42 Optical Center Pure Whitespace */}
          <div className="flex flex-1 flex-col items-center justify-center px-2 text-center">
            <h2 className="ps-display-title m-0 text-[22px] leading-[1.35] font-normal text-[var(--ink-primary)] sm:text-[24px]">
              {title}
            </h2>
            <p className="mt-2 mb-0 font-[family-name:var(--font-marginalia)] text-[14px] text-[var(--ink-secondary)]">
              {author}
            </p>
            {attachQuote ? (
              <blockquote className="mt-3 mb-0 border-l-2 border-[var(--border-hair)] pl-2.5 text-left font-[family-name:var(--font-marginalia)] text-[12.5px] leading-[1.6] text-[var(--ink-secondary)]">
                {sampleQuote}
              </blockquote>
            ) : null}
          </div>

          {/* Bottom 3-cell Personal Letterpress Colophon */}
          <div>
            <div className="h-[1.5px] w-full bg-[var(--ink-primary)]" />
            <div
              className={`grid ${totalDuration ? "grid-cols-[1.35fr_0.85fr_1fr]" : "grid-cols-2"} divide-x divide-[var(--border-hair)] border-b border-[var(--border-hair)] py-2 text-center`}
            >
              <div className="min-w-0 px-0.5">
                <div className="ps-ui-micro whitespace-nowrap text-[10.5px] text-[var(--ink-muted)]">
                  读完日期
                </div>
                <div className="ps-tabular mt-0.5 whitespace-nowrap font-[family-name:var(--font-mono)] text-[9.5px] tracking-[-0.02em] text-[var(--ink-primary)]">
                  {finishedDate}
                </div>
              </div>
              <div className="min-w-0 px-0.5">
                <div className="ps-ui-micro whitespace-nowrap text-[10.5px] text-[var(--ink-muted)]">
                  阅读天数
                </div>
                <div className="ps-tabular mt-0.5 whitespace-nowrap font-[family-name:var(--font-mono)] text-[10.5px] text-[var(--ink-primary)]">
                  {readingDays} 天
                </div>
              </div>
              {totalDuration ? (
                <div className="min-w-0 px-0.5">
                  <div className="ps-ui-micro whitespace-nowrap text-[10.5px] text-[var(--ink-muted)]">
                    累计时长
                  </div>
                  <div className="ps-tabular mt-0.5 whitespace-nowrap font-[family-name:var(--font-mono)] text-[10.5px] text-[var(--ink-primary)]">
                    {totalDuration}
                  </div>
                </div>
              ) : null}
            </div>
            <div className="mt-2 flex items-center justify-between gap-2 text-[var(--ink-muted)]">
              <span className="ps-ui-micro whitespace-nowrap text-[10.5px]">
                读于 破晓 PowlShaw
              </span>
              <span className="ps-latin-eyebrow whitespace-nowrap text-[9.5px]">EST. 2017</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  const controlsNode = (
    <div className="flex shrink-0 flex-col gap-3 border-t border-[var(--border-hair)] bg-[var(--bg-sheet)] p-4">
      <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-[14px] text-[var(--ink-primary)]">
        <input
          type="checkbox"
          checked={attachQuote}
          onChange={(e) => setAttachQuote(e.target.checked)}
          className="h-4 w-4 accent-[var(--accent-vermilion)]"
        />
        <span>附一条本书摘句</span>
      </label>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ArictiaButton
          tone="zone"
          onClick={() => {
            setExportFeedback("idle");
            void renderExLibrisPng({
              stableIdentity,
              title,
              author,
              finishedDate,
              readingDays,
              ...(totalDuration ? { totalDuration } : {}),
              ...(attachQuote ? { quote: sampleQuote } : {}),
            })
              .then((blob) =>
                saveOrDownloadBlob(blob, `powlshaw-exlibris-${finishedDate}.png`, title),
              )
              .then((outcome) => {
                setExportFeedback(outcome === "saved" ? "saved" : "cancelled");
                window.setTimeout(() => setExportFeedback("idle"), 2000);
              })
              .catch(() => {
                setExportFeedback("error");
                window.setTimeout(() => setExportFeedback("idle"), 2400);
              });
          }}
        >
          {exportFeedback === "saved"
            ? "已保存 3:4 藏书票"
            : exportFeedback === "cancelled"
              ? "已取消保存"
              : exportFeedback === "error"
                ? "保存失败，请重试"
                : "保存读完纪念卡"}
        </ArictiaButton>
        <button
          type="button"
          onClick={() => {
            setExportFeedback("idle");
            void renderExLibrisPng({
              stableIdentity,
              title,
              author,
              finishedDate,
              readingDays,
              ...(totalDuration ? { totalDuration } : {}),
              ...(attachQuote ? { quote: sampleQuote } : {}),
            })
              .then(async (blob) => {
                const file = new File([blob], `powlshaw-exlibris-${finishedDate}.png`, {
                  type: "image/png",
                });
                if (typeof navigator !== "undefined" && navigator.canShare?.({ files: [file] })) {
                  await navigator.share({ title, files: [file] });
                  setExportFeedback("saved");
                } else {
                  const outcome = await saveOrDownloadBlob(
                    blob,
                    `powlshaw-exlibris-${finishedDate}.png`,
                    title,
                  );
                  setExportFeedback(outcome === "saved" ? "saved" : "cancelled");
                }
                window.setTimeout(() => setExportFeedback("idle"), 2000);
              })
              .catch((err) => {
                if (err instanceof DOMException && err.name === "AbortError") {
                  setExportFeedback("cancelled");
                } else {
                  setExportFeedback("error");
                }
                window.setTimeout(() => setExportFeedback("idle"), 2400);
              });
          }}
          className="ps-spine-action"
        >
          <span>分享</span>
          <span aria-hidden="true">→</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex flex-col border border-[var(--border-hair)] bg-[var(--bg-page)]">
      {compactLandscape ? (
        <div className="grid grid-cols-[1fr_292px] items-center gap-4 p-4">
          <div>{cardNode}</div>
          <div className="border-l border-[var(--border-hair)] pl-4">{controlsNode}</div>
        </div>
      ) : (
        <>
          <div className="flex min-h-0 flex-1 items-center justify-center p-5">{cardNode}</div>
          {controlsNode}
        </>
      )}
    </div>
  );
}

/**
 * Six Publication-Grade Non-Ideal States Board (`V-27 / A8`).
 */
export function NonIdealStatesShowcase() {
  const [diffMode, setDiffMode] = useState<"diff" | "raw">("diff");

  return (
    <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
      {/* 1. First-Launch Empty Shelf */}
      <div className="flex flex-col items-center justify-center border border-dashed border-[var(--border-control)] bg-[var(--bg-sheet)] px-6 py-10 text-center">
        <BrandMark phase="moon" variant="monochrome" size={48} className="opacity-22" />
        <p className="mt-4 mb-1 font-[family-name:var(--font-display-serif)] text-[17px] text-[var(--ink-primary)]">
          书架尚无藏书
        </p>
        <p className="ps-ui-micro mt-0 mb-5 text-[var(--ink-muted)]">
          支持 EPUB、TXT、MD、CBZ 与固定版式图文书
        </p>
        <ArictiaButton tone="zone">导入第一本书</ArictiaButton>
        <button type="button" className="ps-spine-action mt-3">
          <span>去共读室看看</span>
          <span aria-hidden="true">→</span>
        </button>
      </div>

      {/* 2. In-Place Ghost Streaming Import Cover + Zero-Shimmer Pagination Footer */}
      <div className="flex flex-col justify-between gap-4 border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-5">
        <div className="flex items-start gap-4">
          <div className="w-[104px] shrink-0">
            <GhostImportCover fileName="诉讼笔录-克莱齐奥.epub" percent={64} />
          </div>
          <div className="flex flex-1 flex-col gap-2">
            <span className="ps-ui-micro text-[var(--ink-muted)]">原地幽灵导书封 · CLS = 0</span>
            <p className="m-0 text-[13.5px] leading-[1.6] text-[var(--ink-secondary)]">
              单 FD 流式入架零转圈弹窗，期间书架仍可自由浏览与翻页。
            </p>
            {/* 4. Offline Salon Outbox Banner (`联网后发布`) */}
            <div
              className="mt-2 flex min-h-[44px] items-center justify-between gap-2 px-3 py-2"
              style={{
                backgroundColor: "var(--bg-whisper)",
                borderLeft: "2px dashed var(--zone-salon-accent)",
              }}
            >
              <span className="ps-ui-micro text-[var(--ink-primary)]">
                1 条展厅随笔待发送 · 联网后发布
              </span>
              <Icon name="chevron-right" size={14} className="text-[var(--ink-muted)]" />
            </div>
          </div>
        </div>

        {/* 3. First-Frame Real Prose Zero-Shimmer Pagination */}
        <div
          data-reading-surface="true"
          className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-3.5"
        >
          <p className="ps-prose-body m-0 text-[14px] leading-[1.75] text-[var(--ink-primary)]">
            他推开朝北的那扇木窗，街角报摊上的油墨味混着清晨的冷雾飘了进来，钟楼刚好敲过六下。
          </p>
          <div className="mt-3 flex items-center justify-between border-t border-[var(--border-hair)] pt-2">
            <span className="ps-tabular font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
              1 / —
            </span>
            <span className="ps-ui-micro text-[var(--ink-muted)]">正在排页……</span>
          </div>
        </div>
      </div>

      {/* 5. Safety-First Vertical Dual-Card Conflict Merge */}
      <div className="flex flex-col border border-[var(--border-hair)] bg-[var(--bg-page)]">
        <div className="flex items-center justify-between border-b border-[var(--border-hair)] bg-[var(--bg-sheet)] px-4 py-2.5">
          <span className="font-[family-name:var(--font-display-serif)] text-[15px] text-[var(--ink-primary)]">
            笔记存在多端冲突
          </span>
          <div className="flex gap-1 bg-[var(--bg-whisper)] p-0.5">
            <button
              type="button"
              onClick={() => setDiffMode("diff")}
              className={`min-h-[32px] border-0 px-2.5 ps-ui-micro cursor-pointer ${
                diffMode === "diff"
                  ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                  : "bg-transparent text-[var(--ink-muted)]"
              }`}
            >
              看差异
            </button>
            <button
              type="button"
              onClick={() => setDiffMode("raw")}
              className={`min-h-[32px] border-0 px-2.5 ps-ui-micro cursor-pointer ${
                diffMode === "raw"
                  ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                  : "bg-transparent text-[var(--ink-muted)]"
              }`}
            >
              看原文
            </button>
          </div>
        </div>

        <div className="flex flex-col gap-3 p-4">
          <div
            className="bg-[var(--bg-sheet)] p-3"
            style={{ borderLeft: "2px solid var(--accent-indigo)" }}
          >
            <div className="ps-ui-micro text-[var(--ink-muted)]">本机版本 · 10 分钟前</div>
            <p className="mt-1.5 mb-0 text-[13.5px] leading-[1.65] text-[var(--ink-primary)]">
              {diffMode === "diff" ? (
                <>
                  这里用
                  <del className="ps-diff-del">慢镜头式的叙述</del>
                  把时间拉长了，和第一章开头呼应。
                </>
              ) : (
                "这里用慢镜头式的叙述把时间拉长了，和第一章开头呼应。"
              )}
            </p>
          </div>
          <div
            className="bg-[var(--bg-sheet)] p-3"
            style={{ borderLeft: "2px solid var(--zone-salon-accent)" }}
          >
            <div className="ps-ui-micro text-[var(--ink-muted)]">云端版本 · 昨天 22:14</div>
            <p className="mt-1.5 mb-0 text-[13.5px] leading-[1.65] text-[var(--ink-primary)]">
              {diffMode === "diff" ? (
                <>
                  这里用
                  <ins className="ps-diff-ins">近乎静止的独白</ins>
                  把时间拉长了，和第一章开头呼应。
                </>
              ) : (
                "这里用近乎静止的独白把时间拉长了，和第一章开头呼应。"
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-2 border-t border-[var(--border-hair)] bg-[var(--bg-sheet)] p-4">
          <button
            type="button"
            className="min-h-[44px] w-full border-[1.5px] border-[var(--ink-primary)] bg-[var(--bg-sheet)] font-[family-name:var(--font-body-serif)] text-[14px] font-medium text-[var(--ink-primary)] cursor-pointer"
          >
            两版都保留
          </button>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              className="min-h-[44px] border border-[var(--border-control)] bg-transparent ps-ui-micro text-[var(--ink-secondary)] cursor-pointer"
            >
              保留本机
            </button>
            <button
              type="button"
              className="min-h-[44px] border border-[var(--border-control)] bg-transparent ps-ui-micro text-[var(--ink-secondary)] cursor-pointer"
            >
              保留云端
            </button>
          </div>
        </div>
      </div>

      {/* 6. Mist TowerPlate Comforting Takedown Stop-Reading Page */}
      <div className="flex flex-col items-center justify-center border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-6 py-8 text-center">
        <MistTowerPlate />
        <span className="ps-ui-micro mt-3 text-[var(--ink-muted)]">无法继续阅读</span>
        <h3 className="ps-display-title mt-1.5 mb-2 text-[19px] font-normal text-[var(--ink-primary)]">
          本书已下架，正文已从本机移除
        </h3>
        <p className="mt-0 mb-5 max-w-[30ch] text-[13.5px] leading-[1.65] text-[var(--ink-secondary)]">
          你自己写下的笔记文字仍完整保留在「全部笔记」中。
        </p>
        <ArictiaButton tone="zone">查看保留的笔记</ArictiaButton>
        <button type="button" className="ps-spine-action mt-2">
          <span>返回书架</span>
          <span aria-hidden="true">→</span>
        </button>
      </div>
    </div>
  );
}
