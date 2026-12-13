"use client";

import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from "react";
import type { ReviewEntryViewDto, ReviewWorkGroupDto, SiteCopyCatalog } from "@powlshaw/contracts";
import { WindIllustration } from "./WindIllustration";
import { ArictiaButton, EmptyState } from "@/components/primitives";
import { formatSiteCopy, P4_UI_COPY, SITE_COPY } from "@/config/site-copy";
import { ReviewIcon } from "./ReviewIcons";
import { REVIEW_WORKSPACE_COPY } from "@/config/site-copy";
import { resolveDisplayTrailId, reviewParagraphs, voteLabel } from "./review-silk-helpers";
import "@/styles/reviews.css";

export interface ReviewSilkCanvasProps {
  readonly workGroups: readonly ReviewWorkGroupDto[];
  readonly teaRoomReviews?: readonly ReviewEntryViewDto[];
  readonly totalWorksInTrack: number;
  readonly hasMoreGroups: boolean;
  readonly loadingMore: boolean;
  readonly onLoadMore: () => void;
  readonly onJumpToReaderWork: (workSlug: string) => void;
  readonly siteCopy?: SiteCopyCatalog;
}

const copy = P4_UI_COPY.reviews.silk;
const local = REVIEW_WORKSPACE_COPY.silk;
const control =
  "inline-flex min-h-[32px] min-w-[32px] cursor-pointer items-center justify-center border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-vermilion-ink)] disabled:cursor-not-allowed disabled:border-dashed disabled:text-[var(--ink-muted)] aria-pressed:border-[var(--accent-vermilion)] aria-pressed:text-[var(--accent-vermilion-ink)] aria-pressed:underline [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]";

/** 设计空间：与已审对蓝图一致，横向 1000 单位、纵向 520 单位。 */
const STAGE_W = 1000;
const STAGE_H = 520;
const WORK_TOP = 48;
const WORK_BOTTOM = 318;
const MIN_WORK_GAP = 88;

/** 风弧避开标注密集区。 */
const WIND_FIELD: readonly { d: string; opacity?: number; dash?: string }[] = [
  { d: "M-20 403Q131 381 322 261T641 170Q831 125 1030 8", dash: "68 8 1 7", opacity: 0.1 },
  { d: "M28 314C214 271 321 151 540 117S880 33 1000 -18", dash: "30 12", opacity: 0.07 },
  { d: "M-40 430 C 180 390, 290 250, 520 215 C 720 185, 860 120, 1040 40" },
  { d: "M-40 465 C 210 420, 320 285, 560 250 C 760 220, 890 155, 1040 85", dash: "4 6" },
  { d: "M-20 340 C 190 290, 310 155, 540 125 C 740 100, 880 50, 1040 -10", opacity: 0.045 },
  { d: "M40 520 C 270 475, 420 365, 660 335 C 830 315, 930 265, 1040 210", opacity: 0.05 },
  {
    d: "M120 520 C 190 430, 390 410, 540 465 C 650 505, 760 465, 860 520",
    opacity: 0.055,
  },
  {
    d: "M220 520 C 280 465, 410 455, 520 490 C 600 515, 690 490, 770 520",
    opacity: 0.045,
    dash: "2 5",
  },
];

type InkNode = { id: string; kind: "work" | "judge"; label: string; refs: string[] };
type Thread = {
  review: ReviewEntryViewDto;
  work: InkNode;
  judge: InkNode;
  slug: string;
  pairIndex: number;
  pair: string[];
};
type Point = { x: number; y: number };
type Preview = { kind: "node" | "thread"; id: string };

function hash(key: string) {
  let value = 2166136261;
  for (const char of key) value = Math.imul(value ^ char.charCodeAt(0), 16777619);
  return value >>> 0;
}

