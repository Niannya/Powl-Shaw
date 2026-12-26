import {
  CORE_LAYER2_COMPONENTS,
  ZONE_IDS,
  type ZoneId,
  type ZoneTokenSpec,
} from "@powlshaw/contracts";

/**
 * Layer 2 Five-Zone Accent Whitelist Registry (`00 §1.4`, `02 §3.2`, `D68`, `D74`).
 *
 * Sitewide invariant: 96% of every surface stays on the active user-chosen four-paper
 * ground (`--bg-page`) and elevated sheet (`--bg-sheet`). Only the 5 registered zones
 * below may apply their 4% accent tint and scoped Layer 2 components without crossing
 * Layer 0 contrast/accessibility redlines.
 */
export const ZONE_TOKENS: Readonly<Record<ZoneId, ZoneTokenSpec>> = Object.freeze({
  core: Object.freeze({
    zoneId: "core",
    routes: Object.freeze([
      "/home",
      "/bulletins",
      "/powlshaw",
      "/powlshaw/*",
      "/events",
      "/events/*",
      "/reviews",
      "/reviews/*",
      "/askbox",
      "/askbox/*",
      "/reading",
      "/reading/*",
      "/lab",
      "/authors/*",
      "/search",
      "/about",
      "/desk",
      "/desk/*",
      "/inbox",
    ]),
    dayAccentText: "#9E2A22",
    dayAccentDisplay: "#B2342C",
    nightAccentText: "#F09F95",
    nightAccentDisplay: "#CC6258",
    nightDecorativeHairline: "#9E3E37",
    allowedComponents: Object.freeze([...CORE_LAYER2_COMPONENTS]),
  }),
  prologue: Object.freeze({
    zoneId: "prologue",
    routes: Object.freeze(["/"]),
    dayAccentText: "#9E2A22",
    dayAccentDisplay: "#B2342C",
    nightAccentText: "#F09F95",
    nightAccentDisplay: "#CC6258",
    nightDecorativeHairline: "#9E3E37",
    allowedComponents: Object.freeze([
      "GateFrameButton",
      "PrologueInteractiveEpigraph",
      "PrologueAudioFeather",
      "PrologueTimeMachineTrigger",
    ]),
  }),
  salon: Object.freeze({
    zoneId: "salon",
    routes: Object.freeze(["/salon", "/salon/notes", "/salon/threads", "/salon/threads/*"]),
    dayAccentText: "#2B665B",
    dayAccentDisplay: "#35786C",
    nightAccentText: "#82C2B5",
    nightAccentDisplay: "#65A89B",
    allowedComponents: Object.freeze([
      "SalonNotesTimeline",
      "SalonThreadsCatalog",
      "WorkAnchorMicroCard",
    ]),
  }),
  wander: Object.freeze({
    zoneId: "wander",
    routes: Object.freeze(["/wander"]),
    dayAccentText: "#4F545C",
    dayAccentDisplay: "#636973",
    nightAccentText: "#AEB6C2",
    nightAccentDisplay: "#949EAA",
    allowedComponents: Object.freeze([
      "EmptyRoomCanvas",
      "EmptyRoomAxisBar",
      "EmptyRoomSpecimenTray",
    ]),
  }),
  works: Object.freeze({
    zoneId: "works",
    routes: Object.freeze(["/works/*", "/works/*/*"]),
    dayAccentText: "#9E2A22",
    dayAccentDisplay: "#B2342C",
    nightAccentText: "#F09F95",
    nightAccentDisplay: "#CC6258",
    allowedComponents: Object.freeze([
      "WorkSkinSandbox",
      "BookTitleBlock",
      "MarginBubbleDrop",
      "ProseFigure",
    ]),
  }),
});

export function isRegisteredZoneId(value: string): value is ZoneId {
  return (ZONE_IDS as readonly string[]).includes(value);
}

export function getZoneTokenSpec(zoneId: ZoneId): ZoneTokenSpec {
  return ZONE_TOKENS[zoneId];
}

export function resolveZoneForPathname(pathname: string): ZoneId {
  if (pathname === "/") return "prologue";
  if (pathname === "/salon" || pathname.startsWith("/salon/")) return "salon";
  if (pathname === "/wander" || pathname.startsWith("/wander/")) return "wander";
  if (pathname === "/works" || pathname.startsWith("/works/")) return "works";
  return "core";
}

const NIGHT_DECORATIVE_KILN_HEX = "#9E3E37";

/**
 * Runtime/build assertion enforcing the 5-zone whitelist boundary (`02 §3.2`, `D68`, `D74`).
 */
export function assertZoneTokensIntegrity(): void {
  const registeredKeys = Object.keys(ZONE_TOKENS).sort();
  const expectedKeys = [...ZONE_IDS].sort();
  if (
    registeredKeys.length !== expectedKeys.length ||
    registeredKeys.some((key, index) => key !== expectedKeys[index])
  ) {
    throw new Error(
      `zone-tokens.ts mismatch: expected [${expectedKeys.join(", ")}], got [${registeredKeys.join(", ")}]`,
    );
  }

  for (const zoneId of ZONE_IDS) {
    const spec = ZONE_TOKENS[zoneId];
    if (spec.zoneId !== zoneId) {
      throw new Error(`zone-tokens.ts zoneId mismatch at key "${zoneId}"`);
    }
    const interactiveColors = [
      spec.dayAccentText,
      spec.dayAccentDisplay,
      spec.nightAccentText,
      spec.nightAccentDisplay,
    ];
    if (interactiveColors.some((hex) => hex.toUpperCase() === NIGHT_DECORATIVE_KILN_HEX)) {
      throw new Error(
        `zone-tokens.ts violation (${zoneId}): decorative kiln red is strictly hairline-only (D75)`,
      );
    }
  }

  for (const comp of CORE_LAYER2_COMPONENTS) {
    if (!ZONE_TOKENS.core.allowedComponents.includes(comp)) {
      throw new Error(`zone-tokens.ts missing required core Layer 2 component "${comp}"`);
    }
  }
}

assertZoneTokensIntegrity();
