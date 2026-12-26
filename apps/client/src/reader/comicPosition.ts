type ComicViewport = {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
};

type ComicFrame = { offsetTop: number; offsetHeight: number };
export type ComicPosition = { edge: "top" | "bottom" } | { fraction: number };

const clamp = (value: number, max: number) => Math.max(0, Math.min(value, max));
const lineOffset = (view: ComicViewport) => view.clientHeight * 0.36;
const maxScrollTop = (view: ComicViewport) => Math.max(0, view.scrollHeight - view.clientHeight);

export function comicReadingLine(view: ComicViewport) {
  return view.scrollTop + lineOffset(view);
}

export function comicEdge(view: ComicViewport) {
  // A whole volume can fit in the viewport. In that case the cover wins.
  if (view.scrollTop <= 1) return "top";
  if (view.scrollTop + view.clientHeight >= view.scrollHeight - 1) return "bottom";
  return null;
}

export function captureComicPosition(view: ComicViewport, frame: ComicFrame): ComicPosition | null {
  if (view.clientHeight <= 0 || frame.offsetHeight <= 0) return null;
  const edge = comicEdge(view);
  if (edge) return { edge };
  return { fraction: clamp((comicReadingLine(view) - frame.offsetTop) / frame.offsetHeight, 1) };
}

export function comicPageStart(view: ComicViewport, frame: ComicFrame) {
  return clamp(frame.offsetTop, maxScrollTop(view));
}

export function comicScrollTop(view: ComicViewport, frame: ComicFrame, anchor: ComicPosition) {
  const max = maxScrollTop(view);
  if ("edge" in anchor) return anchor.edge === "top" ? 0 : max;
  return clamp(frame.offsetTop + anchor.fraction * frame.offsetHeight - lineOffset(view), max);
}
