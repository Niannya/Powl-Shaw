import {
  createElement,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Icon } from "@/components/primitives";
import { useBackHandler } from "@/ports/client-port";
import type { LibraryWorkContent } from "@/ports/types";
import { ImageLightbox } from "@/reader/ExcerptAndLightbox";
import type { WorkTarget } from "./libraryHistory";

export type EditorialMedia =
  | { src: string; alt: string }
  | {
      label: string;
      body: string;
      anchor: DOMRect;
      trigger?: HTMLElement;
      scope?: "library";
    };
type Props = {
  html?: string | undefined;
  fallback?: string;
  paragraphs?: LibraryWorkContent["paragraphs"];
  sidenotes?: LibraryWorkContent["sidenotes"] | undefined;
  onMedia: (item: EditorialMedia) => void;
  onRead: (item: WorkTarget) => void;
};

function Heimu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <span
      className="ps-heimu"
      data-revealed={open}
      role="button"
      tabIndex={0}
      aria-label={open ? undefined : "揭开黑幕"}
      aria-pressed={open}
      onClick={() => setOpen(!open)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          setOpen(!open);
        }
      }}
    >
      {children}
    </span>
  );
}
function markedText(text: string, hidden = false) {
  const parts = text.split(/\[黑幕\]([\s\S]*?)(?:\[\/黑幕\]|$)/g);
  if (parts.length === 1) return hidden ? <Heimu>{text}</Heimu> : text;
  return parts.map((part, index) => (index % 2 ? <Heimu key={index}>{part}</Heimu> : part));
}

const allowed = new Set(
  "p div section article aside span h1 h2 h3 h4 h5 h6 em strong b i s u del ins sub sup small mark q cite code pre kbd samp abbr br wbr blockquote hr ruby rp rt rb figure figcaption ul ol li dl dt dd details summary table thead tbody tr th td caption".split(
    " ",
  ),
);
const blocked = new Set(
  "script style link meta object iframe embed noscript template audio video form textarea select button svg math".split(
    " ",
  ),
);
function imageSource(raw: string | null) {
  if (!raw) return;
  if (/^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-z0-9+/=]+$/i.test(raw)) return raw;
  try {
    const url = new URL(raw, document.baseURI);
    if (
      url.protocol === "https:" ||
      (url.origin === location.origin &&
        (url.protocol === "http:" ||
          url.protocol === "blob:" ||
          (url.protocol === location.protocol && raw.startsWith("/"))))
    )
      return url.href;
  } catch {
    return;
  }
}

