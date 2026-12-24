import {
  pureFootnoteRunSchema,
  type ReaderCommand as BaseCommand,
  type ReaderEnvelope,
  type ReaderEvent,
} from "@powlshaw/contracts";
import { CHUNK, readExact, type ByteSource } from "../formats/streaming-zip";

export type { ReaderEnvelope, ReaderEvent };
export type ReaderLayout = Extract<BaseCommand, { type: "layout" }> & {
  writingMode?: "horizontal-tb" | "vertical-rl";
  fontFamily?: string;
  marginPx?: number;
  pageMode?: "cover" | "slide" | "scroll";
};
export type ReaderCommand = Exclude<BaseCommand, { type: "layout" }> | ReaderLayout;
export interface Session {
  sessionId: string;
  generation: number;
}
export interface Handshake extends Session {
  nonce: string;
}
export interface Transport {
  postMessage(value: unknown): void;
  listen(receive: (value: unknown) => void): () => void;
  close(): void;
}
export interface ReaderHostPort {
  send(command: ReaderCommand, appearanceRevision?: number): void;
  close(): void;
}

export function channelTransport(port: MessagePort): Transport {
  return {
    postMessage: (value) => port.postMessage(value),
    listen(receive) {
      const listener = (event: MessageEvent) => receive(event.data);
      port.addEventListener("message", listener);
      port.start();
      return () => port.removeEventListener("message", listener);
    },
    close: () => port.close(),
  };
}

// A′ binds these callbacks only inside the isolated reader WebView.
export function nativeTransport(
  send: (json: string) => void,
  subscribe: (receive: (json: string) => void) => () => void,
  close: () => void,
): Transport {
  return {
    postMessage: (value) => send(JSON.stringify(value)),
    listen: (receive) =>
      subscribe((json) => {
        if (json.length > 1024 * 1024) return;
        let data: unknown;
        try {
          data = JSON.parse(json);
        } catch {
          return;
        }
        receive(data);
      }),
    close,
  };
}

type Data = Record<string, unknown>;
const record = (x: unknown): x is Data => !!x && typeof x === "object" && !Array.isArray(x);
const uint = (x: unknown): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
const id = (s: unknown): s is string => typeof s === "string" && /^[a-zA-Z0-9_.-]{1,128}$/.test(s);
const only = (x: Data, keys: string) => Object.keys(x).every((k) => keys.split(" ").includes(k));
function locator(x: unknown) {
  return (
    record(x) &&
    only(
      x,
      "paragraphIndex startUtf16 endUtf16 startCodePoint endCodePoint sourceByteStart sourceByteEnd",
    ) &&
    uint(x.paragraphIndex) &&
    uint(x.startUtf16) &&
    uint(x.endUtf16) &&
    x.endUtf16 >= x.startUtf16 &&
    uint(x.startCodePoint) &&
    uint(x.endCodePoint) &&
    x.endCodePoint >= x.startCodePoint &&
    ((x.sourceByteStart === undefined && x.sourceByteEnd === undefined) ||
      (uint(x.sourceByteStart) && uint(x.sourceByteEnd) && x.sourceByteEnd >= x.sourceByteStart))
  );
}
function position(x: unknown) {
  return (
    record(x) &&
    ((only(x, "spineItemId locator") && id(x.spineItemId) && locator(x.locator)) ||
      (only(x, "bookId contentRevision pageAssetId sourceOrdinal normalizedFocus") &&
        id(x.bookId) &&
        id(x.pageAssetId) &&
        uint(x.contentRevision) &&
        uint(x.sourceOrdinal) &&
        record(x.normalizedFocus) &&
        only(x.normalizedFocus, "x y") &&
        [x.normalizedFocus.x, x.normalizedFocus.y].every(
          (n) => typeof n === "number" && n >= 0 && n <= 1,
        )))
  );
}

