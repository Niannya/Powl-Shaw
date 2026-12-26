import type { ClientPort } from "@/ports/client-port";
import type { ReaderChapter, ReaderWindow, ReaderWindowRequest } from "@/ports/types";

type Port = Pick<ClientPort, "loadBookChapters" | "loadBookWindow" | "releaseBookWindow">;
type Opening = Extract<ReaderWindowRequest, { mode: "open" }>;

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
      this.release(result.windowId);
      throw new Error("Empty reader window");
    }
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
    if (this.windows.has(index)) {
      const token = this.windows.get(index);
      this.windows.delete(index);
      this.windows.set(index, token);
    }
  }

  async load(index: number) {
    const ticket = ++this.revision;
    const entry = this.entries.find((item) => item.index === index);
    if (this.closed || !entry) return;
    if (!entry.deferred) return entry;
    const result = await this.port.loadBookWindow!(this.bookId, {
      mode: "chapter",
      chapterIndex: index,
    });
    if (ticket !== this.revision || this.closed) {
      this.release(result.windowId);
      return;
    }
    const body = result.chapters?.[0];
    if (!body || body.index !== index || body.key !== entry.key) {
      this.release(result.windowId);
      throw new Error("Chapter directory changed");
    }
    this.windows.set(index, result.windowId);
    const oldest = this.windows.size > 3 ? this.windows.keys().next().value : undefined;
    if (oldest !== undefined) {
      this.release(this.windows.get(oldest));
      this.windows.delete(oldest);
    }
    this.entries = this.entries.map((item) =>
      item.index === index ? body : item.index === oldest ? placeholder(item) : item,
    );
    return body;
  }
}