function buildGraph(groups: readonly ReviewWorkGroupDto[]) {
  const nodes = new Map<string, InkNode>();
  const edges = new Map<string, Thread>();
  const pairs = new Map<string, Map<string, string[]>>();
  function node(id: string, kind: InkNode["kind"], label: string) {
    const previous = nodes.get(id);
    if (previous) return previous;
    const created: InkNode = { id, kind, label, refs: [] };
    nodes.set(id, created);
    return created;
  }
  for (const group of groups) {
    if (group.work.kind !== "work") continue;
    const { title, workSlug: slug } = group.work;
    for (const review of group.reviews) {
      const ref = review.reviewRef;
      if (edges.has(ref)) continue;
      const work = node(`work:${slug}`, "work", title);
      const judge = node(
        `reviewer:${resolveDisplayTrailId(review)}`,
        "judge",
        review.judgeDisplayName,
      );
      const byJudge = pairs.get(work.id) ?? new Map<string, string[]>();
      pairs.set(work.id, byJudge);
      const pair = byJudge.get(judge.id) ?? [];
      byJudge.set(judge.id, pair);
      edges.set(ref, { review, work, judge, slug, pairIndex: pair.length, pair });
      pair.push(ref);
      work.refs.push(ref);
      judge.refs.push(ref);
    }
  }
  const order = [...nodes.keys()].sort((a, b) => hash(a) - hash(b));
  return { nodes, edges, order };
}

/**
 * 「流风拱带 × 弧岸线轴」有机坐标：作品沿 2–3 条自左下向右上起势的风带舒展，
 * 评委落在下方弧岸（居中略低、两侧微扬），确定性哈希微扰 + 最小间距排斥。
 */
function layoutPoints(order: readonly string[], nodes: Map<string, InkNode>): Map<string, Point> {
  const works = order.filter((id) => nodes.get(id)?.kind === "work");
  const judges = order.filter((id) => nodes.get(id)?.kind === "judge");
  const points = new Map<string, Point>();

  const bands = works.length > 14 ? 3 : works.length > 6 ? 2 : 1;
  const perBand = Math.max(1, Math.ceil(works.length / bands));
  const slots: { id: string; x: number; y: number }[] = [];

  works.forEach((id, index) => {
    const band = index % bands;
    const column = Math.floor(index / bands);
    const spread = perBand === 1 ? 0.5 : (column + 0.5) / perBand;
    const x = 70 + 860 * spread;
    const baseY = 300 - 0.14 * (x - 70);
    const jitter = (hash(id) % 57) - 28;
    slots.push({ id, x, y: baseY - band * 58 + jitter });
  });

  for (let pass = 0; pass < 40; pass += 1) {
    let moved = false;
    for (let i = 0; i < slots.length; i += 1) {
      for (let j = i + 1; j < slots.length; j += 1) {
        const a = slots[i]!,
          b = slots[j]!;
        let dx = b.x - a.x,
          dy = b.y - a.y;
        let distance = Math.hypot(dx, dy);
        if (distance >= MIN_WORK_GAP) continue;
        if (distance < 0.001) {
          dx = 1;
          dy = 0;
          distance = 1;
        }
        const push = (MIN_WORK_GAP - distance) / 2;
        const ux = dx / distance,
          uy = dy / distance;
        a.x -= ux * push;
        a.y -= uy * push;
        b.x += ux * push;
        b.y += uy * push;
        moved = true;
      }
    }
    for (const slot of slots) {
      slot.x = Math.min(930, Math.max(70, slot.x));
      slot.y = Math.min(WORK_BOTTOM, Math.max(WORK_TOP, slot.y));
    }
    if (!moved) break;
  }

  for (const slot of slots) points.set(slot.id, { x: slot.x, y: slot.y });

  judges.forEach((id, index) => {
    const t = judges.length === 1 ? 0.5 : 0.12 + (0.76 * index) / (judges.length - 1);
    points.set(id, { x: 90 + 820 * t, y: 392 + 42 * Math.sin(Math.PI * t) });
  });

  return points;
}

