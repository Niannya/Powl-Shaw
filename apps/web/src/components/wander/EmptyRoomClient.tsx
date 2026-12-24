"use client";

import { defaultRoomLayout, wrapRoomText, type RoomLayout } from "@/lib/ui/empty-room-layout";
import { RoomTypesetting } from "./RoomTypesetting";
import styles from "./RoomTypesetting.module.css";
import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import Link from "next/link";
import {
  decodeEmptyRoomHash,
  EMPTY_ROOM_DRAW_POOLS,
  EMPTY_ROOM_MAX_BLOCKS,
  EMPTY_ROOM_MAX_LINKS,
  EMPTY_ROOM_MAX_USER_NOTE_CHARS,
  encodeEmptyRoomHash,
  serializeEmptyRoomJsonCanvas,
  type EmptyRoomBlock,
  type EmptyRoomDrawPool,
  type EmptyRoomInkTone,
  type EmptyRoomMaterial,
  type EmptyRoomOrientation,
  type EmptyRoomState,
  type EmptyRoomTextScale,
  type SiteCopyCatalog,
  type WanderFragmentDto,
} from "@powlshaw/contracts";
import {
  ArictiaButton,
  Icon,
  PaperButton,
  PaperDialog,
  StatusNotice,
} from "@/components/primitives";
import { RoomHeading } from "@/components/editorial/RoomHeading";
import { formatSiteCopy } from "@/config/site-copy";
import {
  dataUrlToPngBlob,
  exportEmptyRoomPostcardPngDataUrl,
  type EmptyRoomExportBlock,
} from "@/lib/ui/empty-room-export";
import { shareOrSaveImageBlob } from "@/lib/ui/native-bridge";

export interface EmptyRoomClientProps {
  readonly fragments: readonly WanderFragmentDto[];
  readonly wanderCopy?: SiteCopyCatalog["pages"]["wander"];
}

interface RoomCanvasBlock {
  readonly id: string;
  readonly kind: "quote_ref" | "user_note";
  readonly text: string;
  /** Logical postcard space `0..1000` × `0..750` (4:3). */
  readonly x: number;
  readonly y: number;
  readonly material: EmptyRoomMaterial;
  readonly scale: EmptyRoomTextScale;
  readonly ink: EmptyRoomInkTone;
  readonly orientation: EmptyRoomOrientation;
  readonly rotation: number;
  readonly pinned: boolean;
  readonly layout?: RoomLayout | undefined;
  /** Present for `quote_ref` blocks so `#room=` encodes compact public references only. */
  readonly fragment?: WanderFragmentDto;
  /** Original decoded `quote_ref` payload preserved verbatim so re-encoding never strips chapter/revision coordinates or downgrades unresolved references. */
  readonly quoteRef?: Extract<EmptyRoomBlock, { kind: "quote_ref" }>;
}

type SilkLinkPair = readonly [string, string];

interface MarqueeRect {
  readonly startX: number;
  readonly startY: number;
  readonly curX: number;
  readonly curY: number;
}

const LOGICAL_W = 1000;
const LOGICAL_H = 750;
const SESSION_BAG_KEY = "ps:wander:drawn_ids";

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

// Use the actual rotated paper edges. Long quotations can span most of a phone screen.
function measureRoomEdges(canvas: HTMLElement) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const bounds = new Map<string, { edgeX: number; edgeY: number }>();
  if (width && height) {
    for (const el of canvas.querySelectorAll<HTMLElement>("[data-room-block]")) {
      const rect = el.getBoundingClientRect();
      bounds.set(el.dataset.roomBlock!, {
        edgeX: clamp(Math.ceil((rect.width / 2 / width) * LOGICAL_W), 40, LOGICAL_W / 2),
        edgeY: clamp(Math.ceil((rect.height / 2 / height) * LOGICAL_H), 40, LOGICAL_H / 2),
      });
    }
  }
  return bounds;
}

function shuffleIds(ids: readonly string[]): string[] {
  const arr = [...ids];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j]!;
    arr[j] = tmp!;
  }
  return arr;
}

