/**
 * P4 — review body rendering shared by the server action and the legacy
 * importer. Kept dependency-free so the migration CLI can load it with
 * Node's strip-only TypeScript runtime.
 */
export function renderReviewBodyHtml(markdown: string): string {
  const paragraphs = markdown
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const escaped = paragraphs.map((part) =>
    part
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("\n", "<br />"),
  );
  return escaped.map((part) => `<p>${part}</p>`).join("");
}
