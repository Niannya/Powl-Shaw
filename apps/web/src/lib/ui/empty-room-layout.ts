import type { EmptyRoomBlock, EmptyRoomOrientation, EmptyRoomTextScale } from "@powlshaw/contracts";

export type RoomLayout = NonNullable<EmptyRoomBlock["layout"]>;

export function defaultRoomLayout(
  scale: EmptyRoomTextScale,
  orientation: EmptyRoomOrientation,
): RoomLayout {
  return {
    wrap: orientation === "vertical" || scale === "pull" ? 14 : scale === "body" ? 18 : 20,
    leading: scale === "pull" ? 155 : 175,
    size: 100,
    tracking: 0,
    align: "start",
  };
}

// Break by grapheme, retaining authored line breaks and the original quotation separately.
// The postcard uses the same breaks as the preview. Handwritten Canvas notes keep the original text.
const segmenter =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("zh", { granularity: "grapheme" })
    : null;
export function wrapRoomText(text: string, wrap: number) {
  const lines: string[] = [];
  let longest = 1;
  for (const paragraph of text.replace(/\r\n?/g, "\n").split("\n")) {
    const chars = segmenter
      ? Array.from(segmenter.segment(paragraph), (g) => g.segment)
      : Array.from(paragraph);
    longest = Math.max(longest, Math.min(wrap, chars.length));
    if (!chars.length) lines.push("");
    for (let i = 0; i < chars.length; i += wrap) lines.push(chars.slice(i, i + wrap).join(""));
  }
  return { text: lines.join("\n"), longest, lineCount: lines.length };
}
