export type ExtraDim = 0 | 15 | 30 | 45;
type Theme = "light" | "dark";
export interface ThemePreferences {
  readonly themePreference: Theme | "system";
  readonly dayPaper: "default" | "warm" | "sage" | "mist" | "sepia";
  readonly nightPaper: "default" | "warm" | "sage" | "indigo" | "obsidian";
  readonly extraDim: ExtraDim;
  readonly appearanceRevision: number;
}

export type ThemeChange =
  { type: "theme"; value: ThemePreferences["themePreference"] } | { type: "dim"; value: ExtraDim };

export function changeTheme(state: ThemePreferences, change: ThemeChange): ThemePreferences {
  const appearanceRevision = state.appearanceRevision + 1;
  if (change.type === "dim") return { ...state, appearanceRevision, extraDim: change.value };
  return {
    ...state,
    appearanceRevision,
    themePreference: change.value,
    extraDim: change.value === "dark" ? state.extraDim : 0,
  };
}

// System changes and temporary surfaces never overwrite stored preferences.
export function deriveEffectiveTheme(
  state: ThemePreferences,
  systemTheme: Theme,
  surface: "text" | "comic" | "export" = "text",
) {
  const preferred = state.themePreference === "system" ? systemTheme : state.themePreference;
  const extraDim = surface === "text" ? state.extraDim : 0;
  const theme = extraDim > 0 ? "dark" : preferred;
  const lineArtBrightness =
    surface === "text" && theme === "dark"
      ? ({ 0: 0.88, 15: 0.84, 30: 0.78, 45: 0.72 } as const)[extraDim]
      : 1;
  return {
    theme,
    paper: theme === "dark" ? state.nightPaper : state.dayPaper,
    extraDim,
    lineArtBrightness,
    appearanceRevision: state.appearanceRevision,
  } as const;
}

export interface NightPaper {
  readonly sheet: string;
  readonly ink1: string;
  readonly ink2: string;
  readonly ink3: string;
  readonly redDisplay: string;
  readonly redText: string;
  readonly salonText: string;
}

export type MarkColor = "red" | "green" | "yellow" | "gray";

// Reproduce the web verifier's sRGB → OKLab → quantized sRGB pipeline.
// Keep the same precision as the Culori 4 matrices, including neutral grays.
function rgb(hex: string): [number, number, number] {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new RangeError("Expected #rrggbb");
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
function linear(c: number) {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function encoded(c: number) {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}
function hex(...channels: number[]) {
  return (
    "#" +
    channels
      .map((c) =>
        Math.round(255 * Math.min(1, Math.max(0, c)))
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

function lab(color: string) {
  const [red, green, blue] = rgb(color);
  const r = linear(red),
    g = linear(green),
    b = linear(blue);
  const l = Math.cbrt(0.412221469470763 * r + 0.5363325372617348 * g + 0.0514459932675022 * b);
  const m = Math.cbrt(0.2119034958178252 * r + 0.6806995506452344 * g + 0.1073969535369406 * b);
  const s = Math.cbrt(0.0883024591900564 * r + 0.2817188391361215 * g + 0.6299787016738222 * b);
  const gray = r === g && g === b;
  return {
    l: 0.210454268309314 * l + 0.7936177747023054 * m - 0.0040720430116193 * s,
    a: gray ? 0 : 1.9779985324311684 * l - 2.4285922420485799 * m + 0.450593709617411 * s,
    b: gray ? 0 : 0.0259040424655478 * l + 0.7827717124575296 * m - 0.8086757549230774 * s,
  };
}

function mix(foreground: string, percent: number, background: string) {
  const fg = lab(foreground),
    bg = lab(background),
    w = percent / 100;
  const lightness = fg.l * w + bg.l * (1 - w),
    a = fg.a * w + bg.a * (1 - w),
    b = fg.b * w + bg.b * (1 - w);
  const l = (lightness + 0.3963377773761749 * a + 0.2158037573099136 * b) ** 3;
  const m = (lightness - 0.1055613458156586 * a - 0.0638541728258133 * b) ** 3;
  const s = (lightness - 0.0894841775298119 * a - 1.2914855480194092 * b) ** 3;
  return hex(
    encoded(4.0767416360759574 * l - 3.3077115392580616 * m + 0.2309699031821044 * s),
    encoded(-1.2684379732850317 * l + 2.6097573492876887 * m - 0.3413193760026573 * s),
    encoded(-0.0041960761386756 * l - 0.7034186179359362 * m + 1.7076146940746117 * s),
  );
}

function luminance(color: string) {
  const [r, g, b] = rgb(color);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}
function contrast(ink: string, paper: string) {
  const a = luminance(ink),
    b = luminance(paper);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
function dottedLine(ink: string, paper: string) {
  const bg = rgb(paper);
  return hex(...rgb(ink).map((c, i) => c * 0.8 + bg[i]! * (1 - 0.8)));
}

/** Solve strokes first. Their quantized fills constrain every other role. */
export function solveExtraDim(paper: NightPaper, level: Exclude<ExtraDim, 0>) {
  const sheet = mix("#0d0d0c", { 15: 25, 30: 50, 45: 72 }[level], paper.sheet);
  function solve(original: string, feasible: (color: string) => boolean) {
    for (let q: number = level; q >= 0; q--) {
      const color = mix(sheet, q, original);
      if (feasible(color)) return color;
    }
    throw new RangeError("No accessible extra-dim color for " + original);
  }
  const fills = (stroke: string) => [sheet, mix(stroke, 10, sheet), mix(stroke, 14, sheet)];
  const marks = {
    red: paper.redDisplay,
    green: paper.salonText,
    yellow: "#ddb052",
    gray: paper.ink2,
  };
  const states = (Object.keys(marks) as MarkColor[]).flatMap((color) => {
    const stroke = solve(marks[color], (c) => fills(c).every((bg) => contrast(c, bg) >= 3.15));
    return fills(stroke).map((bg) => ({ color, stroke, bg }));
  });
  const text = (original: string, threshold: number, minLightness = 0) =>
    solve(
      original,
      (c) => lab(c).l >= minLightness && states.every(({ bg }) => contrast(c, bg) >= threshold),
    );
  const body = text(paper.ink1, 5.2);
  const muted = text(paper.ink3, 4.55);
  const secondary = text(paper.ink2, 4.55, lab(muted).l);
  const shared = solve(paper.redText, (c) =>
    states.every(({ bg }) => contrast(dottedLine(c, bg), bg) >= 4.24),
  );
  return {
    sheet,
    body,
    muted,
    secondary,
    shared,
    states: states.map((state) => ({ ...state, dotted: dottedLine(shared, state.bg) })),
  };
}