/** 风筝丝线（judge → work）：近线轴端略下垂紧绷，近飞羽端顺风轻扬。 */
function threadPath(edge: Thread, judge: Point, work: Point) {
  const dx = work.x - judge.x,
    dy = work.y - judge.y,
    dist = Math.hypot(dx, dy) || 1;
  const fan = (edge.pairIndex - (edge.pair.length - 1) / 2) * Math.min(22, 110 / edge.pair.length);
  const sag = Math.min(76, Math.max(24, dist * 0.22));
  const cx1 = judge.x + dx * 0.28 + sag * 0.35 - (dy / dist) * fan;
  const cy1 = judge.y + dy * 0.18 + sag * 0.45 + (dx / dist) * fan;
  const cx2 = work.x - dx * 0.32 - sag * 0.45 - (dy / dist) * fan;
  const cy2 = work.y - dy * 0.15 - sag * 0.3 + (dx / dist) * fan;
  return `M ${judge.x} ${judge.y} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${work.x} ${work.y}`;
}

function edgeLabel(e: Thread) {
  const label = formatSiteCopy(copy.edge, { work: e.work.label, judge: e.review.judgeDisplayName });
  return e.pair.length > 1
    ? `${label}（${formatSiteCopy(copy.parallelPosition, { n: e.pairIndex + 1, total: e.pair.length })}）`
    : label;
}

function nodeLabel(n: InkNode) {
  return n.kind === "work"
    ? `《${n.label}》`
    : formatSiteCopy(copy.reviewer, { name: n.label, n: n.refs.length });
}

function floatStyle(id: string): CSSProperties {
  const seed = hash(id);
  return {
    "--float-dur": `${6.4 + (seed % 17) / 10}s`,
    "--float-delay": `-${((seed >>> 3) % 70) / 10}s`,
  } as CSSProperties;
}

function Prose({ review }: { review: ReviewEntryViewDto }) {
  const parts = useMemo(() => reviewParagraphs(review.bodyHtml), [review.bodyHtml]);
  return (
    <div className="space-y-2 [overflow-wrap:anywhere] font-[family-name:var(--font-body-serif)] text-[15px] leading-[1.85] text-[var(--ink-primary)]">
      {parts.map((p, i) => (
        <p key={i} className="m-0 whitespace-pre-line">
          {p}
        </p>
      ))}
    </div>
  );
}

