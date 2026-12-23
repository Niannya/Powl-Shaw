import { createTextLocator, type ReaderPosition, type TextLocator } from "@powlshaw/contracts";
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
  const port = endpoint(session, wire, "reader", (payload, seq) => {
    const cmd = payload as ReaderCommand;
    if (cmd.type === "destroy") {
      close();
      return;
    }
    queue = queue
      .then(() => handle(cmd, seq))
      .catch(() => {
        port.send({ type: "error", code: "invalid_book" });
      });
  });
  const doc = () => frame.contentDocument!;
  function paint() {
    overlay?.element.remove();
    overlay = new Overlayer();
    for (const mark of marks) {
      const el = paragraphs[mark.locator.paragraphIndex];
      const range = el && rangeFor(el, mark.locator);
      if (!range) continue;
      const options = { color: colors[mark.color], width: 1 };
      if (mark.style === "highlight")
        overlay.add("h" + mark.id, range, Overlayer.highlight, options);
      overlay.add(
        mark.id,
        range,
        mark.style === "wavy" ? Overlayer.squiggly : Overlayer.underline,
        options,
      );
    }
    for (const el of paragraphs) el.removeAttribute("data-note");
    for (const note of annotations) paragraphs[note.paragraphIndex]?.setAttribute("data-note", "");
    Object.assign(overlay.element.style, {
      position: "fixed",
      overflow: "visible",
      "--overlayer-highlight-opacity": "0.1",
    });
    overlay.element.style.setProperty("--overlayer-highlight-opacity", "0.1");
    doc().body.append(overlay.element);
  }
  function position() {
    const visible = paragraphs.findIndex((el) =>
      Array.from(el.getClientRects()).some((r) => r.right > 0 && r.left < frame.clientWidth),
    );
    port.send({
      type: "position",
      position: {
        spineItemId: String(index),
        locator: createTextLocator("", 0, 0, Math.max(0, visible)),
      },
    });
  }
  const pages = () =>
    Math.max(1, Math.round(doc().documentElement.scrollWidth / Math.max(1, frame.clientWidth)));
  function go(to: number) {
    page = Math.max(0, Math.min(to, pages() - 1));
    doc().defaultView!.scrollTo(page * frame.clientWidth, 0);
    paint();
    position();
  }
  function reflow() {
    if (!chapter || closed) return;
    const body = doc().body;
    body.style.fontSize = layout.fontSize + "px";
    body.style.lineHeight = String(layout.lineHeight);
    body.style.columnCount = String(chapter.fixed ? 1 : layout.columns);
    body.dataset.paper = layout.paper;
    go(page);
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
    if (!paragraphs.length) paragraphs = [d.body];
    d.addEventListener("selectionchange", selection);
    d.addEventListener("click", tap);
    page = 0;
    reflow();
    const el = locator && paragraphs[locator.paragraphIndex];
    if (el && locator) {
      const rect = rangeFor(el, locator)?.getBoundingClientRect() ?? el.getBoundingClientRect();
      go(Math.floor(rect.left / frame.clientWidth));
    } else if (last) go(pages() - 1);
  }
  async function handle(cmd: ReaderCommand, seq: number) {
    if (closed) return;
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
        if (page + delta >= 0 && page + delta < pages()) go(page + delta);
        else await show(index + delta, undefined, delta < 0);
        break;
      }
      case "layout":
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
    window.removeEventListener("resize", reflow);
    port.close();
    chapter?.dispose();
    book?.destroy();
    frame.remove();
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
  frame.srcdoc =
    '<!doctype html><meta http-equiv="Content-Security-Policy" content="' +
    BOOK_CSP +
    '"><style id="book-style">html{overflow:hidden}body{margin:0;padding:20px;box-sizing:border-box;height:100vh;column-gap:40px;column-fill:auto;overflow-wrap:anywhere}img{max-width:100%;max-height:calc(100vh - 40px);object-fit:contain}p{margin:0 0 9px} [data-note]{border-inline-end:2px solid currentColor}</style><body></body>';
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
