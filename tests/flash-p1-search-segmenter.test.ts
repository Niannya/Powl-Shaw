import { describe, expect, it } from "vitest";
import { createMemoryDatabase } from "../packages/db/src/client";
import { ensureFtsTable, upsertFtsRow } from "../packages/db/src/fts";
import {
  SENTENCE_SENTINEL,
  buildMatchQuery,
  buildSegmentedColumns,
  quoteFtsToken,
  segmentWords,
  splitSentences,
} from "../apps/web/src/lib/server/search-segmenter";

describe("search segmenter — word tokens", () => {
  it("segments Chinese into ordered word tokens", () => {
    expect(segmentWords("破晓之前，长夜未眠")).toEqual(["破晓", "之前", "长夜", "未眠"]);
  });

  it("re-pairs single CJK characters split by the segmenter", () => {
    expect(segmentWords("长夜未眠")).toEqual(["长夜", "未眠"]);
  });

  it("normalizes width and lowercases latin text", () => {
    expect(segmentWords("ＰＯＷＬ HeLLo")).toEqual(["powl", "hello"]);
  });

  it("drops whitespace and punctuation-only parts", () => {
    expect(segmentWords("  ，。！ ")).toEqual([]);
  });

  it("splits sentences on Chinese and latin terminators plus newlines", () => {
    expect(splitSentences("甲。乙！丙?丁;戊\n己")).toEqual(["甲", "乙", "丙", "丁", "戊", "己"]);
  });
});

describe("search segmenter — dual columns with _s_ sentinel", () => {
  it("keeps word order and marks sentence boundaries", () => {
    const columns = buildSegmentedColumns("破晓之前。长夜未眠。");
    expect(columns.segTokens).toBe(`破晓 之前 ${SENTENCE_SENTINEL} 长夜 未眠`);
  });

  it("builds bigrams inside a sentence only", () => {
    expect(buildSegmentedColumns("破晓。长夜").bigramTokens).toBe(`破晓 ${SENTENCE_SENTINEL} 长夜`);
  });

  it("never emits a bigram that spans two sentences", () => {
    expect(buildSegmentedColumns("破晓。长夜").bigramTokens).not.toContain("晓长");
  });

  it("emits a lone character for one-character sentences", () => {
    expect(buildSegmentedColumns("甲。乙").bigramTokens).toBe(`甲 ${SENTENCE_SENTINEL} 乙`);
  });

  it("marks punctuation and space gaps inside a sentence with the sentinel", () => {
    expect(buildSegmentedColumns("你好，世界").bigramTokens).toBe(`你好 ${SENTENCE_SENTINEL} 世界`);
    expect(buildSegmentedColumns("你好 世界").bigramTokens).toBe(`你好 ${SENTENCE_SENTINEL} 世界`);
  });

  it("returns empty columns for blank input", () => {
    expect(buildSegmentedColumns("   ")).toEqual({ segTokens: "", bigramTokens: "" });
  });
});

describe("search segmenter — FTS5 escaping", () => {
  it("doubles embedded quotes inside an FTS literal", () => {
    expect(quoteFtsToken('a"b')).toBe('"a""b"');
  });

  it("builds an OR query from deduplicated tokens", () => {
    expect(buildMatchQuery("破晓 长夜 破晓")).toBe('"破晓" OR "长夜"');
  });

  it("neutralizes FTS operator injection", () => {
    const query = buildMatchQuery('破晓" OR "长夜');
    expect(query).toBe('"破晓" OR "or" OR "长夜"');
  });

  it("returns an empty literal when nothing tokenizes", () => {
    expect(buildMatchQuery("，。！")).toBe('""');
  });
});

describe("search segmenter — FTS5 cross-sentence behavior", () => {
  it("finds the sentence-local bigram but not a spanning one", async () => {
    const handle = await createMemoryDatabase();
    try {
      await ensureFtsTable(handle.db);
      const columns = buildSegmentedColumns("破晓。长夜");
      await upsertFtsRow(handle.db, {
        rowid: 1,
        titleSegTokens: columns.segTokens,
        titleBigramTokens: columns.bigramTokens,
        bodySegTokens: "",
        bodyBigramTokens: columns.bigramTokens,
      });

      const local = await handle.client.execute(
        `SELECT rowid FROM search_documents_fts WHERE search_documents_fts MATCH '"破晓"'`,
      );
      expect(local.rows.map((row) => Number(row["rowid"]))).toEqual([1]);

      const spanning = await handle.client.execute(
        `SELECT rowid FROM search_documents_fts WHERE search_documents_fts MATCH '"晓长"'`,
      );
      expect(spanning.rows).toHaveLength(0);

      const both = await handle.client.execute(
        `SELECT rowid FROM search_documents_fts WHERE search_documents_fts MATCH '"破晓" AND "长夜"'`,
      );
      expect(both.rows.map((row) => Number(row["rowid"]))).toEqual([1]);
    } finally {
      handle.client.close();
    }
  });

  it("does not match a pseudo-bigram across punctuation inside one sentence", async () => {
    const handle = await createMemoryDatabase();
    try {
      await ensureFtsTable(handle.db);
      const columns = buildSegmentedColumns("你好，世界");
      await upsertFtsRow(handle.db, {
        rowid: 1,
        titleSegTokens: columns.segTokens,
        titleBigramTokens: columns.bigramTokens,
        bodySegTokens: columns.segTokens,
        bodyBigramTokens: columns.bigramTokens,
      });

      const pseudo = await handle.client.execute(
        `SELECT rowid FROM search_documents_fts WHERE search_documents_fts MATCH '"好世"'`,
      );
      expect(pseudo.rows).toHaveLength(0);

      const real = await handle.client.execute(
        `SELECT rowid FROM search_documents_fts WHERE search_documents_fts MATCH '"世界"'`,
      );
      expect(real.rows.map((row) => Number(row["rowid"]))).toEqual([1]);

      const phrase = await handle.client.execute(
        `SELECT rowid FROM search_documents_fts WHERE search_documents_fts MATCH '"你好 世界"'`,
      );
      expect(phrase.rows.map((row) => Number(row["rowid"]))).toEqual([1]);
    } finally {
      handle.client.close();
    }
  });
});
