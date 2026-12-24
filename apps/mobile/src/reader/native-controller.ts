import { createTextLocator, type ReaderPosition, type TextLocator } from "@powlshaw/contracts";
import type { ByteSource } from "../formats/streaming-zip";
import { hasNativeReader, openNativeReader, PowlShawReaderHost } from "../native/reader-host";
import {
  channelTransport,
  hostPort,
  type ReaderCommand,
  type ReaderLayout,
  type ReaderEvent,
  type ReaderHostPort,
} from "./protocol";
import { startReader } from "./sandbox-runtime";
import { bindKeyboardTurner, type ReaderKeyAction } from "./keyboard-turner";

import type { Partition } from "../native/sqlite";
export type NativeReaderOptions = Partition & {
  frame: HTMLIFrameElement;
  bookId: string;
  contentRevision: number;
  source: ByteSource;
  position?: ReaderPosition;
  /** Paths already staged in the native partition, in spine order. */
  chapterPaths?: readonly string[];
  forceIsolated?: boolean;
  onShortcut?: (action: "bookmark" | "close") => void;
  oneHandMode?: boolean;
};

function browserPort(
  options: NativeReaderOptions,
  generation: number,
  receive: (event: ReaderEvent) => void,
  signal: AbortSignal,
) {
  const pair = new MessageChannel();
  const session = {
    sessionId: Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) =>
      v.toString(16).padStart(2, "0"),
    ).join(""),
    generation,
  };
  return new Promise<ReaderHostPort>((resolve, reject) => {
    const host = hostPort(session, channelTransport(pair.port1), (event) => {
      if (event.type === "ready") {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        resolve({ send: host.send, close });
      }
      receive(event);
    });
    const reader = startReader(
      session,
      channelTransport(pair.port2),
      options.source,
      options.frame,
    );
    function close() {
      host.close();
      reader.close();
    }
    function cancel() {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      close();
      reject(new Error("Reader startup cancelled or timed out"));
    }
    const timer = setTimeout(cancel, 5000);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export class NativeReaderController {
  private port: ReaderHostPort | undefined;
  private generation = 0;
  private revision = 0;
  private opened = false;
  private queue = Promise.resolve();
  private startup: AbortController | undefined;
  private scheduled: number | undefined;
  private settings: ReaderLayout = {
    type: "layout",
    fontSize: 18,
    lineHeight: 1.8,
    paper: "default",
    columns: 1,
  };
  private paths: readonly string[] | undefined;
  private unbind: (() => void)[] = [];
  private current: ReaderPosition | undefined;
  constructor(private readonly onEvent: (event: ReaderEvent) => void) {}
  get position() {
    return this.current;
  }

  open(options: NativeReaderOptions) {
    this.close();
    const generation = this.generation;
    const startup = (this.startup = new AbortController());
    const active = () => generation === this.generation;
    const receive = (event: ReaderEvent) => {
      if (!active()) return;
      if (event.type === "opened" && !this.opened) {
        this.opened = true;
        if (this.revision && this.scheduled === undefined)
          this.port?.send(this.settings, this.revision);
      }
      if (event.type === "position") this.current = event.position;
      this.onEvent(event);
    };
    const run = async () => {
      if (!active()) return;
      const native = hasNativeReader();
      let port: ReaderHostPort;
      if (native) {
        const { partition, bookId, frame } = options;
        const key =
          partition === "account"
            ? { partition, bookId, scope: options.scope }
            : { partition, bookId };
        const probe = await PowlShawReaderHost.runSecurityProbe().catch(() => null);
        if (!active()) return;
        const canUseC = !options.forceIsolated && probe?.planC && probe.generationInvalidated;
        const fallback = () => openNativeReader({ ...key, plan: "A-prime" }, null, receive);
        if (canUseC) {
          try {
            port = await openNativeReader({ ...key, plan: "C" }, frame, receive);
          } catch (error) {
            if (!active()) throw error;
            port = await fallback();
          }
        } else port = await fallback();
        if (active()) this.paths = options.chapterPaths ?? ["index.html"];
      } else {
        try {
          port = await browserPort(options, generation, receive, startup.signal);
        } catch (error) {
          if (!active()) return;
          throw error;
        }
      }
      if (!active()) {
        port.close();
        return;
      }
      this.port = port;
      const dispatch = (action: ReaderKeyAction) => {
        if (action === "next" || action === "previous") this.turn(action);
        else options.onShortcut?.(action);
      };
      const bind = (doc: Document) =>
        bindKeyboardTurner(
          doc,
          () => ({
            writingMode: this.settings.writingMode ?? "horizontal-tb",
            oneHandMode: options.oneHandMode ?? false,
          }),
          dispatch,
        );

      this.unbind.push(bind(options.frame.ownerDocument));
      if (!native && options.frame.contentDocument)
        this.unbind.push(bind(options.frame.contentDocument));
      port.send({
        type: "open",
        bookId: options.bookId,
        contentRevision: options.contentRevision,
        ...(options.position ? { position: options.position } : {}),
      });
    };
    const result = this.queue.then(run);
    this.queue = result.catch(() => {});
    return result;
  }

  send(command: Exclude<ReaderCommand, { type: "layout" | "open" | "destroy" }>) {
    this.port?.send(command);
  }
  annotations(
    notes: readonly {
      id: string;
      paragraphIndex: number;
      locator?: TextLocator;
      visibility?: "shared" | "private_self";
    }[],
    hideSharedBubbles = false,
  ) {
    const annotations = hideSharedBubbles
      ? []
      : notes
          .filter((n) => n.visibility !== "private_self" && n.paragraphIndex >= 0)
          .map(({ id, paragraphIndex, locator }) => ({
            id,
            paragraphIndex,
            ...(locator ? { locator } : {}),
          }));
    this.send({ type: "annotations", annotations });
  }
  turn(direction: "previous" | "next") {
    this.send({ type: "turn", direction });
  }
  navigate(position: ReaderPosition) {
    this.send({ type: "navigate", position });
  }
  chapter(index: number, locator: TextLocator = createTextLocator("", 0, 0)) {
    if (!Number.isSafeInteger(index) || index < 0) return;
    const spineItemId = this.paths ? this.paths[index] : String(index);
    if (spineItemId) this.navigate({ spineItemId, locator });
  }
  layout(changes: Partial<Omit<ReaderLayout, "type">>) {
    this.settings = { ...this.settings, ...changes };
    if (this.scheduled !== undefined) return;
    this.scheduled = requestAnimationFrame(() => {
      this.scheduled = undefined;
      this.revision++;
      if (this.opened) this.port?.send(this.settings, this.revision);
    });
  }
  close() {
    this.generation++;
    this.opened = false;
    this.startup?.abort();
    this.startup = undefined;
    if (this.scheduled !== undefined) cancelAnimationFrame(this.scheduled);
    this.scheduled = undefined;
    for (const stop of this.unbind.splice(0)) stop();
    this.port?.close();
    this.port = undefined;
    this.current = undefined;
    this.paths = undefined;
  }
}
