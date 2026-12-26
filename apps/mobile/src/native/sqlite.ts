import { Capacitor, registerPlugin, WebPlugin } from "@capacitor/core";

export type Partition = { partition: "personal" } | { partition: "account"; scope: string };
export interface DatabaseHandle {
  handle: string;
}
export type SqlValue = string | number | null;
export interface Statement extends DatabaseHandle {
  sql: string;
  params?: readonly SqlValue[];
}
export interface Checkpoint {
  busy: number;
  log: number;
  checkpointed: number;
}
export interface FtsProbe {
  passed: boolean;
  error?: string;
  sqliteVersion?: string;
  versionOk?: boolean;
  journalMode?: string;
  foreignKeys?: boolean;
  secureDelete?: boolean;
  fts5SecureDelete?: boolean;
  sentinel?: string;
  beforeRows?: number;
  residualRows?: number;
  checkpoint?: Checkpoint;
  cleaned?: boolean;
}
export interface SqlitePlugin {
  openPartition(options: Partition & { bookId?: string }): Promise<DatabaseHandle>;
  execute(statement: Statement): Promise<void>;
  query(statement: Statement): Promise<{ rows: Record<string, SqlValue>[] }>;
  closePartition(options: DatabaseHandle): Promise<void>;
  checkpointTruncate(options: DatabaseHandle): Promise<Checkpoint>;
  writePartitionFile(options: Partition & { path: string; text: string }): Promise<void>;
  readPartitionFile(options: Partition & { path: string }): Promise<{ text: string }>;
  deletePartitionFile(options: Partition & { path: string }): Promise<void>;
  runFts5SecureDeleteSelfTest(): Promise<FtsProbe>;
}

class BrowserSqlite extends WebPlugin implements SqlitePlugin {
  private unavailableDatabase(): Promise<never> {
    return Promise.reject(this.unavailable("SQLite requires the native app"));
  }
  openPartition = () => this.unavailableDatabase();
  execute = () => this.unavailableDatabase();
  query = () => this.unavailableDatabase();
  closePartition = () => this.unavailableDatabase();
  checkpointTruncate = () => this.unavailableDatabase();
  writePartitionFile = () => this.unavailableDatabase();
  readPartitionFile = () => this.unavailableDatabase();
  deletePartitionFile = () => this.unavailableDatabase();
  async runFts5SecureDeleteSelfTest() {
    return { passed: false, error: "native-unavailable" };
  }
}

export const PowlShawSqlite = registerPlugin<SqlitePlugin>("PowlShawSqlite", {
  web: () => new BrowserSqlite(),
});
export const hasNativeSqlite = () =>
  Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("PowlShawSqlite");
