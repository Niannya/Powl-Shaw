import {
  emptyRoomStateSchema,
  type EmptyRoomBlock,
  type EmptyRoomState,
} from "./empty-room-codec.ts";

/**
 * Pure JSON Canvas v1.0 (https://jsoncanvas.org/spec/1.0/) serializer for `/wander` Empty Room
 * (`09 §2.3`, `09 §3 R1`, `D75`).
 *
 * Strictly preserves Empty Room's zero-attribution canvas ethos (never embeds author names,
 * private IDs, or ULIDs into exported nodes). Crimson silk links map to JSON Canvas preset
 * color `"1"` (red).
 */

export interface JsonCanvasTextNode {
  readonly id: string;
  readonly type: "text";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly text: string;
  readonly color?: string | undefined;
}

export interface JsonCanvasEdge {
  readonly id: string;
  readonly fromNode: string;
  readonly toNode: string;
  readonly color: "1";
}

export interface JsonCanvasDocument {
  readonly nodes: readonly JsonCanvasTextNode[];
  readonly edges: readonly JsonCanvasEdge[];
}

export interface EmptyRoomCanvasExportOptions {
  /** Resolved public quote text keyed by `block.id` (for `quote_ref` blocks). */
  readonly resolvedQuotesByBlockId?: Readonly<Record<string, string>> | undefined;
}

const SCALE_TO_WIDTH: Readonly<Record<EmptyRoomBlock["scale"], number>> = Object.freeze({
  note: 220,
  body: 280,
  pull: 340,
});

function estimateNodeDimensions(
  block: EmptyRoomBlock,
  text: string,
): { readonly width: number; readonly height: number } {
  const charCount = Array.from(text).length;
  if (block.orientation === "vertical") {
    const columns = Math.max(1, Math.ceil(charCount / 14));
    return {
      width: Math.min(360, Math.max(110, columns * 48 + 48)),
      height: Math.min(460, Math.max(180, Math.min(charCount, 14) * 24 + 56)),
    };
  }
  const width = SCALE_TO_WIDTH[block.scale];
  const charsPerLine = block.scale === "pull" ? 14 : block.scale === "body" ? 18 : 20;
  const lineCount = text
    .split("\n")
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(Array.from(line).length / charsPerLine)), 0);
  const height = Math.min(420, Math.max(84, lineCount * 28 + 44));
  return { width, height };
}

function resolveNodeText(block: EmptyRoomBlock, options: EmptyRoomCanvasExportOptions): string {
  if (block.kind === "user_note") {
    return block.text;
  }
  const resolved = options.resolvedQuotesByBlockId?.[block.id]?.trim();
  return resolved && resolved.length > 0 ? resolved : "[馆藏摘句]";
}

export type ExportEmptyRoomCanvasResult =
  | { readonly ok: true; readonly document: JsonCanvasDocument }
  | { readonly ok: false; readonly reason: "invalid_state" };

/**
 * Converts a validated `EmptyRoomState` into a standard JSON Canvas v1.0 document object.
 */
export function exportEmptyRoomToJsonCanvas(
  state: EmptyRoomState,
  options: EmptyRoomCanvasExportOptions = {},
): ExportEmptyRoomCanvasResult {
  const parsed = emptyRoomStateSchema.safeParse(state);
  if (!parsed.success) {
    return { ok: false, reason: "invalid_state" };
  }

  const valid = parsed.data;
  const nodes: JsonCanvasTextNode[] = valid.blocks.map((block) => {
    const text = resolveNodeText(block, options);
    const { width, height } = estimateNodeDimensions(block, text);
    const node: JsonCanvasTextNode = {
      id: block.id,
      type: "text",
      // Map logical 1000×750 postcard space onto roomy JSON Canvas coordinates.
      x: Math.round(block.x * 1.6),
      y: Math.round(block.y * 1.6),
      width,
      height,
      text,
      ...(block.pinned ? { color: "1" } : {}),
    };
    return node;
  });

  const edges: JsonCanvasEdge[] = valid.links.map(([fromNode, toNode], idx) => ({
    id: `silk-${idx + 1}`,
    fromNode,
    toNode,
    color: "1",
  }));

  return { ok: true, document: { nodes, edges } };
}

/**
 * Serializes a validated `EmptyRoomState` into a pretty-printed UTF-8 `.canvas` JSON string.
 */
export function serializeEmptyRoomJsonCanvas(
  state: EmptyRoomState,
  options: EmptyRoomCanvasExportOptions = {},
): string | null {
  const result = exportEmptyRoomToJsonCanvas(state, options);
  if (!result.ok) return null;
  return `${JSON.stringify(result.document, null, 2)}\n`;
}
