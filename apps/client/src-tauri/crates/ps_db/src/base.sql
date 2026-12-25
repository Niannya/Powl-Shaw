CREATE TABLE IF NOT EXISTS local_books (
  id TEXT NOT NULL,
  scope_key TEXT NOT NULL DEFAULT '@scope' CHECK(scope_key = '@scope'),
  source_kind TEXT CHECK(source_kind IN ('local','personal_cloud','reading_book','site_work','site_anthology')) NOT NULL,
  remote_ref TEXT,
  edition_id TEXT,
  stable_identity TEXT NOT NULL,
  title TEXT NOT NULL,
  author TEXT,
  format TEXT NOT NULL,
  txt_encoding TEXT,
  content_revision INTEGER NOT NULL DEFAULT 1,
  availability TEXT NOT NULL DEFAULT 'ready',
  local_file_released INTEGER NOT NULL DEFAULT 0 CHECK(local_file_released IN (0,1)),
  created_at INTEGER NOT NULL,
  last_opened_at INTEGER,
  description TEXT,
  publisher TEXT,
  isbn TEXT,
  language TEXT,
  imported_at INTEGER NOT NULL DEFAULT 0,
  metadata_revision INTEGER NOT NULL DEFAULT 1,
  cover_asset_id TEXT,
  storage_mode TEXT NOT NULL DEFAULT 'copy' CHECK(storage_mode IN ('copy','link')),
  enrolled INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  file_size_bytes INTEGER NOT NULL DEFAULT 0,
  slug TEXT,
  PRIMARY KEY (id),
  CHECK(source_kind @in IN ('local','personal_cloud'))
) STRICT;

CREATE TABLE IF NOT EXISTS assets (
  id TEXT NOT NULL,
  book_id TEXT REFERENCES local_books(id) ON DELETE CASCADE NOT NULL,
  scope_key TEXT NOT NULL DEFAULT '@scope' CHECK(scope_key = '@scope'),
  canonical_work_slug TEXT,
  canonical_chapter_slug TEXT,
  kind TEXT CHECK(kind IN ('source_book','cover','manifest','chapter_html','illustration','custom_font')) NOT NULL,
  relative_path TEXT NOT NULL,
  size INTEGER NOT NULL,
  digest TEXT NOT NULL,
  mime TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL,
  origin TEXT,
  width INTEGER,
  height INTEGER,
  source_digest TEXT,
  last_accessed_at INTEGER,
  PRIMARY KEY (id)
) STRICT;

CREATE TABLE IF NOT EXISTS spine_items (
  id TEXT NOT NULL,
  book_id TEXT REFERENCES local_books(id) ON DELETE CASCADE NOT NULL,
  ordinal INTEGER NOT NULL,
  kind TEXT CHECK(kind IN ('chapter','comic_page')) NOT NULL,
  canonical_work_slug TEXT,
  canonical_chapter_slug TEXT,
  round_event_slug TEXT,
  track_slug TEXT,
  title TEXT,
  href TEXT NOT NULL,
  asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
  byte_start INTEGER,
  byte_end INTEGER,
  width INTEGER,
  height INTEGER,
  placement TEXT,
  slot_delta INTEGER NOT NULL DEFAULT 0,
  content_revision INTEGER NOT NULL DEFAULT 1,
  fts_rowid INTEGER NOT NULL,
  stable_chapter_key TEXT,
  content_digest TEXT,
  locator_json TEXT,
  html TEXT,
  paragraphs_json TEXT,
  PRIMARY KEY (id),
  UNIQUE(book_id,fts_rowid),
  UNIQUE(book_id,ordinal)
) STRICT;

CREATE TABLE IF NOT EXISTS shelves (
  id TEXT NOT NULL,
  scope_key TEXT NOT NULL DEFAULT '@scope' CHECK(scope_key = '@scope'),
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER DEFAULT 0,
  deleted_at INTEGER,
  revision INTEGER DEFAULT 1,
  PRIMARY KEY (id)
) STRICT;

