import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canUseReaderSpread,
  captureReadingAnchor,
  jumpToReaderLocation,
  placeReaderPosition,
  resolveNoteJumpTarget,
  restoreReadingAnchor,
} from "../apps/client/src/reader/readerAnchor";
import {
  createReadingRestClock,
  observeReadingVisibility,
} from "../apps/client/src/reader/readingClock";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("reader note destinations", () => {
  const chapters = [
    { index: 4, key: "opening" },
    { index: 7, key: "return" },
  ];
  const mark = {
    chapterIndex: 4,
    chapterKey: "return",
    paragraphIndex: 0,
    startUtf16: 19,
    anchorState: "attached",
  } as const;

  it("follows the chapter key after reordering and keeps the exact UTF-16 offset", () => {
    expect(resolveNoteJumpTarget(mark, chapters)).toEqual({
      kind: "sentence",
      position: { chapterIndex: 7, chapterKey: "return", paragraphIndex: 0, startUtf16: 19 },
    });
  });

  it("offers only a chapter and a notice when the original text changed", () => {
    expect(resolveNoteJumpTarget({ ...mark, anchorState: "needs_relocation" }, chapters)).toEqual({
      kind: "chapter",
      position: { chapterIndex: 7, chapterKey: "return" },
      notice: "原文位置已变化",
    });
    expect(resolveNoteJumpTarget({ ...mark, chapterKey: "missing" }, chapters).kind).toBe(
      "chapter",
    );
  });

  it("leaves detached notes and missing chapters in the personal note view", () => {
    expect(resolveNoteJumpTarget({ ...mark, anchorState: "detached" }, chapters)).toEqual({
      kind: "detached",
      position: null,
    });
    expect(resolveNoteJumpTarget(mark, []).position).toBeNull();
  });

  it("preserves the whole-chapter sentinel without selecting a first sentence", () => {
    expect(resolveNoteJumpTarget({ ...mark, paragraphIndex: -1 }, chapters)).toEqual({
      kind: "chapter",
      position: { chapterIndex: 7, chapterKey: "return", paragraphIndex: -1 },
    });
  });
});

describe("reader frame geometry", () => {
  it("uses the remaining width after pinning the pane", () => {
    expect(canUseReaderSpread(1024, true, false, true)).toBe(true);
    expect(canUseReaderSpread(1024 - 340, true, false, true)).toBe(false);
    expect(canUseReaderSpread(759, true, false, true)).toBe(false);
    expect(canUseReaderSpread(1100 - 340, true, false, true)).toBe(true);
    expect(canUseReaderSpread(1280, true, true, true)).toBe(false);
    expect(canUseReaderSpread(1280, true, false, false)).toBe(false);
    expect(canUseReaderSpread(1280, false, false, true)).toBe(false);
  });

  it("restores a visible character across text nodes, then maps it to a translated page", () => {
    vi.stubGlobal("NodeFilter", { SHOW_TEXT: 4 });
    const box = (left: number, top: number, width = 10, height = 10) => ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
    });
    const before = box(0, -40);
    let hit = box(0, 20);
    const nodes = ["𝄞文", "前句后句"].map((data) => ({ data, length: data.length }));
    const source = { dataset: { paraIndex: "3" }, getClientRects: () => [before, hit] };
    const frame = {
      dataset: { mode: "scroll" },
      scrollTop: 100,
      scrollLeft: 0,
      getBoundingClientRect: () => box(0, 0, 400, 200),
      querySelectorAll: () => [source],
      querySelector: () => source,
      ownerDocument: {
        createTreeWalker: () => {
          const queue = [...nodes];
          return { nextNode: () => queue.shift() };
        },
        createRange: () => {
          let start = 0,
            end = 0;
          let current: Text;
          return {
            selectNodeContents(node: Text) {
              current = node;
              start = 0;
              end = node.length;
            },
            setStart(node: Text, i: number) {
              current = node;
              start = i;
            },
            setEnd(_node: Text, i: number) {
              end = i;
            },
            getClientRects: () => [
              ...(current === nodes[0] || start < 2 ? [before] : []),
              ...(current === nodes[1] && end > 2 ? [hit] : []),
            ],
          };
        },
      },
    } as unknown as HTMLElement;
    Object.assign(source, { ownerDocument: frame.ownerDocument });
    const point = captureReadingAnchor(frame, { index: 0, key: "a" });
    expect(point).toMatchObject({ paragraphIndex: 3, startUtf16: 5, viewportRatio: 0.1 });
    hit = box(0, 120);
    restoreReadingAnchor(frame, point);
    expect(frame.scrollTop).toBe(200);
    hit = box(330, 0);
    const track = { getBoundingClientRect: () => box(-300, 0) } as HTMLElement;
    expect(placeReaderPosition(frame, point!, { track, stride: 300 })).toBe(2);
    // The outgoing page is still visible while the incoming one is animating.
    hit = box(430, 0);
    expect(captureReadingAnchor(frame, { index: 0, key: "a" })).toBeNull();
    expect(
      captureReadingAnchor(frame, { index: 0, key: "a" }, { track, stride: 300, page: 2 }),
    ).toMatchObject({ paragraphIndex: 3, startUtf16: 5 });
    hit = box(330, 0);
    restoreReadingAnchor(frame, { ...point!, startUtf16: 999 });
    expect(frame.scrollTop).toBe(140);
    restoreReadingAnchor(frame, { chapterIndex: 0, paragraphIndex: -1 });
    expect(frame.scrollTop).toBe(0);
    frame.dataset.mode = "vertical";
    hit = box(300, 50);
    expect(restoreReadingAnchor(frame, point)).toBe(true);
    expect(frame.scrollLeft).toBe(-50);
    hit = box(200, 50);
    expect(jumpToReaderLocation(frame, { chapterIndex: 0, paragraphIndex: 3, startUtf16: 5 })).toBe(
      true,
    );
    expect(frame.scrollLeft).toBe(-160);
  });
});

