-- powlshaw:atomic
-- Keep _s_ as a distinct unicode61 term, including databases that already ran 0001.
ALTER TABLE search_documents_fts RENAME TO search_documents_fts_before_sentinel;
--> statement-breakpoint
CREATE VIRTUAL TABLE search_documents_fts USING fts5(
  title_seg_tokens,
  title_bigram_tokens,
  body_seg_tokens,
  body_bigram_tokens,
  tokenize = 'unicode61 tokenchars ''_'''
);
--> statement-breakpoint
INSERT INTO search_documents_fts (
  rowid, title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens
)
SELECT rowid, title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens
FROM search_documents_fts_before_sentinel;
--> statement-breakpoint
DROP TABLE search_documents_fts_before_sentinel;