export function ReviewSilkCanvas({
  workGroups,
  teaRoomReviews = [],
  totalWorksInTrack,
  hasMoreGroups,
  loadingMore,
  onLoadMore,
  onJumpToReaderWork,
  siteCopy = SITE_COPY,
}: Readonly<ReviewSilkCanvasProps>) {
  const graph = useMemo(() => buildGraph(workGroups), [workGroups]);
  /** 自由摆放坐标（设计空间 1000×520）；被拖动的节点保持落点。 */
  const [freePositions, setFreePositions] = useState<Record<string, Point>>({});
  const basePoints = useMemo(() => layoutPoints(graph.order, graph.nodes), [graph]);
  const points = useMemo(() => {
    const merged = new Map<string, Point>();
    for (const [id, point] of basePoints) merged.set(id, { ...point, ...freePositions[id] });
    return merged;
  }, [basePoints, freePositions]);
  const [selection, setSelection] = useState<readonly string[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [onlySelected, setOnlySelected] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [paused, setPaused] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [readerOpen, setReaderOpen] = useState(false);
  const [dockLeft, setDockLeft] = useState(false);
  const reader = useRef<HTMLDialogElement>(null),
    openButton = useRef<HTMLButtonElement>(null),
    stageHeading = useRef<HTMLHeadingElement>(null),
    closeButton = useRef<HTMLButtonElement>(null);
  const focusAfterRemoval = useRef<string | null | undefined>(undefined);
  const viewport = useRef<HTMLDivElement>(null),
    drawing = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    id: string;
    pointer: number;
    x: number;
    y: number;
    start: Point;
    rect: DOMRect;
    moved: boolean;
  } | null>(null);
  const suppressClick = useRef<string | null>(null);
  const titleId = useId(),
    readerId = useId(),
    hintId = useId();
  const chosen = selection.flatMap((ref) => {
    const e = graph.edges.get(ref);
    return e ? [e] : [];
  });
  const selected = new Set(chosen.map((e) => e.review.reviewRef));
  const highlighted = new Set(selected);
  if (preview?.kind === "thread") highlighted.add(preview.id);
  if (preview?.kind === "node")
    for (const ref of graph.nodes.get(preview.id)?.refs ?? []) highlighted.add(ref);
  const activeNodes = new Set<string>();
  for (const ref of highlighted) {
    const e = graph.edges.get(ref);
    if (e) {
      activeNodes.add(e.work.id);
      activeNodes.add(e.judge.id);
    }
  }
  const visibleEdges = [...graph.edges.values()].filter(
    (e) => !onlySelected || selected.has(e.review.reviewRef),
  );
  const count = graph.order.length;
  const dimmedMode = highlighted.size > 0;

  function toggle(refs: readonly string[]) {
    setSelection((previous) => {
      const next = new Set(previous.filter((ref) => graph.edges.has(ref)));
      const all = refs.every((ref) => next.has(ref));
      for (const ref of refs) {
        if (all) next.delete(ref);
        else next.add(ref);
      }
      return [...next];
    });
  }
  function beginDrag(e: PointerEvent<HTMLButtonElement>, id: string) {
    suppressClick.current = null;
    if (e.button !== 0 || !e.isPrimary || !drawing.current) return;
    const start = points.get(id);
    if (!start) return;
    drag.current = {
      id,
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      start,
      rect: drawing.current.getBoundingClientRect(),
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function moveDrag(e: PointerEvent<HTMLButtonElement>) {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    const dx = e.clientX - d.x,
      dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 6) return;
    d.moved = true;
    setDragging(d.id);
    const x = Math.min(960, Math.max(40, d.start.x + (STAGE_W * dx) / d.rect.width)),
      y = Math.min(500, Math.max(28, d.start.y + (STAGE_H * dy) / d.rect.height));
    setFreePositions((previous) => ({ ...previous, [d.id]: { x, y } }));
  }
  function endDrag(e: PointerEvent<HTMLButtonElement>) {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    setDragging(null);
    if (d.moved) {
      suppressClick.current = d.id;
      setAnnouncement(
        formatSiteCopy(local.movedNode, { name: graph.nodes.get(d.id)?.label ?? "" }),
      );
    }
    drag.current = null;
  }
  function nudge(id: string, dx: number, dy: number) {
    const start = points.get(id);
    if (!start) return;
    const x = Math.min(960, Math.max(40, start.x + dx)),
      y = Math.min(500, Math.max(28, start.y + dy));
    setFreePositions((previous) => ({ ...previous, [id]: { x, y } }));
    setAnnouncement(formatSiteCopy(local.movedNode, { name: graph.nodes.get(id)?.label ?? "" }));
  }
  function fit() {
    setZoom(100);
    viewport.current?.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }
  function windReset() {
    fit();
    setFreePositions({});
    setSelection([]);
    setPreview(null);
    setOnlySelected(false);
    setAnnouncement("");
  }
  function openReader() {
    if (!chosen.length || !reader.current || reader.current.open) return;
    setDockLeft(false);
    reader.current.show();
    setReaderOpen(true);
  }
  function afterClose() {
    setReaderOpen(false);
    const target = openButton.current;
    (target && !target.disabled ? target : stageHeading.current)?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    const next = focusAfterRemoval.current;
    if (next === undefined || !reader.current?.open) return;
    focusAfterRemoval.current = undefined;
    const target =
      next === null
        ? null
        : reader.current.querySelector<HTMLButtonElement>(
            `[data-silk-remove="${CSS.escape(next)}"]`,
          );
    (target ?? closeButton.current)?.focus();
  }, [selection]);
  useEffect(() => {
    if (!readerOpen) return;
    let frame = 0;
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape" && !e.defaultPrevented && reader.current?.open) {
        e.preventDefault();
        reader.current.close();
      }
    }
    function guardFocus(e: FocusEvent) {
      const el = e.target;
      if (!(el instanceof Element) || reader.current?.contains(el) || !el.matches(":focus-visible"))
        return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const pane = reader.current;
        if (!pane?.open || document.activeElement !== el) return;
        const r = el.getBoundingClientRect(),
          p = pane.getBoundingClientRect();
        if (r.right <= p.left || r.left >= p.right || r.bottom <= p.top || r.top >= p.bottom)
          return;
        if (window.matchMedia("(min-width: 1024px)").matches) setDockLeft((current) => !current);
        else window.scrollBy({ top: r.bottom - p.top + 10, behavior: "instant" });
      });
    }
    document.addEventListener("focusin", guardFocus);
    document.addEventListener("keydown", escape);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("focusin", guardFocus);
      document.removeEventListener("keydown", escape);
    };
  }, [readerOpen]);
  const folded = workGroups.find(
    (g) => g.work.kind === "work" && g.work.reviewCount > 0 && g.reviews.length === 0,
  )?.work;
  const foldedAction =
    folded?.kind === "work" ? (
      <button type="button" className={control} onClick={() => onJumpToReaderWork(folded.workSlug)}>
        {copy.openBookReader}
      </button>
    ) : null;
  const moreButton = (hasMoreGroups || loadingMore) && (
    <button
      type="button"
      className={control}
      disabled={loadingMore}
      aria-busy={loadingMore}
      onClick={onLoadMore}
    >
      {loadingMore ? copy.loading : copy.more}
    </button>
  );

  return (
    <div className="ps-reviews-scope min-w-0 space-y-5">
      {count > 0 ? (
        <section
          aria-label={copy.title}
          className="relative min-w-0 border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)]"
        >
          <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2 border-b border-[var(--border-hair)] px-4 py-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
              <h2
                tabIndex={-1}
                ref={stageHeading}
                className="m-0 font-[family-name:var(--font-display-serif)] text-[18px] font-normal text-[var(--ink-primary)]"
              >
                {copy.title}
              </h2>
              <span className="inline-flex items-center gap-1.5">
                <ReviewIcon name="work-feather" size={16} className="text-[var(--ink-primary)]" />
                {copy.work}{" "}
                {Array.from(graph.nodes.values()).filter((n) => n.kind === "work").length}/
                {totalWorksInTrack}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <ReviewIcon
                  name="judge-spool"
                  size={16}
                  className="text-[var(--accent-vermilion-ink)]"
                />
                {copy.judge}{" "}
                {Array.from(graph.nodes.values()).filter((n) => n.kind === "judge").length}
              </span>
            </div>
            <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
              {formatSiteCopy(copy.selected, { n: chosen.length })}
            </span>
          </header>
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                className={control}
                aria-label={copy.zoomOut}
                disabled={zoom <= 75}
                onClick={() => setZoom((z) => Math.max(75, z - 25))}
              >
                −
              </button>
              <output className="min-w-[4ch] text-center font-[family-name:var(--font-mono)] text-[12px] tabular-nums">
                {zoom}%
              </output>
              <button
                type="button"
                className={control}
                aria-label={copy.zoomIn}
                disabled={zoom >= 200}
                onClick={() => setZoom((z) => Math.min(200, z + 25))}
              >
                +
              </button>
              <button type="button" className={control} onClick={fit}>
                {copy.fit}
              </button>
              <button type="button" className={control} onClick={windReset}>
                <ReviewIcon name="wind-reset" size={14} />
                {local.windReset}
              </button>
              <button
                type="button"
                className={control + " motion-reduce:hidden"}
                onClick={() => setPaused(!paused)}
              >
                {paused ? local.resume : local.pause}
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                className={control}
                aria-pressed={onlySelected}
                onClick={() => setOnlySelected(!onlySelected)}
              >
                <ReviewIcon name="isolate-silk" size={14} />
                {copy.selectedOnly}
              </button>
              <button
                type="button"
                className="inline-flex min-h-[32px] cursor-pointer items-center px-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] underline-offset-2 hover:text-[var(--accent-vermilion-ink)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-vermilion-ink)] disabled:cursor-not-allowed disabled:text-[var(--ink-muted)] disabled:no-underline [@media(pointer:coarse)]:min-h-[44px]"
                disabled={!chosen.length}
                onClick={() => {
                  setSelection([]);
                  setPreview(null);
                }}
              >
                {copy.clear}
              </button>
              <ArictiaButton
                buttonRef={openButton}
                type="button"
                tone="zone"
                aria-expanded={readerOpen}
                aria-controls={readerId}
                aria-haspopup="dialog"
                disabled={!chosen.length}
                onClick={openReader}
              >
                {formatSiteCopy(copy.open, { n: chosen.length })}
              </ArictiaButton>
              {moreButton}
            </div>
          </div>
          <p
            id={hintId}
            className="mx-4 mt-0 mb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]"
          >
            {local.stageHint}
          </p>
          <span role="status" className="sr-only">
            {announcement}
          </span>
          <div className="relative min-w-0">
            <div ref={viewport} data-silk-stage="" data-paused={paused} className="ps-silk-stage">
              <div
                ref={drawing}
                style={{ width: `${zoom}%`, height: `${zoom}%` }}
                className="ps-silk-canvas [container-type:inline-size]"
              >
                <svg
                  viewBox={`0 0 ${STAGE_W} ${STAGE_H}`}
                  preserveAspectRatio="none"
                  aria-label={copy.title}
                  className="pointer-events-none absolute inset-0 h-full w-full"
                >
                  <g
                    aria-hidden="true"
                    className="ps-silk-wind"
                    fill="none"
                    stroke="var(--accent-indigo)"
                    strokeOpacity="0.065"
                    strokeWidth="1"
                  >
                    {WIND_FIELD.map((wind) => (
                      <path
                        key={wind.d}
                        d={wind.d}
                        strokeOpacity={wind.opacity ?? 0.065}
                        strokeDasharray={wind.dash}
                      />
                    ))}
                  </g>
                  {visibleEdges.map((edge) => {
                    const ref = edge.review.reviewRef,
                      d = threadPath(edge, points.get(edge.judge.id)!, points.get(edge.work.id)!),
                      isSelected = selected.has(ref),
                      isHighlighted = highlighted.has(ref);
                    return (
                      <g key={ref}>
                        {isSelected ? (
                          <>
                            <path
                              d={d}
                              className="ps-silk-thread"
                              stroke="var(--silk-thread-selected)"
                              strokeWidth={1.25}
                            />
                            <path
                              d={d}
                              className="ps-silk-pulse"
                              stroke="var(--silk-pulse-glow)"
                              strokeWidth={3.6}
                              strokeDasharray="26 214"
                            />
                            <path
                              d={d}
                              className="ps-silk-pulse"
                              stroke="var(--silk-pulse-core)"
                              strokeWidth={1.8}
                              strokeDasharray="16 224"
                            />
                          </>
                        ) : (
                          <path
                            d={d}
                            className="ps-silk-thread"
                            stroke={
                              isHighlighted ? "var(--silk-thread-hover)" : "var(--silk-thread-idle)"
                            }
                            strokeWidth={isHighlighted ? 1.1 : 0.9}
                            strokeDasharray="2 5"
                          />
                        )}
                        <path
                          d={d}
                          data-silk-thread={ref}
                          className="ps-silk-thread-hit"
                          role="button"
                          tabIndex={0}
                          aria-label={edgeLabel(edge)}
                          aria-pressed={isSelected}
                          onPointerEnter={(e) => {
                            if (e.pointerType !== "touch") setPreview({ kind: "thread", id: ref });
                          }}
                          onPointerLeave={() => setPreview(null)}
                          onFocus={() => setPreview({ kind: "thread", id: ref })}
                          onBlur={() => setPreview(null)}
                          onClick={() => toggle([ref])}
                          onKeyDown={(e) => {
                            if (e.key === " " || e.key === "Enter") {
                              e.preventDefault();
                              if (!e.repeat) toggle([ref]);
                            }
                          }}
                        ></path>
                      </g>
                    );
                  })}
                </svg>
                {graph.order.map((id) => {
                  const n = graph.nodes.get(id)!,
                    p = points.get(id)!,
                    active = activeNodes.has(id),
                    dimmed = dimmedMode && !active,
                    isDragging = dragging === id,
                    allSelected = n.refs.every((ref) => selected.has(ref));
                  return (
                    <button
                      key={id}
                      data-silk-node={id}
                      data-kind={n.kind}
                      data-dimmed={dimmed ? "true" : "false"}
                      data-dragging={isDragging ? "true" : "false"}
                      type="button"
                      title={nodeLabel(n)}
                      aria-label={nodeLabel(n)}
                      aria-pressed={allSelected}
                      aria-describedby={hintId}
                      style={{
                        left: `${(p.x / STAGE_W) * 100}%`,
                        top: `${(p.y / STAGE_H) * 100}%`,
                      }}
                      className={`ps-silk-node absolute flex h-[48px] max-w-[min(148px,20cqw)] min-w-[44px] -translate-x-1/2 -translate-y-[12px] touch-none flex-col items-center justify-start border-0 bg-transparent p-0 select-none focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-vermilion-ink)] ${isDragging ? "cursor-grabbing" : "cursor-grab"}`}
                      onPointerDown={(e) => beginDrag(e, id)}
                      onPointerMove={moveDrag}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                      onLostPointerCapture={endDrag}
                      onPointerEnter={(e) => {
                        if (e.pointerType !== "touch") setPreview({ kind: "node", id });
                      }}
                      onPointerLeave={() => setPreview(null)}
                      onFocus={() => setPreview({ kind: "node", id })}
                      onBlur={() => setPreview(null)}
                      onClick={(e) => {
                        if (e.detail > 0 && suppressClick.current === id) {
                          suppressClick.current = null;
                          return;
                        }
                        toggle(n.refs);
                      }}
                      onKeyDown={(e) => {
                        const step = e.shiftKey ? 24 : 8;
                        const delta =
                          e.key === "ArrowLeft"
                            ? [-step, 0]
                            : e.key === "ArrowRight"
                              ? [step, 0]
                              : e.key === "ArrowUp"
                                ? [0, -step]
                                : e.key === "ArrowDown"
                                  ? [0, step]
                                  : null;
                        if (!delta) return;
                        e.preventDefault();
                        nudge(id, delta[0]!, delta[1]!);
                      }}
                    >
                      <span
                        className={`inline-flex items-center justify-center ${
                          n.kind === "work" ? "ps-silk-featherfloat" : ""
                        }`}
                        style={floatStyle(id)}
                      >
                        <ReviewIcon
                          name={n.kind === "work" ? "work-feather" : "judge-spool"}
                          size={32}
                          className={
                            active || allSelected
                              ? "text-[var(--accent-vermilion-ink)]"
                              : n.kind === "work"
                                ? "text-[var(--ink-primary)]"
                                : "text-[var(--accent-vermilion-ink)]"
                          }
                        />
                      </span>
                      <span
                        data-silk-label=""
                        className={`ps-silk-node-label mt-0.5 ${active || allSelected ? "text-[var(--accent-vermilion-ink)] underline underline-offset-2" : "text-[var(--ink-primary)]"}`}
                      >
                        {n.kind === "work" ? `《${n.label}》` : n.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
            <dialog
              id={readerId}
              ref={reader}
              aria-labelledby={titleId}
              onClose={afterClose}
              data-silk-reader=""
              className={`fixed inset-x-2 top-auto bottom-1 z-30 m-0 h-[50dvh] max-h-[50dvh] w-auto max-w-none flex-col border border-[var(--border-control)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] p-0 text-[var(--ink-primary)] shadow-[var(--shadow-popover)] open:flex lg:absolute lg:top-3 lg:bottom-3 lg:h-auto lg:max-h-none lg:w-[min(43%,30rem)] ${dockLeft ? "lg:right-auto lg:left-3" : "lg:right-3 lg:left-auto"}`}
            >
              <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)] px-4 py-2">
                <h2
                  id={titleId}
                  className="m-0 font-[family-name:var(--font-display-serif)] text-[18px] font-normal"
                >
                  {copy.reader}
                </h2>
                <button
                  ref={closeButton}
                  type="button"
                  className={control}
                  onClick={() => reader.current?.close()}
                >
                  {copy.close}
                </button>
              </header>
              {readerOpen && (
                <div
                  tabIndex={0}
                  aria-label={copy.reader}
                  className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(12px,env(safe-area-inset-bottom))] focus-visible:outline-[var(--accent-vermilion-ink)]"
                >
                  {chosen.length === 0 ? (
                    <p>{copy.empty}</p>
                  ) : (
                    chosen.map((edge, index) => (
                      <article
                        data-silk-review={edge.review.reviewRef}
                        key={edge.review.reviewRef}
                        className="space-y-2 border-b border-[var(--border-hair)] py-4 last:border-b-0"
                      >
                        <h3 className="m-0 [overflow-wrap:anywhere] font-[family-name:var(--font-display-serif)] text-[17px] font-normal">
                          <span className="mr-2 font-[family-name:var(--font-en)] text-[var(--ink-muted)]">
                            {String(index + 1).padStart(2, "0")}
                          </span>
                          《{edge.work.label}》
                        </h3>
                        <p className="m-0 flex flex-wrap gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                          <span>{edge.review.judgeDisplayName}</span>
                          <span>{edge.review.publishedDateLabel}</span>
                          <span>{voteLabel(edge.review.passVote, siteCopy.pages.reviews)}</span>
                        </p>
                        <Prose review={edge.review} />
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            className={control}
                            onClick={() => onJumpToReaderWork(edge.slug)}
                          >
                            {copy.jump}
                          </button>
                          <button
                            type="button"
                            className={control}
                            data-silk-remove={edge.review.reviewRef}
                            onClick={(event) => {
                              if (event.currentTarget === document.activeElement)
                                focusAfterRemoval.current =
                                  chosen[index + 1]?.review.reviewRef ??
                                  chosen[index - 1]?.review.reviewRef ??
                                  null;
                              toggle([edge.review.reviewRef]);
                            }}
                          >
                            {copy.remove}
                          </button>
                        </div>
                      </article>
                    ))
                  )}
                </div>
              )}
            </dialog>
          </div>
          <details className="border-t border-[var(--border-hair)] px-4">
            <summary className="min-h-[44px] w-fit cursor-pointer py-3 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-secondary)]">
              {copy.links}
            </summary>
            <ul className="m-0 grid max-h-[18rem] list-none grid-cols-1 gap-1 overflow-auto p-1 pb-3 sm:grid-cols-2">
              {[...graph.edges].map(([ref, e]) => (
                <li key={ref}>
                  <button
                    type="button"
                    className={`${control} w-full justify-start text-left`}
                    aria-pressed={selected.has(ref)}
                    onClick={() => toggle([ref])}
                  >
                    {edgeLabel(e)}
                  </button>
                </li>
              ))}
            </ul>
          </details>
        </section>
      ) : (
        <div className="space-y-3">
          {!foldedAction && !teaRoomReviews.length && (
            <div className="flex justify-center bg-[var(--bg-sheet)] pt-7">
              <WindIllustration />
            </div>
          )}
          <EmptyState
            message={
              foldedAction
                ? copy.folded
                : teaRoomReviews.length
                  ? copy.noThreads
                  : siteCopy.empty.reviewsEventEmpty
            }
            action={foldedAction}
          />
          {moreButton}
        </div>
      )}
      {count > 0 && foldedAction && (
        <div className="flex flex-wrap items-center gap-3 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-secondary)]">
          {copy.folded}
          {foldedAction}
        </div>
      )}
      {teaRoomReviews.length > 0 && (
        <section className="space-y-3 border-t border-[var(--border-hair)] pt-4">
          <h2 className="m-0 font-[family-name:var(--font-display-serif)] text-[18px] font-normal">
            {copy.free}
          </h2>
          {teaRoomReviews.map((r) => (
            <article key={r.reviewRef} className="border-b border-[var(--border-hair)] pb-3">
              <h3 className="font-[family-name:var(--font-ui)] text-[13px] font-medium">
                {r.judgeDisplayName}
              </h3>
              {r.publishedDateLabel && (
                <p className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                  {r.publishedDateLabel}
                </p>
              )}
              <Prose review={r} />
            </article>
          ))}
        </section>
      )}
    </div>
  );
}
