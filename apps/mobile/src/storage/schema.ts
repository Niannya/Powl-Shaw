import type { SqlValue } from "../native/sqlite";

export type ScopeKey = "device" | `acct:${string}`;

// A column's SQL, read type and insert optionality live together.
interface Column<T extends SqlValue = SqlValue, Optional extends boolean = boolean> {
  sql: string;
  optional: Optional;
  readonly valueType?: T;
}
function required<T extends SqlValue>(sql: string): Column<T, false> {
  return { sql: sql + " NOT NULL", optional: false };
}
function optional<T extends SqlValue>(sql: string): Column<T, true> {
  return { sql, optional: true };
}
const text = required<string>("TEXT"),
  integer = required<number>("INTEGER");
const str = optional<string | null>("TEXT"),
  num = optional<number | null>("INTEGER");
const scope_key = optional<ScopeKey>("TEXT NOT NULL");
const revision = optional<number>("INTEGER NOT NULL DEFAULT 1");
const zero = optional<number>("INTEGER NOT NULL DEFAULT 0");
const array = optional<string>("TEXT NOT NULL DEFAULT '[]'");
const book = required<string>("TEXT REFERENCES local_books(id) ON DELETE CASCADE");
const link = optional<string | null>("TEXT REFERENCES local_books(id) ON DELETE SET NULL");
const flag = (key: string) => optional<0 | 1>(`INTEGER NOT NULL DEFAULT 0 CHECK(${key} IN (0,1))`);
function choice<const T extends string>(key: string, ...values: T[]) {
  return required<T>(`TEXT CHECK(${key} IN ('${values.join("','")}'))`);
}
const work = { canonical_work_slug: str, canonical_chapter_slug: str };
const channel = choice("channel", "powlshaw", "byos");
export const columns = {
  local_books: {
    id: text,
    scope_key,
    source_kind: choice(
      "source_kind",
      "local",
      "personal_cloud",
      "reading_book",
      "site_work",
      "site_anthology",
    ),
    remote_ref: str,
    edition_id: str,
    stable_identity: text,
    title: text,
    author: str,
    format: text,
    txt_encoding: str,
    content_revision: revision,
    availability: optional<string>("TEXT NOT NULL DEFAULT 'ready'"),
    local_file_released: flag("local_file_released"),
    created_at: integer,
    last_opened_at: num,
  },
  assets: {
    id: text,
    book_id: book,
    scope_key,
    ...work,
    kind: choice(
      "kind",
      "source_book",
      "cover",
      "manifest",
      "chapter_html",
      "illustration",
      "custom_font",
    ),
    relative_path: text,
    size: integer,
    digest: text,
    mime: text,
    revision,
    state: text,
  },
  spine_items: {
    id: text,
    book_id: book,
    ordinal: integer,
    kind: choice("kind", "chapter", "comic_page"),
    ...work,
    round_event_slug: str,
    track_slug: str,
    title: str,
    href: text,
    asset_id: optional<string | null>("TEXT REFERENCES assets(id) ON DELETE SET NULL"),
    byte_start: num,
    byte_end: num,
    width: num,
    height: num,
    placement: str,
    slot_delta: zero,
    content_revision: revision,
    fts_rowid: integer,
  },
  shelves: { id: text, scope_key, name: text, sort_order: integer, created_at: integer },
  shelf_books: {
    shelf_id: required<string>("TEXT REFERENCES shelves(id) ON DELETE CASCADE"),
    book_id: book,
    sort_order: integer,
    pinned_at: num,
  },
  preferences: {
    scope_key,
    target_kind: choice("target_kind", "global", "format", "book"),
    target_id: text,
    key: text,
    value_json: text,
    revision,
  },
  reading_progress: {
    book_id: book,
    current_locator: str,
    furthest_locator: str,
    completed_json: array,
    reading_round: revision,
    updated_at: integer,
  },
  reading_sessions: {
    id: text,
    book_id: link,
    scope_key,
    started_at: integer,
    ended_at: integer,
    active_spans_json: text,
    credited_seconds: integer,
    sync_state: text,
  },
  marks: {
    id: text,
    book_id: link,
    scope_key,
    ...work,
    kind: choice("kind", "highlight", "note", "bookmark", "book_note", "draft_quote"),
    pinned: flag("pinned"),
    anchor_state: optional<"anchored" | "needs_relocation" | "detached">(
      "TEXT NOT NULL DEFAULT 'anchored' CHECK(anchor_state IN ('anchored','needs_relocation','detached'))",
    ),
    locator_json: str,
    quote: str,
    note: str,
    color: str,
    style: str,
    tags_json: array,
    round: revision,
    revision,
    state: optional<string>("TEXT NOT NULL DEFAULT 'active'"),
    updated_at: integer,
  },
  drafts: {
    id: text,
    scope_key,
    book_id: link,
    canonical_work_slug: str,
    kind: choice("kind", "reading_essay", "salon_note", "legacy_studio", "legacy_review"),
    title: str,
    body_json: text,
    remote_ref: str,
    updated_at: integer,
  },
  remote_cache: {
    scope_key,
    kind: text,
    remote_ref: text,
    root_ref: str,
    revision,
    payload_json: text,
    expires_at: num,
    validated_at: num,
  },
  publications: {
    id: text,
    scope_key,
    book_ref: text,
    mark_ref: str,
    kind: choice("kind", "book_policy", "excerpt"),
    policy_mask: zero,
    remote_ref: str,
    expected_revision: num,
    state: text,
  },
  byos_accounts: {
    id: text,
    provider: choice("provider", "gdrive", "onedrive"),
    account_ref: text,
    vault_id: text,
    credential_ref: text,
    active: flag("active"),
    state: text,
  },
  byos_devices: {
    vault_id: text,
    device_id: text,
    writer_epoch: integer,
    next_seq: integer,
    acknowledged_heads_json: text,
    last_seen_at: integer,
  },
  sync_outbox: {
    operation_id: text,
    channel,
    scope_key,
    root_ref: text,
    entity_ref: text,
    op: text,
    payload_json: text,
    expected_revision: num,
    state: text,
    retry_at: num,
  },
  applied_operations: { channel, scope_key, operation_id: text, digest: text, applied_at: integer },
  sync_cursors: {
    channel,
    scope_key,
    stream_ref: text,
    epoch: integer,
    seq: integer,
    checkpoint_json: str,
  },
  sync_conflicts: {
    id: text,
    scope_key,
    entity_ref: text,
    base_revision: num,
    local_version_json: text,
    remote_version_json: text,
    state: text,
    created_at: integer,
  },
  byos_tombstones: {
    vault_id: text,
    entity_ref: text,
    generation: integer,
    operation_id: text,
    deleted_at: integer,
    deletion_flags: integer,
  },
  jobs: {
    id: text,
    scope_key,
    kind: choice(
      "kind",
      "import",
      "migrate",
      "byos_transfer",
      "purge_book",
      "purge_work_ref",
      "build_fts",
    ),
    root_ref: text,
    generation: integer,
    phase: text,
    checkpoint_json: str,
    retry_at: num,
  },
} satisfies Record<string, Record<string, Column>>;

