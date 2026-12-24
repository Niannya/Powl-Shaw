import {
  createTextLocator,
  dotsOverlap,
  type ReaderPosition,
  type TextLocator,
} from "@powlshaw/contracts";
import { clusterDroplets } from "./chebyshev-clusters";
import { Overlayer } from "../../vendor/foliate-js/overlayer.js";
import { openEpub, type Chapter } from "../formats/epub-loader";
import { BOOK_CSP } from "../formats/html-sanitizer";
import { MAX_BOOK_BYTES, type ByteSource } from "../formats/streaming-zip";
import {
  channelTransport,
  endpoint,
  handshakeGuard,
  type ReaderCommand,
  type Session,
  type Transport,
} from "./protocol";

const colors = { red: "#9e3e37", green: "#35634a", yellow: "#8c6200", gray: "#585859" };
type Layout = Extract<ReaderCommand, { type: "layout" }>;
type Marks = Extract<ReaderCommand, { type: "marks" }>["marks"];
type Annotations = Extract<ReaderCommand, { type: "annotations" }>["annotations"];

// A paragraph can span multiple pages. Search its rendered text fragments,
// not the paragraph's bounding box (which spans inter-column whitespace).
export function viewportLocator(
  paragraphs: readonly HTMLElement[],
  width: number,
  height: number,
  insetX = 0,
) {
  const visible = (r: DOMRect) =>
    r.width > 0 &&
    r.height > 0 &&
    r.right > insetX &&
    r.left < width - insetX &&
    r.top < height &&
    r.bottom > 0;
  for (const [index, el] of paragraphs.entries()) {
    if (!Array.from(el.getClientRects()).some(visible)) continue;
    const d = el.ownerDocument,
      walker = d.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const range = d.createRange();
    let offset = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.textContent?.length ?? 0;
      range.selectNodeContents(node);
      if (length && Array.from(range.getClientRects()).some(visible)) {
        let lo = 0,
          hi = length;
        while (lo + 1 < hi) {
          const mid = (lo + hi) >>> 1;
          range.setStart(node, lo);
          range.setEnd(node, mid);
          if (Array.from(range.getClientRects()).some(visible)) hi = mid;
          else lo = mid;
        }
        const text = el.textContent ?? "";
        const start =
          new Intl.Segmenter(undefined, { granularity: "grapheme" })
            .segment(text)
            .containing(offset + lo)?.index ?? 0;
        return createTextLocator(text, start, start, index);
      }
      offset += length;
    }
  }
  return undefined;
}

function rangeFor(el: Element, l: TextLocator) {
  const doc = el.ownerDocument,
    walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  let offset = 0,
    found = false;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const end = offset + (n.textContent?.length ?? 0);
    if (!found && l.startUtf16 <= end) {
      range.setStart(n, l.startUtf16 - offset);
      found = true;
    }
    if (found && l.endUtf16 <= end) {
      range.setEnd(n, l.endUtf16 - offset);
      return range;
    }
    offset = end;
  }
}