CREATE TABLE IF NOT EXISTS shelf_books (shelf_id TEXT REFERENCES shelves(id) ON DELETE CASCADE NOT NULL,
  book_id TEXT REFERENCES local_books(id) ON DELETE CASCADE NOT NULL,
  sort_order INTEGER NOT NULL,
  pinned_at INTEGER,
  updated_at INTEGER DEFAULT 0,
  deleted_at INTEGER,
  revision INTEGER DEFAULT 1,
  PRIMARY KEY (shelf_id,book_id)
) STRICT;

CREATE TABLE IF NOT EXISTS preferences (scope_key TEXT NOT NULL DEFAULT '@scope' CHECK(scope_key = '@scope'),
  target_kind TEXT CHECK(target_kind IN ('global','format','book')) NOT NULL,
  target_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (scope_key,target_kind,target_id,key)
) STRICT;

CREATE TABLE IF NOT EXISTS reading_progress (book_id TEXT REFERENCES local_books(id) ON DELETE CASCADE NOT NULL,
  current_locator TEXT,
  furthest_locator TEXT,
  completed_json TEXT NOT NULL DEFAULT '[]',
  reading_round INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  furthest_index INTEGER DEFAULT -1,
  furthest_offset INTEGER DEFAULT -1,
  PRIMARY KEY (book_id)
) STRICT;

CREATE TABLE IF NOT EXISTS reading_sessions (
  id TEXT NOT NULL,
  book_id TEXT REFERENCES local_books(id) ON DELETE SET NULL,
  scope_key TEXT NOT NULL DEFAULT '@scope' CHECK(scope_key = '@scope'),
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  active_spans_json TEXT NOT NULL,
  credited_seconds INTEGER NOT NULL,
  sync_state TEXT NOT NULL,
  PRIMARY KEY (id)
) STRICT;

CREATE TABLE IF NOT EXISTS marks (
  id TEXT NOT NULL,
  book_id TEXT REFERENCES local_books(id) ON DELETE SET NULL,
  scope_key TEXT NOT NULL DEFAULT '@scope' CHECK(scope_key = '@scope'),
  canonical_work_slug TEXT,
  canonical_chapter_slug TEXT,
  kind TEXT CHECK(kind IN ('highlight','note','bookmark','book_note','draft_quote')) NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
  anchor_state TEXT NOT NULL DEFAULT 'anchored' CHECK(anchor_state IN ('anchored','needs_relocation','detached')),
  locator_json TEXT,
  quote TEXT,
  note TEXT,
  color TEXT,
  style TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  round INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT 'active',
  updated_at INTEGER NOT NULL,
  detached_at INTEGER,
  origin_label TEXT,
  owned INTEGER NOT NULL DEFAULT 1,
  visibility TEXT NOT NULL DEFAULT 'private_self',
  PRIMARY KEY (id)
) STRICT;

CREATE TABLE IF NOT EXISTS drafts (
  id TEXT NOT NULL,
  scope_key TEXT NOT NULL DEFAULT '@scope' CHECK(scope_key = '@scope'),
  book_id TEXT REFERENCES local_books(id) ON DELETE SET NULL,
  canonical_work_slug TEXT,
  kind TEXT CHECK(kind IN ('reading_essay','salon_note','legacy_studio','legacy_review')) NOT NULL,
  title TEXT,
  body_json TEXT NOT NULL,
  remote_ref TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (id)
) STRICT;

CREATE TABLE IF NOT EXISTS remote_cache (scope_key TEXT NOT NULL DEFAULT '@scope' CHECK(scope_key = '@scope'),
  kind TEXT NOT NULL,
  remote_ref TEXT NOT NULL,
  root_ref TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  payload_json TEXT NOT NULL,
  expires_at INTEGER,
  validated_at INTEGER,
  PRIMARY KEY (scope_key,kind,remote_ref)
) STRICT;

CREATE TABLE IF NOT EXISTS publications (
  id TEXT NOT NULL,
  scope_key TEXT NOT NULL DEFAULT '@scope' CHECK(scope_key = '@scope'),
  book_ref TEXT NOT NULL,
  mark_ref TEXT,
  kind TEXT CHECK(kind IN ('book_policy','excerpt')) NOT NULL,
  policy_mask INTEGER NOT NULL DEFAULT 0,
  remote_ref TEXT,
  expected_revision INTEGER,
  state TEXT NOT NULL,
  PRIMARY KEY (id)
) STRICT;

