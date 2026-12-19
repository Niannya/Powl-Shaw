"use client";

import { useMemo, useState } from "react";
import type { ReviewMatrixRowDto, ReviewWorkGroupDto, SiteCopyCatalog } from "@powlshaw/contracts";
import { formatSiteCopy, SITE_COPY } from "@/config/site-copy";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import { ReviewIcon, type ReviewIconName } from "./ReviewIcons";

export interface ReviewCrossMatrixProps {
  readonly matrixRows: readonly ReviewMatrixRowDto[];
  readonly workGroups: readonly ReviewWorkGroupDto[];
  readonly enablePassTicket: boolean;
  readonly onSelectWorkSlug: (workSlug: string) => void;
  readonly onSelectReview?: ((workSlug: string, reviewRef: string) => void) | undefined;
  readonly siteCopy?: SiteCopyCatalog;
}

type PassVote = "pass" | "fail" | "abstain";
type CellState = "unreviewed" | "reviewed" | "pass" | "fail";

interface ReviewCell {
  readonly reviewRef: string;
  readonly passVote: PassVote | null;
}

/**
 * 四态解析：未选票、弃权与空 passVote 一律归「已评」；
 * `enablePassTicket` 关闭时不呈现通过/不通过，但仍区分已评与未评。
 */
function resolveState(
  passVote: PassVote | null,
  enablePassTicket: boolean,
  hasCell: boolean,
): CellState {
  if (!hasCell) return "unreviewed";
  if (!enablePassTicket) return "reviewed";
  if (passVote === "pass") return "pass";
  if (passVote === "fail") return "fail";
  return "reviewed";
}

const STATE_ICON: Readonly<Record<CellState, { name: ReviewIconName; className: string }>> = {
  unreviewed: { name: "unreviewed", className: "ps-matrix-cell--unreviewed" },
  reviewed: { name: "reviewed", className: "ps-matrix-cell--reviewed" },
  pass: { name: "pass", className: "ps-matrix-cell--pass" },
  fail: { name: "fail", className: "ps-matrix-cell--fail" },
};

function StateMark({ state }: { readonly state: CellState }) {
  const icon = STATE_ICON[state];
  return (
    <span className={`inline-flex items-center justify-center ${icon.className}`}>
      <ReviewIcon name={icon.name} />
    </span>
  );
}

