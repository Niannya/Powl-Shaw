import type { LibraryWorkContent } from "@/ports/types";
import type { SalonTarget } from "./SalonDetailDrawer";

type Backlink = LibraryWorkContent["backlinks"][number];
type Destination =
  { kind: "salon"; target: SalonTarget } | { kind: "volume" | "reviews" | "mentions"; url: string };

function volumeSlug(link: Backlink) {
  if (link.kind !== "folio" || link.postId) return;
  return link.targetSlug || (link.id.startsWith("volume:") ? link.id.slice(7) : undefined);
}

function segment(value: string | undefined) {
  if (!value || value === "." || value === ".." || /[/?#\\]/.test(value)) return;
  return encodeURIComponent(value);
}

export function libraryDestination(work: LibraryWorkContent, link: Backlink): Destination | null {
  const site = "https://powlshaw.com";
  if (link.kind === "event") {
    // A round can have a different slug from the catalog's parent edition.
    const event = segment(
      link.targetSlug || work.backlinks.map(volumeSlug).find(Boolean) || work.editionSlug,
    );
    const slug = segment(work.slug);
    if (!event || !slug) return null;
    // The review page filters by track before selecting query.work. A display
    // label or the parent edition's track is not a round-specific track slug.
    const track =
      "trackSlug" in link && typeof link.trackSlug === "string"
        ? segment(link.trackSlug)
        : undefined;
    const query = track ? `track=${track}&work=${slug}` : `work=${slug}`;
    return { kind: "reviews", url: `${site}/reviews/${event}?${query}` };
  }
  if (link.kind === "folio" && !link.postId) {
    const volume = segment(volumeSlug(link));
    // The event permalink also resolves current rounds and numbered contest volumes.
    return volume ? { kind: "volume", url: `${site}/events/${volume}` } : null;
  }
  const id = link.postId || link.id;
  if (!id) return null;
  // Public work echoes may carry only an opaque display reference. The original
  // work page contains the actual Salon links, while detail requires a post ID.
  if (/^s-[a-f0-9]{16}$/.test(id)) {
    const slug = segment(work.slug);
    return slug ? { kind: "mentions", url: `${site}/works/${slug}` } : null;
  }
  return { kind: "salon", target: { kind: link.kind, id } };
}
