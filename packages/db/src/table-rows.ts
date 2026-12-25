import type { TableRows as ContractRows } from "@powlshaw/contracts";
import type * as schema from "./schema";
import type { TableName } from "./table-names";

type SnakeCase<Key extends string> = Key extends `${infer Head}${infer Tail}`
  ? `${Head extends Uppercase<Head> ? "_" : ""}${Lowercase<Head>}${SnakeCase<Tail>}`
  : Key;
type DatabaseRow<Row> = {
  [K in keyof Row as K extends string ? SnakeCase<K> : never]: Row[K];
};

export interface TableRows extends ContractRows {
  sessions: ContractRows["sessions"] & {
    session_kind: "web" | "device";
    parent_session_id: string | null;
  };
  reading_books: ContractRows["reading_books"] & { content_revision: number };
  reading_chapters: ContractRows["reading_chapters"] & { shared_bubble_count: number };
  mobile_streams: DatabaseRow<typeof schema.mobileStreams.$inferSelect>;
  mobile_changes: DatabaseRow<typeof schema.mobileChanges.$inferSelect>;
  mobile_circle_feed: DatabaseRow<typeof schema.mobileCircleFeed.$inferSelect>;
  mobile_mutation_receipts: DatabaseRow<typeof schema.mobileMutationReceipts.$inferSelect>;
  mobile_session_codes: DatabaseRow<typeof schema.mobileSessionCodes.$inferSelect>;
  circle_book_lists: DatabaseRow<typeof schema.circleBookLists.$inferSelect>;
  circle_book_list_items: DatabaseRow<typeof schema.circleBookListItems.$inferSelect>;
  local_reading_shares: DatabaseRow<typeof schema.localReadingShares.$inferSelect>;
  local_reading_excerpts: DatabaseRow<typeof schema.localReadingExcerpts.$inferSelect>;
  local_excerpt_replies: DatabaseRow<typeof schema.localExcerptReplies.$inferSelect>;
  local_excerpt_reactions: DatabaseRow<typeof schema.localExcerptReactions.$inferSelect>;
  reading_time_days: DatabaseRow<typeof schema.readingTimeDays.$inferSelect>;
}

export type TableRow<Name extends TableName> = TableRows[Name];
