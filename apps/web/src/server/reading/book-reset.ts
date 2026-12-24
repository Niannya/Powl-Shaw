import type { LibsqlClient } from "../db/index.ts";
type Reader = Pick<LibsqlClient, "execute">;

// Both calls share the chapter write transaction. Suppress per-row triggers until reset.
export async function beginBookReset(tx: Reader, bookId: string) {
  await tx.execute({
    sql: "UPDATE mobile_streams SET bulk=1 WHERE kind='book' AND scope_ref=?",
    args: [bookId],
  });
}

export async function finishBookReset(tx: Reader, bookId: string, now: string) {
  await tx.execute({
    sql: "UPDATE reading_books SET content_revision=content_revision+1 WHERE id=?",
    args: [bookId],
  });
  await tx.execute({
    sql: `UPDATE mobile_streams SET epoch=epoch+1,floor_seq=head_seq+1,bulk=0 WHERE kind='book' AND scope_ref=?`,
    args: [bookId],
  });
  await tx.execute({
    sql: `INSERT INTO mobile_changes(stream_id,seq,entity_kind,entity_ref,root_ref,op,created_at)
 SELECT id,head_seq+1,'book',scope_ref,scope_ref,'reset',? FROM mobile_streams WHERE kind='book' AND scope_ref=?`,
    args: [now, bookId],
  });
}
