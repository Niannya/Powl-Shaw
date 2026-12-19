"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useExtraCopy } from "@/lib/ui/site-copy-context";

interface WorkPreviewPayload {
  readonly slug: string;
  readonly title: string;
  readonly bylineLabel: string;
  readonly wordCount: number;
  readonly excerpt: string;
  readonly motifTag?: string;
}

interface ActivePreviewState {
  readonly slug: string;
  readonly x: number;
  readonly y: number;
  readonly anchored: boolean;
  readonly loading: boolean;
  readonly unavailable: boolean;
  readonly data: WorkPreviewPayload | null;
}

function supportsCssAnchorPositioning(): boolean {
  if (
    typeof window === "undefined" ||
    typeof CSS === "undefined" ||
    typeof CSS.supports !== "function"
  ) {
    return false;
  }
  return CSS.supports("position-area: block-end") && CSS.supports("anchor-name: --a");
}

const previewCache = new Map<string, WorkPreviewPayload | null>();

function extractWorkSlugFromAnchor(anchor: HTMLAnchorElement): string | null {
  const rawHref = anchor.getAttribute("href");
  if (!rawHref) return null;
  try {
    const url = new URL(rawHref, window.location.origin);
    if (url.origin !== window.location.origin) return null;
    const match = /^\/works\/([^/?#]+)$/.exec(url.pathname);
    if (!match?.[1]) return null;
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

function normalizePreviewResponse(slug: string, raw: unknown): WorkPreviewPayload | null {
  if (typeof raw !== "object" || raw === null) return null;
  const outer = raw as Record<string, unknown>;
  const rec =
    typeof outer["preview"] === "object" && outer["preview"] !== null
      ? (outer["preview"] as Record<string, unknown>)
      : outer;
  const title = typeof rec["title"] === "string" ? rec["title"] : null;
  if (!title) return null;
  const bylines = rec["bylines"] as
    { kind?: string; stageAliasCode?: string; authors?: { displayName?: string }[] } | undefined;
  let bylineLabel = "";
  if (bylines?.kind === "anonymous" && typeof bylines.stageAliasCode === "string") {
    bylineLabel = bylines.stageAliasCode;
  } else if (bylines?.kind === "signed" && Array.isArray(bylines.authors)) {
    bylineLabel = bylines.authors
      .map((a) => (typeof a?.displayName === "string" ? a.displayName : ""))
      .filter(Boolean)
      .join(" · ");
  } else if (typeof rec["bylineLabel"] === "string") {
    bylineLabel = rec["bylineLabel"];
  }
  const excerpt =
    typeof rec["excerpt"] === "string"
      ? rec["excerpt"]
      : typeof rec["subtitleHook"] === "string"
        ? rec["subtitleHook"]
        : typeof rec["openingExcerpt"] === "string"
          ? rec["openingExcerpt"]
          : "";
  const wordCount = typeof rec["wordCount"] === "number" ? rec["wordCount"] : 0;
  const motifTag = typeof rec["motifTag"] === "string" ? rec["motifTag"] : undefined;
  return {
    slug,
    title,
    bylineLabel,
    wordCount,
    excerpt,
    ...(motifTag ? { motifTag } : {}),
  };
}

export interface WorkHoverPreviewScopeProps {
  readonly children: ReactNode;
  readonly className?: string;
}

/**
 * Global Singleton Desktop Hover Preview for Internal `/works/[slug]` Links (`06 §3.1`, `D75`, `modern-web-guidance` `hovercard`):
 * - Strictly active only on desktop `@media (pointer: fine)` pointers.
 * - Uses `role="tooltip"` + `aria-describedby` on the hovered/focused anchor; NEVER steals focus (`WCAG 3.2.1`).
 * - Preview card body renders pure non-interactive text (zero links inside card -> impossible to recurse).
 * - Fetches `GET /api/works/[slug]/preview` lazily with in-memory cache and `AbortController`.
 */
export function WorkHoverPreviewScope({
  children,
  className = "",
}: Readonly<WorkHoverPreviewScopeProps>) {
  const p4Copy = useExtraCopy("p4");
  const tooltipId = useId();
  const anchorName = `--ps-work-anchor-${tooltipId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const scopeRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeAnchorRef = useRef<HTMLAnchorElement | null>(null);
  const [preview, setPreview] = useState<ActivePreviewState | null>(null);

  const detachActiveAnchor = useCallback(
    (anchor: HTMLAnchorElement | null) => {
      if (!anchor) return;
      if (anchor.getAttribute("aria-describedby") === tooltipId) {
        anchor.removeAttribute("aria-describedby");
      }
      if (anchor.style.getPropertyValue("anchor-name") === anchorName) {
        anchor.style.removeProperty("anchor-name");
      }
    },
    [anchorName, tooltipId],
  );

  const clearActive = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    abortRef.current?.abort();
    abortRef.current = null;
    detachActiveAnchor(activeAnchorRef.current);
    activeAnchorRef.current = null;
    setPreview(null);
  }, [detachActiveAnchor]);

  const openForAnchor = useCallback(
    (anchor: HTMLAnchorElement) => {
      if (typeof window === "undefined") return;
      if (!window.matchMedia("(pointer: fine)").matches) return;
      const slug = extractWorkSlugFromAnchor(anchor);
      if (!slug) return;

      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }

      timerRef.current = window.setTimeout(() => {
        if (!scopeRef.current?.contains(anchor)) return;
        const useCssAnchor = supportsCssAnchorPositioning();
        const rect = anchor.getBoundingClientRect();
        const cardWidth = Math.min(340, window.innerWidth - 24);
        const x = Math.max(12, Math.min(rect.left, window.innerWidth - cardWidth - 12));
        const belowY = rect.bottom + 8;
        const y = belowY + 170 > window.innerHeight ? Math.max(12, rect.top - 168) : belowY;

        if (activeAnchorRef.current && activeAnchorRef.current !== anchor) {
          detachActiveAnchor(activeAnchorRef.current);
        }
        activeAnchorRef.current = anchor;
        if (!anchor.hasAttribute("aria-describedby")) {
          anchor.setAttribute("aria-describedby", tooltipId);
        }
        if (useCssAnchor) {
          anchor.style.setProperty("anchor-name", anchorName);
        }

        if (previewCache.has(slug)) {
          const cached = previewCache.get(slug) ?? null;
          setPreview({
            slug,
            x,
            y,
            anchored: useCssAnchor,
            loading: false,
            unavailable: cached === null,
            data: cached,
          });
          return;
        }

        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;

        setPreview({
          slug,
          x,
          y,
          anchored: useCssAnchor,
          loading: true,
          unavailable: false,
          data: null,
        });

        const previewInit: RequestInit & { priority?: "high" | "low" | "auto" } = {
          signal: controller.signal,
          priority: "low",
        };
        void fetch(`/api/works/${encodeURIComponent(slug)}/preview`, previewInit)
          .then(async (res) => {
            if (!res.ok) return null;
            const json: unknown = await res.json();
            return normalizePreviewResponse(slug, json);
          })
          .then((payload) => {
            if (controller.signal.aborted) return;
            if (payload !== null) {
              previewCache.set(slug, payload);
            }
            setPreview({
              slug,
              x,
              y,
              anchored: useCssAnchor,
              loading: false,
              unavailable: payload === null,
              data: payload,
            });
          })
          .catch(() => {
            if (controller.signal.aborted) return;
            setPreview({
              slug,
              x,
              y,
              anchored: useCssAnchor,
              loading: false,
              unavailable: true,
              data: null,
            });
          });
      }, 220);
    },
    [anchorName, detachActiveAnchor, tooltipId],
  );

  useEffect(() => {
    const scope = scopeRef.current;
    if (!scope) return;

    const handlePointerOver = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      const target = event.target instanceof Element ? event.target.closest("a") : null;
      if (target instanceof HTMLAnchorElement) {
        openForAnchor(target);
      }
    };

    const handlePointerOut = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target.closest("a") : null;
      if (target && event.relatedTarget instanceof Node && target.contains(event.relatedTarget)) {
        return;
      }
      if (target || timerRef.current !== null) {
        clearActive();
      }
    };

    const handleFocusIn = (event: FocusEvent) => {
      const target = event.target instanceof Element ? event.target.closest("a") : null;
      if (target instanceof HTMLAnchorElement) {
        openForAnchor(target);
      }
    };

    const handleFocusOut = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && scope.contains(event.relatedTarget)) {
        const nextAnchor =
          event.relatedTarget instanceof Element ? event.relatedTarget.closest("a") : null;
        if (nextAnchor && nextAnchor === activeAnchorRef.current) return;
      }
      clearActive();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        clearActive();
      }
    };

    const handleAuthChange = () => {
      previewCache.clear();
      clearActive();
    };

    const handleViewportShift = () => {
      if (!supportsCssAnchorPositioning()) {
        clearActive();
      }
    };

    scope.addEventListener("pointerover", handlePointerOver);
    scope.addEventListener("pointerout", handlePointerOut);
    scope.addEventListener("focusin", handleFocusIn);
    scope.addEventListener("focusout", handleFocusOut);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("ps-auth-change", handleAuthChange);
    window.addEventListener("scroll", handleViewportShift, { passive: true, capture: true });
    window.addEventListener("resize", handleViewportShift, { passive: true });

    return () => {
      scope.removeEventListener("pointerover", handlePointerOver);
      scope.removeEventListener("pointerout", handlePointerOut);
      scope.removeEventListener("focusin", handleFocusIn);
      scope.removeEventListener("focusout", handleFocusOut);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("ps-auth-change", handleAuthChange);
      window.removeEventListener("scroll", handleViewportShift, true);
      window.removeEventListener("resize", handleViewportShift);
      clearActive();
    };
  }, [clearActive, openForAnchor]);

  return (
    <div ref={scopeRef} className={className}>
      {children}

      <div
        id={tooltipId}
        role="tooltip"
        data-component="work-hover-preview"
        data-open={preview ? "true" : "false"}
        data-anchored={preview?.anchored ? "true" : "false"}
        hidden={!preview}
        style={
          preview
            ? preview.anchored
              ? ({ positionAnchor: anchorName } as CSSProperties)
              : {
                  left: `${preview.x}px`,
                  top: `${preview.y}px`,
                }
            : undefined
        }
        className="ps-hover-preview"
      >
        {preview?.loading ? (
          <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
            {p4Copy.reviews.hoverPreviewLoading}
          </p>
        ) : preview?.unavailable || !preview?.data ? (
          <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
            {p4Copy.reviews.hoverPreviewSealed}
          </p>
        ) : (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <p className="m-0 font-[family-name:var(--font-display-serif)] text-[0.98rem] leading-[1.35] font-medium text-[var(--ink-primary)]">
                《{preview.data.title}》
              </p>
              {preview.data.wordCount > 0 ? (
                <span className="inline-flex shrink-0 items-baseline gap-0.5 text-[var(--ink-muted)]">
                  <span className="font-[family-name:var(--font-mono)] text-[12px] tabular-nums">
                    {preview.data.wordCount.toLocaleString("en-US")}
                  </span>
                  <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium">
                    字
                  </span>
                </span>
              ) : null}
            </div>
            {preview.data.bylineLabel || preview.data.motifTag ? (
              <p className="m-0 flex flex-wrap items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                {preview.data.bylineLabel ? <span>{preview.data.bylineLabel}</span> : null}
                {preview.data.motifTag ? (
                  <span className="font-[family-name:var(--font-marginalia)] font-normal text-[var(--ink-muted)]">
                    {preview.data.motifTag}
                  </span>
                ) : null}
              </p>
            ) : null}
            {preview.data.excerpt ? (
              <p className="m-0 mt-1 line-clamp-3 border-t border-[var(--border-hair)] pt-1.5 font-[family-name:var(--font-body-serif)] text-[0.86rem] leading-[1.72] text-[var(--ink-secondary)]">
                {preview.data.excerpt}
              </p>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
