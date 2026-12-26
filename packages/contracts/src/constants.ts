export const FOUNDED_YEAR = 2017 as const;

export const PASSWORD_MAX_LENGTH = 200 as const;
export const PEN_NAME_MAX_CHARS = 24 as const;
export const PEN_NAME_MAX_PER_ACCOUNT = 48 as const;

export const ROLES = ["guest", "member", "curator", "admin"] as const;
export type Role = (typeof ROLES)[number];

export const WORK_VISIBILITIES = [
  "draft",
  "pending_review",
  "submitted_sealed",
  "published",
  "members_only",
] as const;
export type WorkVisibility = (typeof WORK_VISIBILITIES)[number];

/**
 * Event track variants (`05 §5`, `D33`, `D69`):
 * - `'literary'`: V6 default unclassified main track from edition 10 onwards;
 * - `'fantasy' | 'scifi' | 'out_of_comp' | 'special'`: preserved for editions 1–9 & events.
 */
export const TRACK_VARIANTS = ["literary", "fantasy", "scifi", "out_of_comp", "special"] as const;
export type BuiltinTrackVariant = (typeof TRACK_VARIANTS)[number];
export type TrackVariant = BuiltinTrackVariant | `custom:${string}`;

// Keep custom names distinct from system keys and commas in directory filters.
export const TRACK_CATEGORY_LIMIT = 100;
export function customTrackVariant(name: string): TrackVariant {
  return `custom:${encodeURIComponent(name.trim())}`;
}

export function customTrackName(value: string): string | null {
  if (!value.startsWith("custom:") || value.length > 7 + TRACK_CATEGORY_LIMIT * 9) return null;
  try {
    const name = decodeURIComponent(value.slice(7));
    return name.length &&
      name.length <= TRACK_CATEGORY_LIMIT &&
      !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name) &&
      customTrackVariant(name) === value
      ? name
      : null;
  } catch {
    return null;
  }
}

export function isTrackVariant(value: unknown): value is TrackVariant {
  return (
    typeof value === "string" &&
    ((TRACK_VARIANTS as readonly string[]).includes(value) || customTrackName(value) !== null)
  );
}

/**
 * Five red-spectrum gradings of the complete inverted Tokyo Tower (`02 §6`, `05 §5`).
 * Replaces the retired 16 public-domain copperplate etching keys.
 */
export const TOWER_TONE_KEYS = ["vermilion", "lacquer", "mist", "amber", "crimson"] as const;
export type TowerToneKey = (typeof TOWER_TONE_KEYS)[number];

/** Controlled event emblem tone enum (`events.emblem_asset_key`), aligned to `TOWER_TONE_KEYS`. */
export const EVENT_EMBLEM_ASSET_KEYS = TOWER_TONE_KEYS;
export type EventEmblemAssetKey = TowerToneKey;

export const LAYOUT_PRESETS = [
  "classic_book",
  "ancient_sidenotes",
  "quiet_poetry",
  "dossier_archive",
  "typewriter_mono",
  "red_hash_manuscript",
  "stage_script",
  "parallel_columns",
] as const;
export type LayoutPreset = (typeof LAYOUT_PRESETS)[number];
export const MULTIMODAL_LAYOUTS = ["pdf_spread", "long_gallery"] as const;
export type MultimodalLayout = (typeof MULTIMODAL_LAYOUTS)[number];
export type WorkLayout = LayoutPreset | MultimodalLayout;

/**
 * Four intuitive skin groups in `/desk/editor` (`04 §3.1`, V6 Innovation ④),
 * exposing all `8 + 2` underlying layouts without shrinkage.
 */
export const WORK_SKIN_GROUPS = Object.freeze([
  {
    id: "editorial_classic",
    presets: ["classic_book", "ancient_sidenotes"],
  },
  {
    id: "poetry_manuscript",
    presets: ["quiet_poetry", "red_hash_manuscript", "typewriter_mono"],
  },
  {
    id: "dossier_stage",
    presets: ["dossier_archive", "stage_script", "parallel_columns"],
  },
  {
    id: "multimodal_free",
    presets: ["pdf_spread", "long_gallery"],
  },
] as const);
export type WorkSkinGroupId = (typeof WORK_SKIN_GROUPS)[number]["id"];

export const EXPERIMENTAL_BLOCK_TYPES = [
  "sidenote",
  "heimu",
  "fold",
  "archive-card",
  "chat",
  "typo-art",
] as const;
export type ExperimentalBlockType = (typeof EXPERIMENTAL_BLOCK_TYPES)[number];

/**
 * Four switchable full-site paper palettes (`02 §3.1`, `D68`).
 */
export const PAPER_THEMES = ["washi", "porcelain", "dawn", "gallery"] as const;
export type PaperTheme = (typeof PAPER_THEMES)[number];
export const DEFAULT_PAPER_THEME: PaperTheme = "washi";
export const PAPER_STORAGE_KEY = "ps-paper" as const;
export const THEME_STORAGE_KEY = "ps-theme" as const;

