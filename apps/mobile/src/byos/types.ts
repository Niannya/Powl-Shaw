import type { Rows } from "../storage/schema";

export const tables = [
  "local_books",
  "shelves",
  "shelf_books",
  "preferences",
  "reading_progress",
  "reading_sessions",
  "marks",
] as const;
export type PersonalTable = (typeof tables)[number];
export type PersonalRow = Rows[PersonalTable];
export type Key = Record<string, string>;
export type Operation = {
  operation_id: string;
  vault_id: string;
  scope_key: "device";
  table: PersonalTable;
  generation: number;
  base_revision: number;
  /** Digests of the exact memo versions this edit supersedes. */
  parents?: string[];
} & ({ op: "put"; row: PersonalRow } | { op: "delete"; row: Key });
export const resolutions = {
  keep_both: "两版都保留",
  keep_local: "保留本机",
  keep_cloud: "保留云端",
} as const;
export type Resolution = keyof typeof resolutions;
export type Provider = Rows["byos_accounts"]["provider"];
export type Bytes = Uint8Array<ArrayBuffer>;
export const CHUNK = 5 * 1024 * 1024;
export class CloudConflict extends Error {}
export interface UploadSession {
  status(): Promise<number>;
  send(offset: number, data: Bytes): Promise<number>;
}
export interface CloudTransport {
  list(prefix: string): Promise<string[]>;
  read(
    path: string,
    start?: number,
    endExclusive?: number,
  ): Promise<{ bytes: Uint8Array; etag: string } | null>;
  /** Create only. The sole permitted replacement is a head with a matching ETag. */
  write(path: string, bytes: Bytes, match?: string): Promise<void>;
  begin(path: string, size: number): Promise<UploadSession>;
}