function makeShortBlockId(existing: ReadonlySet<string>): string {
  for (let n = 1; n < 9999; n += 1) {
    const candidate = `b${n.toString(36)}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `b${Date.now().toString(36).slice(-6)}`;
}

function fragmentMatchKey(
  workSlug: string,
  paragraphIndex: number,
  offsetStart: number,
  offsetEnd: number,
): string {
  return `${workSlug}:${paragraphIndex}:${offsetStart}-${offsetEnd}`;
}

function toContractState(
  blocks: readonly RoomCanvasBlock[],
  links: readonly SilkLinkPair[],
  showGrid: boolean,
): EmptyRoomState {
  const contractBlocks: EmptyRoomBlock[] = blocks.map((b) => {
    const base = {
      id: b.id,
      x: Math.round(clamp(b.x, 0, LOGICAL_W)),
      y: Math.round(clamp(b.y, 0, LOGICAL_H)),
      material: b.material,
      scale: b.scale,
      ink: b.ink,
      orientation: b.orientation,
      rotation: Math.round(clamp(b.rotation, -180, 180)),
      pinned: b.pinned,
      layout: b.layout,
    };
    if (b.kind === "quote_ref" && b.quoteRef) {
      return {
        ...b.quoteRef,
        ...base,
        kind: "quote_ref" as const,
      };
    }
    if (b.kind === "quote_ref" && b.fragment) {
      return {
        ...base,
        kind: "quote_ref" as const,
        sourceKind: b.fragment.kind,
        workSlug: b.fragment.workSlug,
        paragraphIndex: b.fragment.paragraphIndex,
        offsetStart: b.fragment.offsetStart,
        offsetEnd: b.fragment.offsetEnd,
      };
    }
    return {
      ...base,
      kind: "user_note" as const,
      text: b.text.replace(/\r\n?/g, "\n").trim().slice(0, EMPTY_ROOM_MAX_USER_NOTE_CHARS),
    };
  });

  const validIds = new Set(contractBlocks.map((b) => b.id));
  const validLinks: Array<[string, string]> = [];
  for (const [from, to] of links) {
    if (from !== to && validIds.has(from) && validIds.has(to)) {
      validLinks.push([from, to]);
    }
  }

  return {
    v: 1,
    showGrid,
    blocks: contractBlocks,
    links: validLinks.slice(0, EMPTY_ROOM_MAX_LINKS),
  };
}

function triggerFileDownload(href: string, filename: string): void {
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

/*
 * Pure-Icon SVG glyphs for Four-Axis Material / Scale / Ink controls (zero visible text labels per user Q6).
 * Strictly honors 1.35px square/miter engraving language.
 */
function MaterialIcon({ kind }: Readonly<{ kind: EmptyRoomMaterial }>) {
  if (kind === "bare") {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="square"
        strokeLinejoin="miter"
        className="h-[16px] w-[16px]"
      >
        <path d="M4 7H16" />
        <path d="M4 11H13" />
        <path d="M4 15H10" />
      </svg>
    );
  }
  if (kind === "sheet") {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="square"
        strokeLinejoin="miter"
        className="h-[16px] w-[16px]"
      >
        <rect x="3" y="3" width="11.5" height="11.5" fill="var(--wander-swatch-paper)" />
        <path d="M7.5 16.5H16.5V7.5" />
      </svg>
    );
  }
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="square"
      strokeLinejoin="miter"
      className="h-[16px] w-[16px]"
    >
      <rect x="3.5" y="3.5" width="13" height="13" stroke="var(--wander-swatch-stone)" />
      <path d="M6.5 8.5H13.5" />
      <path d="M6.5 11.5H11.5" />
    </svg>
  );
}

function ScaleIcon({ kind }: Readonly<{ kind: EmptyRoomTextScale }>) {
  const fontSize = kind === "note" ? 10.5 : kind === "pull" ? 16 : 13;
  const weight = kind === "pull" ? 600 : 400;
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" className="h-[16px] w-[16px]">
      <text
        x="10"
        y="14.5"
        textAnchor="middle"
        fill="currentColor"
        style={{
          fontFamily: kind === "note" ? "var(--font-marginalia)" : "var(--font-display-serif)",
          fontSize: `${fontSize}px`,
          fontWeight: weight,
        }}
      >
        字
      </text>
    </svg>
  );
}

function InkIcon({ kind }: Readonly<{ kind: EmptyRoomInkTone }>) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="square"
      strokeLinejoin="miter"
      className="h-[16px] w-[16px]"
    >
      {kind === "primary" ? (
        <rect x="4.5" y="4.5" width="11" height="11" fill="var(--wander-swatch-ink)" />
      ) : (
        <>
          <rect x="4.5" y="4.5" width="11" height="11" stroke="var(--wander-swatch-mist)" />
          <path d="M4.5 15.5L15.5 4.5" stroke="var(--wander-swatch-vermilion)" />
        </>
      )}
    </svg>
  );
}

/**
 * V6 `/wander` Pure-Text White-Cube Empty Room (`09 §2.3`, `09 §3 R1`, `D74`, `D75`, Q6/Q7 aligned):
 * - Graphite-silver accent (`data-zone="wander"`), locked 4:3 white cube (`1000×750` logical space).
 * - Strictly zero attribution inside room; bottom dashed tray (`碎纸袋`) holds attribution with `拼贴` & `溯源`.
 * - Empty room renders completely blank (zero filler text).
 * - Four-axis orthogonal specimen bar: icon-only Material / Scale / Ink controls + `横排/竖排/复位/固定/连线/移出`.
 * - Desktop `pointer: fine`: corner drag-to-rotate micro-handle + blank-canvas marquee multi-select.
 * - Full keyboard navigation (`Tab`, Arrow nudge `1px`/`Shift 10px`, `Delete`, `Escape`).
 * - Exports 2x PNG postcard (`await document.fonts.ready` + `layoutVerticalCjkText`), JSON Canvas `.canvas`,
 *   and stateless `<= 2000` char `#room=` share URL with 1:1 restoration.
 */
export function EmptyRoomClient({
  fragments,
  wanderCopy: customWanderCopy,
}: Readonly<EmptyRoomClientProps>) {
  const catalog = useSiteCopy();
  const wanderCopy = customWanderCopy ?? catalog.pages.wander;
  const copy = useExtraCopy("wanderExtra");
  const p3 = useExtraCopy("p3").wander;
  const mobileAppCopy = useExtraCopy("mobileApp");

  const fragmentByMatchKey = useMemo(() => {
    const map = new Map<string, WanderFragmentDto>();
    for (const frag of fragments) {
      map.set(
        fragmentMatchKey(frag.workSlug, frag.paragraphIndex, frag.offsetStart, frag.offsetEnd),
        frag,
      );
    }
    return map;
  }, [fragments]);

  const [poolFilter, setPoolFilter] = useState<EmptyRoomDrawPool>("all");
  const [showGrid, setShowGrid] = useState<boolean>(true);
  const [canvasZoom, setCanvasZoom] = useState<number>(1);
  const [blocks, setBlocks] = useState<RoomCanvasBlock[]>([]);
  const [links, setLinks] = useState<SilkLinkPair[]>([]);
  const [tray, setTray] = useState<WanderFragmentDto[]>([]);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [linkingFromId, setLinkingFromId] = useState<string | null>(null);
  const [editingLayout, setEditingLayout] = useState(false);
  const [noteDialogOpen, setNoteDialogOpen] = useState<boolean>(false);
  const [noteError, setNoteError] = useState(false);
  const noteInputRef = useRef<HTMLTextAreaElement>(null);
  const [noteDraft, setNoteDraft] = useState<string>("");
  const [noteTargetPos, setNoteTargetPos] = useState<{ x: number; y: number } | null>(null);
  const adjustZoom = (delta: number) =>
    setCanvasZoom((z) => Math.round(clamp(z + delta, 0.6, 1.8) * 100) / 100);
  const zoomButtonClassName =
    "ps-icon-action h-[32px] min-w-[32px] cursor-pointer px-1.5 font-[family-name:var(--font-mono)] text-[12px] font-medium tabular-nums disabled:opacity-40 [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]";
  const [notice, setNotice] = useState<{
    readonly variant: "info" | "success" | "error";
    readonly text: string;
  } | null>(null);
  const [exportingPng, setExportingPng] = useState<boolean>(false);
  const [marquee, setMarquee] = useState<MarqueeRect | null>(null);

  const inspectorRef = useRef<HTMLDivElement | null>(null);
  const selectedBlockRef = useRef<HTMLDivElement | null>(null);
  const trayRef = useRef<HTMLUListElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const shuffleBagRef = useRef<string[]>([]);
  const longPressTimerRef = useRef<number | null>(null);
  const dragStateRef = useRef<{
    readonly pointerId: number;
    readonly startClientX: number;
    readonly startClientY: number;
    readonly origins: ReadonlyMap<string, { readonly x: number; readonly y: number }>;
    readonly edges: ReturnType<typeof measureRoomEdges>;
    readonly canvasWidth: number;
    readonly canvasHeight: number;
    moved: boolean;
  } | null>(null);
  const rotateStateRef = useRef<{
    readonly pointerId: number;
    readonly blockId: string;
    readonly centerClientX: number;
    readonly centerClientY: number;
    readonly startPointerAngle: number;
    readonly startRotation: number;
  } | null>(null);

  const primarySelectedId = selectedIds.length === 1 ? selectedIds[0]! : null;
  const primaryBlock = useMemo(
    () => (primarySelectedId ? (blocks.find((b) => b.id === primarySelectedId) ?? null) : null),
    [blocks, primarySelectedId],
  );

  // Refit on layout changes. A drag reuses its initial bounds to avoid forced layout at every move.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !blocks.length) return;
    const fit = () => {
      if (dragStateRef.current) return;
      const edges = measureRoomEdges(canvas);
      let adjusted = false;
      const next = blocks.map((b) => {
        const edge = edges.get(b.id);
        if (b.pinned || !edge) return b;
        const x = clamp(b.x, edge.edgeX, LOGICAL_W - edge.edgeX);
        const y = clamp(b.y, edge.edgeY, LOGICAL_H - edge.edgeY);
        if (x === b.x && y === b.y) return b;
        adjusted = true;
        return { ...b, x, y };
      });
      if (adjusted) setBlocks(next);
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [blocks, canvasZoom]);

  // Keep the paper in view when the mobile drawer opens. At high zoom only the selection may fit.
  useLayoutEffect(() => {
    const drawer = inspectorRef.current;
    const canvas = canvasRef.current;
    const selected = selectedBlockRef.current;
    if (
      dragStateRef.current ||
      !drawer ||
      !canvas ||
      !selected ||
      getComputedStyle(drawer).position !== "fixed"
    )
      return;
    const bottom = drawer.getBoundingClientRect().top - 12;
    const paper = canvas.getBoundingClientRect();
    const target = paper.height <= bottom - 72 ? paper : selected.getBoundingClientRect();
    if (target.bottom > bottom)
      window.scrollBy({ top: target.bottom - bottom, behavior: "instant" });
  }, [primarySelectedId, editingLayout]);

  // Restore stateless `#room=` URL Hash on initial load (`09 §3 R1`)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const rawHash = window.location.hash;
    if (!rawHash || !rawHash.startsWith("#room=")) return;

    let active = true;
    const controller = new AbortController();

    const restore = async () => {
      const decoded = decodeEmptyRoomHash(rawHash);
      if (!active) return;
      if (!decoded.ok) {
        setNotice({ variant: "error", text: p3.hashInvalidNotice });
        return;
      }

      const restoredBlocks: RoomCanvasBlock[] = decoded.state.blocks.map((block) => {
        if (block.kind === "user_note") {
          return {
            id: block.id,
            kind: "user_note",
            text: block.text,
            x: block.x,
            y: block.y,
            material: block.material,
            scale: block.scale,
            ink: block.ink,
            orientation: block.orientation,
            rotation: block.rotation,
            pinned: block.pinned,
            layout: block.layout,
          };
        }
        const key = fragmentMatchKey(
          block.workSlug,
          block.paragraphIndex,
          block.offsetStart,
          block.offsetEnd,
        );
        const matched = fragmentByMatchKey.get(key);
        return {
          id: block.id,
          kind: "quote_ref",
          text: matched?.text ?? `《${block.workSlug}》`,
          x: block.x,
          y: block.y,
          material: block.material,
          scale: block.scale,
          ink: block.ink,
          orientation: block.orientation,
          rotation: block.rotation,
          pinned: block.pinned,
          layout: block.layout,
          quoteRef: block,
          ...(matched ? { fragment: matched } : {}),
        };
      });

      setShowGrid(decoded.state.showGrid);
      setBlocks(restoredBlocks);
      setLinks(decoded.state.links);
      setSelectedIds([]);
      setNotice({ variant: "info", text: p3.restoredFromHashNotice });

      const unresolved = decoded.state.blocks.filter(
        (b): b is Extract<EmptyRoomBlock, { kind: "quote_ref" }> =>
          b.kind === "quote_ref" &&
          (("chapterSlug" in b && typeof b.chapterSlug === "string" && b.chapterSlug.length > 0) ||
            !fragmentByMatchKey.has(
              fragmentMatchKey(b.workSlug, b.paragraphIndex, b.offsetStart, b.offsetEnd),
            )),
      );
      if (unresolved.length === 0) return;

      const resolved = await Promise.all(
        unresolved.map(async (refBlock) => {
          try {
            // P0-02: Resolve exact original sentence via pure-public `no-store` quote-resolve endpoint;
            // never fall back to `/preview` summary or degrade an unresolved quote_ref into user_note.
            const params = new URLSearchParams({
              tv: "1",
              p: String(refBlock.paragraphIndex),
              s: String(refBlock.offsetStart),
              e: String(refBlock.offsetEnd),
              rev: String(
                "contentRevision" in refBlock && typeof refBlock.contentRevision === "number"
                  ? refBlock.contentRevision
                  : 1,
              ),
            });
            if ("chapterSlug" in refBlock && typeof refBlock.chapterSlug === "string") {
              params.set("ch", refBlock.chapterSlug);
            }
            const res = await fetch(
              `/api/works/${encodeURIComponent(refBlock.workSlug)}/quote-resolve?${params.toString()}`,
              { signal: controller.signal, cache: "no-store" },
            );
            if (!res.ok) return null;
            const payload = (await res.json()) as { status?: string; quoteText?: string };
            if (payload.status !== "ok" || typeof payload.quoteText !== "string") return null;
            const exactQuote = payload.quoteText;
            return {
              id: refBlock.id,
              text: exactQuote,
              fragment: {
                fragmentId: `quote:${refBlock.workSlug}:${refBlock.paragraphIndex}:${refBlock.offsetStart}-${refBlock.offsetEnd}`,
                kind: refBlock.sourceKind ?? "work_quote",
                workSlug: refBlock.workSlug,
                paragraphIndex: refBlock.paragraphIndex,
                offsetStart: refBlock.offsetStart,
                offsetEnd: refBlock.offsetEnd,
                text: exactQuote,
                sourceTitle: refBlock.workSlug,
                sourceAuthorLabel: "",
                sourceHref: `/works/${refBlock.workSlug}`,
              } satisfies WanderFragmentDto,
            };
          } catch {
            return null;
          }
        }),
      );
      if (!active) return;
      const patches = new Map(
        resolved
          .filter((item): item is NonNullable<typeof item> => item !== null)
          .map((i) => [i.id, i]),
      );
      if (patches.size === 0) return;
      setBlocks((prev) =>
        prev.map((block) => {
          const patch = patches.get(block.id);
          return patch ? { ...block, text: patch.text, fragment: patch.fragment } : block;
        }),
      );
    };

    void Promise.resolve().then(restore);
    return () => {
      active = false;
      controller.abort();
    };
  }, [fragmentByMatchKey, p3.hashInvalidNotice, p3.restoredFromHashNotice]);

  // Global Escape handler to release linking or selection cleanly
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        if (linkingFromId) {
          setLinkingFromId(null);
        } else if (!noteDialogOpen && selectedIds.length > 0) {
          setSelectedIds([]);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [linkingFromId, noteDialogOpen, selectedIds.length]);

  const filteredFragments = useMemo(() => {
    if (poolFilter === "all") return fragments;
    return fragments.filter((f) => f.kind === poolFilter);
  }, [fragments, poolFilter]);

  // Fisher-Yates shuffle bag draw with sessionStorage deduplication (`09 §3 R1`)
  const handleDraw = useCallback(() => {
    setNotice(null);
    const activePool = filteredFragments.length > 0 ? filteredFragments : fragments;
    if (poolFilter === "review_quote" && filteredFragments.length === 0) {
      setNotice({ variant: "info", text: p3.poolReviewNotice });
    }
    if (activePool.length === 0) {
      setNotice({ variant: "info", text: p3.trayEmptyNotice });
      return;
    }

    const inTrayIds = new Set(tray.map((t) => t.fragmentId));
    const inRoomIds = new Set(blocks.map((b) => b.fragment?.fragmentId).filter(Boolean));
    let seenSession = new Set<string>();
    try {
      const raw = window.sessionStorage.getItem(SESSION_BAG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          seenSession = new Set(parsed.filter((v): v is string => typeof v === "string"));
        }
      }
    } catch {
      // Ignore storage restrictions
    }

    const eligible = activePool.filter(
      (f) => !inTrayIds.has(f.fragmentId) && !inRoomIds.has(f.fragmentId),
    );
    if (eligible.length === 0) {
      setNotice({ variant: "info", text: p3.trayEmptyNotice });
      return;
    }

    const unseen = eligible.filter((f) => !seenSession.has(f.fragmentId));
    const source = unseen.length > 0 ? unseen : eligible;

    // Maintain a shuffled bag for smooth non-repeating draws
    const sourceIds = new Set(source.map((f) => f.fragmentId));
    shuffleBagRef.current = shuffleBagRef.current.filter((id) => sourceIds.has(id));
    if (shuffleBagRef.current.length === 0) {
      shuffleBagRef.current = shuffleIds(source.map((f) => f.fragmentId));
    }

    const nextId = shuffleBagRef.current.shift();
    const picked = source.find((f) => f.fragmentId === nextId) ?? source[0]!;
    seenSession.add(picked.fragmentId);
    try {
      window.sessionStorage.setItem(SESSION_BAG_KEY, JSON.stringify([...seenSession].slice(-150)));
    } catch {
      // Ignore storage quota issues
    }

    trayRef.current?.scrollTo(0, 0);
    setTray((prev) => [picked, ...prev].slice(0, 18));
  }, [
    blocks,
    filteredFragments,
    fragments,
    p3.poolReviewNotice,
    p3.trayEmptyNotice,
    poolFilter,
    tray,
  ]);

  // Place fragment from `碎纸袋` into the 4:3 room (stripping attribution inside room)
  const handlePlaceFragment = useCallback(
    (fragment: WanderFragmentDto) => {
      if (blocks.length >= EMPTY_ROOM_MAX_BLOCKS) {
        setNotice({ variant: "error", text: wanderCopy.maxBlocksReachedNotice });
        return;
      }
      setNotice(null);
      const existingIds = new Set(blocks.map((b) => b.id));
      const newId = makeShortBlockId(existingIds);
      const idx = blocks.length;
      const col = idx % 3;
      const row = Math.floor(idx / 3) % 3;
      const x = clamp(270 + col * 230 + ((idx * 37) % 44) - 22, 180, 820);
      const y = clamp(230 + row * 145 + ((idx * 29) % 32) - 16, 200, 560);

      const nextBlock: RoomCanvasBlock = {
        id: newId,
        kind: "quote_ref",
        text: fragment.text,
        x,
        y,
        material: "sheet",
        scale: "body",
        ink: "primary",
        orientation: "horizontal",
        rotation: 0,
        pinned: false,
        fragment,
      };
      setBlocks((prev) => [...prev, nextBlock]);
      setTray((prev) => prev.filter((item) => item.fragmentId !== fragment.fragmentId));
      setSelectedIds([newId]);
    },
    [blocks, wanderCopy.maxBlocksReachedNotice],
  );

  // `布置房间` (editorial grid arrangement, preserving pinned blocks)
  const handleArrangeRoom = useCallback(() => {
    setNotice(null);
    setBlocks((prev) => {
      const unpinned = prev.filter((b) => !b.pinned);
      const count = unpinned.length;
      if (count === 0) return prev;
      const cols = count <= 2 ? count : count <= 6 ? 3 : 4;
      const rows = Math.ceil(count / cols);
      let cursor = 0;
      return prev.map((block) => {
        if (block.pinned) return block;
        const c = cursor % cols;
        const r = Math.floor(cursor / cols);
        cursor += 1;
        const x = Math.round(((c + 1) / (cols + 1)) * 840 + 80);
        const y = Math.round(((r + 1) / (rows + 1)) * 570 + 90);
        return { ...block, x, y, rotation: 0 };
      });
    });
  }, []);

  // `打乱房间` (organic literary scatter, preserving pinned blocks)
  const handleShuffleRoom = useCallback(() => {
    setNotice(null);
    setBlocks((prev) =>
      prev.map((block) => {
        if (block.pinned) return block;
        const x = Math.round(130 + Math.random() * 740);
        const y = Math.round(110 + Math.random() * 530);
        const rotation = Math.round((Math.random() - 0.5) * 14);
        return { ...block, x, y, rotation };
      }),
    );
  }, []);

  // Open handwritten note dialog
  const openAddNoteDialog = useCallback(
    (pos?: { x: number; y: number }) => {
      if (blocks.length >= EMPTY_ROOM_MAX_BLOCKS) {
        setNotice({ variant: "error", text: wanderCopy.maxBlocksReachedNotice });
        return;
      }
      setNotice(null);
      setNoteTargetPos(pos ?? null);
      setNoteDraft("");
      setNoteError(false);
      setNoteDialogOpen(true);
    },
    [blocks.length, wanderCopy.maxBlocksReachedNotice],
  );

  const handleConfirmAddNote = useCallback(() => {
    const cleaned = noteDraft.replace(/\r\n?/g, "\n").trim();
    if (!cleaned) {
      setNoteError(true);
      noteInputRef.current?.focus();
      return;
    }
    if (Array.from(cleaned).length > EMPTY_ROOM_MAX_USER_NOTE_CHARS) return;
    if (blocks.length >= EMPTY_ROOM_MAX_BLOCKS) {
      setNoteDialogOpen(false);
      setNotice({ variant: "error", text: wanderCopy.maxBlocksReachedNotice });
      return;
    }

    const existingIds = new Set(blocks.map((b) => b.id));
    const newId = makeShortBlockId(existingIds);
    const x = clamp(noteTargetPos?.x ?? 500, 100, 900);
    const y = clamp(noteTargetPos?.y ?? 375, 90, 660);

    const noteBlock: RoomCanvasBlock = {
      id: newId,
      kind: "user_note",
      text: cleaned,
      x,
      y,
      material: "bare",
      scale: "note",
      ink: "primary",
      orientation: "horizontal",
      rotation: 0,
      pinned: false,
    };

    setBlocks((prev) => [...prev, noteBlock]);
    setSelectedIds([newId]);
    setNoteDialogOpen(false);
    setNoteDraft("");
    setNoteTargetPos(null);
  }, [blocks, noteDraft, noteTargetPos, wanderCopy.maxBlocksReachedNotice]);

  // Update currently selected single block property
  const patchPrimaryBlock = useCallback(
    (updater: (block: RoomCanvasBlock) => RoomCanvasBlock) => {
      if (!primarySelectedId) return;
      setBlocks((prev) => prev.map((b) => (b.id === primarySelectedId ? updater(b) : b)));
    },
    [primarySelectedId],
  );

  // Remove selected block(s); site-drawn blocks gracefully return to `碎纸袋`
  const handleRemoveBlocks = useCallback((idsToRemove: readonly string[]) => {
    if (idsToRemove.length === 0) return;
    const removeSet = new Set(idsToRemove);
    setBlocks((prev) => {
      const removedFrags = prev
        .filter((b) => removeSet.has(b.id) && b.fragment)
        .map((b) => b.fragment!);
      if (removedFrags.length > 0) {
        setTray((curr) => {
          const existing = new Set(curr.map((f) => f.fragmentId));
          const uniqueBack = removedFrags.filter((f) => !existing.has(f.fragmentId));
          return [...uniqueBack, ...curr].slice(0, 18);
        });
      }
      return prev.filter((b) => !removeSet.has(b.id));
    });
    setLinks((prev) => prev.filter(([a, b]) => !removeSet.has(a) && !removeSet.has(b)));
    setSelectedIds((prev) => prev.filter((id) => !removeSet.has(id)));
    setLinkingFromId((prev) => (prev && removeSet.has(prev) ? null : prev));
  }, []);

  // Toggle silk link between two blocks
  const toggleSilkLink = useCallback((fromId: string, toId: string) => {
    if (fromId === toId) return;
    setLinks((prev) => {
      const exists = prev.some(
        ([a, b]) => (a === fromId && b === toId) || (a === toId && b === fromId),
      );
      if (exists) {
        return prev.filter(
          ([a, b]) => !((a === fromId && b === toId) || (a === toId && b === fromId)),
        );
      }
      if (prev.length >= EMPTY_ROOM_MAX_LINKS) return prev;
      return [...prev, [fromId, toId] as const];
    });
  }, []);

  // Export 2x DPR PNG postcard (`await document.fonts.ready` + `layoutVerticalCjkText`)
  const handleExportPng = useCallback(async () => {
    if (blocks.length === 0) {
      setNotice({ variant: "info", text: p3.exportEmptyNotice });
      return;
    }
    setExportingPng(true);
    setNotice(null);
    try {
      const canvas = canvasRef.current;
      const rendered = canvas?.querySelectorAll<HTMLElement>("[data-room-block]");
      const exportBlocks: EmptyRoomExportBlock[] = blocks.map((b, index) => {
        const element = rendered?.[index];
        const relativeSize =
          element && canvas?.clientWidth
            ? parseFloat(getComputedStyle(element).fontSize) / canvas.clientWidth
            : undefined;
        return {
          relativeSize,
          id: b.id,
          text: b.text,
          xPct: (b.x / LOGICAL_W) * 100,
          yPct: (b.y / LOGICAL_H) * 100,
          orientation: b.orientation,
          scale: b.scale,
          material: b.material,
          ink: b.ink,
          rotateDeg: b.rotation,
          pinned: b.pinned,
          layout: b.layout,
        };
      });
      const exportLinks = links.map(([fromBlockId, toBlockId]) => ({ fromBlockId, toBlockId }));
      const { dataUrl } = await exportEmptyRoomPostcardPngDataUrl(exportBlocks, exportLinks, {
        showGrid,
      });
      const filename = `powlshaw-empty-room-${Date.now()}.png`;
      const pngBlob = dataUrlToPngBlob(dataUrl);
      const shareOutcome = await shareOrSaveImageBlob(
        pngBlob,
        filename,
        catalog.pages.wander.title,
      );
      if (shareOutcome === "shared") {
        setNotice({ variant: "success", text: mobileAppCopy.shareCardNativeSharedNotice });
      } else if (shareOutcome === "cancelled") {
        setNotice({ variant: "info", text: mobileAppCopy.shareCardNativeCancelledNotice });
      } else {
        triggerFileDownload(dataUrl, filename);
        setNotice({ variant: "success", text: p3.exportPngSuccess });
      }
    } catch {
      setNotice({ variant: "error", text: catalog.errors.unexpectedErrorDescription });
    } finally {
      setExportingPng(false);
    }
  }, [
    catalog.errors.unexpectedErrorDescription,
    catalog.pages.wander.title,
    blocks,
    links,
    mobileAppCopy.shareCardNativeCancelledNotice,
    mobileAppCopy.shareCardNativeSharedNotice,
    p3.exportEmptyNotice,
    p3.exportPngSuccess,
    showGrid,
  ]);

  // Export open JSON Canvas v1.0 `.canvas`
  const handleExportCanvas = useCallback(() => {
    if (blocks.length === 0) {
      setNotice({ variant: "info", text: p3.exportEmptyNotice });
      return;
    }
    const state = toContractState(blocks, links, showGrid);
    const resolvedQuotesByBlockId: Record<string, string> = {};
    for (const block of blocks) {
      resolvedQuotesByBlockId[block.id] = block.layout
        ? wrapRoomText(block.text, block.layout.wrap).text
        : block.text;
    }
    const serialized = serializeEmptyRoomJsonCanvas(state, { resolvedQuotesByBlockId });
    if (!serialized) {
      setNotice({ variant: "error", text: catalog.errors.unexpectedErrorDescription });
      return;
    }
    const blob = new Blob([serialized], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    triggerFileDownload(url, `powlshaw-empty-room-${Date.now()}.canvas`);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice({ variant: "success", text: p3.exportCanvasSuccess });
  }, [
    catalog.errors.unexpectedErrorDescription,
    blocks,
    links,
    p3.exportCanvasSuccess,
    p3.exportEmptyNotice,
    showGrid,
  ]);

  // Copy stateless `<= 2000` char `#room=` share URL
  const handleCopyShareLink = useCallback(async () => {
    if (blocks.length === 0) {
      setNotice({ variant: "info", text: p3.exportEmptyNotice });
      return;
    }
    const state = toContractState(blocks, links, showGrid);
    const encoded = encodeEmptyRoomHash(state);
    if (!encoded.ok) {
      setNotice({
        variant: "error",
        text:
          encoded.reason === "hash_too_long"
            ? wanderCopy.hashTooLongNotice
            : catalog.errors.unexpectedErrorDescription,
      });
      return;
    }

    const shareUrl = `${window.location.origin}${window.location.pathname}${encoded.hash}`;
    window.history.replaceState(null, "", encoded.hash);
    try {
      await navigator.clipboard.writeText(shareUrl);
      setNotice({ variant: "success", text: wanderCopy.shareLinkCopiedNotice });
    } catch {
      setNotice({ variant: "info", text: p3.copyShareFallback });
    }
  }, [
    catalog.errors.unexpectedErrorDescription,
    blocks,
    links,
    p3.exportEmptyNotice,
    showGrid,
    p3.copyShareFallback,
    wanderCopy.hashTooLongNotice,
    wanderCopy.shareLinkCopiedNotice,
  ]);

  // Convert client pointer position to logical `1000×750` coordinate
  const clientToLogical = useCallback((clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return { x: 500, y: 375 };
    }
    return {
      x: Math.round(clamp(((clientX - rect.left) / rect.width) * LOGICAL_W, 0, LOGICAL_W)),
      y: Math.round(clamp(((clientY - rect.top) / rect.height) * LOGICAL_H, 0, LOGICAL_H)),
    };
  }, []);

  // Block pointer down: select (or complete silk linking) + start single/group drag
  const handleBlockPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
    block: RoomCanvasBlock,
  ) => {
    event.stopPropagation();
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    if (linkingFromId) {
      if (linkingFromId !== block.id) {
        toggleSilkLink(linkingFromId, block.id);
      }
      setLinkingFromId(null);
      setSelectedIds([block.id]);
      return;
    }

    const activeSelection = selectedIds.includes(block.id)
      ? selectedIds
      : event.shiftKey
        ? [...selectedIds, block.id]
        : [block.id];
    setSelectedIds(activeSelection);

    // The pin locks the anchor and rotation for pointer and keyboard movement alike.
    if (block.pinned) return;
    const canvas = canvasRef.current;
    if (!canvas || !canvas.clientWidth || !canvas.clientHeight) return;
    const origins = new Map<string, { x: number; y: number }>();
    for (const item of blocks) {
      if (!item.pinned && activeSelection.includes(item.id)) {
        origins.set(item.id, { x: item.x, y: item.y });
      }
    }
    dragStateRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      origins,
      edges: measureRoomEdges(canvas),
      canvasWidth: canvas.clientWidth,
      canvasHeight: canvas.clientHeight,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handleBlockPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - drag.startClientX;
    const deltaY = event.clientY - drag.startClientY;
    if (!drag.moved && Math.hypot(deltaX, deltaY) < 4) return;
    drag.moved = true;
    const dx = (deltaX / drag.canvasWidth) * LOGICAL_W;
    const dy = (deltaY / drag.canvasHeight) * LOGICAL_H;
    setBlocks((prev) =>
      prev.map((item) => {
        const origin = drag.origins.get(item.id);
        const edge = drag.edges.get(item.id);
        if (item.pinned || !origin || !edge) return item;
        return {
          ...item,
          x: Math.round(clamp(origin.x + dx, edge.edgeX, LOGICAL_W - edge.edgeX)),
          y: Math.round(clamp(origin.y + dy, edge.edgeY, LOGICAL_H - edge.edgeY)),
        };
      }),
    );
  };

  const handleBlockPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragStateRef.current?.pointerId === event.pointerId) {
      dragStateRef.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }
  };

  // Desktop `pointer: fine` corner drag-to-rotate micro-handle (`09 §2.3`, `D75`)
  const handleRotateHandleDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
    block: RoomCanvasBlock,
  ) => {
    event.stopPropagation();
    if (block.pinned || !event.isPrimary || event.button !== 0) return;
    const blockEl = event.currentTarget.closest<HTMLElement>("[data-room-block]");
    if (!blockEl) return;
    const rect = blockEl.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const startAngle = (Math.atan2(event.clientY - cy, event.clientX - cx) * 180) / Math.PI;
    rotateStateRef.current = {
      pointerId: event.pointerId,
      blockId: block.id,
      centerClientX: cx,
      centerClientY: cy,
      startPointerAngle: startAngle,
      startRotation: block.rotation,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handleRotateHandleMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const rot = rotateStateRef.current;
    if (!rot || rot.pointerId !== event.pointerId) return;
    event.stopPropagation();
    const curAngle =
      (Math.atan2(event.clientY - rot.centerClientY, event.clientX - rot.centerClientX) * 180) /
      Math.PI;
    let nextDeg = Math.round(rot.startRotation + (curAngle - rot.startPointerAngle));
    while (nextDeg > 180) nextDeg -= 360;
    while (nextDeg < -180) nextDeg += 360;
    setBlocks((prev) =>
      prev.map((item) =>
        !item.pinned && item.id === rot.blockId ? { ...item, rotation: nextDeg } : item,
      ),
    );
  };

  const handleRotateHandleUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (rotateStateRef.current?.pointerId === event.pointerId) {
      rotateStateRef.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }
  };

  // Blank canvas pointer: desktop fine marquee multi-select, touch long-press to write note
  const handleCanvasPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || !event.isPrimary || event.button !== 0) return;
    setLinkingFromId(null);

    if (event.pointerType === "touch") {
      setSelectedIds([]);
      const pos = clientToLogical(event.clientX, event.clientY);
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        openAddNoteDialog(pos);
      }, 550);
      return;
    }

    const start = clientToLogical(event.clientX, event.clientY);
    setSelectedIds([]);
    setMarquee({ startX: start.x, startY: start.y, curX: start.x, curY: start.y });
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handleCanvasPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    if (!marquee) return;
    const cur = clientToLogical(event.clientX, event.clientY);
    setMarquee((prev) => (prev ? { ...prev, curX: cur.x, curY: cur.y } : null));
  };

  const handleCanvasPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    if (!marquee) return;
    const minX = Math.min(marquee.startX, marquee.curX);
    const maxX = Math.max(marquee.startX, marquee.curX);
    const minY = Math.min(marquee.startY, marquee.curY);
    const maxY = Math.max(marquee.startY, marquee.curY);
    if (maxX - minX > 12 || maxY - minY > 12) {
      const enclosed = blocks
        .filter((b) => b.x >= minX && b.x <= maxX && b.y >= minY && b.y <= maxY)
        .map((b) => b.id);
      setSelectedIds(enclosed);
    }
    setMarquee(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  // Keyboard nudge (`1px` / `Shift 10px`), `Delete`/`Backspace`, `Escape` (`09 §2.3`, `D74`)
  const handleBlockKeyDown = (event: KeyboardEvent<HTMLDivElement>, block: RoomCanvasBlock) => {
    const step = event.shiftKey ? 10 : 1;
    const targetIds = selectedIds.includes(block.id) ? selectedIds : [block.id];
    const targetSet = new Set(targetIds);

    if (
      event.key === "ArrowUp" ||
      event.key === "ArrowDown" ||
      event.key === "ArrowLeft" ||
      event.key === "ArrowRight"
    ) {
      event.preventDefault();
      const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
      const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
      setBlocks((prev) =>
        prev.map((item) =>
          !item.pinned && targetSet.has(item.id)
            ? {
                ...item,
                x: Math.round(clamp(item.x + dx, 40, LOGICAL_W - 40)),
                y: Math.round(clamp(item.y + dy, 40, LOGICAL_H - 40)),
              }
            : item,
        ),
      );
      return;
    }

    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      handleRemoveBlocks(targetIds);
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      setSelectedIds([]);
      setLinkingFromId(null);
    }
  };

  const poolLabels: Readonly<Record<EmptyRoomDrawPool, string>> = {
    all: wanderCopy.drawPoolAll,
    work_quote: wanderCopy.drawPoolWorks,
    review_quote: wanderCopy.drawPoolReviews,
  };

  const materialOptions: ReadonlyArray<{
    readonly key: EmptyRoomMaterial;
    readonly aria: string;
  }> = [
    { key: "bare", aria: wanderCopy.axisMaterialBare },
    { key: "sheet", aria: wanderCopy.axisMaterialSheet },
    { key: "frame", aria: wanderCopy.axisMaterialFrame },
  ];

  const scaleOptions: ReadonlyArray<{
    readonly key: EmptyRoomTextScale;
    readonly aria: string;
  }> = [
    { key: "note", aria: wanderCopy.axisScaleNote },
    { key: "body", aria: wanderCopy.axisScaleBody },
    { key: "pull", aria: wanderCopy.axisScalePull },
  ];

  const inkOptions: ReadonlyArray<{
    readonly key: EmptyRoomInkTone;
    readonly aria: string;
  }> = [
    { key: "primary", aria: wanderCopy.axisInkPrimary },
    { key: "muted", aria: wanderCopy.axisInkMuted },
  ];

  // Shared Four-Axis Specimen Controls (rendered inline on `>= 1024px` and as fixed bottom drawer on `< 1024px`)
  const renderInspectorControls = (block: RoomCanvasBlock) => (
    <div className="mx-auto flex max-w-[30rem] flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span
          lang="en"
          className="font-[family-name:var(--font-mono)] text-[12px] tracking-[0.06em] text-[var(--ink-muted)] tabular-nums"
        >
          {formatSiteCopy(p3.coordTemplate, {
            x: String(Math.round((block.x / LOGICAL_W) * 100)).padStart(2, "0"),
            y: String(Math.round((block.y / LOGICAL_H) * 100)).padStart(2, "0"),
            rot: block.rotation,
          })}
        </span>

        <button
          type="button"
          aria-expanded={editingLayout}
          className={styles.toggle}
          onClick={() => setEditingLayout((value) => !value)}
        >
          {editingLayout ? copy.done : copy.edit}
        </button>

        {/* Axis 3: Ink Depth (Icon-only, zero visible text labels) */}
        <div
          role="group"
          aria-label={p3.inkGroupAria}
          className="inline-flex items-center border border-[var(--border-hair)] bg-[var(--bg-page)]"
        >
          {inkOptions.map((opt) => {
            const active = block.ink === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                aria-label={opt.aria}
                title={opt.aria}
                aria-pressed={active}
                onClick={() => patchPrimaryBlock((b) => ({ ...b, ink: opt.key }))}
                className={`inline-flex h-[34px] w-[34px] cursor-pointer items-center justify-center border transition-colors duration-[140ms] [@media(pointer:coarse)]:h-[44px] [@media(pointer:coarse)]:w-[44px] ${
                  active
                    ? "border-[var(--zone-wander-ink)] bg-[var(--bg-whisper)] text-[var(--ink-primary)]"
                    : "border-transparent bg-transparent text-[var(--ink-secondary)] hover:border-[var(--border-hair)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <InkIcon kind={opt.key} />
              </button>
            );
          })}
        </div>

        <button
          type="button"
          aria-label={p3.closeInspector}
          title={p3.closeInspector}
          className="ps-icon-action h-9 w-9 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11"
          onClick={() => {
            setSelectedIds([]);
            setLinkingFromId(null);
          }}
        >
          <Icon name="x" size={15} />
        </button>
      </div>
      {editingLayout ? (
        <RoomTypesetting
          layout={block.layout ?? defaultRoomLayout(block.scale, block.orientation)}
          position={block}
          vertical={block.orientation === "vertical"}
          pinned={block.pinned}
          onChange={(layout) => patchPrimaryBlock((b) => ({ ...b, layout }))}
          onMove={(point) => patchPrimaryBlock((b) => (b.pinned ? b : { ...b, ...point }))}
          onReset={() => patchPrimaryBlock((b) => ({ ...b, layout: undefined }))}
        />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-y-1.5">
          {/* Axis 1: Material (Icon-only, zero visible text labels) */}
          <div
            role="group"
            aria-label={p3.materialGroupAria}
            className="inline-flex items-center border border-[var(--border-hair)] bg-[var(--bg-page)]"
          >
            {materialOptions.map((opt) => {
              const active = block.material === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  aria-label={opt.aria}
                  title={opt.aria}
                  aria-pressed={active}
                  onClick={() => patchPrimaryBlock((b) => ({ ...b, material: opt.key }))}
                  className={`inline-flex h-[34px] w-[34px] cursor-pointer items-center justify-center border transition-colors duration-[140ms] [@media(pointer:coarse)]:h-[44px] [@media(pointer:coarse)]:w-[44px] ${
                    active
                      ? "border-[var(--zone-wander-ink)] bg-[var(--bg-whisper)] text-[var(--ink-primary)]"
                      : "border-transparent bg-transparent text-[var(--ink-secondary)] hover:border-[var(--border-hair)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <MaterialIcon kind={opt.key} />
                </button>
              );
            })}
          </div>

          {/* Axis 2: Text Scale (Icon-only, zero visible text labels) */}
          <div
            role="group"
            aria-label={p3.scaleGroupAria}
            className="inline-flex items-center border border-[var(--border-hair)] bg-[var(--bg-page)]"
          >
            {scaleOptions.map((opt) => {
              const active = block.scale === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  aria-label={opt.aria}
                  title={opt.aria}
                  aria-pressed={active}
                  onClick={() => patchPrimaryBlock((b) => ({ ...b, scale: opt.key }))}
                  className={`inline-flex h-[34px] w-[34px] cursor-pointer items-center justify-center border transition-colors duration-[140ms] [@media(pointer:coarse)]:h-[44px] [@media(pointer:coarse)]:w-[44px] ${
                    active
                      ? "border-[var(--zone-wander-ink)] bg-[var(--bg-whisper)] text-[var(--ink-primary)]"
                      : "border-transparent bg-transparent text-[var(--ink-secondary)] hover:border-[var(--border-hair)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <ScaleIcon kind={opt.key} />
                </button>
              );
            })}
          </div>

          {/* Axis 4: Orientation, Rotation Slider, 复位, 固定, 连线, 移出 */}
          <div className="flex w-full flex-wrap items-center gap-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium">
            <button
              type="button"
              aria-pressed={block.orientation === "horizontal"}
              onClick={() => patchPrimaryBlock((b) => ({ ...b, orientation: "horizontal" }))}
              className={`min-h-[34px] cursor-pointer border px-2.5 transition-colors [@media(pointer:coarse)]:min-h-[44px] ${
                block.orientation === "horizontal"
                  ? "border-[var(--zone-wander-ink)] bg-[var(--bg-whisper)] text-[var(--ink-primary)]"
                  : "border-[var(--border-control)] bg-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {wanderCopy.axisOrientHorizontal}
            </button>
            <button
              type="button"
              aria-pressed={block.orientation === "vertical"}
              onClick={() =>
                patchPrimaryBlock((b) => ({
                  ...b,
                  orientation: "vertical",
                  x: b.pinned ? b.x : clamp(b.x, 150, 850),
                  y: b.pinned ? b.y : clamp(b.y, 260, 500),
                }))
              }
              className={`min-h-[34px] cursor-pointer border px-2.5 transition-colors [@media(pointer:coarse)]:min-h-[44px] ${
                block.orientation === "vertical"
                  ? "border-[var(--zone-wander-ink)] bg-[var(--bg-whisper)] text-[var(--ink-primary)]"
                  : "border-[var(--border-control)] bg-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {wanderCopy.axisOrientVertical}
            </button>

            <input
              type="range"
              min={-180}
              max={180}
              step={1}
              disabled={block.pinned}
              value={block.rotation}
              aria-label={p3.rotationSliderAria}
              onChange={(e) =>
                patchPrimaryBlock((b) => ({ ...b, rotation: Number(e.target.value) || 0 }))
              }
              className="h-7 min-w-14 flex-1 accent-[var(--zone-wander-ink)] [@media(pointer:coarse)]:h-11"
            />

            <button
              type="button"
              disabled={block.pinned}
              onClick={() => patchPrimaryBlock((b) => ({ ...b, rotation: 0 }))}
              className="min-h-[34px] min-w-11 cursor-pointer border border-[var(--border-control)] bg-transparent px-2 text-[var(--ink-secondary)] hover:border-[var(--ink-primary)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px]"
            >
              {wanderCopy.axisRotateReset}
            </button>
          </div>
          <div className="grid w-full grid-cols-3 gap-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium">
            <button
              type="button"
              aria-pressed={block.pinned}
              onClick={() => patchPrimaryBlock((b) => ({ ...b, pinned: !b.pinned }))}
              className={`inline-flex min-h-[34px] cursor-pointer items-center justify-center gap-1 border px-2.5 transition-colors [@media(pointer:coarse)]:min-h-[44px] ${
                block.pinned
                  ? "border-[var(--zone-wander-ink)] bg-[var(--bg-whisper)] text-[var(--ink-primary)]"
                  : "border-[var(--border-control)] bg-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <Icon name={block.pinned ? "pin" : "pin-off"} size={13} />
              <span>{block.pinned ? copy.unpin : wanderCopy.axisPinAction}</span>
            </button>

            <button
              type="button"
              aria-pressed={linkingFromId === block.id}
              onClick={() => setLinkingFromId((curr) => (curr === block.id ? null : block.id))}
              className={`inline-flex min-h-[34px] cursor-pointer items-center justify-center gap-1 border px-2.5 transition-colors [@media(pointer:coarse)]:min-h-[44px] ${
                linkingFromId === block.id
                  ? "border-[var(--zone-wander-ink)] bg-[var(--bg-whisper)] text-[var(--ink-primary)]"
                  : "border-[var(--border-control)] bg-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <Icon name="link-2" size={13} />
              <span>{wanderCopy.axisLinkSilkAction}</span>
            </button>

            <button
              type="button"
              onClick={() => handleRemoveBlocks([block.id])}
              className="inline-flex min-h-[34px] cursor-pointer items-center justify-center gap-1 border border-[var(--accent-vermilion)] bg-transparent px-2.5 text-[var(--accent-vermilion-ink)] hover:bg-[var(--surface-mark-reading)] [@media(pointer:coarse)]:min-h-[44px]"
            >
              <Icon name="trash-2" size={13} />
              <span>{wanderCopy.axisRemoveAction}</span>
            </button>
          </div>
        </div>
      )}
      <span
        role="status"
        className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]"
      >
        {block.pinned ? copy.locked : copy.move}
      </span>
    </div>
  );

  return (
    <div
      data-zone="wander"
      className={`flex flex-col gap-4 ${primaryBlock ? "pb-[calc(44dvh+var(--app-bottom-nav-h,0px)+1rem)]" : "pb-20"} lg:pb-6`}
    >
      <RoomHeading id="wander-page-heading" title={wanderCopy.title} eyebrow={wanderCopy.eyebrow} />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-4 lg:contents">
          <div className="contents lg:col-start-1 lg:row-start-1 lg:flex lg:min-h-11 lg:flex-wrap lg:items-center lg:justify-between lg:gap-x-8 lg:gap-y-3 lg:[container-type:inline-size]">
            <div className="ps-room-actions inline-flex items-center">
              <ArictiaButton tone="ink" onClick={handleArrangeRoom}>
                {wanderCopy.arrangeRoomAction}
              </ArictiaButton>
              <ArictiaButton tone="ink" onClick={handleShuffleRoom}>
                {wanderCopy.shuffleRoomAction}
              </ArictiaButton>
            </div>
            <div className="inline-flex items-center gap-1 max-lg:order-last max-sm:mx-auto">
              <button
                type="button"
                aria-label={wanderCopy.addNoteAction}
                title={wanderCopy.addNoteAction}
                onClick={() => openAddNoteDialog()}
                className="ps-icon-action h-[36px] w-[36px] [@media(pointer:coarse)]:h-[44px] [@media(pointer:coarse)]:w-[44px]"
              >
                <Icon name="pen-line" size={16} />
              </button>
              <button
                type="button"
                aria-label={wanderCopy.gridToggleLabel}
                title={wanderCopy.gridToggleLabel}
                aria-pressed={showGrid}
                onClick={() => setShowGrid((prev) => !prev)}
                className={`ps-icon-action h-[36px] w-[36px] [@media(pointer:coarse)]:h-[44px] [@media(pointer:coarse)]:w-[44px] ${
                  showGrid ? "text-[var(--ink-primary)]" : "text-[var(--ink-muted)]"
                }`}
              >
                <Icon name="grid-3x3" size={16} />
              </button>
              <span aria-hidden="true" className="mx-1 h-4 w-px bg-[var(--border-hair)]" />
              <button
                type="button"
                aria-label="缩小画布"
                title="缩小画布"
                disabled={canvasZoom <= 0.6}
                onClick={() => adjustZoom(-0.15)}
                className={zoomButtonClassName}
              >
                −
              </button>
              <button
                type="button"
                aria-label={`当前缩放 ${Math.round(canvasZoom * 100)}%，点击重置为 100%`}
                title="重置为 100%"
                onClick={() => setCanvasZoom(1)}
                className={zoomButtonClassName}
              >
                {Math.round(canvasZoom * 100)}%
              </button>
              <button
                type="button"
                aria-label="放大画布"
                title="放大画布"
                disabled={canvasZoom >= 1.8}
                onClick={() => adjustZoom(0.15)}
                className={zoomButtonClassName}
              >
                +
              </button>
            </div>
          </div>
          <div className="ml-auto mr-1 lg:z-10 lg:col-start-2 lg:row-start-1 lg:mr-1.5 lg:self-center lg:justify-self-end">
            <ArictiaButton
              tone="zone"
              className="ps-room-draw"
              leadingGlyph="✥"
              onClick={handleDraw}
            >
              {wanderCopy.drawAction}
            </ArictiaButton>
          </div>
        </div>

        <section
          aria-labelledby="wander-tray-heading"
          className="flex min-w-0 flex-col border-y border-[var(--border-hair)] lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:overflow-y-auto lg:border-t-0 lg:[contain:size]"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-2 lg:block">
            <h2
              id="wander-tray-heading"
              className="m-0 flex min-h-11 items-center gap-2 font-[family-name:var(--font-display-serif)] text-[1.04rem] font-normal tracking-[0.1em] text-[var(--ink-primary)] lg:pr-32 lg:text-[1.18rem]"
            >
              {wanderCopy.trayHeading}
              <span
                aria-live="polite"
                className="font-[family-name:var(--font-mono)] text-[12px] tracking-normal text-[var(--ink-muted)] tabular-nums"
              >
                {tray.length}
              </span>
            </h2>
            <div
              role="group"
              aria-label={wanderCopy.drawAction}
              className="flex flex-wrap items-center gap-x-4 gap-y-1"
            >
              {EMPTY_ROOM_DRAW_POOLS.map((poolKey) => (
                <button
                  key={poolKey}
                  type="button"
                  aria-pressed={poolFilter === poolKey}
                  onClick={() => setPoolFilter(poolKey)}
                  className="ps-spine-action ps-spine-action--compact cursor-pointer [@media(pointer:coarse)]:min-w-11 border-0 bg-transparent px-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium"
                >
                  <span>{poolLabels[poolKey]}</span>
                </button>
              ))}
            </div>
          </div>

          {primaryBlock && (
            <div
              ref={inspectorRef}
              className="fixed inset-x-0 bottom-[var(--app-bottom-nav-h,0px)] z-[104] max-h-[44dvh] overflow-y-auto overscroll-contain border-t border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 pb-[calc(0.5rem+max(0px,env(safe-area-inset-bottom)-var(--app-bottom-nav-h,0px)))] lg:static lg:z-auto lg:mt-3 lg:max-h-none lg:shrink-0 lg:border-b lg:border-[var(--border-hair)] lg:px-1 lg:pb-3"
            >
              {renderInspectorControls(primaryBlock)}
            </div>
          )}

          {tray.length === 0 ? (
            <p className="m-0 border-t border-dashed border-[var(--border-hair)] py-3 font-[family-name:var(--font-ui)] text-[13px] leading-6 font-medium text-[var(--ink-secondary)] lg:mt-3 lg:py-5">
              {wanderCopy.trayHint}
            </p>
          ) : (
            <ul
              ref={trayRef}
              className="m-0 flex h-36 snap-x list-none gap-4 overflow-auto overscroll-x-contain border-t border-dashed border-[var(--border-hair)] p-0 [overflow-anchor:none] lg:mt-3 lg:h-0 lg:flex-1 lg:snap-none lg:flex-col lg:gap-0 lg:divide-y lg:divide-[var(--border-hair)]"
            >
              {tray.map((frag) => (
                <li
                  key={frag.fragmentId}
                  className="flex w-[90%] shrink-0 snap-start flex-col justify-between gap-1 border-r border-[var(--border-hair)] py-2 pr-3 last:border-r-0 sm:w-[46%] lg:w-full lg:gap-2 lg:border-r-0 lg:py-4"
                >
                  <p className="m-0 overflow-y-auto font-[family-name:var(--font-marginalia)] text-[1rem] leading-[1.75] lg:overflow-visible text-[var(--ink-primary)] [overflow-wrap:anywhere]">
                    {frag.text}
                  </p>
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3">
                    <span className="truncate font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                      {frag.sourceAuthorLabel
                        ? `《${frag.sourceTitle}》 · ${frag.sourceAuthorLabel}`
                        : `《${frag.sourceTitle}》`}
                    </span>
                    <div className="flex shrink-0 items-center gap-3">
                      <button
                        type="button"
                        onClick={() => handlePlaceFragment(frag)}
                        data-tone="wander"
                        className="ps-btn-ink-bar font-[family-name:var(--font-ui)] text-[12px] font-medium"
                      >
                        {wanderCopy.sendToRoomAction}
                      </button>
                      <Link
                        href={frag.sourceHref}
                        className="ps-sweep-link min-h-[34px] min-w-11 justify-center font-[family-name:var(--font-body-serif)] text-[0.84rem]"
                      >
                        {wanderCopy.openOriginalWork}
                      </Link>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="min-w-0 lg:col-start-1 lg:row-start-2">
          <div
            onWheel={(e) => {
              if (e.ctrlKey || e.metaKey) {
                e.preventDefault();
                adjustZoom(e.deltaY < 0 ? 0.1 : -0.1);
              }
            }}
            className="aspect-[4/3] w-full overflow-auto bg-[var(--bg-page)]"
          >
            <div
              ref={canvasRef}
              data-wander-canvas="true"
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onPointerCancel={handleCanvasPointerUp}
              onDoubleClick={(e) => {
                if (e.target !== e.currentTarget) return;
                openAddNoteDialog(clientToLogical(e.clientX, e.clientY));
              }}
              className="relative mx-auto aspect-[4/3] overflow-hidden [container-type:size] border border-[var(--border-hair)] bg-[var(--bg-sheet)] select-none"
              style={{
                width: `${Math.round(canvasZoom * 100)}%`,
                ...(showGrid
                  ? {
                      backgroundImage:
                        "radial-gradient(circle, color-mix(in oklab, var(--zone-wander-ink) 18%, transparent) 1px, transparent 1px)",
                      backgroundSize: "28px 28px",
                    }
                  : {}),
              }}
            >
              {/* Four-corner crop marks (`⌜ ⌝ ⌞ ⌟`) */}
              {showGrid ? (
                <div aria-hidden="true" className="pointer-events-none absolute inset-2.5">
                  <span className="absolute top-0 left-0 h-3 w-3 border-t border-l border-[var(--zone-wander-ink)] opacity-55" />
                  <span className="absolute top-0 right-0 h-3 w-3 border-t border-r border-[var(--zone-wander-ink)] opacity-55" />
                  <span className="absolute bottom-0 left-0 h-3 w-3 border-b border-l border-[var(--zone-wander-ink)] opacity-55" />
                  <span className="absolute right-0 bottom-0 h-3 w-3 border-r border-b border-[var(--zone-wander-ink)] opacity-55" />
                </div>
              ) : null}

              {/* Crimson Silk Links SVG Layer */}
              {links.length > 0 ? (
                <svg
                  aria-hidden="true"
                  viewBox={`0 0 ${LOGICAL_W} ${LOGICAL_H}`}
                  preserveAspectRatio="none"
                  className="pointer-events-none absolute inset-0 h-full w-full"
                >
                  {links.map(([fromId, toId]) => {
                    const a = blocks.find((b) => b.id === fromId);
                    const b = blocks.find((item) => item.id === toId);
                    if (!a || !b) return null;
                    const mx = (a.x + b.x) / 2;
                    const my = (a.y + b.y) / 2 + 28;
                    return (
                      <path
                        key={`${fromId}-${toId}`}
                        d={`M ${a.x} ${a.y} Q ${mx} ${my} ${b.x} ${b.y}`}
                        fill="none"
                        stroke="var(--accent-vermilion)"
                        strokeWidth="1.4"
                        strokeDasharray="5 5"
                        opacity="0.72"
                      />
                    );
                  })}
                </svg>
              ) : null}

              {/* Desktop Marquee Multi-Select Rectangle */}
              {marquee ? (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute z-[30] border border-dashed border-[var(--zone-wander-ink)] bg-[var(--halo-ink)]"
                  style={{
                    left: `${(Math.min(marquee.startX, marquee.curX) / LOGICAL_W) * 100}%`,
                    top: `${(Math.min(marquee.startY, marquee.curY) / LOGICAL_H) * 100}%`,
                    width: `${(Math.abs(marquee.curX - marquee.startX) / LOGICAL_W) * 100}%`,
                    height: `${(Math.abs(marquee.curY - marquee.startY) / LOGICAL_H) * 100}%`,
                  }}
                />
              ) : null}

              {/* Quiet typographic empty-canvas cue when blank (`pointer-events-none`, zero attribution) */}
              {blocks.length === 0 ? (
                <p className="pointer-events-none absolute inset-0 m-0 flex items-center justify-center px-6 text-center font-[family-name:var(--font-marginalia)] text-[0.95rem] tracking-[0.06em] text-[var(--ink-muted)]">
                  {catalog.empty.wanderEmptyRoom}
                </p>
              ) : null}

              {/* Pure-Text Blocks inside the Room (Zero Attribution!) */}
              {blocks.map((block) => {
                const layout = block.layout ?? defaultRoomLayout(block.scale, block.orientation);
                const wrapped = wrapRoomText(block.text, layout.wrap);
                const inline = wrapped.longest * (1 + layout.tracking / 100);
                const cross = (wrapped.lineCount * layout.leading) / 100;
                const vertical = block.orientation === "vertical";
                const radians = (block.rotation * Math.PI) / 180;
                const cos = Math.abs(Math.cos(radians));
                const sin = Math.abs(Math.sin(radians));
                const w = vertical ? cross : inline;
                const h = vertical ? inline : cross;
                const widthEm = w * cos + h * sin;
                const heightEm = h * cos + w * sin;
                const widthLimit = block.pinned
                  ? clamp((200 * Math.min(block.x, LOGICAL_W - block.x)) / LOGICAL_W, 8, 80)
                  : 80;
                const heightLimit = block.pinned
                  ? clamp((200 * Math.min(block.y, LOGICAL_H - block.y)) / LOGICAL_H, 8, 80)
                  : 80;
                const isSelected = selectedIds.includes(block.id);
                const isSingleSelected = primarySelectedId === block.id;

                const materialClass =
                  block.material === "bare"
                    ? "bg-transparent border border-transparent px-2 py-1"
                    : block.material === "sheet"
                      ? "bg-[var(--bg-sheet)] border border-[var(--border-hair)] px-2 py-1 sm:px-4 sm:py-3 shadow-[0_2px_10px_color-mix(in_oklab,var(--ink-primary)_6%,transparent)]"
                      : "bg-[var(--bg-sheet)] border border-[var(--zone-wander-ink)] px-2 py-1 sm:px-4 sm:py-3";

                const scaleClass =
                  block.scale === "note"
                    ? "font-[family-name:var(--font-marginalia)]"
                    : block.scale === "pull"
                      ? "font-[family-name:var(--font-display-serif)]"
                      : "font-[family-name:var(--font-body-serif)]";
                const baseSize =
                  block.scale === "note"
                    ? "clamp(0.8rem,1.6cqw,0.95rem)"
                    : block.scale === "pull"
                      ? "clamp(1.1rem,2.7cqw,1.55rem)"
                      : "clamp(0.9rem,2cqw,1.1rem)";

                const inkClass =
                  block.ink === "muted" ? "text-[var(--ink-muted)]" : "text-[var(--ink-primary)]";

                return (
                  <div
                    key={block.id}
                    ref={isSingleSelected ? selectedBlockRef : null}
                    data-room-block={block.id}
                    role="group"
                    tabIndex={0}
                    aria-label={block.text}
                    data-pinned={block.pinned}
                    onPointerDown={(e) => handleBlockPointerDown(e, block)}
                    onPointerMove={handleBlockPointerMove}
                    onPointerUp={handleBlockPointerUp}
                    onPointerCancel={handleBlockPointerUp}
                    onLostPointerCapture={handleBlockPointerUp}
                    onKeyDown={(e) => handleBlockKeyDown(e, block)}
                    onFocus={() => {
                      if (!selectedIds.includes(block.id)) {
                        setSelectedIds([block.id]);
                      }
                    }}
                    className={`absolute w-max touch-none select-none [-webkit-touch-callout:none] [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 transition-shadow ${block.pinned ? "cursor-default" : "cursor-grab active:cursor-grabbing"} ${materialClass} ${scaleClass} ${inkClass} ${
                      isSelected
                        ? "z-[20] ring-1 ring-[var(--zone-wander-ink)] ring-offset-2 ring-offset-[var(--bg-sheet)]"
                        : "z-[10]"
                    }`}
                    style={{
                      left: `${(block.x / LOGICAL_W) * 100}%`,
                      top: `${(block.y / LOGICAL_H) * 100}%`,
                      transform: `translate(-50%, -50%) rotate(${block.rotation}deg)`,
                      // Long quotations stay on the sheet without introducing a nested scroll area.
                      fontSize: `min(calc(${baseSize} * ${layout.size / 100}), ${widthLimit / widthEm}cqw, ${heightLimit / heightEm}cqh)`,
                      letterSpacing: `${layout.tracking / 100}em`,
                      lineHeight: layout.leading / 100,
                      textAlign: layout.align,
                      writingMode:
                        block.orientation === "vertical" ? "vertical-rl" : "horizontal-tb",
                    }}
                  >
                    {/* Vermilion Pin Dot when `固定` is active */}
                    {block.pinned ? (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute -top-1.5 left-1/2 h-2.5 w-2.5 -translate-x-1/2 rounded-full bg-[var(--accent-vermilion)]"
                      />
                    ) : null}

                    <span className="pointer-events-none block whitespace-pre">{wrapped.text}</span>

                    {/* Desktop `pointer: fine` Corner Drag-to-Rotate Micro-Handle (`D75`) */}
                    {isSingleSelected && !block.pinned ? (
                      <button
                        type="button"
                        aria-label={p3.rotationHandleAria}
                        title={p3.rotationHandleAria}
                        onPointerDown={(e) => handleRotateHandleDown(e, block)}
                        onPointerMove={handleRotateHandleMove}
                        onPointerUp={handleRotateHandleUp}
                        onPointerCancel={handleRotateHandleUp}
                        onLostPointerCapture={handleRotateHandleUp}
                        className="hidden h-5 w-5 cursor-crosshair items-center justify-center border border-[var(--zone-wander-ink)] bg-[var(--bg-sheet)] text-[var(--zone-wander-ink)] hover:border-[var(--ink-primary)] hover:text-[var(--ink-primary)] [@media(pointer:fine)]:absolute [@media(pointer:fine)]:-top-3 [@media(pointer:fine)]:-right-3 [@media(pointer:fine)]:inline-flex"
                      >
                        <Icon name="rotate-ccw" size={11} />
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-x-4 border-b border-[var(--border-hair)] pb-2 lg:col-start-1">
          <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] tabular-nums">
            {formatSiteCopy(p3.placedCount, { count: blocks.length, limit: EMPTY_ROOM_MAX_BLOCKS })}
          </span>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <button
              type="button"
              data-tone="wander"
              className="ps-sweep-link cursor-pointer border-0 bg-transparent px-0.5 py-1 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)] disabled:opacity-50 [@media(pointer:coarse)]:min-h-[44px]"
              disabled={exportingPng}
              onClick={() => void handleExportPng()}
            >
              <span className="inline-flex items-center gap-1.5">
                <Icon name="download" size={14} />
                {wanderCopy.exportPostcardAction}
              </span>
            </button>
            <button
              type="button"
              data-tone="wander"
              className="ps-sweep-link cursor-pointer border-0 bg-transparent px-0.5 py-1 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)] disabled:opacity-50 [@media(pointer:coarse)]:min-h-[44px]"
              onClick={handleExportCanvas}
            >
              <span className="inline-flex items-center gap-1.5">
                <Icon name="file-code-2" size={14} />
                {wanderCopy.exportCanvasAction}
              </span>
            </button>
            <button
              type="button"
              data-tone="wander"
              className="ps-sweep-link cursor-pointer border-0 bg-transparent px-0.5 py-1 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)] disabled:opacity-50 [@media(pointer:coarse)]:min-h-[44px]"
              onClick={() => void handleCopyShareLink()}
            >
              <span className="inline-flex items-center gap-1.5">
                <Icon name="share-2" size={14} />
                {wanderCopy.copyShareLinkAction}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* Inline status / linking / 24-block limit notices */}
      {notice ? <StatusNotice variant={notice.variant}>{notice.text}</StatusNotice> : null}
      {linkingFromId ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border border-[var(--zone-wander-ink)] bg-[var(--bg-whisper)] px-3.5 py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
          <span>{p3.linkingPrompt}</span>
          <button
            type="button"
            onClick={() => setLinkingFromId(null)}
            className="min-h-[32px] cursor-pointer border border-[var(--zone-wander-ink)] bg-transparent px-2 text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px]"
          >
            {p3.linkingCancelAction}
          </button>
        </div>
      ) : null}
      {selectedIds.length > 1 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border border-[var(--border-control)] bg-[var(--bg-whisper)] px-3.5 py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
          <span>{formatSiteCopy(p3.selectedCountTemplate, { count: selectedIds.length })}</span>
          <button
            type="button"
            onClick={() => handleRemoveBlocks(selectedIds)}
            className="min-h-[32px] cursor-pointer border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2.5 text-[var(--ink-primary)] hover:border-[var(--zone-wander-ink)] [@media(pointer:coarse)]:min-h-[44px]"
          >
            {wanderCopy.axisRemoveAction}
          </button>
        </div>
      ) : null}

      {/* Handwritten Note Dialog (`+ 落字`) */}
      <PaperDialog
        open={noteDialogOpen}
        onClose={() => setNoteDialogOpen(false)}
        title={wanderCopy.addNoteDialogTitle}
      >
        <div className="flex flex-col gap-3">
          <textarea
            ref={noteInputRef}
            value={noteDraft}
            aria-label={wanderCopy.addNoteDialogTitle}
            aria-invalid={noteError}
            aria-describedby={noteError ? "wander-note-error" : undefined}
            onChange={(e) => {
              setNoteDraft(e.target.value);
              if (e.target.value.trim()) setNoteError(false);
            }}
            maxLength={EMPTY_ROOM_MAX_USER_NOTE_CHARS}
            rows={4}
            autoFocus
            placeholder={wanderCopy.addNotePlaceholder}
            className="w-full resize-none border border-[var(--border-control)] bg-[var(--bg-page)] p-3 font-[family-name:var(--font-marginalia)] text-[0.95rem] leading-[1.75] text-[var(--ink-primary)] focus:border-[var(--ink-primary)] focus:outline-none"
          />
          {noteError && (
            <p
              id="wander-note-error"
              role="alert"
              className="m-0 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--accent-vermilion-ink)]"
            >
              {copy.noteRequired}
            </p>
          )}
          <div className="flex items-center justify-between gap-3">
            <span
              lang="en"
              className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums"
            >
              {formatSiteCopy(p3.noteCharCountTemplate, {
                count: Array.from(noteDraft.trim()).length,
              })}
            </span>
            <div className="flex items-center gap-2">
              <PaperButton variant="secondary" onClick={() => setNoteDialogOpen(false)}>
                {wanderCopy.noteDialogCancel}
              </PaperButton>
              <PaperButton variant="primary" onClick={handleConfirmAddNote}>
                {wanderCopy.noteDialogSubmit}
              </PaperButton>
            </div>
          </div>
        </div>
      </PaperDialog>
    </div>
  );
}