/**
 * Dedicated reading-surface paper palettes (`[data-reading-surface="true"]`).
 * Day and Night reading-sheet preferences are persisted independently so switching
 * Day/Night never clobbers the other mode's comfort choice, and non-reading pages stay untouched.
 */
export const READING_DAY_PAPERS = ["default", "warm", "sage", "mist", "sepia"] as const;
export type ReadingDayPaper = (typeof READING_DAY_PAPERS)[number];
export const DEFAULT_READING_DAY_PAPER: ReadingDayPaper = "default";
export const READING_DAY_PAPER_STORAGE_KEY = "ps-reading-paper-day" as const;

export const READING_NIGHT_PAPERS = ["default", "warm", "sage", "indigo", "obsidian"] as const;
export type ReadingNightPaper = (typeof READING_NIGHT_PAPERS)[number];
export const DEFAULT_READING_NIGHT_PAPER: ReadingNightPaper = "default";
export const READING_NIGHT_PAPER_STORAGE_KEY = "ps-reading-paper-night" as const;

export const READING_LEADINGS = ["compact", "normal", "relaxed"] as const;
export type ReadingLeading = (typeof READING_LEADINGS)[number];
export const DEFAULT_READING_LEADING: ReadingLeading = "normal";
export const READING_LEADING_STORAGE_KEY = "ps-reading-leading" as const;

/**
 * Sitewide reading font preferences (`data-reading-font`).
 * - Built-in SIL OFL fonts (`default` / `genryumin` / `fangsong` / `wenkai` / `sans` / `rounded`)
 *   and zero-download system fonts (`system_sans` / `system_serif`) apply synchronously pre-paint.
 * - `custom:<id>` references a device-local IndexedDB font loaded via `FontFace(ArrayBuffer)`
 *   (zero server upload, zero CSP `font-src` weakening).
 */
export const BUILTIN_READING_FONTS = [
  "default",
  "genryumin",
  "fangsong",
  "wenkai",
  "sans",
  "rounded",
  "system_sans",
  "system_serif",
] as const;
export type BuiltinReadingFont = (typeof BUILTIN_READING_FONTS)[number];
export type ReadingFont = BuiltinReadingFont | `custom:${string}`;
export const DEFAULT_READING_FONT: BuiltinReadingFont = "default";
export const READING_FONT_STORAGE_KEY = "ps-reading-font" as const;

/**
 * Layer 2 five-zone accent whitelist (`00 §1.4`, `02 §3.2`, `D68`, `D74`).
 * Registered exclusively in `apps/web/src/config/zone-tokens.ts`.
 */
export const ZONE_IDS = ["core", "prologue", "salon", "wander", "works"] as const;
export type ZoneId = (typeof ZONE_IDS)[number];

export const CORE_LAYER2_COMPONENTS = ["CycleWheel", "SilkLayer", "MarginBubbleDrop"] as const;
export type CoreLayer2Component = (typeof CORE_LAYER2_COMPONENTS)[number];

export interface ZoneTokenSpec {
  readonly zoneId: ZoneId;
  readonly routes: readonly string[];
  readonly dayAccentText: string;
  readonly dayAccentDisplay: string;
  readonly nightAccentText: string;
  readonly nightAccentDisplay: string;
  /** Decorative-only hairline accent (`#9E3E37` for `core`/`prologue`); forbidden on interactive borders/state graphics. */
  readonly nightDecorativeHairline?: string | undefined;
  readonly allowedComponents: readonly string[];
}

/**
 * Static `/lab` catalog entries (`08 §3.4`, `D73`).
 * All 6 entries are non-clickable editorial catalog items in V6.0.
 */
export const LAB_CATALOG_IDS = [
  "lore_cocreation",
  "crisis_contract",
  "exchange_writing",
  "relay_writing",
  "literary_map",
  "pawlkmon_go",
] as const;
export type LabCatalogId = (typeof LAB_CATALOG_IDS)[number];
export type LabCatalogStatus = "coming_soon" | "planning";

export const LAB_CATALOG_STATUS_BY_ID: Readonly<Record<LabCatalogId, LabCatalogStatus>> =
  Object.freeze({
    lore_cocreation: "coming_soon",
    crisis_contract: "coming_soon",
    exchange_writing: "coming_soon",
    relay_writing: "coming_soon",
    literary_map: "coming_soon",
    pawlkmon_go: "planning",
  });

export const PROLOGUE_EPIGRAPH_LEAD = "哦，对了，" as const;

/**
 * Default audio volume and fade duration for `/` prologue hidden soundtrack (`09 §2.1`, `D75`).
 */
export const PROLOGUE_AUDIO_DEFAULT_VOLUME = 0.28 as const;
export const PROLOGUE_AUDIO_FADE_MS = 800 as const;

