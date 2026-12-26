import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";

export interface ReadingParagraphShape {
  readonly text?: string;
  readonly html?: string;
  readonly kind?: string;
  readonly blockType?: string;
  readonly type?: string;
  readonly isPoetry?: boolean;
  readonly poetry?: boolean;
}

export function hasExplicitLineBreaks(value: string | ReadingParagraphShape): boolean {
  const paragraph = typeof value === "string" ? { text: value } : value;
  const text = `${paragraph.text ?? ""}${paragraph.html ?? ""}`;
  return (
    paragraph.isPoetry === true ||
    paragraph.poetry === true ||
    /blockquote|poetry|stanza/i.test(
      `${paragraph.kind ?? ""} ${paragraph.blockType ?? ""} ${paragraph.type ?? ""}`,
    ) ||
    /<br\s*\/?>(?:\s*)/i.test(text) ||
    /\r?\n/.test(text)
  );
}

type ReadingFocusOptions = {
  readonly frame: RefObject<HTMLElement | null>;
  readonly track: RefObject<HTMLElement | null>;
  readonly enabled?: boolean | undefined;
  readonly vertical?: boolean | undefined;
  readonly frozen?: boolean | undefined;
};

export function useReadingFocus({
  frame,
  track,
  enabled = false,
  vertical = false,
  frozen = false,
}: ReadingFocusOptions) {
  const [activeParagraph, setActiveParagraph] = useState<number | null>(null);
  const raf = useRef<number | null>(null);

  const measure = useCallback(() => {
    if (!enabled || frozen || window.getSelection()?.toString()) return;
    const viewport = frame.current;
    const root = track.current;
    if (!viewport || !root) return;
    const box = viewport.getBoundingClientRect();
    const target = vertical ? box.right - box.width / 3 : box.top + box.height / 3;
    let nearest: { index: number; distance: number } | null = null;
    for (const section of root.querySelectorAll<HTMLElement>(".reader-paragraph")) {
      const source = section.querySelector<HTMLElement>("[data-para-index]");
      if (!source) continue;
      const index = Number(source.dataset.paraIndex);
      if (!Number.isFinite(index)) continue;
      for (const rect of section.getClientRects()) {
        if (
          rect.left >= box.right ||
          rect.right <= box.left ||
          rect.top >= box.bottom ||
          rect.bottom <= box.top
        )
          continue;
        const distance = vertical
          ? Math.max(0, rect.left - target, target - rect.right)
          : Math.max(0, rect.top - target, target - rect.bottom);
        if (!nearest || distance < nearest.distance) nearest = { index, distance };
      }
      if (nearest?.distance === 0) break;
    }
    const next = nearest?.index ?? null;
    setActiveParagraph((current) => (current === next ? current : next));
  }, [enabled, frame, frozen, track, vertical]);

  const schedule = useCallback(() => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      raf.current = null;
      measure();
    });
  }, [measure]);

  useLayoutEffect(() => {
    if (!enabled) {
      setActiveParagraph(null);
      return;
    }
    const viewport = frame.current;
    if (!viewport) return;
    const onScroll = () => schedule();
    const onResize = () => schedule();
    viewport.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    schedule();
    return () => {
      viewport.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      if (raf.current !== null) cancelAnimationFrame(raf.current);
      raf.current = null;
    };
  }, [enabled, frame, schedule]);

  const focusParagraph = useCallback(
    (index: number) => {
      if (!enabled) return;
      setActiveParagraph(index);
    },
    [enabled],
  );

  return { activeParagraph: enabled ? activeParagraph : null, focusParagraph };
}
