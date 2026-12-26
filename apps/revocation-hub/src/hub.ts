import type { HibernatingSocket, HubState } from "./cloudflare-types";
import { decodeBooks, type RevocationEvent } from "./token";

declare const WebSocketPair: new () => { 0: WebSocket; 1: HibernatingSocket };

export interface RevisionStore {
  current(books: string[]): RevocationEvent[];
  advance(event: RevocationEvent): boolean;
}

type Peer = Pick<WebSocket, "send" | "close">;

function reconnect(peer: Peer) {
  try {
    peer.close(1011, "Reconnect to reconcile");
  } catch {
    // Already closed.
  }
}

function deliver(peer: Peer, message: string) {
  try {
    peer.send(message);
  } catch {
    // A stale socket must not block the remaining subscribers. Reconnect replays the stored state.
    reconnect(peer);
  }
}

export class RevocationHubCore {
  private readonly store: RevisionStore;
  constructor(store: RevisionStore) {
    this.store = store;
  }

  replay(peer: Peer, books: string[], cursors: number[]) {
    const known = new Map(books.map((ref, i) => [ref, cursors[i] ?? -1]));
    for (const event of this.store.current(books)) {
      const cursor = known.get(event.bookRef);
      if (cursor !== undefined && event.revision > cursor) deliver(peer, JSON.stringify(event));
    }
  }

  publish(event: RevocationEvent, subscribers: (ref: string) => Iterable<Peer>) {
    if (!this.store.advance(event)) return false;
    const message = JSON.stringify(event);
    for (const peer of subscribers(event.bookRef)) deliver(peer, message);
    return true;
  }
}

export class SqliteRevisions implements RevisionStore {
  private readonly sql: HubState["storage"]["sql"];
  constructor(sql: HubState["storage"]["sql"]) {
    this.sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS revisions (
      bookRef TEXT PRIMARY KEY, status TEXT NOT NULL, revision INTEGER NOT NULL
    ) WITHOUT ROWID`);
  }

  current(books: string[]) {
    const params = books.map(() => "?").join(",");
    return this.sql
      .exec<RevocationEvent>(
        `SELECT bookRef,status,revision FROM revisions WHERE bookRef IN (${params})`,
        ...books,
      )
      .toArray();
  }

  advance({ bookRef, status, revision }: RevocationEvent) {
    return (
      this.sql
        .exec(
          `INSERT INTO revisions(bookRef,status,revision) VALUES (?,?,?)
       ON CONFLICT(bookRef) DO UPDATE SET status=excluded.status, revision=excluded.revision
       WHERE excluded.revision > revisions.revision RETURNING revision`,
          bookRef,
          status,
          revision,
        )
        .toArray().length === 1
    );
  }
}

// A socket has at most 10 tags. For larger grants, 100 fixed-width fingerprints
// fit in a single 1600-byte hibernation attachment. Neither form contains identity.
async function fingerprint(ref: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(ref)),
  );
  return new Uint8Array(digest, 0, 16);
}
function tag(id: Uint8Array) {
  return btoa(String.fromCharCode(...id));
}
function contains(ids: Uint8Array, id: Uint8Array) {
  for (let offset = 0; offset < ids.length; offset += id.length) {
    if (id.every((byte, i) => ids[offset + i] === byte)) return true;
  }
  return false;
}

export class RevocationHub {
  private readonly state: HubState;
  private readonly core: RevocationHubCore;

  constructor(state: HubState) {
    this.state = state;
    this.core = new RevocationHubCore(new SqliteRevisions(state.storage.sql));
  }

  private *subscribers(id: Uint8Array) {
    yield* this.state.getWebSockets(tag(id));
    for (const socket of this.state.getWebSockets("batch")) {
      let matches: boolean;
      try {
        const ids = socket.deserializeAttachment();
        if (
          !(ids instanceof Uint8Array) ||
          !ids.length ||
          ids.length > 1600 ||
          ids.length % id.length
        ) {
          reconnect(socket);
          continue;
        }
        matches = contains(ids, id);
      } catch {
        reconnect(socket);
        continue;
      }
      if (matches) yield socket;
    }
  }

  // Only the bound Worker can reach this object. It constructs both internal requests.
  async fetch(request: Request) {
    if (request.method === "POST") {
      const event = (await request.json()) as RevocationEvent;
      const id = await fingerprint(event.bookRef);
      const applied = this.core.publish(event, () => this.subscribers(id));
      return Response.json({ applied });
    }

    const books = decodeBooks(request.headers.get("X-Hub-Books")!);
    const cursors = JSON.parse(request.headers.get("X-Hub-Cursors")!) as number[];
    const ids = await Promise.all(books.map(fingerprint));
    const { 0: client, 1: server } = new WebSocketPair();
    // No await between acceptance and replay, or between a conditional write and fan-out.
    if (ids.length <= 10) {
      this.state.acceptWebSocket(server, ids.map(tag));
    } else {
      const packed = new Uint8Array(16 * ids.length);
      ids.forEach((id, i) => packed.set(id, i * 16));
      this.state.acceptWebSocket(server, ["batch"]);
      server.serializeAttachment(packed);
    }
    this.core.replay(server, books, cursors);
    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }

  webSocketMessage(socket: HibernatingSocket) {
    socket.close(1008, "Read-only subscription");
  }
  webSocketClose(socket: HibernatingSocket, code: number, reason: string) {
    // Synthetic disconnect codes (notably 1006) cannot appear in a close frame.
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) {
      socket.close(code, reason);
    } else {
      socket.close();
    }
  }
  webSocketError(socket: HibernatingSocket) {
    socket.close(1011, "Reconnect to reconcile");
  }
}
