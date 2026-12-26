export interface Subscription {
  sub: string;
  scope: string;
  books: string[];
  exp: number;
}

export interface RevocationEvent {
  bookRef: string;
  status: "taken_down" | "restored";
  revision: number;
}

const encoder = new TextEncoder();
const nowSeconds = () => Math.floor(Date.now() / 1000);
const validRef = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value;

function validSubscription(value: unknown, now: number): value is Subscription {
  if (!value || typeof value !== "object") return false;
  const { sub, scope, books, exp } = value as Subscription;
  return (
    Object.keys(value).length === 4 &&
    validRef(sub) &&
    validRef(scope) &&
    Array.isArray(books) &&
    books.length >= 1 &&
    books.length <= 100 &&
    books.every(validRef) &&
    new Set(books).size === books.length &&
    Number.isSafeInteger(exp) &&
    exp > now &&
    exp <= now + 300
  );
}

function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function decode(value: string): Uint8Array<ArrayBuffer> {
  const bytes = Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
    c.charCodeAt(0),
  );
  if (encode(bytes) !== value) throw new Error("Non-canonical base64url");
  return bytes;
}

// Keep internal headers ASCII and bounded even for multi-byte book references.
export function encodeBooks(books: string[]) {
  return encode(encoder.encode(JSON.stringify(books)));
}

export function decodeBooks(header: string): string[] {
  return JSON.parse(new TextDecoder().decode(decode(header)));
}

function key(secret: string) {
  if (!secret || encoder.encode(secret).length < 32)
    throw new Error("Missing or short HMAC secret");
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function mac(secret: string, message: string) {
  return encode(
    new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), encoder.encode(message))),
  );
}

async function authentic(secret: string, message: string, signature: string) {
  if (signature.length !== 43) return false;
  return crypto.subtle.verify(
    "HMAC",
    await key(secret),
    decode(signature),
    encoder.encode(message),
  );
}

export async function signSubscription(secret: string, grant: Subscription, now = nowSeconds()) {
  if (!validSubscription(grant, now)) throw new Error("Invalid subscription");
  const bytes = encoder.encode(JSON.stringify(grant));
  if (bytes.length > 65536) throw new Error("Split oversized subscription");
  const payload = encode(bytes);
  return payload + "." + (await mac(secret, "subscribe.v1." + payload));
}

export async function verifySubscription(
  secret: string,
  ticket: string,
  now = nowSeconds(),
): Promise<Subscription | null> {
  if (ticket.length > 87500) return null;
  const [payload, signature, ...extra] = ticket.split(".");
  if (!payload || !signature || extra.length) return null;
  try {
    if (!(await authentic(secret, "subscribe.v1." + payload, signature))) return null;
    const grant: unknown = JSON.parse(new TextDecoder().decode(decode(payload)));
    return validSubscription(grant, now) ? grant : null;
  } catch {
    return null;
  }
}

// Sign the exact UTF-8 JSON body. Retries inside the clock window are idempotent by revision.
export async function signPush(secret: string, body: string, timestamp = nowSeconds()) {
  return timestamp + "." + (await mac(secret, `POST /internal/revoke\n${timestamp}\n${body}`));
}

export async function verifyPush(
  secret: string,
  body: string,
  header: string,
  now = nowSeconds(),
): Promise<RevocationEvent | null> {
  const [stamp, signature, ...extra] = header.split(".");
  if (
    !stamp ||
    !/^\d{1,12}$/.test(stamp) ||
    Math.abs(now - Number(stamp)) > 60 ||
    !signature ||
    extra.length
  )
    return null;
  try {
    if (!(await authentic(secret, `POST /internal/revoke\n${stamp}\n${body}`, signature)))
      return null;
    const event = JSON.parse(body) as RevocationEvent;
    const { bookRef, status, revision } = event;
    if (
      Object.keys(event).length !== 3 ||
      !validRef(bookRef) ||
      (status !== "taken_down" && status !== "restored") ||
      !Number.isSafeInteger(revision) ||
      revision < 0
    )
      return null;
    return { bookRef, status, revision };
  } catch {
    return null;
  }
}