/**
 * Debounce window (ms) for `/reviews` `SilkLayer` pure-SVG `ResizeObserver` coordinate recomputation
 * (`06 §3.1`, `D75`: avoids `getBoundingClientRect` scroll layout thrashing and Safari >16.77MP 2x canvas blanking).
 */
export const SILK_LAYER_RESIZE_DEBOUNCE_MS = 120 as const;

/**
 * Max concurrent image fetches during client-side Bindery EPUB 3.0 / PDF assembly (`09 §3 R2`, `D75`),
 * preventing mobile Safari WebKit Jetsam memory spikes on 50-work anthologies.
 */
export const BINDERY_IMAGE_FETCH_CONCURRENCY = 3 as const;

/**
 * Zero-migration sentinel `paragraph_index` for co-reading Chapter Notes in `margin_bubbles` (`07 §4 R1`, `D75`).
 * Chapter Notes anchor to the whole chapter/work rather than a text range and are explicitly skipped by W3C rebinding.
 */
export const CHAPTER_NOTE_PARAGRAPH_INDEX = -1 as const;

/**
 * Theme draw-pool filters for `/wander` pure-text white-cube Empty Room `✥ 抽取` (`09 §2.3`, `D75`).
 */
export const EMPTY_ROOM_DRAW_POOLS = ["all", "work_quote", "review_quote"] as const;
export type EmptyRoomDrawPool = (typeof EMPTY_ROOM_DRAW_POOLS)[number];

/**
 * Deterministic synchronous `<head>` theme + paper initializer (`02 §3.1`, `D68`).
 * Initializes `data-theme` (`ps-theme` or `prefers-color-scheme`) and `data-paper` (`ps-paper`, default `washi`).
 * Authorized by exact SHA-256 hash in `apps/web/scripts/phase0-csp.mjs`.
 */
export const THEME_INIT_SCRIPT =
  '(function(){try{var s=localStorage.getItem("ps-theme");var t=s==="light"||s==="dark"?s:window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";var p=localStorage.getItem("ps-paper");var paper=p==="washi"||p==="porcelain"||p==="dawn"||p==="gallery"?p:"washi";var rd=localStorage.getItem("ps-reading-paper-day");var rDay=rd==="default"||rd==="warm"||rd==="sage"||rd==="mist"||rd==="sepia"?rd:"default";var rn=localStorage.getItem("ps-reading-paper-night");var rNight=rn==="default"||rn==="warm"||rn==="sage"||rn==="indigo"||rn==="obsidian"?rn:"default";var rl=localStorage.getItem("ps-reading-leading");var rLead=rl==="compact"||rl==="normal"||rl==="relaxed"?rl:"normal";var rf=localStorage.getItem("ps-reading-font");var rFont=rf==="default"||rf==="genryumin"||rf==="fangsong"||rf==="wenkai"||rf==="sans"||rf==="rounded"||rf==="system_sans"||rf==="system_serif"?rf:rf&&rf.indexOf("custom:")===0?"custom":"default";var d=document.documentElement;d.setAttribute("data-theme",t);d.setAttribute("data-paper",paper);d.setAttribute("data-reading-paper-day",rDay);d.setAttribute("data-reading-paper-night",rNight);d.setAttribute("data-reading-leading",rLead);d.setAttribute("data-reading-font",rFont);d.style.colorScheme=t;var m=document.querySelector(\'meta[name="color-scheme"]\');if(m)m.setAttribute("content",t)}catch(e){}})();';

/**
 * Deterministic pre-paint `/` prologue epigraph selector (`09 §2.1`, `D74`).
 * Reads JSON string array from `<script id="ps-epigraph-pool" type="application/json">`,
 * picks a random index before first paint, splits the `哦，对了，` dual-ink lead if present,
 * and stores `data-epigraph-index` for seamless client hydration with zero CLS.
 * Authorized by exact SHA-256 hash in `apps/web/scripts/phase0-csp.mjs`.
 */
export const PROLOGUE_EPIGRAPH_INIT_SCRIPT =
  '(function(){try{var el=document.getElementById("ps-epigraph");var src=document.getElementById("ps-epigraph-pool");if(!el||!src)return;var pool=JSON.parse(src.textContent||"[]");if(!Array.isArray(pool)||pool.length<2)return;var i=Math.floor(Math.random()*pool.length);var line=pool[i];if(typeof line!=="string")return;el.setAttribute("data-epigraph-index",String(i));var lead="哦，对了，";var leadEl=document.getElementById("ps-epigraph-lead");var bodyEl=document.getElementById("ps-epigraph-body");if(leadEl&&bodyEl){if(line.indexOf(lead)===0){leadEl.textContent=lead;bodyEl.textContent=line.slice(lead.length)}else{leadEl.textContent="";bodyEl.textContent=line}}else{el.textContent=line}}catch(e){}})();';