export function ReviewCrossMatrix({
  matrixRows,
  workGroups,
  enablePassTicket,
  onSelectWorkSlug,
  onSelectReview,
  siteCopy = SITE_COPY,
}: Readonly<ReviewCrossMatrixProps>) {
  const revCopy = siteCopy.pages.reviews;
  const p4 = useExtraCopy("p4").reviews;
  const local = useExtraCopy("reviewsWorkspace").matrix;
  const [activeColumn, setActiveColumn] = useState<string | null>(null);
  const [activeRow, setActiveRow] = useState<string | null>(null);
  const [hoveredCell, setHoveredCell] = useState<string | null>(null);

  const { columns, rowCellsByWorkSlug, totalReviews } = useMemo(() => {
    const columnCounts = new Map<string, { label: string; reviewCount: number }>();
    const cellLookup = new Map<string, Map<string, ReviewCell>>();
    let reviewTotal = 0;

    for (const group of workGroups) {
      if (group.work.kind !== "work") continue;
      const cells = new Map<string, ReviewCell>();

      for (const review of group.reviews) {
        if (!group.work.withdrawn) reviewTotal += 1;
        const columnKey =
          review.asSelf || review.isBoundJudge
            ? review.reviewerTrailKey
            : `alias:${review.judgeDisplayName.trim().toLowerCase() || review.reviewRef}`;
        const column = columnCounts.get(columnKey);
        columnCounts.set(columnKey, {
          label: review.judgeDisplayName || p4.freeAliasBadge,
          reviewCount: (column?.reviewCount ?? 0) + (group.work.withdrawn ? 0 : 1),
        });
        cells.set(columnKey, { reviewRef: review.reviewRef, passVote: review.passVote });
      }

      cellLookup.set(group.work.workSlug, cells);
    }

    const sortedColumns = [...columnCounts.entries()]
      .map(([key, column]) => ({ key, ...column }))
      .sort((a, b) => b.reviewCount - a.reviewCount || a.label.localeCompare(b.label))
      .slice(0, 32);

    return {
      columns: sortedColumns,
      rowCellsByWorkSlug: cellLookup,
      totalReviews: reviewTotal,
    };
  }, [p4.freeAliasBadge, workGroups]);

  const legend: readonly CellState[] = enablePassTicket
    ? ["pass", "fail", "reviewed", "unreviewed"]
    : ["reviewed", "unreviewed"];

  return (
    <section
      aria-label={p4.matrixHeading}
      className="border border-[var(--border-control)] bg-[var(--bg-sheet)] p-4 sm:p-5"
    >
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 className="m-0 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)]">
            {p4.matrixHeading}
          </h3>
          <p className="mt-1 mb-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
            {formatSiteCopy(revCopy.matrixStatsTemplate, {
              works: matrixRows.filter((row) => row.entry.kind === "work" && !row.entry.withdrawn)
                .length,
              judges: columns.filter((column) => column.reviewCount > 0).length,
              reviews: totalReviews,
            })}
          </p>
        </div>
        <ul
          aria-label={local.legendHeading}
          className="m-0 flex list-none flex-wrap items-center gap-x-3 gap-y-1 p-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]"
        >
          {legend.map((state) => (
            <li key={state} className="inline-flex items-center gap-1.5">
              <StateMark state={state} />
              <span>{local.states[state]}</span>
            </li>
          ))}
        </ul>
      </div>

      <div
        tabIndex={0}
        role="region"
        aria-label={p4.matrixHeading}
        onMouseLeave={() => {
          setActiveColumn(null);
          setActiveRow(null);
          setHoveredCell(null);
        }}
        className="ps-matrix-wrap"
      >
        <table className="ps-matrix-table text-left">
          <thead>
            <tr>
              <th
                scope="col"
                className="ps-matrix-corner min-w-[120px] border-b border-[var(--border-hair)] px-3 py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] sm:min-w-[160px]"
              >
                {local.cornerWork}
              </th>
              {enablePassTicket ? (
                <th
                  scope="col"
                  className="border-b border-[var(--border-hair)] px-2.5 py-2 text-center font-[family-name:var(--font-ui)] text-[12px] font-medium whitespace-nowrap text-[var(--ink-muted)]"
                >
                  {p4.matrixVotesCol}
                </th>
              ) : null}
              {columns.map((col) => (
                <th
                  key={col.key}
                  scope="col"
                  title={`${col.label}（${col.reviewCount}）`}
                  onMouseEnter={() => setActiveColumn(col.key)}
                  onFocus={() => setActiveColumn(col.key)}
                  className={`max-w-[96px] truncate border-b border-[var(--border-hair)] px-2.5 py-2 text-center font-[family-name:var(--font-ui)] text-[12px] font-medium whitespace-nowrap text-[var(--ink-secondary)] ${
                    activeColumn === col.key ? "ps-matrix-colhead--active" : ""
                  }`}
                >
                  {col.label}
                </th>
              ))}
              <th
                scope="col"
                className="border-b border-[var(--border-hair)] border-l border-l-[var(--border-hair)] px-2.5 py-2 text-center font-[family-name:var(--font-ui)] text-[12px] font-medium whitespace-nowrap text-[var(--ink-muted)]"
              >
                {local.reviewedColumn}
              </th>
            </tr>
          </thead>
          <tbody>
            {matrixRows.map((row) => {
              if (row.entry.kind !== "work") {
                return (
                  <tr key={row.rowKey}>
                    <th
                      scope="row"
                      colSpan={columns.length + (enablePassTicket ? 3 : 2)}
                      className="border-b border-[var(--border-hair)] px-3 py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]"
                    >
                      {row.entry.label}
                    </th>
                  </tr>
                );
              }

              const { workSlug, title, indexLabel } = row.entry;
              const cells = rowCellsByWorkSlug.get(workSlug);
              const reviewedCount = columns.reduce(
                (count, col) => (cells?.has(col.key) ? count + 1 : count),
                0,
              );

              const isRowActive = activeRow === row.rowKey;

              return (
                <tr
                  key={row.rowKey}
                  onMouseEnter={() => setActiveRow(row.rowKey)}
                  onMouseLeave={() => setActiveRow(null)}
                  className={isRowActive ? "ps-matrix-row--active" : undefined}
                >
                  <th
                    scope="row"
                    className="border-b border-[var(--border-hair)] px-3 py-1.5 font-normal"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectWorkSlug(workSlug)}
                      onFocus={() => setActiveRow(row.rowKey)}
                      className="inline-flex min-h-[36px] min-w-[36px] max-w-[200px] cursor-pointer items-baseline gap-1.5 truncate border-0 bg-transparent p-0 text-left font-[family-name:var(--font-display-serif)] text-[0.9rem] font-normal text-[var(--ink-secondary)] hover:text-[var(--accent-vermilion-ink)] hover:underline [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                    >
                      <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                        {String(indexLabel).padStart(2, "0")}
                      </span>
                      <span className="truncate">
                        {row.entry.withdrawn && p4.withdrawnLabel + " · "}
                        {title}
                      </span>
                    </button>
                  </th>

                  {enablePassTicket ? (
                    <td className="border-b border-[var(--border-hair)] px-2.5 py-1.5 text-center font-[family-name:var(--font-mono)] text-[12px] whitespace-nowrap text-[var(--ink-secondary)] tabular-nums">
                      {row.voteSummary.passCount}/{row.voteSummary.failCount}/
                      {row.voteSummary.abstainCount}
                    </td>
                  ) : null}

                  {columns.map((col) => {
                    const cell = cells?.get(col.key);
                    const state = resolveState(
                      cell?.passVote ?? null,
                      enablePassTicket,
                      Boolean(cell),
                    );
                    const activeClass = activeColumn === col.key ? "ps-matrix-col--active" : "";
                    const cellKey = `${row.rowKey}:${col.key}`;
                    const isCellHovered = hoveredCell === cellKey;

                    return (
                      <td
                        key={col.key}
                        onMouseEnter={() => setHoveredCell(cellKey)}
                        className={`border-b border-[var(--border-hair)] px-1 text-center ${activeClass}`}
                      >
                        {cell ? (
                          <button
                            type="button"
                            aria-label={`${title} · ${col.label} · ${local.states[state]}`}
                            onFocus={() => {
                              setActiveColumn(col.key);
                              setActiveRow(row.rowKey);
                            }}
                            onClick={() =>
                              onSelectReview
                                ? onSelectReview(workSlug, cell.reviewRef)
                                : onSelectWorkSlug(workSlug)
                            }
                            className={`ps-matrix-cell inline-flex w-full cursor-pointer items-center justify-center border-0 bg-transparent focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--accent-vermilion-ink)] ${isCellHovered ? "ps-matrix-cell--hovered" : "hover:bg-[var(--bg-whisper)]"}`}
                          >
                            <StateMark state={state} />
                          </button>
                        ) : (
                          <span className="ps-matrix-cell inline-flex w-full items-center justify-center">
                            <StateMark state="unreviewed" />
                          </span>
                        )}
                      </td>
                    );
                  })}

                  <td className="border-b border-[var(--border-hair)] border-l border-l-[var(--border-hair)] px-2.5 py-1.5 text-center font-[family-name:var(--font-mono)] text-[12px] whitespace-nowrap text-[var(--ink-secondary)] tabular-nums">
                    {reviewedCount}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 mb-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
        {local.columnHint}
      </p>
    </section>
  );
}