export function startReader(
  session: Session,
  wire: Transport,
  source: ByteSource,
  frame: HTMLIFrameElement,
) {
  let book: Awaited<ReturnType<typeof openEpub>> | undefined;
  let chapter: Chapter | undefined;
  let index = 0,
    page = 0,
    paused = false,
    closed = false;
  let layout: Layout = {
    type: "layout",
    columns: 1,
    fontSize: 18,
    lineHeight: 1.8,
    paper: "default",
  };
  let marks: Marks = [],
    annotations: Annotations = [];
  let overlay: Overlayer | undefined,
    paragraphs: HTMLElement[] = [];
  let queue = Promise.resolve();
  const telemetry = { frames: 0, slowFrames: 0, maxFrameMs: 0, lastFrameMs: 0 };
  let tick = 0,
    previous = 0;
  function measure(now: number) {
    if (previous) {
      const ms = now - previous;
      telemetry.frames++;
      telemetry.lastFrameMs = ms;
      telemetry.maxFrameMs = Math.max(telemetry.maxFrameMs, ms);
      if (ms > 1000 / 60 + 1) telemetry.slowFrames++;
    }
    previous = now;
    tick = requestAnimationFrame(measure);
  }
  // Commands can queue behind async chapter I/O. A position emitted while
  // opening must not acknowledge the next (as yet unapplied) layout.
  let handling = 0,
    latestLayout = 0;
  const port = endpoint(session, wire, "reader", (payload, seq) => {
    const cmd = payload as ReaderCommand;
    if (cmd.type === "destroy") {
      close();
      return;
    }
    if (cmd.type === "layout") latestLayout = seq;
    queue = queue
      .then(() => handle(cmd, seq))
      .catch(() => {
        port.send({ type: "error", code: "invalid_book" });
      });
  });
  const doc = () => frame.contentDocument!;
  let anchor: TextLocator | undefined;
  const vertical = () => layout.writingMode === "vertical-rl";
  const scrolling = () => layout.pageMode === "scroll";
  const alongX = () => vertical() || !scrolling();
  const width = () => Math.max(1, doc().documentElement.clientWidth);
  const height = () => Math.max(1, doc().documentElement.clientHeight);
  // In vertical writing the block axis runs right to left. Use a clipped
  // scrollport an integral number of lines wide so turns never split a glyph.
  const verticalPage = () => vertical() && !scrolling();
  const stride = () =>
    verticalPage() ? Math.max(1, doc().body.clientWidth) : alongX() ? width() : height();
  const inset = () => (verticalPage() ? (width() - stride()) / 2 : 0);
  const offset = () =>
    verticalPage()
      ? Math.abs(doc().body.scrollLeft)
      : alongX()
        ? Math.abs(doc().defaultView!.scrollX)
        : doc().defaultView!.scrollY;
  const limit = () =>
    Math.max(
      0,
      (verticalPage()
        ? doc().body.scrollWidth
        : alongX()
          ? doc().documentElement.scrollWidth
          : doc().documentElement.scrollHeight) - stride(),
    );
  let badges: HTMLElement | undefined;
  const noted = new Set<HTMLElement>();
  function drawDroplets(counts: Map<number, number>) {
    if (!counts.size) return;
    const points = [];
    for (const [paragraphIndex, count] of counts) {
      const range = doc().createRange();
      range.selectNodeContents(paragraphs[paragraphIndex]!);
      const rect = Array.from(range.getClientRects()).at(-1);
      if (!rect || !rect.width || !rect.height) continue;
      const x = vertical() ? rect.left + rect.width / 2 : rect.right + 14;
      const y = vertical() ? rect.bottom + 14 : rect.top + rect.height / 2;
      const column = !vertical() && !scrolling() && layout.columns === 2 && x > width() / 2 ? 1 : 0;
      points.push({ paragraphIndex, count, column, x, y });
    }
    const { clusters, fallbackFooterCount } = clusterDroplets(points, {
      width: width(),
      height: height(),
      edgeGuard: inset(),
    });
    const layer = doc().createElement("div");
    layer.style.cssText =
      "position:fixed;inset:0;pointer-events:none;writing-mode:horizontal-tb;user-select:none";
    function badge(x: number, y: number, label: string, count: number) {
      const button = doc().createElement("button");
      button.dataset.note = "";
      button.setAttribute("aria-label", "查看批注（" + count + "）");
      button.style.cssText =
        "position:absolute;width:44px;height:44px;padding:0;display:grid;place-items:center;pointer-events:auto;border:0;background:transparent;color:inherit";
      button.style.left = x - 22 + "px";
      button.style.top = y - 22 + "px";
      const dot = doc().createElement("span");
      dot.style.cssText =
        "display:grid;place-items:center;min-width:20px;height:20px;border-radius:50%;border:1px solid currentColor;font:500 12px var(--font-ui,sans-serif);background:var(--bg-sheet,Canvas)";
      if (count > 1)
        dot.style.boxShadow = "2px 2px 0 -1px var(--bg-sheet,Canvas),2px 2px 0 currentColor";
      dot.textContent = label;
      button.append(dot);
      layer.append(button);
    }
    if (fallbackFooterCount) {
      // Reserve the footer target before rendering; move any displaced dots into its total.
      const x = width() / 2,
        y = height() - 22;
      let count = fallbackFooterCount;
      for (const c of clusters) {
        if (dotsOverlap(c, { x, y })) count += c.count;
        else badge(c.x, c.y, c.label, c.count);
      }
      badge(x, y, count > 99 ? "99+" : String(count), count);
    } else for (const c of clusters) badge(c.x, c.y, c.label, c.count);
    doc().body.append(layer);
    badges = layer;
  }
  function paint() {
    badges?.remove();
    for (const el of noted) el.removeAttribute("data-note");
    noted.clear();
    overlay?.element.remove();
    overlay = new Overlayer();
    const isVertical = vertical();
    function line(range: Range, color: string, style: "wavy" | "straight" | "shared", gap = 0) {
      for (const rect of range.getClientRects()) {
        const length = isVertical ? rect.height : rect.width;
        if (
          !length ||
          rect.right < 0 ||
          rect.bottom < 0 ||
          rect.left > width() ||
          rect.top > height()
        )
          continue;
        const path = doc().createElementNS("http://www.w3.org/2000/svg", "path");
        const start = isVertical ? rect.top : rect.left;
        const cross = (isVertical ? rect.left : rect.bottom) + (isVertical ? -1 : 1) * (gap + 0.5);
        const point = (t: number, d: number) =>
          isVertical ? cross - d + " " + (start + t) : start + t + " " + (cross + d);
        let data = "M" + point(0, 0);
        if (style === "wavy") {
          for (let n = 0; n < length; n += 4) {
            const step = Math.min(length - n, 4);
            data += " Q" + point(n + step / 2, 4) + " " + point(n + step, 0);
          }
        } else data += " L" + point(length, 0);
        path.setAttribute("d", data);
        path.setAttribute("fill", "none");
        path.setAttribute("stroke", color);
        if (style === "shared") {
          path.setAttribute("stroke-dasharray", "1 2");
          path.setAttribute("stroke-opacity", "0.8");
        }
        overlay!.element.append(path);
      }
    }
    for (const mark of marks) {
      const el = paragraphs[mark.locator.paragraphIndex];
      const range = el && rangeFor(el, mark.locator);
      if (!range) continue;
      const options = { color: colors[mark.color], width: 1 };
      if (mark.style === "highlight")
        overlay.add("h" + mark.id, range, Overlayer.highlight, options);
      line(range, options.color, mark.style === "wavy" ? "wavy" : "straight");
    }
    const counts = new Map<number, number>();
    for (const note of annotations) {
      const el = paragraphs[note.paragraphIndex];
      if (!el) continue;
      el.setAttribute("data-note", "");
      noted.add(el);
      counts.set(note.paragraphIndex, (counts.get(note.paragraphIndex) ?? 0) + 1);
      const loc = note.locator;
      if (!loc || loc.paragraphIndex !== note.paragraphIndex) continue;
      const range = rangeFor(el, loc);
      if (!range) continue;
      let envelope = 0;
      for (const m of marks)
        if (
          m.locator.paragraphIndex === loc.paragraphIndex &&
          m.locator.startUtf16 < loc.endUtf16 &&
          loc.startUtf16 < m.locator.endUtf16
        )
          envelope = Math.max(envelope, m.style === "wavy" ? 3 : 1);
      line(range, "var(--accent-vermilion-ink, #9e3e37)", "shared", envelope + 1);
    }
    Object.assign(overlay.element.style, {
      position: "fixed",
      overflow: "hidden",
      "--overlayer-highlight-opacity": "0.1",
    });
    overlay.element.style.setProperty("--overlayer-highlight-opacity", "0.1");
    doc().body.append(overlay.element);
    drawDroplets(counts);
  }
  function position() {
    const locator = viewportLocator(paragraphs, width(), height(), inset());
    if (locator) anchor = locator;
    if (handling >= latestLayout)
      port.send(
        {
          type: "position",
          position: { spineItemId: String(index), locator: anchor ?? createTextLocator("", 0, 0) },
        },
        undefined,
        handling,
      );
  }
  function go(distance: number) {
    const value = Math.max(0, Math.min(distance, limit()));
    if (verticalPage()) doc().body.scrollLeft = -value;
    else
      doc().defaultView!.scrollTo(
        alongX() ? (vertical() ? -value : value) : 0,
        alongX() ? 0 : value,
      );
    page = offset();
    paint();
    position();
  }
  let scrollTick = 0;
  function onScroll() {
    if (closed || paused || scrollTick || !chapter) return;
    scrollTick = requestAnimationFrame(() => {
      scrollTick = 0;
      if (!closed && !paused && page !== offset()) {
        page = offset();
        paint();
        position();
      }
    });
  }
  function seek(loc?: TextLocator) {
    const el = loc && paragraphs[loc.paragraphIndex];
    if (!el || !loc) {
      go(0);
      return;
    }
    const range = rangeFor(el, loc);
    const rect = range?.getClientRects()[0] ?? el.getBoundingClientRect();
    const distance =
      offset() + (vertical() ? width() - inset() - rect.right : alongX() ? rect.left : rect.top);
    go(
      scrolling() ? distance - (layout.marginPx ?? 20) : Math.floor(distance / stride()) * stride(),
    );
  }
  function reflow() {
    if (!chapter || closed) return;
    const { body, documentElement: root } = doc();
    const margin = layout.marginPx ?? 20;
    root.style.writingMode = layout.writingMode ?? "horizontal-tb";
    root.style.overflow = scrolling() ? "auto" : "hidden";
    const line = layout.fontSize * layout.lineHeight;
    const span = Math.max(line, Math.floor((width() - 2 * margin) / line) * line);
    root.scrollLeft = root.scrollTop = 0;
    body.scrollLeft = 0;
    Object.assign(body.style, {
      writingMode: root.style.writingMode,
      fontSize: layout.fontSize + "px",
      lineHeight: String(layout.lineHeight),
      fontFamily: layout.fontFamily ?? "",
      overflow: verticalPage() ? "hidden" : "visible",
      padding: verticalPage() ? margin + "px 0" : margin + "px",
      margin: verticalPage() ? "0 auto" : "0",
      width: verticalPage() ? span + "px" : vertical() ? "auto" : "100%",
      height: !vertical() && scrolling() ? "auto" : "100vh",
      columnGap: 2 * margin + "px",
      columnCount: scrolling() || vertical() ? "auto" : String(chapter.fixed ? 1 : layout.columns),
    });
    body.dataset.paper = layout.paper;
    if (verticalPage()) body.style.marginRight = (width() - span) / 2 + "px";
    seek(anchor);
  }
  function selection() {
    if (paused || closed) return;
    const sel = doc().getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const r = sel.getRangeAt(0);
    const i = paragraphs.findIndex((el) => el.contains(r.commonAncestorContainer));
    const el = paragraphs[i];
    if (!el) return;
    const pre = doc().createRange();
    pre.selectNodeContents(el);
    pre.setEnd(r.startContainer, r.startOffset);
    const start = pre.toString().length,
      text = r.toString();
    if (!text || text.length > 8192) return;
    try {
      port.send({
        type: "selection",
        text,
        locator: createTextLocator(el.textContent ?? "", start, start + text.length, i),
      });
    } catch {
      return;
    }
  }
  function tap(event: MouseEvent) {
    event.preventDefault();
    if (paused || closed) return;
    const target = event.target as Element;
    const link = target.closest("a");
    if (link) {
      const runs = chapter?.notes.get(link.getAttribute("href")?.slice(1) ?? "");
      if (runs) port.send({ type: "footnoteTap", runs });
      return;
    }
    if (target.localName === "img") {
      const assetHandle =
        session.sessionId +
        ":" +
        session.generation +
        ":" +
        index +
        "-" +
        Array.from(doc().images).findIndex((img) => img === target);
      port.send({ type: "imageTap", assetHandle });
    } else
      port.send({
        type: "intent",
        intent: target.closest("[data-note]") ? "showAnnotations" : "showControls",
      });
  }
  async function show(next: number, locator?: TextLocator, last = false) {
    if (!book || next < 0 || next >= book.sections.length) return;
    const fresh = await book.chapter(next);
    if (closed) {
      fresh.dispose();
      return;
    }
    chapter?.dispose();
    chapter = fresh;
    index = next;
    marks = [];
    annotations = [];
    const d = doc();
    d.body.replaceChildren(...Array.from(fresh.doc.body.childNodes, (n) => d.importNode(n, true)));
    paragraphs = Array.from(
      d.querySelectorAll<HTMLElement>("p,h1,h2,h3,h4,h5,h6,li,pre,blockquote,figcaption"),
    );
    if (!paragraphs.length) {
      // Keep controls and overlay labels outside the book's text offsets.
      const content = d.createElement("div");
      content.append(...Array.from(d.body.childNodes));
      d.body.append(content);
      paragraphs = [content];
    }
    d.addEventListener("selectionchange", selection);
    d.addEventListener("click", tap);
    d.addEventListener("scroll", onScroll);
    page = 0;
    anchor = locator;
    reflow();
    if (last) go(limit());
  }
  async function handle(cmd: ReaderCommand, seq: number) {
    if (closed) return;
    handling = seq;
    switch (cmd.type) {
      case "open":
        book ??= await openEpub(source);
        if (closed) {
          book.destroy();
          return;
        }
        await navigate(cmd.position);
        port.send({ type: "opened" }, undefined, seq);
        break;
      case "navigate":
        await navigate(cmd.position);
        break;
      case "turn": {
        if (paused || !chapter) return;
        const delta = cmd.direction === "next" ? 1 : -1;
        const current = offset();
        if (delta > 0 ? current < limit() - 0.5 : current > 0.5) {
          const previous = !scrolling() && delta < 0;
          go(
            previous
              ? Math.floor((current - 0.5) / stride()) * stride()
              : current + delta * stride(),
          );
        } else await show(index + delta, undefined, delta < 0);
        break;
      }
      case "layout":
        if (seq < latestLayout) return;
        layout = cmd;
        reflow();
        port.send({ type: "layoutApplied" }, undefined, seq);
        break;
      case "marks":
        marks = cmd.marks;
        if (chapter) paint();
        break;
      case "annotations":
        annotations = cmd.annotations;
        if (chapter) paint();
        break;
      case "suspend":
        paused = true;
        cancelAnimationFrame(tick);
        break;
      case "resume":
        if (paused) {
          paused = false;
          previous = 0;
          tick = requestAnimationFrame(measure);
          reflow();
        }
        break;
      case "destroy":
        close();
    }
  }
  async function navigate(pos?: ReaderPosition) {
    if (pos && !("spineItemId" in pos)) throw new Error("Invalid position");
    const next = Number(pos?.spineItemId ?? 0);
    if (!Number.isInteger(next) || !book?.sections[next]) throw new Error("Invalid spine");
    await show(next, pos?.locator);
  }
  function close() {
    if (closed) return;
    closed = true;
    cancelAnimationFrame(tick);
    cancelAnimationFrame(scrollTick);
    window.removeEventListener("resize", reflow);
    URL.revokeObjectURL(blank);
    port.close();
    chapter?.dispose();
    book?.destroy();
    frame.removeAttribute("src");
  }
  frame.setAttribute("sandbox", "allow-same-origin");
  frame.addEventListener(
    "load",
    () => {
      if (closed || !doc()?.getElementById("book-style")) return;
      window.addEventListener("resize", reflow);
      tick = requestAnimationFrame(measure);
      port.send({ type: "ready" });
    },
    { once: true },
  );
  // Static markup only. Book nodes are reconstructed from the closed allowlist.
  const markup =
    '<!doctype html><meta http-equiv="Content-Security-Policy" content="' +
    BOOK_CSP +
    '"><style id="book-style">html{overflow:hidden}body{margin:0;padding:20px;box-sizing:border-box;height:100vh;column-gap:40px;column-fill:auto;overflow-wrap:anywhere}img{max-width:100%;max-height:calc(100vh - 40px);object-fit:contain}p{margin:0;margin-block-end:9px}</style><body></body>';
  const blank = URL.createObjectURL(new Blob([markup], { type: "text/html" }));
  frame.src = blank;
  return { close, telemetry };
}