type Schema = typeof columns;
export type Table = keyof Schema;
export type Rows = {
  [K in Table]: { [P in keyof Schema[K]]: Schema[K][P] extends Column<infer T> ? T : never };
};
type OptionalKeys<K extends Table> = {
  [P in keyof Schema[K]]: Schema[K][P] extends Column<SqlValue, true> ? P : never;
}[keyof Schema[K]];
export type Input<K extends Table> = Omit<Rows[K], OptionalKeys<K>> &
  Partial<Pick<Rows[K], OptionalKeys<K>>>;

export const keys = {
  local_books: ["id"],
  assets: ["id"],
  spine_items: ["id"],
  shelves: ["id"],
  shelf_books: ["shelf_id", "book_id"],
  preferences: ["scope_key", "target_kind", "target_id", "key"],
  reading_progress: ["book_id"],
  reading_sessions: ["id"],
  marks: ["id"],
  drafts: ["id"],
  remote_cache: ["scope_key", "kind", "remote_ref"],
  publications: ["id"],
  byos_accounts: ["id"],
  byos_devices: ["vault_id", "device_id"],
  sync_outbox: ["operation_id"],
  applied_operations: ["channel", "scope_key", "operation_id"],
  sync_cursors: ["channel", "scope_key", "stream_ref"],
  sync_conflicts: ["id"],
  byos_tombstones: ["vault_id", "entity_ref", "generation"],
  jobs: ["id"],
} satisfies { [K in Table]: Array<keyof Rows[K]> };

export function schemaStatements(scope: ScopeKey) {
  if (scope !== "device" && !/^acct:[a-zA-Z0-9_-]{1,128}$/.test(scope))
    throw Error("Invalid scope");
  return [
    ...(Object.keys(columns) as Table[]).map((table) => {
      const fields = Object.entries(columns[table]).map(
        ([name, def]) =>
          name + " " + def.sql + (name === "scope_key" ? ` CHECK(scope_key = '${scope}')` : ""),
      );
      fields.push(`PRIMARY KEY (${keys[table].join(",")})`);
      if (table === "local_books")
        fields.push(
          `CHECK(source_kind ${scope === "device" ? "IN" : "NOT IN"} ('local','personal_cloud'))`,
        );
      if (table === "spine_items")
        fields.push("UNIQUE(book_id,fts_rowid)", "UNIQUE(book_id,ordinal)");
      if ("channel" in columns[table] && scope !== "device")
        fields.push("CHECK(channel <> 'byos')");
      return `CREATE TABLE IF NOT EXISTS ${table} (${fields.join(", ")}) STRICT`;
    }),
    "CREATE INDEX IF NOT EXISTS idx_spine_work_ref ON spine_items(canonical_work_slug, canonical_chapter_slug)",
    "CREATE INDEX IF NOT EXISTS idx_marks_work ON marks(scope_key, canonical_work_slug)",
    "CREATE INDEX IF NOT EXISTS idx_marks_pinned ON marks(book_id, updated_at DESC) WHERE pinned = 1",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_byos_single_active ON byos_accounts(active) WHERE active = 1",
  ];
}