describe("foreground reading rest clock", () => {
  const minute = 60_000;
  it.each([20, 30, 45] as const)("counts %i foreground minutes once across pauses", (minutes) => {
    let now = 0;
    const clock = createReadingRestClock(minutes, () => now);
    clock.resume();
    now += minute;
    clock.resume();
    clock.pause();
    now += 60 * minute;
    clock.pause();
    clock.resume();
    now += (minutes - 1) * minute - 1;
    expect(clock.remainingMs()).toBe(1);
    now++;
    expect(clock.remainingMs()).toBe(0);
    clock.snooze();
    expect(clock.remainingMs()).toBe(5 * minute);
    clock.dismiss();
    clock.pause();
    clock.resume();
    expect(clock.remainingMs()).toBe(Infinity);
  });

  it("ignores system time changes and is off by default", () => {
    const wall = vi.spyOn(Date, "now").mockReturnValue(100);
    const monotonic = vi.spyOn(performance, "now").mockReturnValue(50);
    const clock = createReadingRestClock(20);
    clock.resume();
    wall.mockReturnValue(86_400_000);
    monotonic.mockReturnValue(1050);
    expect(clock.remainingMs()).toBe(20 * minute - 1000);
    wall.mockReturnValue(0);
    expect(clock.remainingMs()).toBe(20 * minute - 1000);
    const off = createReadingRestClock(0);
    off.resume();
    expect(off.remainingMs()).toBe(Infinity);
  });

  it("excludes hidden and suspended time and removes listeners on unmount", () => {
    const doc = Object.assign(new EventTarget(), { hidden: false });
    const win = new EventTarget();
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", win);
    let now = 0;
    const clock = createReadingRestClock(20, () => now);
    const stop = observeReadingVisibility((visible) => (visible ? clock.resume() : clock.pause()));
    now += minute;
    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    now += 60 * minute;
    win.dispatchEvent(new Event("pagehide"));
    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    now += minute;
    win.dispatchEvent(new Event("pageshow"));
    now += minute;
    expect(clock.remainingMs()).toBe(18 * minute);
    stop();
    clock.pause();
    win.dispatchEvent(new Event("pageshow"));
    now += minute;
    expect(clock.remainingMs()).toBe(18 * minute);
  });
});