function remoteBook(port: MessagePort, size: number) {
  const pending = new Map<number, (data?: Uint8Array) => void>();
  let serial = 0;
  port.onmessage = ({ data }) => pending.get(data?.id)?.(data.bytes);
  return {
    size,
    read(offset: number, length: number) {
      return new Promise<Uint8Array>((resolve, reject) => {
        const id = ++serial;
        const timer = setTimeout(() => pending.get(id)?.(), 15000);
        pending.set(id, (bytes) => {
          clearTimeout(timer);
          pending.delete(id);
          if (bytes instanceof Uint8Array && bytes.length === length) resolve(bytes);
          else reject(new Error("Invalid block"));
        });
        port.postMessage({ id, offset, length });
      });
    },
    close() {
      port.close();
      for (const done of pending.values()) done();
    },
  };
}

function bootstrap() {
  const params = new URLSearchParams(location.hash.slice(1));
  const key = {
    sessionId: params.get("sessionId") ?? "",
    generation: Number(params.get("generation")),
    nonce: params.get("nonce") ?? "",
  };
  const origin = "https://localhost";
  const accept = handshakeGuard(parent, origin, key, "connect");
  function connect(e: MessageEvent) {
    if (e.ports.length !== 2 || !accept(e)) return;
    window.removeEventListener("message", connect);
    const size = e.data.size;
    if (!Number.isSafeInteger(size) || size < 22 || size > MAX_BOOK_BYTES) return;
    const source = remoteBook(e.ports[1]!, size);
    const control = channelTransport(e.ports[0]!);
    const reader = startReader(
      key,
      {
        ...control,
        close() {
          control.close();
          source.close();
        },
      },
      source,
      document.querySelector("iframe")!,
    );
    window.addEventListener("pagehide", reader.close, { once: true });
  }
  window.addEventListener("message", connect);
  parent.postMessage({ ...key, type: "hello" }, origin);
}
if (
  typeof window !== "undefined" &&
  parent !== window &&
  location.pathname === "/reader-sandbox.html"
)
  bootstrap();
