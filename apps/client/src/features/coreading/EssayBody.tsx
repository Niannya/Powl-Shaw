export type EssayBlock = { kind: "quote" | "paragraph"; text: string };

function normalizeText(value: string) {
  return value.replace(/\r\n?/g, "\n");
}

/** Parse legacy plain text using the same line markers as the composer. */
export function parseEssayBlocks(body: string, independentQuote = ""): EssayBlock[] {
  const blocks: EssayBlock[] = [];
  const quote = normalizeText(independentQuote).trim();
  if (quote) blocks.push({ kind: "quote", text: quote });

  let kind: EssayBlock["kind"] | null = null;
  let lines: string[] = [];
  let pendingBlankLines = 0;
  const flush = () => {
    if (kind && lines.length) blocks.push({ kind, text: lines.join("\n") });
    kind = null;
    lines = [];
  };

  for (const line of normalizeText(body).split("\n")) {
    if (!line.trim()) {
      if (lines.length) pendingBlankLines++;
      continue;
    }
    const isQuote = /^\s*[>＞]/.test(line);
    const nextKind = isQuote ? "quote" : "paragraph";
    if (kind && kind !== nextKind) {
      // The composer serializes adjacent blocks with a blank separator. It is
      // a block boundary, not an additional newline in the quoted text.
      flush();
      pendingBlankLines = 0;
    } else if (pendingBlankLines) {
      lines.push(...Array.from({ length: pendingBlankLines }, () => ""));
      pendingBlankLines = 0;
    }
    kind = nextKind;
    lines.push(isQuote ? line.replace(/^\s*[>＞]\s?/, "") : line);
  }
  flush();
  return blocks;
}

function mergeAdjacentQuotes(blocks: readonly EssayBlock[]) {
  const merged: EssayBlock[] = [];
  for (const block of blocks) {
    const previous = merged.at(-1);
    if (block.kind === "quote" && previous?.kind === "quote") {
      previous.text += `\n${block.text}`;
    } else {
      merged.push({ ...block });
    }
  }
  return merged;
}

export function EssayBody({
  blocks,
  className = "",
}: {
  blocks: readonly EssayBlock[];
  className?: string;
}) {
  const grouped = mergeAdjacentQuotes(blocks);
  return (
    <div className={`ps-prose text-base leading-[1.95] ${className}`}>
      {grouped.map((block, index) =>
        block.kind === "quote" ? (
          <blockquote
            key={`${block.kind}-${index}`}
            className="mx-0 mb-5 border-l border-[var(--border-control)] pl-4 text-[var(--ink-secondary)]"
            style={{ fontFamily: '"Zhuque Fangsong", "Noto Serif SC", serif' }}
          >
            <span className="whitespace-pre-wrap">{block.text}</span>
          </blockquote>
        ) : (
          <p
            key={`${block.kind}-${index}`}
            className="mb-5 whitespace-pre-wrap"
            style={{ fontFamily: 'var(--font-reading, "Noto Serif SC", serif)' }}
          >
            {block.text}
          </p>
        ),
      )}
    </div>
  );
}
