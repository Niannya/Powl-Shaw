export type ReaderPlatform = "android" | "windows" | "ios" | "macos" | "linux";

function origin(platform: ReaderPlatform) {
  return platform === "android" || platform === "windows"
    ? "http://psreader.localhost"
    : "psreader://localhost";
}

/** Only logical, decoded package paths. No schemes, encoded separators or dot segments. */
export function isReaderResource(path: string) {
  return (
    path.length <= 2048 &&
    path
      .split("/")
      .every(
        (part) =>
          part !== "." &&
          part !== ".." &&
          /^[\p{L}\p{M}\p{N}_.()-][\p{L}\p{M}\p{N}_.() -]*$/u.test(part),
      )
  );
}
export function readerResourceUrl(platform: ReaderPlatform, sessionId: string, resource: string) {
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(sessionId) || !isReaderResource(resource))
    throw new TypeError("Invalid reader session or resource");
  return (
    origin(platform) +
    "/v3/" +
    sessionId +
    "/" +
    resource.split("/").map(encodeURIComponent).join("/")
  );
}
export function readerCsp(platform: ReaderPlatform) {
  const source = origin(platform);
  return [
    "default-src 'none'",
    "script-src 'none'",
    "connect-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "img-src " + source,
    "font-src " + source,
    "style-src 'unsafe-inline'",
  ].join("; ");
}
