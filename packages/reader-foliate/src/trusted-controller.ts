import type { TextAnchorV3 } from "@powlshaw/reader-core";
import { readerCsp, readerResourceUrl, type ReaderPlatform } from "./protocol.ts";
import { renderChapter, sanitizeChapter, type SanitizedChapter } from "./sanitizer.ts";

export type SessionLifecycle = "idle" | "opening" | "ready" | "closing" | "revoked";
export type RenderVisibility = "visible" | "background";
export type InputMode = "reading" | "selecting" | "overlay" | "editing" | "blocked";
export type InteractionMode = "iframe" | "shadow";

/** Probe parent-installed event delivery in the actual sandbox, without UA sniffing. */
export function detectIframeInteractionMode(frame: HTMLIFrameElement): InteractionMode {
  try {
    const doc = frame.contentDocument;
    if (!doc?.body || !doc.getSelection() || frame.getAttribute("sandbox") !== "allow-same-origin")
      return "shadow";
    const probe = doc.createElement("span");
    let received = false;
    probe.addEventListener(
      "click",
      () => {
        received = true;
      },
      { once: true },
    );
    doc.body.append(probe);
    try {
      probe.click();
    } finally {
      probe.remove();
    }
    return received ? "iframe" : "shadow";
  } catch {
    return "shadow";
  }
}

export interface ReaderSurface {
  readonly root: HTMLElement;
  readonly leaves: ReadonlyMap<string, Text>;
  readonly chapter: SanitizedChapter;
}
export interface ReaderLayout<Anchor = TextAnchorV3> {
  capture(surface: ReaderSurface): Anchor;
  waitForFonts?(surface: ReaderSurface): Promise<void>;
  reindex(surface: ReaderSurface, revision: number): void;
  restore(surface: ReaderSurface, anchor: Anchor): void;
  refreshAnnotations(surface: ReaderSurface): void;
}
export interface ReaderOptions<Anchor> {
  host: HTMLElement;
  platform: ReaderPlatform;
  layout: ReaderLayout<Anchor>;
  /** Host invalidates the opaque protocol handle synchronously, including pending responses. */
  revokeResources(sessionId: string): void;
  probe?: (frame: HTMLIFrameElement) => InteractionMode;
}
export interface Typography {
  fontSize?: number;
  lineHeight?: number;
  margin?: number;
  fontFamily?: string;
}

let instance = 0;

export class TrustedReaderController<Anchor = TextAnchorV3> {
  #lifecycle: SessionLifecycle = "idle";
  #visibility: RenderVisibility = "visible";
  #input: InputMode = "blocked";
  #session: string | null = null;
  #frameId: number | null = null;
  #container: HTMLElement | null = null;
  #surface: ReaderSurface | null = null;
  #revision = 0;
  #hidden = 0;
  #displayNone = 0;
  #observer?: MutationObserver;
  #abort = new AbortController();
  #updates = Promise.resolve();

  constructor(private readonly options: ReaderOptions<Anchor>) {}
  get sessionLifecycle() {
    return this.#lifecycle;
  }
  get renderVisibility() {
    return this.#visibility;
  }
  get inputMode() {
    return this.#input;
  }
  get sessionId() {
    return this.#session;
  }
  get iframeInstanceId() {
    return this.#frameId;
  }
  get layoutRevision() {
    return this.#revision;
  }
  get displayNoneCount() {
    return this.#displayNone;
  }
  get visibilityTransitionsToHidden() {
    return this.#hidden;
  }
  get surface() {
    return this.#surface;
  }
  get firstVisibleAnchor() {
    return this.#surface ? this.options.layout.capture(this.#surface) : null;
  }

