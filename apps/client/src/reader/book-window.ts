import type { ClientPort } from "@/ports/client-port";
import type { ReaderChapter, ReaderWindow, ReaderWindowRequest } from "@/ports/types";

type Port = Pick<ClientPort, "loadBookChapters" | "loadBookWindow" | "releaseBookWindow">;
type Opening = Extract<ReaderWindowRequest, { mode: "open" }>;
/** Explicit loads address a chapter. Speculation is relative to the active TOC entry. */
export type ChapterRequest = number | { readonly from: number; readonly prefetch: -1 | 1 };
type ChapterMiss = {
  ticket: number;
  promise: Promise<ReaderChapter | undefined>;
};
type QueuedForeground = {
  entry: ReaderChapter;
  ticket: number;
  promise: Promise<ReaderChapter | undefined>;
  resolve: (chapter: ReaderChapter | undefined) => void;
};

function placeholder(entry: Pick<ReaderChapter, "index" | "title" | "key">): ReaderChapter {
  return {
    index: entry.index,
    key: entry.key,
    title: entry.title,
    deferred: true,
    html: "",
    paragraphs: [],
    wordCount: 0,
  };
}

/** One opening of one book. Keep the directory stable and only three chapter
 * bodies. Comic pages share one image session and contain only lazy URLs. */
export class BookWindow {
  private revision = 0;
  private closed = false;
  private activeIndex?: number;
  private previousIndex: number | undefined;
  private lastDemand?: number;
  private foregroundIndex: number | undefined;
  private queuedForeground: QueuedForeground | undefined;
  private readonly inFlight = new Map<number, ChapterMiss>();
  private windows = new Map<number, string | undefined>();
  private entries: readonly ReaderChapter[] = [];
  constructor(
    private readonly port: Port,
    private readonly bookId: string,
  ) {}
  get chapters() {
    return this.entries;
  }

  private release(token?: string) {
    if (token) void this.port.releaseBookWindow?.(this.bookId, token).catch(() => {});
  }

  close() {
    this.closed = true;
    this.revision++;
    this.inFlight.clear();
    this.foregroundIndex = undefined;
    this.queuedForeground?.resolve(undefined);
    this.queuedForeground = undefined;
    for (const token of this.windows.values()) this.release(token);
    this.windows.clear();
    this.entries = [];
  }

  async open(request: Opening) {
    const ticket = ++this.revision;
    const result: ReaderWindow = this.port.loadBookWindow
      ? await this.port.loadBookWindow(this.bookId, request)
      : { chapters: await this.port.loadBookChapters(this.bookId) };
    if (ticket !== this.revision || this.closed) {
      this.release(result.windowId);
      return false;
    }
    const bodies = result.chapters;
    const opening = bodies?.[0];
    if (!opening) {
      if (!result.toc?.length) {
        this.release(result.windowId);
        throw new Error("Empty reader window");
      }
      this.activeIndex = request.chapterIndex;
      this.windows.set(request.chapterIndex, result.windowId);
      this.entries = result.toc.map(placeholder);
      return true;
    }
    this.activeIndex = opening.index;
    this.windows.set(opening.index, result.windowId);
    if (result.toc) {
      this.entries = result.toc.map((entry) =>
        entry.index === opening.index && entry.key === opening.key ? opening : placeholder(entry),
      );
      if (!this.entries.includes(opening)) {
        this.close();
        throw new Error("Chapter directory changed");
      }
    } else {
      this.entries = bodies;
    }
    return true;
  }

  /** Invalidate a slower request even if the latest navigation was cached. */
  activate(index: number) {
    this.revision++;
    if (index !== this.activeIndex) this.previousIndex = this.activeIndex;
    this.activeIndex = index;
    this.lastDemand = index;
    if (this.windows.has(index)) {
      const token = this.windows.get(index);
      this.windows.delete(index);
      this.windows.set(index, token);
    }
  }

