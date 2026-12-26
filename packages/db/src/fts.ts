import { sql } from "drizzle-orm";
import type { PowlshawDatabase } from "./client";

export const SEARCH_DOCUMENTS_FTS = "search_documents_fts";

/**
 * 01 §5.5 — dual-column preserving FTS5 table. Title/body each carry an
 * Intl.Segmenter token column and a non-deduplicated CJK bigram column.
 */
export const CREATE_SEARCH_DOCUMENTS_FTS_SQL = `CREATE VIRTUAL TABLE IF NOT EXISTS search_documents_fts USING fts5(
  title_seg_tokens,
  title_bigram_tokens,
  body_seg_tokens,
  body_bigram_tokens,
  tokenize = 'unicode61 tokenchars ''_'''
)`;

export async function ensureFtsTable(db: PowlshawDatabase): Promise<void> {
  await db.run(sql.raw(CREATE_SEARCH_DOCUMENTS_FTS_SQL));
}

export interface SearchDocumentWrite {
  rowid: number;
  titleSegTokens: string;
  titleBigramTokens: string;
  bodySegTokens: string;
  bodyBigramTokens: string;
}

export async function upsertFtsRow(db: PowlshawDatabase, row: SearchDocumentWrite): Promise<void> {
  await db.run(sql`DELETE FROM search_documents_fts WHERE rowid = ${row.rowid}`);
  await db.run(
    sql`INSERT INTO search_documents_fts(rowid, title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens)
        VALUES (${row.rowid}, ${row.titleSegTokens}, ${row.titleBigramTokens}, ${row.bodySegTokens}, ${row.bodyBigramTokens})`,
  );
}

export async function deleteFtsRow(db: PowlshawDatabase, rowid: number): Promise<void> {
  await db.run(sql`DELETE FROM search_documents_fts WHERE rowid = ${rowid}`);
}