CREATE TABLE IF NOT EXISTS byos_accounts (
  id TEXT NOT NULL,
  provider TEXT CHECK(provider IN ('webdav','s3','gdrive','onedrive')) NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  account_ref TEXT NOT NULL,
  vault_id TEXT NOT NULL,
  credential_ref TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 0 CHECK(active IN (0,1)),
  state TEXT NOT NULL,
  PRIMARY KEY (id)
) STRICT;

CREATE TABLE IF NOT EXISTS byos_devices (vault_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  writer_epoch INTEGER NOT NULL,
  next_seq INTEGER NOT NULL,
  acknowledged_heads_json TEXT NOT NULL,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (vault_id,device_id)
) STRICT;

CREATE TABLE IF NOT EXISTS sync_outbox (operation_id TEXT NOT NULL,
  channel TEXT @channel CHECK(channel IN ('powlshaw','byos')) NOT NULL,
  scope_key TEXT NOT NULL DEFAULT '@scope' CHECK(scope_key = '@scope'),
  root_ref TEXT NOT NULL,
  entity_ref TEXT NOT NULL,
  op TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  expected_revision INTEGER,
  state TEXT NOT NULL,
  retry_at INTEGER,
  PRIMARY KEY (operation_id)
) STRICT;

CREATE TABLE IF NOT EXISTS applied_operations (channel TEXT @channel CHECK(channel IN ('powlshaw','byos')) NOT NULL,
  scope_key TEXT NOT NULL DEFAULT '@scope' CHECK(scope_key = '@scope'),
  operation_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  applied_at INTEGER NOT NULL,
  PRIMARY KEY (channel,scope_key,operation_id)
) STRICT;

CREATE TABLE IF NOT EXISTS sync_cursors (channel TEXT @channel CHECK(channel IN ('powlshaw','byos')) NOT NULL,
  scope_key TEXT NOT NULL DEFAULT '@scope' CHECK(scope_key = '@scope'),
  stream_ref TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  checkpoint_json TEXT,
  PRIMARY KEY (channel,scope_key,stream_ref)
) STRICT;

CREATE TABLE IF NOT EXISTS sync_conflicts (
  id TEXT NOT NULL,
  scope_key TEXT NOT NULL DEFAULT '@scope' CHECK(scope_key = '@scope'),
  entity_ref TEXT NOT NULL,
  base_revision INTEGER,
  local_version_json TEXT NOT NULL,
  remote_version_json TEXT NOT NULL,
  state TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (id)
) STRICT;

CREATE TABLE IF NOT EXISTS byos_tombstones (vault_id TEXT NOT NULL,
  entity_ref TEXT NOT NULL,
  generation INTEGER NOT NULL,
  operation_id TEXT NOT NULL,
  deleted_at INTEGER NOT NULL,
  deletion_flags INTEGER NOT NULL,
  PRIMARY KEY (vault_id,entity_ref,generation)
) STRICT;

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT NOT NULL,
  scope_key TEXT NOT NULL DEFAULT '@scope' CHECK(scope_key = '@scope'),
  kind TEXT CHECK(kind IN ('import','migrate','byos_transfer','purge_book','purge_work_ref','build_fts')) NOT NULL,
  root_ref TEXT NOT NULL,
  generation INTEGER NOT NULL,
  phase TEXT NOT NULL,
  checkpoint_json TEXT,
  retry_at INTEGER,
  PRIMARY KEY (id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_spine_work_ref ON spine_items(canonical_work_slug,
  canonical_chapter_slug);

CREATE INDEX IF NOT EXISTS idx_marks_work ON marks(scope_key,
  canonical_work_slug);

CREATE INDEX IF NOT EXISTS idx_marks_pinned ON marks(book_id,
  updated_at DESC) WHERE pinned = 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_byos_single_active ON byos_accounts(active) WHERE active = 1;
