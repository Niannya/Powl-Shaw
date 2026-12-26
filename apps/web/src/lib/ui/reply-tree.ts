/**
 * Generic cycle-safe forest builder for flat ordered reply rows linked by
 * `parentId`. Orphans (whose parent was deleted or excluded by a filter such as
 * `onlyOp`) gracefully promote to root level while retaining their original
 * `replyTo*` metadata for visual context.
 */
export interface ReplyTreeNode<T> {
  readonly item: T;
  readonly children: readonly ReplyTreeNode<T>[];
}

export function buildReplyTree<T>(
  items: readonly T[],
  getId: (item: T) => string,
  getParentId: (item: T) => string | null | undefined,
): readonly ReplyTreeNode<T>[] {
  const byId = new Map<string, T>();
  for (const item of items) {
    byId.set(getId(item), item);
  }

  const childrenByParent = new Map<string, T[]>();
  const roots: T[] = [];

  for (const item of items) {
    const id = getId(item);
    const parentId = getParentId(item) ?? null;
    if (parentId !== null && parentId !== id && byId.has(parentId)) {
      const bucket = childrenByParent.get(parentId);
      if (bucket) bucket.push(item);
      else childrenByParent.set(parentId, [item]);
    } else {
      roots.push(item);
    }
  }

  const visited = new Set<string>();
  const attach = (item: T): ReplyTreeNode<T> => {
    const id = getId(item);
    visited.add(id);
    const rawChildren = childrenByParent.get(id) ?? [];
    const children: ReplyTreeNode<T>[] = [];
    for (const child of rawChildren) {
      const childId = getId(child);
      if (visited.has(childId)) continue;
      children.push(attach(child));
    }
    return { item, children };
  };

  const forest = roots.filter((root) => !visited.has(getId(root))).map(attach);

  // If a cycle ever isolated items from roots, preserve them at the end rather than dropping them.
  for (const item of items) {
    if (!visited.has(getId(item))) {
      forest.push(attach(item));
    }
  }

  return forest;
}