  resourceUrl(resource: string) {
    if (!this.#session || (this.#lifecycle !== "ready" && this.#lifecycle !== "opening"))
      throw new Error("Reader session unavailable");
    return readerResourceUrl(this.options.platform, this.#session, resource);
  }

  async open(sessionId: string, source: string): Promise<InteractionMode> {
    if (this.#lifecycle !== "idle") throw new Error("Reader already opened or revoked");
    const { host, platform, probe = detectIframeInteractionMode } = this.options;
    const doc = host.ownerDocument;
    readerResourceUrl(platform, sessionId, "chapter");
    this.#session = sessionId;
    this.#lifecycle = "opening";
    this.#visibility = "visible";
    this.#revision = 0;
    this.#abort = new AbortController();
    const { signal } = this.#abort;
    try {
      const chapter = sanitizeChapter(source, doc);
      const frame = doc.createElement("iframe");
      this.#container = frame;
      frame.setAttribute("sandbox", "allow-same-origin");
      frame.title = "正文";
      // Only this fixed shell and a platform constant reach srcdoc.
      frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${readerCsp(platform)}"><body></body>`;
      await new Promise<void>((resolve, reject) => {
        frame.addEventListener("load", () => resolve(), { once: true, signal });
        frame.addEventListener("error", () => reject(new Error("Reader frame failed")), {
          once: true,
          signal,
        });
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        host.append(frame);
      });
      signal.throwIfAborted();
      const mode = probe(frame);
      signal.throwIfAborted();
      let root: HTMLElement;
      if (mode === "iframe") {
        this.#frameId = ++instance;
        root = frame.contentDocument!.body;
      } else {
        const container = doc.createElement("div");
        root = doc.createElement("article");
        container.attachShadow({ mode: "open" }).append(root);
        frame.replaceWith(container);
        this.#container = container;
      }
      root.style.backgroundColor = "var(--reader-paper)";
      root.style.color = "var(--reader-ink)";
      root.style.fontSize = "var(--reader-size)";
      root.style.lineHeight = "var(--reader-leading)";
      root.style.fontFamily = "var(--reader-family)";
      root.style.paddingInline = "var(--reader-margin)";
      const leaves = renderChapter(root, chapter, (path) => this.resourceUrl(path));
      this.#surface = { root, chapter, leaves };
      this.#observer = new MutationObserver((records) => {
        // Observe both sides of a change so hide/show in the same task is counted too.
        for (const { target, attributeName, oldValue } of records) {
          const el = target as HTMLElement;
          if (
            attributeName === "hidden"
              ? oldValue !== null || el.hidden
              : el.style.display === "none" ||
                /(?:^|;)\s*display\s*:\s*none\b/i.test(oldValue ?? "")
          )
            this.#displayNone++;
        }
      });
      for (const element of [this.#container, root])
        this.#observer.observe(element, {
          attributeFilter: ["style", "hidden"],
          attributeOldValue: true,
        });
      this.#lifecycle = "ready";
      this.#input = "reading";
      return mode;
    } catch (error) {
      if (!signal.aborted) this.close();
      throw error;
    }
  }

  #ready() {
    if (!this.#surface || this.#lifecycle !== "ready") throw new Error("Reader not ready");
    return this.#surface;
  }
  setInputMode(mode: InputMode) {
    this.#ready();
    this.#input = mode;
  }
  setRenderVisibility(visibility: RenderVisibility) {
    this.#ready();
    if (visibility !== this.#visibility && visibility === "background") this.#hidden++;
    this.#visibility = visibility;
  }

  applyPaperTheme(theme: { paper: string; ink: string }) {
    const { style } = this.#ready().root;
    style.setProperty("--reader-paper", theme.paper);
    style.setProperty("--reader-ink", theme.ink);
  }

  applyTypographyTransaction(changes: Typography): Promise<void> {
    this.#ready();
    const { signal } = this.#abort;
    const { layout } = this.options;
    const { fontSize, lineHeight, margin, fontFamily } = changes;
    const pending = this.#updates.then(async () => {
      signal.throwIfAborted();
      const surface = this.#ready();
      const anchor = layout.capture(surface);
      const revision = ++this.#revision;
      const { root } = surface;
      if (fontSize !== undefined) root.style.setProperty("--reader-size", fontSize + "px");
      if (lineHeight !== undefined) root.style.setProperty("--reader-leading", String(lineHeight));
      if (margin !== undefined) root.style.setProperty("--reader-margin", margin + "px");
      if (fontFamily !== undefined) root.style.setProperty("--reader-family", fontFamily);
      // Flush pending style changes before consulting the document's font loading state.
      root.getBoundingClientRect();
      await (layout.waitForFonts?.(surface) ?? root.ownerDocument.fonts.ready);
      signal.throwIfAborted();
      layout.reindex(surface, revision);
      layout.restore(surface, anchor);
      layout.refreshAnnotations(surface);
    });
    this.#updates = pending.catch(() => {});
    return pending;
  }

  close() {
    this.#end(false);
  }
  revoke() {
    this.#end(true);
  }
  #end(revoked: boolean) {
    if (this.#lifecycle === "revoked" || this.#lifecycle === "closing") return;
    this.#lifecycle = revoked ? "revoked" : "closing";
    this.#input = "blocked";
    const id = this.#session;
    this.#session = null;
    this.#abort.abort();
    this.#observer?.disconnect();
    this.#container?.remove();
    this.#container = null;
    this.#surface = null;
    this.#frameId = null;
    this.#updates = Promise.resolve();
    try {
      if (id) this.options.revokeResources(id);
    } finally {
      if (!revoked) this.#lifecycle = "idle";
    }
  }
}
