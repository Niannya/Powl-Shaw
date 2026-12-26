// Minimal structural subset of Workers bindings used by this dependency-free Worker.
export interface HibernatingSocket extends WebSocket {
  serializeAttachment(value: Uint8Array): void;
  deserializeAttachment(): Uint8Array;
}

export interface HubState {
  storage: {
    sql: {
      exec<T>(sql: string, ...values: (string | number)[]): { toArray(): T[] };
    };
  };
  acceptWebSocket(socket: HibernatingSocket, tags: string[]): void;
  getWebSockets(tag: string): HibernatingSocket[];
}

export interface Env {
  SUBSCRIPTION_SECRET: string;
  PUSH_SECRET: string;
  REVOCATION_HUB: { getByName(name: string): { fetch(request: Request): Promise<Response> } };
}
