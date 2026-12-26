export interface TextRun {
  text: string;
  changed: boolean;
}

function words(text: string): string[] {
  if (typeof Intl.Segmenter === "function") {
    return Array.from(
      new Intl.Segmenter("zh-CN", { granularity: "word" }).segment(text),
      (part) => part.segment,
    );
  }
  return text.match(/\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{N}])+|\s+|./gu) ?? [];
}

function runs(tokens: string[], unchanged: Set<number>) {
  const result: TextRun[] = [];
  tokens.forEach((text, i) => {
    const changed = !unchanged.has(i);
    const previous = result.at(-1);
    if (previous && previous.changed === changed) previous.text += text;
    else result.push({ text, changed });
  });
  return result;
}

// LCS over words and punctuation keeps the original spacing on each side.
export function wordDiff(local: string, remote: string) {
  const a = words(local),
    b = words(remote);
  const left = new Set<number>(),
    right = new Set<number>();
  function match(x: number, y: number) {
    left.add(x);
    right.add(y);
  }
  let start = 0,
    endA = a.length,
    endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) {
    match(start, start);
    start++;
  }
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) match(--endA, --endB);
  const height = endA - start,
    width = endB - start;
  if (height && width && height * width <= 1_000_000) {
    const stride = width + 1;
    const lengths = new Uint32Array((height + 1) * stride);
    for (let i = height - 1; i >= 0; i--) {
      for (let j = width - 1; j >= 0; j--) {
        const k = i * stride + j;
        lengths[k] =
          a[start + i] === b[start + j]
            ? 1 + lengths[k + stride + 1]!
            : Math.max(lengths[k + stride]!, lengths[k + 1]!);
      }
    }
    let i = 0,
      j = 0;
    while (i < height && j < width) {
      const k = i * stride + j;
      if (a[start + i] === b[start + j]) match(start + i++, start + j++);
      else if (lengths[k + stride]! >= lengths[k + 1]!) i++;
      else j++;
    }
  } else if (height && width) {
    // Avoid a quadratic allocation for very long passages. Match each word
    // to its next occurrence without crossing an earlier pair.
    const positions = new Map<string, number[]>();
    for (let j = endB - 1; j >= start; j--) {
      const word = b[j]!;
      const list = positions.get(word) ?? [];
      list.push(j);
      positions.set(word, list);
    }
    let next = start;
    for (let i = start; i < endA; i++) {
      const list = positions.get(a[i]!);
      if (!list) continue;
      while (list.length && list.at(-1)! < next) list.pop();
      if (list.length) {
        const j = list.pop()!;
        match(i, j);
        next = j + 1;
      }
    }
  }
  return { local: runs(a, left), remote: runs(b, right) };
}
