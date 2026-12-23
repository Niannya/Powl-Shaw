export interface JumpStep<T> {
  readonly locator: T;
  readonly chapter: string;
  readonly excerpt: string;
  readonly pageLabel: string;
}

/** One instance per reader session. Clear on book change, sign-out or access loss. */
export class JumpHistory<T> {
  private readonly steps: JumpStep<T>[] = [];
  get size() {
    return this.steps.length;
  }
  push(step: JumpStep<T>) {
    const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
      step.excerpt,
    );
    let count = 0,
      excerpt = "";
    for (const { segment } of segments) {
      if (count++ === 18) break;
      excerpt += segment;
    }
    this.steps.push({ ...step, excerpt });
    if (this.size > 20) this.steps.shift();
  }
  pop() {
    return this.steps.pop();
  }
  memorySlip() {
    return this.steps.slice(-3).reverse();
  }
  clear() {
    this.steps.length = 0;
  }
}
