/** Hash the stable asset digest / remote ref / prefixed site identity, never a device-local id. */
export function fnv1a32Utf8(stableIdentity: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(stableIdentity))
    hash = Math.imul(hash ^ byte, 0x01000193);
  return hash >>> 0;
}

export type PaperIndex = 0 | 1 | 2 | 3 | 4;
export function paperIndex(stableIdentity: string): PaperIndex {
  return (fnv1a32Utf8(stableIdentity) % 5) as PaperIndex;
}