  load(request: ChapterRequest): Promise<ReaderChapter | undefined> {
    if (this.closed) return Promise.resolve(undefined);
    if (typeof request !== "number") {
      if (request.from !== this.activeIndex) return Promise.resolve(undefined);
      const ordinal = this.entries.findIndex((entry) => entry.index === request.from);
      const adjacent = this.entries[ordinal + request.prefetch];
      if (ordinal < 0 || !adjacent?.deferred) return Promise.resolve(undefined);
      const pending = this.inFlight.get(adjacent.index);
      if (pending?.ticket === this.revision) return pending.promise;
      // Keep one foreground request plus one replaceable speculative request.
      // A newer direction supersedes only the old speculative response.
      for (const [index, miss] of this.inFlight) {
        if (index !== this.foregroundIndex && index !== adjacent.index) {
          miss.ticket = -1;
          this.inFlight.delete(index);
        }
      }
      if (
        (this.inFlight.size &&
          !Array.from(this.inFlight.keys()).every((index) => index === this.foregroundIndex)) ||
        (this.windows.size >= 3 && this.coldest() === undefined)
      )
        return Promise.resolve(undefined);
      return this.startMiss(adjacent, this.revision);
    }
    const index = request;
    const ticket = ++this.revision;
    this.lastDemand = index;
    this.foregroundIndex = index;
    const pending = this.inFlight.get(index);
    if (pending) {
      // A foreground turn can promote an outstanding prefetch, even after
      // an intervening jump. Only one owner validates and releases the token.
      pending.ticket = ticket;
      return pending.promise;
    }
    // A foreground destination replaces the queued prefetch while the previous
    // foreground request is allowed to finish and release its remote window.
    if (this.queuedForeground) this.queuedForeground.resolve(undefined);
    this.queuedForeground = undefined;
    const entry = this.entries.find((item) => item.index === index);
    if (!entry?.deferred) return Promise.resolve(entry);
    const foreground = Array.from(this.inFlight.values()).find((miss) => miss.ticket >= 0);
    if (foreground) {
      let resolve!: (chapter: ReaderChapter | undefined) => void;
      const promise = new Promise<ReaderChapter | undefined>((done) => {
        resolve = done;
      });
      this.queuedForeground = { entry, ticket, promise, resolve };
      return promise;
    }
    return this.startMiss(entry, ticket);
  }

  private coldest() {
    return Array.from(this.windows.keys()).find(
      (key) => key !== this.activeIndex && key !== this.previousIndex && key !== this.lastDemand,
    );
  }

  private startMiss(entry: ReaderChapter, ticket: number) {
    const index = entry.index;
    const promise = this.loadMissing(entry).finally(() => {
      if (this.inFlight.get(index)?.promise === promise) this.inFlight.delete(index);
      const queued = this.queuedForeground;
      if (queued && !this.inFlight.size) {
        this.queuedForeground = undefined;
        const next = this.startMiss(queued.entry, queued.ticket);
        void next.then(queued.resolve, () => queued.resolve(undefined));
      }
    });
    this.inFlight.set(index, { ticket, promise });
    return promise;
  }

  private async loadMissing(entry: ReaderChapter) {
    const index = entry.index;
    const result = await this.port.loadBookWindow!(this.bookId, {
      mode: "chapter",
      chapterIndex: index,
    });
    if (this.closed || this.inFlight.get(index)?.ticket !== this.revision) {
      this.release(result.windowId);
      return;
    }
    const body = result.chapters?.[0];
    if (!body || body.index !== index || body.key !== entry.key) {
      this.release(result.windowId);
      throw new Error("Chapter directory changed");
    }
    const oldest = this.windows.size >= 3 ? this.coldest() : undefined;
    if (this.windows.size >= 3) {
      if (oldest === undefined) {
        this.release(result.windowId);
        return;
      }
      this.release(this.windows.get(oldest));
      this.windows.delete(oldest);
    }
    const priorToken = this.windows.get(index);
    if (priorToken && priorToken !== result.windowId) this.release(priorToken);
    this.windows.set(index, result.windowId);
    this.entries = this.entries.map((item) =>
      item.index === index ? body : item.index === oldest ? placeholder(item) : item,
    );
    return body;
  }
}
