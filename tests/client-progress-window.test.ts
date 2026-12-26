import { describe, expect, it, vi } from "vitest";
import {
  ProgressQueue,
  readingPercent,
  readingPoint,
} from "../apps/client/src/reader/reading-progress";
import { placeReaderPosition } from "../apps/client/src/reader/readerAnchor";
import type { ReadingProgress } from "../apps/client/src/ports/types";

describe("Landing on a page", () => {
  it("does not complete a one-chapter book when it opens or jumps", () => {
    expect(readingPercent(0, 1, 0)).toBe(0);
    expect(readingPercent(0, 1, 0.45)).toBe(45);
    expect(readingPercent(999, 1000, 1)).toBe(99);
    expect(readingPercent(0, 1, 1, true)).toBe(100);
  });
  it("saves a visible Unicode cluster with its paragraph index", () => {
    const chapter = {
      index: 3,
      key: "chapter",
      title: "",
      html: "",
      wordCount: 3,
      paragraphs: [{ text: "甲👩‍👧乙", index: 14, id: "p" }],
    };
    expect(readingPoint(chapter, { paragraphIndex: 14, startUtf16: 3 })).toEqual({
      paragraphIndex: 14,
      offsetUtf16: 1,
    });
    expect(readingPoint(chapter, { paragraphIndex: -1 })).toEqual({});
  });
  it("backs up to the end of the previous chapter in either writing direction", () => {
    const fake = {
      scrollHeight: 500,
      scrollWidth: 430,
      dataset: { mode: "scroll" },
    } as unknown as HTMLElement;
    const position = { chapterIndex: 2, atEnd: true };
    placeReaderPosition(fake, position);
    expect(fake.scrollTop).toBe(500);
    fake.dataset.mode = "vertical";
    placeReaderPosition(fake, position);
    expect(fake.scrollLeft).toBe(-430);
    expect(placeReaderPosition(fake, position, { track: fake, stride: 480 })).toBeGreaterThan(1000);
  });
});

describe("Queued reading progress", () => {
  const progress: ReadingProgress = {
    chapterIndex: 2,
    chapterTitle: "two",
    chapterKey: "2",
    progressPercent: 12,
  };
  it("retries the failed position first so a late write does not rewind the book", async () => {
    const queue = new ProgressQueue();
    const write = vi
      .fn<(progress: ReadingProgress) => Promise<void>>()
      .mockResolvedValue(undefined)
      .mockRejectedValueOnce(new Error("busy"));
    const retry = vi.fn();
    const job = { current: () => true, write, failed: retry, progress };
    queue.enqueue(job);
    queue.enqueue({ ...job, progress: { ...progress, chapterIndex: 3 } });
    await vi.waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
    await queue.flush();
    expect(write.mock.calls.map(([p]) => p.chapterIndex)).toEqual([2, 2, 3]);
  });
  it("discards retries across account switches", async () => {
    let current = true;
    const queue = new ProgressQueue();
    const write = vi.fn(async () => {
      throw new Error("locked");
    });
    const failed = vi.fn();
    queue.enqueue({ progress, write, current: () => current, failed });
    await vi.waitFor(() => expect(failed).toHaveBeenCalled());
    current = false;
    await queue.flush();
    expect(write).toHaveBeenCalledTimes(1);
  });
});
