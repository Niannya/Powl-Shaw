import { TABLE_NAMES as CONTRACT_TABLE_NAMES } from "../../contracts/src/entities/table-names.ts";

export const MOBILE_TABLE_NAMES = Object.freeze([
  "mobile_streams",
  "mobile_changes",
  "mobile_circle_feed",
  "mobile_mutation_receipts",
  "mobile_session_codes",
  "local_reading_shares",
  "local_reading_excerpts",
  "local_excerpt_replies",
  "local_excerpt_reactions",
  "reading_time_days",
  "circle_book_lists",
  "circle_book_list_items",
] as const);

// Keep a single entry per table as the shared contracts adopt the mobile schema.
export const TABLE_NAMES = Object.freeze([
  ...new Set([...CONTRACT_TABLE_NAMES, ...MOBILE_TABLE_NAMES]),
]);
export type TableName = (typeof TABLE_NAMES)[number];
