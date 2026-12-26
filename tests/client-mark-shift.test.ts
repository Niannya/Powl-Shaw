import { describe, expect, it } from "vitest";
import { markShift } from "../apps/client/src/reader/mark-shift";

const metrics = (ascent: number, descent: number, top: number, bottom: number) => ({
  fontBoundingBoxAscent: ascent,
  fontBoundingBoxDescent: descent,
  actualBoundingBoxAscent: top,
  actualBoundingBoxDescent: bottom,
});

describe("markShift", () => {
  it("moves the band toward the glyph in either direction", () => {
    expect(markShift(metrics(74, 27, 82, 8), 100)).toBeCloseTo(-0.135);
    expect(markShift(metrics(106, 34, 67, 11), 100)).toBeCloseTo(0.08);
  });
  it("ignores missing metrics and limits broken fonts", () => {
    expect(markShift(metrics(NaN, 0, 0, 0), 100)).toBe(0);
    expect(markShift(metrics(300, 0, 80, 8), 100)).toBe(0.3);
  });
});
