import { desc } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { users } from "./identity";

/** 09 §5.1 bulletins */
export const bulletins = sqliteTable(
  "bulletins",
  {
    id: text("id").primaryKey(),
    bodyMd: text("body_md").notNull(),
    bodyHtml: text("body_html").notNull(),
    detailMarkdown: text("detail_markdown"),
    detailHtml: text("detail_html"),
    authorUserId: text("author_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    isPinned: integer("is_pinned").notNull().default(0),
    publishedAt: text("published_at").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("idx_bulletins_pinned_pub").on(desc(t.isPinned), desc(t.publishedAt))],
);
