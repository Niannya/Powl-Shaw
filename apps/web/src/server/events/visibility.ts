import type { EventCapabilitiesConfigDto } from "@powlshaw/contracts";

/** Compare instants, including older UTC strings that omitted milliseconds. */
export function eventDeadlineReached(deadline: string | null, now: Date): boolean {
  return deadline !== null && Date.parse(deadline) <= now.getTime();
}

/** Blind review has been removed sitewide; every event is `public_signed`. */
export function readEventVisibility(
  json: string,
): Pick<EventCapabilitiesConfigDto, "visibilityMode" | "allowOfflineKeywordsDisplay"> {
  try {
    const value = JSON.parse(json) as {
      allowOfflineKeywordsDisplay?: unknown;
    } | null;
    return {
      visibilityMode: "public_signed",
      allowOfflineKeywordsDisplay: value?.allowOfflineKeywordsDisplay === true,
    };
  } catch {
    return { visibilityMode: "public_signed", allowOfflineKeywordsDisplay: false };
  }
}
