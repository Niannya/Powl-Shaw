-- 01 §5.5 FTS5 dual-column preserving index (rowid aligned with search_documents)
CREATE VIRTUAL TABLE `search_documents_fts` USING fts5(
  `title_seg_tokens`,
  `title_bigram_tokens`,
  `body_seg_tokens`,
  `body_bigram_tokens`,
  tokenize = 'unicode61'
);