// Parse in inert template contents. Only recreate known elements and individually validated attributes.
function renderHtml({ html, sidenotes, onMedia, onRead }: Props) {
  const template = document.createElement("template");
  template.innerHTML = (html ?? "").replace(
    /\[黑幕\]([\s\S]*?)\[\/黑幕\]/g,
    '<span class="ps-block-heimu">$1</span>',
  );
  const root = template.content;
  const definitions = new Map(
    Array.from(root.querySelectorAll("[id]"), (el) => [el.id, el.textContent?.trim()]),
  );
  let sideIndex = 0,
    footIndex = 0;
  function walk(parent: Node, depth = 0): ReactNode {
    if (depth > 64) return parent.textContent;
    return Array.from(parent.childNodes, (node, key): ReactNode => {
      if (node.nodeType === Node.TEXT_NODE) return markedText(node.textContent ?? "");
      if (!(node instanceof Element)) return null;
      const tag = node.localName;
      if (blocked.has(tag)) return null;
      const attr = (name: string) => node.getAttribute(name);
      const has = (name: string) => node.classList.contains(name);
      if (has("ps-block-heimu") || attr("data-heimu") === "true") {
        return <Heimu key={key}>{node.textContent}</Heimu>;
      }
      if (tag === "img") {
        const src = imageSource(attr("src"));
        const alt = attr("alt") || "作品插图";
        if (!src) return alt;
        const width = Number(attr("width")),
          height = Number(attr("height"));
        const sized = width > 0 && width <= 10000 && height > 0 && height <= 10000;
        return (
          <button
            key={key}
            type="button"
            className="ps-editorial-image"
            aria-label={"查看" + alt}
            onClick={() => onMedia({ src, alt })}
          >
            <img
              src={src}
              alt={alt}
              decoding="async"
              referrerPolicy="no-referrer"
              width={sized ? width : undefined}
              height={sized ? height : undefined}
            />
          </button>
        );
      }
      const href = attr("href") ?? "";
      const fragment = href.startsWith("#") ? href.slice(1) : "";
      const side =
        attr("data-sidenote-id") ||
        attr("data-sidenote") ||
        has("ps-data-sidenote") ||
        has("ps-sidenote-ref") ||
        fragment.startsWith("sn-");
      const foot =
        attr("data-footnote-id") ||
        attr("data-footnote") ||
        has("ps-data-footnote") ||
        has("ps-footnote-ref") ||
        /^(?:fn|footnote)/i.test(fragment);
      if (side || foot || (fragment && definitions.has(fragment))) {
        const index = side ? sideIndex++ : footIndex++;
        const id = attr("data-sidenote-id") || attr("data-footnote-id") || fragment;
        const text = node.textContent?.trim() ?? "";
        const label = text.replace(/^[\[〔【]|[\]〕】]$/g, "");
        const data = attr(side ? "data-sidenote" : "data-footnote");
        const note =
          sidenotes?.find((n) => n.id === id || n.id === data || (!!label && n.label === label)) ??
          (side ? sidenotes?.[index] : undefined);
        const body =
          note?.body ||
          definitions.get(id) ||
          attr("data-content") ||
          attr("title") ||
          (data !== "true" && data) ||
          text;
        if (body) {
          const title = (side ? "边注" : "脚注") + " " + (note?.label || index + 1);
          return (
            <sup key={key}>
              <button
                className="ps-editorial-ref"
                type="button"
                aria-label={title}
                onClick={(event) => {
                  const trigger = event.currentTarget;
                  onMedia({
                    label: title,
                    body,
                    anchor: trigger.getBoundingClientRect(),
                    trigger,
                    ...(trigger.closest(".ps-library-dialog") ? { scope: "library" as const } : {}),
                  });
                }}
              >
                {note?.label || (text && text.length <= 8 && text !== body ? label : index + 1)}
              </button>
            </sup>
          );
        }
      }
      const children = () => walk(node, depth + 1);
      if (tag === "a") {
        const link = href.match(
          /^(?:https:\/\/powlshaw\.com)?\/works\/([^/?#]+)(?:\/(?:chapters\/)?([^/?#]+))?/,
        );
        if (link?.[1]) {
          const slug = link[1];
          return (
            <button
              key={key}
              type="button"
              className="ps-editorial-link"
              onClick={() =>
                onRead({
                  slug,
                  title: node.textContent || slug,
                  chapterSlug: link[2],
                })
              }
            >
              {node.textContent}
            </button>
          );
        }
        return <span key={key}>{children()}</span>;
      }
      if (!allowed.has(tag)) return <span key={key}>{children()}</span>;
      const align =
        attr("align") ||
        attr("data-align") ||
        (node as HTMLElement).style?.textAlign ||
        (has("text-center") || has("ps-align-center")
          ? "center"
          : has("text-right")
            ? "right"
            : "");
      const props = {
        key,
        "data-reader-interactive": tag === "summary" ? "" : undefined,
        "data-align": /^(center|right|left|justify|end)$/.test(align) ? align : undefined,
        "data-verse": has("poem") || has("poetry") || has("ps-block-poem") || undefined,
        start:
          tag === "ol" && attr("start") && Number.isSafeInteger(Number(attr("start")))
            ? Number(attr("start"))
            : undefined,
      };
      return createElement(
        tag,
        props,
        tag === "br" || tag === "hr" || tag === "wbr" ? undefined : children(),
      );
    });
  }
  return walk(root);
}

export const RichEditorialHtml = memo(function RichEditorialHtml({
  html,
  fallback,
  paragraphs,
  sidenotes,
  onMedia,
  onRead,
}: Props) {
  const contents = useMemo(
    () =>
      html?.trim() ? (
        renderHtml({ html, sidenotes, onMedia, onRead })
      ) : paragraphs?.length ? (
        paragraphs.map((p) => (
          <p className="whitespace-pre-wrap" key={p.id}>
            {markedText(p.text, p.hasHeimu)}
          </p>
        ))
      ) : (
        <p className="whitespace-pre-wrap">{markedText(fallback ?? "")}</p>
      ),
    [html, fallback, paragraphs, sidenotes, onMedia, onRead],
  );
  return <div className="ps-editorial-html ps-prose">{contents}</div>;
});

function visibleViewport() {
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft ?? 0;
  const top = viewport?.offsetTop ?? 0;
  return {
    left,
    top,
    right: left + (viewport?.width ?? window.innerWidth),
    bottom: top + (viewport?.height ?? window.innerHeight),
  };
}

function intersects(rect: DOMRect, bounds: ReturnType<typeof visibleViewport>) {
  return (
    Math.max(rect.left, bounds.left) < Math.min(rect.right, bounds.right) &&
    Math.max(rect.top, bounds.top) < Math.min(rect.bottom, bounds.bottom)
  );
}

function libraryPopoverStyle(anchor: DOMRect, overlay: DOMRect): CSSProperties | null {
  const viewport = visibleViewport();
  const bounds = {
    left: Math.max(viewport.left, overlay.left),
    top: Math.max(viewport.top, overlay.top),
    right: Math.min(viewport.right, overlay.right),
    bottom: Math.min(viewport.bottom, overlay.bottom),
  };
  if (!intersects(anchor, bounds)) return null;

  const gutter = 14;
  const gap = 8;
  const width = Math.min(312, Math.max(0, bounds.right - bounds.left - gutter * 2));
  const left = Math.min(
    Math.max(bounds.left + gutter, anchor.left + (anchor.width - width) / 2),
    bounds.right - gutter - width,
  );
  const below = bounds.bottom - anchor.bottom - gutter - gap;
  const above = anchor.top - bounds.top - gutter - gap;
  const openAbove = below < 180 && above > below;
  const maxHeight = Math.min(
    Math.max(0, bounds.bottom - bounds.top - gutter * 2),
    Math.max(72, openAbove ? above : below),
  );
  // Choose a side in the visible viewport, then express offsets in the fixed scrim.
  return {
    left: Math.round(left - overlay.left),
    width: Math.round(width),
    maxHeight: Math.floor(maxHeight),
    ...(openAbove
      ? { bottom: overlay.bottom - Math.max(anchor.top - gap, bounds.top + gutter + maxHeight) }
      : { top: Math.min(anchor.bottom + gap, bounds.bottom - gutter - maxHeight) - overlay.top }),
  };
}

function focusReaderControl(reader: HTMLElement) {
  const viewport = visibleViewport();
  for (const button of reader.querySelectorAll<HTMLButtonElement>("button:enabled")) {
    if (button.closest(".ps-editorial-html, .ps-editorial-scrim")) continue;
    if (!intersects(button.getBoundingClientRect(), viewport)) continue;
    button.focus({ preventScroll: true });
    if (document.activeElement === button) return;
  }
}

export function EditorialMediaOverlay({
  media,
  onClose,
}: {
  media: EditorialMedia;
  onClose: () => void;
}) {
  const scrim = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  const dismissedTrigger = useRef<HTMLElement | null>(null);
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties>({});
  closeRef.current = onClose;
  const close = useCallback(() => closeRef.current(), []);
  useBackHandler(!("src" in media), close);
  useEffect(() => {
    const previous = document.activeElement;
    const trigger = "src" in media ? undefined : media.trigger;
    const target = trigger ?? (previous instanceof HTMLElement ? previous : null);
    const reader = trigger?.closest<HTMLElement>(".ps-library-dialog");
    panel.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    }
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("keydown", escape, true);
      if (
        target?.isConnected &&
        target !== dismissedTrigger.current &&
        (!reader || intersects(target.getBoundingClientRect(), visibleViewport()))
      ) {
        target.focus({ preventScroll: true });
      } else if (reader?.isConnected) {
        focusReaderControl(reader);
      }
      if (dismissedTrigger.current === trigger) dismissedTrigger.current = null;
    };
  }, [close, media]);
  useLayoutEffect(() => {
    const overlay = scrim.current;
    if ("src" in media || media.scope !== "library" || !overlay) return;
    const { trigger, anchor } = media;
    const prose = trigger?.closest<HTMLElement>(".ps-editorial-html");
    const reader = prose?.closest(".ps-library-dialog");
    const viewport = window.visualViewport;
    let frame = 0;
    let disposed = false;
    const dismiss = () => {
      if (disposed) return;
      disposed = true;
      dismissedTrigger.current = trigger ?? null;
      close();
    };
    const update = () => {
      frame = 0;
      if (disposed) return;
      if (
        trigger &&
        (!trigger.isConnected || !prose?.contains(trigger) || !reader?.contains(prose))
      ) {
        return dismiss();
      }
      const next = libraryPopoverStyle(
        trigger?.getBoundingClientRect() ?? anchor,
        overlay.getBoundingClientRect(),
      );
      if (!next) return dismiss();
      setPopoverStyle(next);
    };
    const schedule = () => {
      if (!disposed && !frame) frame = window.requestAnimationFrame(update);
    };
    const onScroll = ({ target }: Event) => {
      if (
        target === window ||
        target === document ||
        (target instanceof Element && target.contains(trigger ?? null))
      ) {
        schedule();
      }
    };
    update();
    if (disposed) return;
    const mutations = new MutationObserver(schedule);
    const resize = new ResizeObserver(schedule);
    resize.observe(overlay);
    if (prose) {
      mutations.observe(prose, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
      resize.observe(prose);
      prose.addEventListener("load", schedule, true);
      prose.addEventListener("error", schedule, true);
    }
    // Paged prose can clip the trigger even while its rect is inside the window.
    const visibility = new IntersectionObserver(
      (entries) => {
        const latest = entries[entries.length - 1];
        if (latest && (!latest.isIntersecting || latest.intersectionRatio === 0)) dismiss();
      },
      { threshold: [0, Number.EPSILON] },
    );
    if (trigger) {
      resize.observe(trigger);
      visibility.observe(trigger);
    }
    document.fonts?.addEventListener("loadingdone", schedule);
    document.fonts?.addEventListener("loadingerror", schedule);
    window.addEventListener("resize", schedule, { passive: true });
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    return () => {
      disposed = true;
      if (frame) window.cancelAnimationFrame(frame);
      mutations.disconnect();
      resize.disconnect();
      visibility.disconnect();
      prose?.removeEventListener("load", schedule, true);
      prose?.removeEventListener("error", schedule, true);
      document.fonts?.removeEventListener("loadingdone", schedule);
      document.fonts?.removeEventListener("loadingerror", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", onScroll, true);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
    };
  }, [close, media]);
  if ("src" in media) return <ImageLightbox src={media.src} alt={media.alt} onClose={close} />;
  const { anchor } = media;
  const libraryPopover = media.scope === "library";
  return (
    <div
      ref={scrim}
      className="ps-editorial-scrim"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={panel}
        className={"ps-editorial-popover" + (libraryPopover ? " ps-library-editorial-popover" : "")}
        role="dialog"
        aria-modal="true"
        aria-label={media.label}
        style={
          libraryPopover
            ? popoverStyle
            : {
                left: "clamp(14px, " + (anchor.left - 144) + "px, max(14px, 100% - 326px))",
                ...(anchor.top > window.innerHeight / 2
                  ? { bottom: window.innerHeight - anchor.top + 8 }
                  : { top: anchor.bottom + 8 }),
              }
        }
      >
        <header className="ps-ui-label flex items-center justify-between">
          {media.label}
          <button type="button" aria-label={"\u5173\u95ed"} onClick={close}>
            <Icon name="x" size={16} />
          </button>
        </header>
        <p className="ps-marginalia">{media.body}</p>
      </div>
    </div>
  );
}