function command(p: Data) {
  switch (p.type) {
    case "open":
      return (
        only(p, "type bookId contentRevision position") &&
        id(p.bookId) &&
        uint(p.contentRevision) &&
        (p.position === undefined || position(p.position))
      );
    case "navigate":
      return only(p, "type position") && position(p.position);
    case "turn":
      return only(p, "type direction") && (p.direction === "previous" || p.direction === "next");
    case "layout":
      return (
        only(
          p,
          "type fontSize lineHeight paper columns writingMode fontFamily marginPx pageMode",
        ) &&
        (p.writingMode === undefined ||
          p.writingMode === "vertical-rl" ||
          p.writingMode === "horizontal-tb") &&
        (p.pageMode === undefined ||
          p.pageMode === "cover" ||
          p.pageMode === "slide" ||
          p.pageMode === "scroll") &&
        (p.marginPx === undefined ||
          (typeof p.marginPx === "number" && p.marginPx >= 0 && p.marginPx <= 160)) &&
        (p.fontFamily === undefined ||
          (typeof p.fontFamily === "string" &&
            /^[\p{L}\p{M}\p{N} _,'"-]{1,128}$/u.test(p.fontFamily))) &&
        typeof p.fontSize === "number" &&
        p.fontSize >= 8 &&
        p.fontSize <= 96 &&
        typeof p.lineHeight === "number" &&
        p.lineHeight >= 1 &&
        p.lineHeight <= 4 &&
        id(p.paper) &&
        (p.columns === 1 || p.columns === 2)
      );
    case "marks":
      return (
        only(p, "type marks") &&
        Array.isArray(p.marks) &&
        p.marks.length <= 2048 &&
        p.marks.every(
          (m) =>
            record(m) &&
            only(m, "id locator color style") &&
            id(m.id) &&
            locator(m.locator) &&
            id(m.color) &&
            ["red", "green", "yellow", "gray"].includes(m.color) &&
            id(m.style) &&
            ["highlight", "wavy", "underline"].includes(m.style),
        )
      );
    case "annotations":
      return (
        only(p, "type annotations") &&
        Array.isArray(p.annotations) &&
        p.annotations.length <= 2048 &&
        p.annotations.every(
          (a) =>
            record(a) &&
            only(a, "id paragraphIndex locator") &&
            id(a.id) &&
            (uint(a.paragraphIndex) || a.paragraphIndex === -1) &&
            (!a.locator || locator(a.locator)),
        )
      );
    case "suspend":
    case "resume":
    case "destroy":
      return only(p, "type");
    default:
      return false;
  }
}
function eventPayload(p: Data, session: Session) {
  switch (p.type) {
    case "ready":
    case "opened":
    case "layoutApplied":
      return only(p, "type");
    case "position":
      return only(p, "type position") && position(p.position);
    case "selection":
      return (
        only(p, "type text locator") &&
        locator(p.locator) &&
        typeof p.text === "string" &&
        p.text.length <= 8192 &&
        !/<\/?[a-z!][^>]*>/iu.test(p.text)
      );
    case "footnoteTap":
      return (
        only(p, "type runs") &&
        Array.isArray(p.runs) &&
        p.runs.length <= 512 &&
        p.runs.every((r) => pureFootnoteRunSchema.safeParse(r).success) &&
        p.runs.reduce((n, r) => n + (r.text?.length ?? 0), 0) <= 8192
      );
    case "imageTap":
      return (
        only(p, "type assetHandle") &&
        typeof p.assetHandle === "string" &&
        p.assetHandle.startsWith(session.sessionId + ":" + session.generation + ":") &&
        id(p.assetHandle.split(":")[2]) &&
        p.assetHandle.split(":").length === 3
      );
    case "intent":
      return (
        only(p, "type intent") &&
        id(p.intent) &&
        ["back", "showAnnotations", "showControls"].includes(p.intent)
      );
    case "error":
      return only(p, "type code") && id(p.code);
    default:
      return false;
  }
}

export function endpoint(
  session: Session,
  wire: Transport,
  side: "host" | "reader",
  receive: (payload: ReaderCommand | ReaderEvent, seq: number) => void,
) {
  const { sessionId, generation } = session;
  if (!id(sessionId) || !uint(generation)) throw new Error("Invalid session");
  let sent = 0,
    received = 0,
    ack = 0,
    revision = 0,
    layout = 0,
    closed = false;
  const stop = wire.listen((value) => {
    if (
      closed ||
      !record(value) ||
      !only(value, "protocol sessionId generation seq ackSeq appearanceRevision payload") ||
      value.protocol !== 1 ||
      value.sessionId !== sessionId ||
      value.generation !== generation ||
      !uint(value.seq) ||
      value.seq <= received ||
      !uint(value.ackSeq) ||
      value.ackSeq < ack ||
      value.ackSeq > sent ||
      !uint(value.appearanceRevision) ||
      value.appearanceRevision < revision ||
      !record(value.payload)
    )
      return;
    const p = value.payload;
    if (side === "reader") {
      if (!command(p) || (p.type !== "layout" && value.appearanceRevision !== revision)) return;
    } else if (
      !eventPayload(p, session) ||
      value.appearanceRevision !== revision ||
      (p.type === "layoutApplied" && (!layout || value.ackSeq !== layout))
    )
      return;
    received = value.seq;
    ack = value.ackSeq;
    revision = value.appearanceRevision;
    receive(p as unknown as ReaderCommand | ReaderEvent, received);
  });
  return {
    send(payload: ReaderCommand | ReaderEvent, next = revision, ackSeq = received) {
      if (
        closed ||
        !uint(next) ||
        next < revision ||
        (next !== revision && (side !== "host" || payload.type !== "layout"))
      )
        return;
      if (!(side === "host" ? command(payload) : eventPayload(payload, session))) return;
      revision = next;
      const value: ReaderEnvelope<typeof payload> = {
        protocol: 1,
        sessionId,
        generation,
        seq: ++sent,
        ackSeq,
        appearanceRevision: revision,
        payload,
      };
      if (payload.type === "layout") layout = sent;
      wire.postMessage(value);
    },
    close() {
      if (closed) return;
      closed = true;
      stop();
      wire.close();
    },
  };
}

export function hostPort(
  session: Session,
  wire: Transport,
  onEvent: (event: ReaderEvent) => void,
): ReaderHostPort {
  return endpoint(session, wire, "host", (payload) => onEvent(payload as ReaderEvent));
}

export function exactOrigin(origin: string) {
  if (
    !origin ||
    origin === "null" ||
    new URL(origin).origin !== origin ||
    !origin.startsWith("https://")
  )
    throw new Error("Use isolated native transport");
  return origin;
}

export function handshakeGuard(
  peer: Window,
  origin: string,
  key: Handshake,
  type: "hello" | "connect",
) {
  exactOrigin(origin);
  if (
    !peer ||
    !id(key.sessionId) ||
    !uint(key.generation) ||
    !id(key.nonce) ||
    key.nonce.length < 22
  )
    throw new Error("Invalid handshake");
  let used = false;
  return (event: MessageEvent) => {
    const p: unknown = event.data;
    if (
      used ||
      event.origin !== origin ||
      event.source !== peer ||
      !record(p) ||
      p.type !== type ||
      p.nonce !== key.nonce ||
      p.sessionId !== key.sessionId ||
      p.generation !== key.generation
    )
      return false;
    used = true;
    return true;
  };
}

// One frame lifetime per generation. A second port is a read-only capability
// for exactly one source. It cannot select a book, URL or filesystem path.
export function connectFrame(
  frame: HTMLIFrameElement,
  readerOrigin: string,
  session: Session,
  source: ByteSource,
  onEvent: (e: ReaderEvent) => void,
) {
  const origin = exactOrigin(readerOrigin);
  if (origin === location.origin) throw new Error("Separate reader origin required");
  const peer = frame.contentWindow!;
  const key = { ...session, nonce: crypto.randomUUID() };
  const accept = handshakeGuard(peer, origin, key, "hello");
  let port: ReaderHostPort | undefined, resource: MessagePort | undefined;
  function hello(e: MessageEvent) {
    if (peer !== frame.contentWindow || !accept(e)) return;
    const control = new MessageChannel(),
      data = new MessageChannel();
    port = hostPort(session, channelTransport(control.port1), onEvent);
    resource = data.port1;
    resource.onmessage = async ({ data: request }) => {
      if (
        !record(request) ||
        !uint(request.id) ||
        !uint(request.offset) ||
        !uint(request.length) ||
        request.length > CHUNK
      )
        return;
      try {
        // A native read may return a view of a larger buffer. Only expose
        // the requested window, never the backing buffer of another view.
        const bytes = new Uint8Array(await readExact(source, request.offset, request.length));
        resource?.postMessage({ id: request.id, bytes }, [bytes.buffer]);
      } catch {
        resource?.postMessage({ id: request.id });
      }
    };
    peer.postMessage({ ...key, type: "connect", size: source.size }, origin, [
      control.port2,
      data.port2,
    ]);
  }
  function close() {
    window.removeEventListener("message", hello);
    frame.removeEventListener("load", reload);
    resource?.close();
    resource = undefined;
    port?.close();
  }
  let loaded = false;
  function reload() {
    if (loaded) close();
    loaded = true;
  }
  window.addEventListener("message", hello);
  frame.addEventListener("load", reload);
  frame.src =
    origin +
    "/reader-sandbox.html#" +
    new URLSearchParams({
      sessionId: key.sessionId,
      generation: String(key.generation),
      nonce: key.nonce,
    });
  return {
    send(command: ReaderCommand, revision?: number) {
      port?.send(command, revision);
    },
    close,
  };
}
