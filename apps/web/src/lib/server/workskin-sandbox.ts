import postcss, {
  type AtRule,
  type ChildNode,
  type Declaration,
  type Root,
  type Rule,
} from "postcss";
import selectorParser from "postcss-selector-parser";
import sanitizeHtml from "sanitize-html";
import type { CssSandboxWarningDto } from "@powlshaw/contracts";
import { WORK_CUSTOM_CSS_MAX_BYTES } from "@powlshaw/contracts";

/**
 * PostCSS `ws-` sandbox for reader-submitted work skins (V6 04 R3 / D75).
 *
 * Every class and id that is not part of the built-in `ws-*` namespace is
 * rewritten into the sandbox namespace, every selector is scoped below
 * `.work-skin-canvas`, and the escape hatches that could either break the
 * global system chrome or fingerprint / deanonymise readers are stripped.
 * The HTML sanitizer applies the exact same class rewrite so that authored
 * markup and authored CSS stay in sync.
 */

export const WORKSKIN_SCOPE_CLASS = "work-skin-canvas";
export const WORKSKIN_CLASS_PREFIX = "ws-";
export const WORKSKIN_MAX_CSS_BYTES = WORK_CUSTOM_CSS_MAX_BYTES;
/**
 * Scoping a 64 KiB raw stylesheet prefixes every selector and can multiply its
 * serialized size. The read-side validator must not reject the compiler's own
 * bounded output, or a legal stylesheet silently becomes an empty one.
 */
export const WORKSKIN_MAX_COMPILED_CSS_BYTES = WORKSKIN_MAX_CSS_BYTES * 8;
/** Canvas containment the read gate prepends to every accepted artifact. */
const WORKSKIN_COMPILED_CONTAINMENT = `.${WORKSKIN_SCOPE_CLASS}{overflow:clip;contain:layout paint}`;
export const WORKSKIN_MAX_BLUR_PX = 12;
export const WORKSKIN_MAX_BACKDROP_BLUR_PX = 8;
export const WORKSKIN_MAX_BACKDROP_FILTERS = 2;
export const WORKSKIN_MAX_SHADOW_LAYERS = 2;
export const WORKSKIN_MIN_Z_INDEX = -1;
export const WORKSKIN_MAX_Z_INDEX = 20;
export const WORKSKIN_ARTIST_NOTE_HEADER_MAX = 400;

// Other at-rules (including authored @media) are not part of the compiled format.
const ALLOWED_AUTHORED_AT_RULES = new Set(["keyframes", "supports"]);
const CSS_INTEGER = /^[+-]?\d+$/;

const BANNED_PSEUDOS = new Set(["has", "global", "host", "host-context"]);

/** Values that cannot escape the canvas. `fixed` is handled separately. */
const ALLOWED_POSITION_VALUES = new Set([
  "static",
  "relative",
  "absolute",
  "sticky",
  "inherit",
  "initial",
  "unset",
  "revert",
  "revert-layer",
]);

const ALLOWED_DATA_ATTRIBUTES = new Set([
  "data-bright",
  "data-dim",
  "data-no-dim",
  "data-paperize",
]);

const ALLOWED_HTML_DATA_ATTRIBUTES = ALLOWED_DATA_ATTRIBUTES;

const DANGEROUS_URL_SCHEMES = /^(?:javascript|vbscript|data:text\/html|file):/i;

const safelyNamedClass = (name: string): string =>
  name.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80) || "anon";

/** Deterministic sandbox name for an authored class (`hero` → `ws-hero`). */
export const sandboxClassName = (name: string): string => {
  const trimmed = name.trim();
  if (!trimmed) return "ws-anon";
  if (trimmed === WORKSKIN_SCOPE_CLASS) return trimmed;
  if (trimmed.startsWith(WORKSKIN_CLASS_PREFIX)) return trimmed;
  return `${WORKSKIN_CLASS_PREFIX}${safelyNamedClass(trimmed)}`;
};

/** Deterministic sandbox id (`hero` → `ws-id-hero`). */
export const sandboxIdName = (name: string): string => {
  const trimmed = name.trim();
  if (!trimmed) return "ws-id-anon";
  if (trimmed.startsWith("ws-id-")) return trimmed;
  return `ws-id-${safelyNamedClass(trimmed)}`;
};

export const isSandboxedClassName = (name: string): boolean =>
  name === WORKSKIN_SCOPE_CLASS || name.startsWith(WORKSKIN_CLASS_PREFIX);

const stripControlChars = (value: string): string =>
  value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");

const CSS_COMMENT = /\/\*[\s\S]*?\*\//g;

/**
 * Remove CSS comments before PostCSS tokenizes the source.
 *
 * PostCSS keeps comments that sit inside a token (a class name, a declaration
 * value, an at-rule parameter or a keyframe name) in `selector` / `value` /
 * `params` strings rather than as comment nodes, so AST-level comment removal
 * alone leaks author notes. This scanner removes them outside quoted strings
 * (a string payload that merely looks like a comment stays intact). An
 * unterminated comment
 * drops the remainder of the sheet, matching CSS tokenization.
 */
const stripCssComments = (source: string): string => {
  let output = "";
  let quote: '"' | "'" | null = null;
  let index = 0;
  while (index < source.length) {
    const char = source[index] ?? "";
    if (quote !== null) {
      output += char;
      if (char === "\\" && index + 1 < source.length) {
        output += source[index + 1] ?? "";
        index += 2;
        continue;
      }
      if (char === quote) quote = null;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      output += char;
      index += 1;
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      const end = source.indexOf("*/", index + 2);
      if (end === -1) break;
      // Keep warning line numbers aligned with the author's sheet.
      output += "\n".repeat((source.slice(index, end + 2).match(/\n/g) ?? []).length);
      index = end + 2;
      continue;
    }
    output += char;
    index += 1;
  }
  return output;
};

/** Decode CSS escape sequences for *detection only* (never re-emitted). */
const decodeCssEscapes = (value: string): string =>
  value.replace(
    /\\([0-9a-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?|\\(?:\r\n|[\n\r\f])|\\([\s\S])/g,
    (_match: string, hex: string | undefined, char: string | undefined) => {
      if (hex) {
        const codePoint = Number.parseInt(hex, 16);
        return codePoint === 0 || codePoint > 0x10ffff ? "\uFFFD" : String.fromCodePoint(codePoint);
      }
      return char ?? "";
    },
  );

/** Backslash escapes and CSS comments are removed before matching `url(`. */
const deobfuscateCssValue = (value: string): string =>
  decodeCssEscapes(value).replace(CSS_COMMENT, "");

const countUrlTokens = (value: string): number => (value.match(/url\s*\(/gi) ?? []).length;

const countPlainUrlTokens = (value: string): number =>
  (value.match(/url\(\s*(['"]?)(.*?)\1\s*\)/gi) ?? []).length;

/** `image()` / `image-set()` accept string sources that `url()` stripping never sees. */
const AMBIGUOUS_IMAGE_FUNCTIONS = /(?:^|[^\w-])(?:(?:-webkit-)?image-set|image)\s*\(/i;

const byteLength = (value: string): number => Buffer.byteLength(value, "utf8");

const hasPathTraversal = (url: string): boolean => {
  const queryIndex = url.search(/[?#]/);
  const pathOnly = queryIndex === -1 ? url : url.slice(0, queryIndex);
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathOnly);
  } catch {
    return true;
  }
  return decoded.split(/[\\/]+/).some((segment) => segment === ".." || segment === ".");
};

const isInsideMediaRoute = (url: string, workSlug: string): boolean => {
  const normalized = url.trim();
  const prefix = `/api/media/works/${encodeURIComponent(workSlug)}/`;
  const rawPrefix = `/api/media/works/${workSlug}/`;
  const insidePrefix = normalized.startsWith(prefix) || normalized.startsWith(rawPrefix);
  return insidePrefix && !hasPathTraversal(normalized);
};

const isSafeUrl = (url: string, workSlug: string): boolean => {
  const value = url.trim();
  if (!value) return false;
  if (DANGEROUS_URL_SCHEMES.test(value)) return false;
  if (value.startsWith("#")) return true;
  // `url(var(--x))` can hide an external URL behind a custom property, so the
  // substitution form is never accepted; only literal same-work media paths are.
  if (/var\(|env\(/i.test(value)) return false;
  if (value.startsWith("/")) return isInsideMediaRoute(value, workSlug);
  return false;
};

const makeWarning = (
  code: string,
  severity: CssSandboxWarningDto["severity"],
  message: string,
  line: number | null = null,
  column: number | null = null,
): CssSandboxWarningDto => ({ code, severity, line, column, message });

const declarationPosition = (decl: Declaration): { line: number; column: number } => {
  const start = decl.source?.start;
  return { line: start?.line ?? 0, column: start?.column ?? 0 };
};

const nodePosition = (node: ChildNode): { line: number; column: number } => {
  const start = node.source?.start;
  return { line: start?.line ?? 0, column: start?.column ?? 0 };
};

export interface WorkskinSandboxOptions {
  readonly workId: string;
  readonly workSlug: string;
  readonly colorSchemePolicy?: "follow_site" | "light_only" | "custom_only";
  readonly maxBytes?: number;
}

export interface WorkskinCssResult {
  readonly css: string;
  readonly warnings: CssSandboxWarningDto[];
}

const rewriteSelector = (
  selector: string,
  warn: (code: string, message: string) => void,
): string | null => {
  let blocked = false;
  let alreadyScoped = false;
  let processor: ReturnType<typeof selectorParser>;
  try {
    processor = selectorParser((root) => {
      const [first, relation] = root.first?.nodes ?? [];
      // Accept a pre-scoped selector only when it starts by going *inside* the canvas.
      alreadyScoped =
        first?.type === "class" &&
        first.value === WORKSKIN_SCOPE_CLASS &&
        relation?.type === "combinator" &&
        ["", ">"].includes(relation.value.trim());
      root.walkPseudos((pseudo) => {
        const name = pseudo.value.replace(/^:+/, "").toLowerCase();
        if (name === "root") {
          blocked = true;
          warn("css_selector_escape", "选择器禁止使用 :root");
          return;
        }
        if (BANNED_PSEUDOS.has(name)) {
          blocked = true;
          warn("css_selector_escape", `选择器禁止使用 :${name}()`);
        }
      });
      root.walkNesting(() => {
        // Native nesting (`&`) needs parent resolution before scope validation,
        // so it is rejected outright instead of being rewritten into a scoped
        // descendant selector.
        blocked = true;
        warn("css_selector_escape", "作品样式暂不支持嵌套选择器");
      });
      root.walkTags((tag) => {
        const name = tag.value.toLowerCase();
        if (name === "html" || name === "body" || name === "head" || name === "style") {
          blocked = true;
          warn("css_selector_escape", `选择器禁止直接命中 ${name}`);
        }
      });
      root.walkAttributes((attr) => {
        const name = attr.attribute.toLowerCase();
        if (!ALLOWED_DATA_ATTRIBUTES.has(name)) {
          blocked = true;
          warn("css_selector_escape", `选择器仅允许命中白名单 data-* 属性（${attr.attribute}）`);
        }
      });
      root.walkClasses((cls) => {
        const name = cls.value;
        if (name.startsWith("ps-")) {
          blocked = true;
          warn("css_system_class", `作品样式禁止触碰系统类 .${name}`);
          return;
        }
        if (!isSandboxedClassName(name)) {
          cls.value = sandboxClassName(name);
        }
      });
      root.walkIds((id) => {
        if (id.value.startsWith("ps-")) {
          blocked = true;
          warn("css_system_class", `作品样式禁止触碰系统 ID #${id.value}`);
          return;
        }
        if (!id.value.startsWith("ws-id-")) id.value = sandboxIdName(id.value);
      });
    });
  } catch {
    return null;
  }

  try {
    const output = processor.processSync(selector);
    if (blocked) return null;
    const scopeSelector = `.${WORKSKIN_SCOPE_CLASS}`;
    return alreadyScoped ? output : `${scopeSelector} ${output}`;
  } catch {
    return null;
  }
};

interface KeyframeRename {
  readonly from: string;
  readonly to: string;
}

const renameAnimationNames = (value: string, renames: readonly KeyframeRename[]): string => {
  let output = value;
  for (const rename of renames) {
    const pattern = new RegExp(`(^|[\\s,])${escapeRegExp(rename.from)}(?=$|[\\s,])`, "g");
    output = output.replace(pattern, (_match, prefix: string) => `${prefix}${rename.to}`);
  }
  return output;
};

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const shadowLayerCount = (value: string): number => {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "none") return 0;
  return trimmed.split(/,(?=(?:[^()]*\([^()]*\))*[^()]*$)/).length;
};

const clampBlur = (value: string, maxPx: number, warn: () => void): string =>
  value.replace(/blur\(\s*(-?\d+(?:\.\d+)?)px\s*\)/gi, (_match, raw: string) => {
    const numeric = Number.parseFloat(raw);
    if (Number.isNaN(numeric)) return "blur(0px)";
    const clamped = Math.min(Math.max(numeric, 0), maxPx);
    if (clamped !== numeric) warn();
    return `blur(${clamped}px)`;
  });

/**
 * Non-px units (`2rem`, `1in`, `calc(...)`) sidestep the px budget entirely,
 * so any blur() argument that is not a plain px value fails the whole declaration.
 */
const hasUnboundedBlur = (value: string): boolean =>
  Array.from(value.matchAll(/blur\(\s*([^)]*)\)/gi)).some((match) => {
    const argument = (match[1] ?? "").trim();
    return !/^(?:0|-?\d+(?:\.\d+)?px)$/.test(argument);
  });

const stripExternalUrls = (
  decl: Declaration,
  workSlug: string,
  warn: (message: string) => void,
): boolean => {
  let safe = true;
  const rewritten = decl.value.replace(
    /url\(\s*(['"]?)(.*?)\1\s*\)/gi,
    (match, _quote, raw: string) => {
      const url = raw.trim();
      if (isSafeUrl(url, workSlug)) return match;
      safe = false;
      warn(`外部或越权 url() 已剥离：${url.slice(0, 120)}`);
      return "none";
    },
  );
  if (safe) return true;
  decl.value = rewritten;
  return false;
};

const processDeclaration = (
  decl: Declaration,
  context: {
    options: WorkskinSandboxOptions;
    renames: readonly KeyframeRename[];
    warnings: CssSandboxWarningDto[];
    backdropBudget: { remaining: number };
  },
): void => {
  const prop = decodeCssEscapes(decl.prop).toLowerCase().trim();
  const position = declarationPosition(decl);
  const warn = (
    code: string,
    message: string,
    severity: CssSandboxWarningDto["severity"] = "stripped",
  ) => context.warnings.push(makeWarning(code, severity, message, position.line, position.column));

  if (prop === "position") {
    const value = deobfuscateCssValue(decl.value).trim().toLowerCase();
    if (value === "fixed") {
      decl.value = "sticky";
      warn("css_fixed_downgraded", "position:fixed 已降级为 sticky（禁止劫持系统视口）", "warning");
      return;
    }
    // CSS variables / escapes can smuggle `fixed` past a literal comparison.
    if (!ALLOWED_POSITION_VALUES.has(value)) {
      decl.value = "relative";
      warn("css_position_blocked", `position:${value.slice(0, 40)} 已降级为 relative`, "warning");
    }
    return;
  }

  if (prop === "z-index") {
    const normalized = deobfuscateCssValue(decl.value).trim();
    if (!CSS_INTEGER.test(normalized)) {
      warn("css_z_index_clamped", "z-index 非整数已被剥离");
      decl.remove();
      return;
    }
    const numeric = Number.parseInt(normalized, 10);
    const clamped = Math.min(WORKSKIN_MAX_Z_INDEX, Math.max(WORKSKIN_MIN_Z_INDEX, numeric));
    if (clamped !== numeric) {
      decl.value = String(clamped);
      warn("css_z_index_clamped", `z-index ${numeric} 已钳制为 ${clamped}`, "warning");
    } else if (normalized !== decl.value.trim()) {
      decl.value = String(clamped);
    }
    return;
  }

  if (prop === "filter" || prop === "-webkit-filter") {
    const normalized = deobfuscateCssValue(decl.value);
    if (/var\(|env\(/i.test(normalized)) {
      warn("css_filter_blocked", "filter 禁止通过变量间接注入模糊强度");
      decl.remove();
      return;
    }
    if (hasUnboundedBlur(normalized)) {
      warn("css_filter_blocked", "filter blur 仅允许 px 数值，非 px 单位已剥离");
      decl.remove();
      return;
    }
    const next = clampBlur(normalized, WORKSKIN_MAX_BLUR_PX, () => {
      warn("css_filter_blur_clamped", `filter blur 最大 ${WORKSKIN_MAX_BLUR_PX}px`, "warning");
    });
    decl.value = next;
    return;
  }

  if (prop === "backdrop-filter" || prop === "-webkit-backdrop-filter") {
    const normalized = deobfuscateCssValue(decl.value);
    if (/var\(|env\(/i.test(normalized)) {
      warn("css_backdrop_filter_blocked", "backdrop-filter 禁止通过变量间接注入模糊强度");
      decl.remove();
      return;
    }
    if (hasUnboundedBlur(normalized)) {
      warn("css_backdrop_filter_blocked", "backdrop-filter blur 仅允许 px 数值，非 px 单位已剥离");
      decl.remove();
      return;
    }
    if (context.backdropBudget.remaining <= 0) {
      warn("css_backdrop_filter_budget", "backdrop-filter 最多 2 处，超出已剥离");
      decl.remove();
      return;
    }
    context.backdropBudget.remaining -= 1;
    decl.value = clampBlur(normalized, WORKSKIN_MAX_BACKDROP_BLUR_PX, () => {
      warn(
        "css_backdrop_blur_clamped",
        `backdrop-filter blur 最大 ${WORKSKIN_MAX_BACKDROP_BLUR_PX}px`,
        "warning",
      );
    });
    return;
  }

  if (prop === "box-shadow" || prop === "-webkit-box-shadow") {
    if (shadowLayerCount(decl.value) > WORKSKIN_MAX_SHADOW_LAYERS) {
      const layers = decl.value
        .split(/,(?=(?:[^()]*\([^()]*\))*[^()]*$)/)
        .slice(0, WORKSKIN_MAX_SHADOW_LAYERS)
        .join(",");
      decl.value = layers;
      warn("css_shadow_layers", `阴影最多 ${WORKSKIN_MAX_SHADOW_LAYERS} 层`, "warning");
    }
    return;
  }

  const visualValue = deobfuscateCssValue(decl.value);
  if (AMBIGUOUS_IMAGE_FUNCTIONS.test(visualValue)) {
    warn("css_external_url", "image-set()/image() 图像源无法逐项校验，已整体剥离");
    decl.remove();
    return;
  }

  const urlTokens = countUrlTokens(visualValue);

  if (urlTokens > 0) {
    // Escaped (`\75 rl(`) or comment-obfuscated (`url/**/(`) functions cannot be
    // rewritten in place, so the whole declaration is dropped instead.
    if (urlTokens !== countPlainUrlTokens(decl.value)) {
      warn("css_external_url", "url() 使用转义或注释混淆写法，无法安全改写，已整体剥离");
      decl.remove();
      return;
    }
    stripExternalUrls(decl, context.options.workSlug, (message) => {
      warn("css_external_url", message);
    });
  }

  if (prop.startsWith("animation")) {
    decl.value = renameAnimationNames(decl.value, context.renames);
  }

  if (prop === "behavior" || prop === "-moz-binding" || prop === "content") {
    if (prop === "content" && /attr\(|url\(/i.test(deobfuscateCssValue(decl.value))) {
      warn("css_content_blocked", "content 禁止读取属性或 URL");
      decl.remove();
    }
    if (prop !== "content") {
      warn("css_property_blocked", `禁止属性 ${prop}`);
      decl.remove();
    }
    return;
  }

  if (
    prop === "color" &&
    context.options.colorSchemePolicy === "follow_site" &&
    decl.parent?.type === "rule"
  ) {
    context.warnings.push(
      makeWarning(
        "css_color_follow_site",
        "warning",
        "follow_site 模式下自定义 color 可能偏离四案素纸，阅读器会以系统色覆盖",
        position.line,
        position.column,
      ),
    );
  }
};

const processRules = (root: Root, warnings: CssSandboxWarningDto[]): void => {
  root.walkRules((rule) => {
    const position = nodePosition(rule);
    let ancestor = rule.parent;
    while (ancestor) {
      if (ancestor.type === "rule") {
        // Native nesting requires resolving against the parent selector before
        // validating scope. Keep the validated parent, but drop the nested rule.
        warnings.push(
          makeWarning(
            "css_selector_escape",
            "stripped",
            "作品样式暂不支持嵌套选择器",
            position.line,
            position.column,
          ),
        );
        rule.remove();
        return;
      }
      if (ancestor.type === "atrule" && ancestor.name.toLowerCase() === "keyframes") {
        // Keyframe frame selectors (`from`, `to`, `50%`) can never be nested.
        let nestedFrame = false;
        try {
          selectorParser((selectorRoot) => {
            selectorRoot.walkNesting(() => {
              nestedFrame = true;
            });
          }).processSync(rule.selector);
        } catch {
          nestedFrame = true;
        }
        if (nestedFrame) {
          warnings.push(
            makeWarning(
              "css_selector_escape",
              "stripped",
              "作品样式暂不支持嵌套选择器",
              position.line,
              position.column,
            ),
          );
          rule.remove();
        }
        return;
      }
      if (ancestor.type === "root") break;
      ancestor = ancestor.parent;
    }
    const rewritten: string[] = [];
    for (const selector of rule.selectors) {
      const next = rewriteSelector(selector, (code, message) => {
        warnings.push(makeWarning(code, "stripped", message, position.line, position.column));
      });
      if (!next) continue;
      rewritten.push(next);
    }
    if (rewritten.length === 0) {
      rule.remove();
      return;
    }
    rule.selectors = rewritten;
  });
};

const collectKeyframes = (
  root: Root,
  options: WorkskinSandboxOptions,
  warnings: CssSandboxWarningDto[],
): KeyframeRename[] => {
  const renames: KeyframeRename[] = [];
  root.walkAtRules((atRule) => {
    if (atRule.name.toLowerCase() !== "keyframes") return;
    const original = atRule.params.trim();
    if (!original) return;
    const base = original.startsWith(`${WORKSKIN_CLASS_PREFIX}${options.workId.slice(0, 8)}-`)
      ? original
      : `${WORKSKIN_CLASS_PREFIX}${options.workId.slice(0, 8)}-${safelyNamedClass(original)}`;
    if (atRule.parent?.type !== "root") {
      const position = nodePosition(atRule);
      warnings.push(
        makeWarning(
          "css_nested_keyframes",
          "stripped",
          "@keyframes 必须位于顶层",
          position.line,
          position.column,
        ),
      );
      atRule.remove();
      return;
    }
    atRule.params = base;
    renames.push({ from: original, to: base });
  });
  return renames;
};

const stripUnsupportedAtRules = (root: Root, warnings: CssSandboxWarningDto[]): void => {
  root.walkAtRules((atRule: AtRule) => {
    const name = atRule.name.toLowerCase();
    if (ALLOWED_AUTHORED_AT_RULES.has(name)) return;
    const position = nodePosition(atRule);
    warnings.push(
      makeWarning(
        "css_at_rule_blocked",
        "stripped",
        `@${name} 不在作品沙盒许可范围，已剥离`,
        position.line,
        position.column,
      ),
    );
    atRule.remove();
  });
};

/**
 * CSS nesting permits at-rules inside a style rule, but the compiled artifact
 * is validated as flat scoped selectors. Drop them at compile time so a legal
 * authored block can never produce an artifact that the read gate rejects.
 */
const stripNestedAtRules = (root: Root, warnings: CssSandboxWarningDto[]): void => {
  root.walkAtRules((atRule) => {
    if (atRule.parent?.type !== "rule") return;
    const position = nodePosition(atRule);
    // Keep the historical `css_selector_escape` signal when the removed block
    // contains native nesting; tooling and the old sandbox tests rely on it.
    let hasNesting = false;
    atRule.walkRules((nestedRule) => {
      if (nestedRule.selector.includes("&")) hasNesting = true;
    });
    warnings.push(
      makeWarning(
        hasNesting ? "css_selector_escape" : "css_nested_at_rule",
        "stripped",
        hasNesting ? "作品样式暂不支持嵌套选择器" : "嵌套 at-rule 暂不支持",
        position.line,
        position.column,
      ),
    );
    atRule.remove();
  });
};

const appendReducedMotionFreeze = (
  root: Root,
  options: WorkskinSandboxOptions,
  renames: readonly KeyframeRename[],
): void => {
  if (renames.length === 0) return;
  const block =
    `@media (prefers-reduced-motion: reduce){` +
    `.${WORKSKIN_SCOPE_CLASS} *, .${WORKSKIN_SCOPE_CLASS} *::before, .${WORKSKIN_SCOPE_CLASS} *::after` +
    `{animation:none !important;transition:none !important;scroll-behavior:auto !important;}}`;
  root.append(postcss.parse(block));
  void options;
};

/**
 * Remove every authored CSS comment from a parsed tree.
 *
 * Comments are never runtime semantics, but they can carry identifying notes
 * (blinding leaks), so the compiled artifact must not retain them. PostCSS
 * keeps standalone comments as nodes while inline comments survive in `raws`
 * (selector/value/params raw slices); both are cleared here. This is AST based
 * on purpose: a regex over the serialized CSS would also eat string payloads
 * that merely look like comments.
 */
const stripComments = (root: Root): void => {
  root.walkComments((comment) => {
    comment.remove();
  });
  const stripCommentRaw = (node: { raws?: Record<string, unknown> }, key: string): void => {
    if (!node.raws) return;
    const raw = node.raws[key];
    const text =
      typeof raw === "string"
        ? raw
        : raw && typeof raw === "object" && typeof (raw as { raw?: unknown }).raw === "string"
          ? (raw as { raw: string }).raw
          : null;
    if (text !== null && text.includes("/*")) delete node.raws[key];
  };
  root.walkDecls((decl) => {
    stripCommentRaw(decl, "value");
    stripCommentRaw(decl, "between");
    stripCommentRaw(decl, "important");
  });
  root.walkRules((rule) => {
    stripCommentRaw(rule, "selector");
    stripCommentRaw(rule, "between");
  });
  root.walkAtRules((atRule) => {
    stripCommentRaw(atRule, "params");
    stripCommentRaw(atRule, "between");
    stripCommentRaw(atRule, "afterName");
  });
};

export interface SanitizeCompiledCssOptions {
  readonly workId: string;
  readonly workSlug: string;
  /** Override for tests; production uses the compiled-artifact budget. */
  readonly maxBytes?: number;
}

interface CompiledCssValidationContext {
  readonly workSlug: string;
  readonly keyframePrefix: string;
  readonly backdropBudget: { remaining: number };
}

const createCompiledCssContext = (
  workId: string,
  workSlug: string,
): CompiledCssValidationContext => ({
  workSlug,
  keyframePrefix: `${WORKSKIN_CLASS_PREFIX}${workId.slice(0, 8)}-`,
  backdropBudget: { remaining: WORKSKIN_MAX_BACKDROP_FILTERS },
});

const COMPILED_URL_TOKEN = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;

const COMPILED_KEYFRAME_FRAME =
  /^(?:from|to|(?:\d+(?:\.\d+)?|\.\d+)%)(?:\s*,\s*(?:from|to|(?:\d+(?:\.\d+)?|\.\d+)%))*$/i;

const REDUCED_MOTION_SELECTORS = [
  `.${WORKSKIN_SCOPE_CLASS} *`,
  `.${WORKSKIN_SCOPE_CLASS} *::before`,
  `.${WORKSKIN_SCOPE_CLASS} *::after`,
] as const;

const REDUCED_MOTION_DECLARATIONS = new Map([
  ["animation", "none"],
  ["transition", "none"],
  ["scroll-behavior", "auto"],
]);

/** Compare at-rule parameters without whitespace noise. */
const compactCssText = (value: string): string => value.replace(/\s+/g, "").toLowerCase();

/** Strip quoted payloads before testing for executable token sequences. */
const stripCssStringLiterals = (value: string): string =>
  value.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');

const compiledValueHasExpression = (value: string): boolean =>
  /\bexpression\s*\(/i.test(stripCssStringLiterals(deobfuscateCssValue(value)));

const compiledFilterWithinBudget = (value: string, maxBlurPx: number): boolean => {
  const normalized = deobfuscateCssValue(value);
  if (/var\(|env\(/i.test(normalized)) return false;
  if (hasUnboundedBlur(normalized)) return false;
  return Array.from(normalized.matchAll(/blur\(\s*([^)]*)\)/gi)).every((match) => {
    const argument = (match[1] ?? "").trim();
    if (argument === "0") return true;
    const px = /^(-?\d+(?:\.\d+)?)px$/i.exec(argument);
    if (!px) return false;
    const numeric = Number.parseFloat(px[1] ?? "");
    return Number.isFinite(numeric) && numeric >= 0 && numeric <= maxBlurPx;
  });
};

const compiledDeclarationUrlsAreSafe = (decl: Declaration, workSlug: string): boolean => {
  const visual = deobfuscateCssValue(decl.value);
  if (AMBIGUOUS_IMAGE_FUNCTIONS.test(visual)) return false;
  const urlTokens = countUrlTokens(visual);
  if (urlTokens === 0) return true;
  // Escaped/comment-obfuscated `url()` cannot be audited reliably.
  if (urlTokens !== countPlainUrlTokens(decl.value)) return false;
  let safe = true;
  decl.value.replace(COMPILED_URL_TOKEN, (match, _quote, raw: string) => {
    // Decode CSS escapes before the path audit (`\2e\2e` is `..`).
    const url = decodeCssEscapes(raw.trim());
    if (!isSafeUrl(url, workSlug)) safe = false;
    return match;
  });
  return safe;
};

/**
 * Revalidate one declaration of an already compiled artifact against the
 * current sandbox policy. Values are inspected, never rewritten: a violation
 * fails the whole artifact instead of silently changing its appearance.
 */
const compiledDeclarationIsAllowed = (
  decl: Declaration,
  context: CompiledCssValidationContext,
): boolean => {
  const prop = decodeCssEscapes(decl.prop).toLowerCase().trim();
  const value = deobfuscateCssValue(decl.value).trim();

  if (compiledValueHasExpression(decl.value)) return false;

  if (prop === "position") {
    return ALLOWED_POSITION_VALUES.has(value.toLowerCase());
  }

  if (prop === "z-index") {
    if (!CSS_INTEGER.test(value)) return false;
    const numeric = Number.parseInt(value, 10);
    return numeric >= WORKSKIN_MIN_Z_INDEX && numeric <= WORKSKIN_MAX_Z_INDEX;
  }

  if (prop === "-ms-filter") return false;

  if (prop === "filter" || prop === "-webkit-filter") {
    // Trident's AlphaImageLoader lives inside a `filter` value without `url(`;
    // it can still fetch an external image, so reject the whole legacy form.
    if (/progid\s*:|alphaimageloader|src\s*=/i.test(value)) return false;
    return (
      compiledFilterWithinBudget(decl.value, WORKSKIN_MAX_BLUR_PX) &&
      compiledDeclarationUrlsAreSafe(decl, context.workSlug)
    );
  }

  if (prop === "backdrop-filter" || prop === "-webkit-backdrop-filter") {
    if (context.backdropBudget.remaining <= 0) return false;
    if (!compiledFilterWithinBudget(decl.value, WORKSKIN_MAX_BACKDROP_BLUR_PX)) return false;
    if (!compiledDeclarationUrlsAreSafe(decl, context.workSlug)) return false;
    context.backdropBudget.remaining -= 1;
    return true;
  }

  if (prop === "box-shadow" || prop === "-webkit-box-shadow") {
    return (
      shadowLayerCount(decl.value) <= WORKSKIN_MAX_SHADOW_LAYERS &&
      compiledDeclarationUrlsAreSafe(decl, context.workSlug)
    );
  }

  if (prop === "behavior" || prop === "-moz-binding") return false;

  if (prop === "content" && /attr\(|url\(/i.test(deobfuscateCssValue(decl.value))) return false;

  return compiledDeclarationUrlsAreSafe(decl, context.workSlug);
};

/**
 * A compiled selector must already start inside the canvas (`>` or descendant)
 * and only use names the compiler itself can emit.
 */
const compiledSelectorIsAllowed = (selector: string): boolean => {
  let allowed = true;
  try {
    selectorParser((selectorRoot) => {
      const [first, relation] = selectorRoot.first?.nodes ?? [];
      if (
        first?.type !== "class" ||
        first.value !== WORKSKIN_SCOPE_CLASS ||
        relation?.type !== "combinator" ||
        !["", ">"].includes(relation.value.trim())
      ) {
        allowed = false;
      }
      selectorRoot.walkPseudos((pseudo) => {
        const name = pseudo.value.replace(/^:+/, "").toLowerCase();
        if (name === "root" || BANNED_PSEUDOS.has(name)) allowed = false;
      });
      selectorRoot.walkNesting(() => {
        allowed = false;
      });
      selectorRoot.walkTags((tag) => {
        const name = tag.value.toLowerCase();
        if (name === "html" || name === "body" || name === "head" || name === "style") {
          allowed = false;
        }
      });
      selectorRoot.walkAttributes((attr) => {
        if (!ALLOWED_DATA_ATTRIBUTES.has(attr.attribute.toLowerCase())) allowed = false;
      });
      selectorRoot.walkClasses((cls) => {
        if (cls.value === WORKSKIN_SCOPE_CLASS) return;
        if (!cls.value.startsWith(WORKSKIN_CLASS_PREFIX) || cls.value.startsWith("ps-")) {
          allowed = false;
        }
      });
      selectorRoot.walkIds((id) => {
        if (!id.value.startsWith("ws-id-") || id.value.startsWith("ps-")) allowed = false;
      });
    }).processSync(selector);
  } catch {
    return false;
  }
  return allowed;
};

const compiledRuleIsAllowed = (
  rule: Rule,
  context: CompiledCssValidationContext,
  keyframeFrame = false,
): boolean => {
  // Native nesting was never emitted by the compiler.
  if (rule.parent?.type === "rule") return false;
  for (const selector of rule.selectors) {
    const trimmed = selector.trim();
    if (
      keyframeFrame ? !COMPILED_KEYFRAME_FRAME.test(trimmed) : !compiledSelectorIsAllowed(trimmed)
    ) {
      return false;
    }
  }
  for (const child of rule.nodes ?? []) {
    if (child.type !== "decl") return false;
    if (!compiledDeclarationIsAllowed(child, context)) return false;
  }
  return true;
};

/** The compiler's own reduced-motion freeze block, byte-for-byte semantics. */
const reducedMotionFreezeIsValid = (atRule: AtRule): boolean => {
  const nodes = atRule.nodes ?? [];
  if (nodes.length !== 1) return false;
  const [rule] = nodes;
  if (rule?.type !== "rule") return false;
  const selectors = rule.selectors.map((selector) => selector.trim());
  if (selectors.length !== REDUCED_MOTION_SELECTORS.length) return false;
  if (selectors.some((selector, index) => selector !== REDUCED_MOTION_SELECTORS[index])) {
    return false;
  }
  const declarations = rule.nodes ?? [];
  if (declarations.length !== REDUCED_MOTION_DECLARATIONS.size) return false;
  const seen = new Set<string>();
  for (const node of declarations) {
    if (node.type !== "decl") return false;
    const prop = node.prop.toLowerCase().trim();
    const expected = REDUCED_MOTION_DECLARATIONS.get(prop);
    if (expected === undefined) return false;
    if (node.value.trim().toLowerCase() !== expected) return false;
    if (node.important !== true) return false;
    seen.add(prop);
  }
  return seen.size === REDUCED_MOTION_DECLARATIONS.size;
};

/**
 * `@supports` is the one authored conditional group the compiler retains.
 * Its nested rules are revalidated under the same policy; an unknown at-rule
 * fails the stored artifact closed.
 */
const supportsAtRuleIsAllowed = (
  atRule: AtRule,
  context: CompiledCssValidationContext,
  depth: number,
): boolean => {
  if (depth > 8) return false;
  const params = deobfuscateCssValue(atRule.params);
  // `@supports` only evaluates syntax; url()/escapes in its condition are inert.
  if (/expression\s*\(|@import/i.test(params)) return false;
  for (const child of atRule.nodes ?? []) {
    if (child.type === "rule") {
      if (!compiledRuleIsAllowed(child, context)) return false;
    } else if (child.type === "atrule" && child.name.toLowerCase() === "supports") {
      if (!supportsAtRuleIsAllowed(child, context, depth + 1)) return false;
    } else {
      return false;
    }
  }
  return true;
};

const compiledAtRuleIsAllowed = (
  atRule: AtRule,
  context: CompiledCssValidationContext,
  depth: number,
): boolean => {
  const name = atRule.name.toLowerCase();
  if (name === "keyframes") {
    if (atRule.parent?.type !== "root") return false;
    const namePattern = new RegExp(`^${escapeRegExp(context.keyframePrefix)}[A-Za-z0-9_-]+$`);
    if (!namePattern.test(atRule.params.trim())) return false;
    const frames = atRule.nodes ?? [];
    return frames.every(
      (frame) => frame.type === "rule" && compiledRuleIsAllowed(frame, context, true),
    );
  }
  if (name === "media") {
    if (atRule.parent?.type !== "root") return false;
    if (compactCssText(atRule.params) !== "(prefers-reduced-motion:reduce)") return false;
    return reducedMotionFreezeIsValid(atRule);
  }
  if (name === "supports") {
    const parentIsRoot = atRule.parent?.type === "root";
    const parentIsSupports =
      atRule.parent?.type === "atrule" && atRule.parent.name.toLowerCase() === "supports";
    if (!parentIsRoot && !parentIsSupports) return false;
    return supportsAtRuleIsAllowed(atRule, context, depth);
  }
  return false;
};

const compiledRootIsAllowed = (root: Root, context: CompiledCssValidationContext): boolean => {
  for (const node of root.nodes) {
    if (node.type === "rule") {
      if (!compiledRuleIsAllowed(node, context)) return false;
    } else if (node.type === "atrule") {
      if (!compiledAtRuleIsAllowed(node, context, 0)) return false;
    } else {
      return false;
    }
  }
  return true;
};

/**
 * Re-sanitize a stored `compiled_scoped_css` value before it reaches readers.
 *
 * Early compiler versions only removed comments, so a persisted artifact can
 * still contain policy violations. The artifact is re-parsed and every
 * selector, at-rule and declaration is checked against the current sandbox
 * policy without rewriting values (recompiling would double-prefix selectors
 * and rename `ws-` names again). Any unverifiable input, parse failure, budget
 * overflow or missing `workId`/`workSlug` fails closed to an empty stylesheet.
 */
export function sanitizeCompiledCss(
  compiledCss: string,
  options?: SanitizeCompiledCssOptions,
): string {
  if (!options) return "";
  const workId = options.workId.trim();
  const workSlug = options.workSlug.trim();
  if (!workId || !workSlug) return "";
  const source = stripControlChars(compiledCss ?? "");
  if (!source.trim()) return "";
  const budget = options.maxBytes ?? WORKSKIN_MAX_COMPILED_CSS_BYTES;
  if (byteLength(source) > budget) return "";
  const cleanedSource = stripCssComments(source);
  let root: Root;
  try {
    root = postcss.parse(cleanedSource);
  } catch {
    return "";
  }
  stripComments(root);
  if (root.nodes.length === 0) return "";
  if (!compiledRootIsAllowed(root, createCompiledCssContext(workId, workSlug))) return "";
  const css = root.toString().replace(/<\/style/gi, "<\\/style");
  return `${WORKSKIN_COMPILED_CONTAINMENT}${css}`;
}

/** Compile authored CSS into the `ws-` sandbox. Never throws. */
export function scopeWorkskinCss(
  rawCss: string,
  options: WorkskinSandboxOptions,
): WorkskinCssResult {
  const warnings: CssSandboxWarningDto[] = [];
  const source = stripControlChars(rawCss ?? "");
  const budget = options.maxBytes ?? WORKSKIN_MAX_CSS_BYTES;
  if (byteLength(source) > budget) {
    return {
      css: "",
      warnings: [
        makeWarning("css_too_large", "error", `自定义 CSS 超过 ${budget} 字节上限，已整体拒绝`),
      ],
    };
  }
  if (!source.trim()) return { css: "", warnings };

  const cleanedSource = stripCssComments(source);
  let root: Root;
  try {
    root = postcss.parse(cleanedSource);
  } catch (error) {
    const line =
      typeof (error as { line?: unknown }).line === "number"
        ? ((error as { line: number }).line as number)
        : null;
    const column =
      typeof (error as { column?: unknown }).column === "number"
        ? ((error as { column: number }).column as number)
        : null;
    const reason = error instanceof Error ? error.message : "未知解析错误";
    warnings.push(makeWarning("css_parse_error", "error", `CSS 解析失败：${reason}`, line, column));
    return { css: "", warnings };
  }

  stripUnsupportedAtRules(root, warnings);
  const renames = collectKeyframes(root, options, warnings);
  stripNestedAtRules(root, warnings);
  const { workId, workSlug } = options;
  const backdropBudget = { remaining: WORKSKIN_MAX_BACKDROP_FILTERS };
  const validation = createCompiledCssContext(workId.trim(), workSlug.trim());
  root.walkDecls((decl) => {
    processDeclaration(decl, { options, renames, warnings, backdropBudget });
    // Discard incompatible declarations while editing, not the surrounding
    // stylesheet when readers later load it.
    if (decl.parent && !compiledDeclarationIsAllowed(decl, validation)) {
      const { line, column } = declarationPosition(decl);
      warnings.push(
        makeWarning(
          "css_declaration_blocked",
          "stripped",
          "声明不符合现行作品沙盒，已剥离",
          line,
          column,
        ),
      );
      decl.remove();
    }
  });
  processRules(root, warnings);
  appendReducedMotionFreeze(root, options, renames);
  // The compiled artifact is public-ish (every reader receives it); authored
  // comments may carry identifying notes, so they never leave the compiler.
  stripComments(root);

  let css = root.toString();
  css = css.replace(/<\/style/gi, "<\\/style");
  if (
    css &&
    (!workId.trim() ||
      !workSlug.trim() ||
      byteLength(css) > WORKSKIN_MAX_COMPILED_CSS_BYTES ||
      !compiledRootIsAllowed(root, createCompiledCssContext(workId.trim(), workSlug.trim())))
  ) {
    warnings.push(
      makeWarning("css_compiled_rejected", "error", "编译产物不符合现行作品沙盒，已拒绝"),
    );
    return { css: "", warnings };
  }
  return { css, warnings };
}

export interface WorkskinHtmlResult {
  readonly html: string;
  readonly warnings: CssSandboxWarningDto[];
}

const SANITIZE_HTML_OPTIONS = {
  allowedTags: [
    "p",
    "div",
    "section",
    "article",
    "aside",
    "blockquote",
    "figure",
    "figcaption",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "ul",
    "ol",
    "li",
    "dl",
    "dt",
    "dd",
    "em",
    "strong",
    "i",
    "b",
    "u",
    "s",
    "del",
    "ins",
    "mark",
    "small",
    "sub",
    "sup",
    "span",
    "a",
    "img",
    "br",
    "hr",
    "code",
    "pre",
    "ruby",
    "rt",
    "rp",
    "table",
    "thead",
    "tbody",
    "tfoot",
    "tr",
    "th",
    "td",
    "caption",
    "colgroup",
    "col",
  ],
  allowedAttributes: {
    "*": ["class", "id", "lang", "title", ...ALLOWED_HTML_DATA_ATTRIBUTES],
    a: ["href", "rel", "target", "title", "class", "lang"],
    img: ["src", "alt", "title", "width", "height", "loading", "decoding", "class"],
    td: ["colspan", "rowspan"],
    th: ["colspan", "rowspan", "scope"],
    ol: ["start", "type"],
    li: ["value"],
  },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesAppliedToAttributes: ["href"],
  allowProtocolRelative: false,
  enforceHtmlBoundary: true,
  disallowedTagsMode: "discard" as const,
};

const rewriteHtmlIds = (html: string): string =>
  html.replace(/\bid="([^"]*)"/g, (_match, value: string) => {
    const name = value.trim();
    if (name.length === 0 || name.startsWith("ps-")) return "";
    return `id="${sandboxIdName(name)}"`;
  });

const rewriteHtmlClasses = (html: string): string =>
  html.replace(/\bclass="([^"]*)"/g, (_match, value: string) => {
    const names = value
      .split(/\s+/)
      .map((name) => name.trim())
      .filter(Boolean)
      .map((name) => (name.startsWith("ps-") ? "" : sandboxClassName(name)))
      .filter(Boolean);
    return names.length > 0 ? `class="${names.join(" ")}"` : "";
  });

/** Sanitize authored body HTML and align class names with the CSS sandbox. */
export function sanitizeWorkHtml(rawHtml: string, workSlug: string): WorkskinHtmlResult {
  const warnings: CssSandboxWarningDto[] = [];
  const source = stripControlChars(rawHtml ?? "");
  if (!source.trim()) return { html: "", warnings };

  if (/\bstyle\s*=/i.test(source)) {
    warnings.push(
      makeWarning("html_inline_style", "stripped", "HTML 内联 style 已剥离；请把样式写入作品 CSS"),
    );
  }
  if (/<script\b/i.test(source)) {
    warnings.push(makeWarning("html_script", "stripped", "<script> 已剥离"));
  }
  if (/<style\b/i.test(source)) {
    warnings.push(makeWarning("html_style_tag", "stripped", "<style> 已剥离；请使用独立 CSS 字段"));
  }
  if (/<(?:iframe|object|embed|form|input|button|textarea|select)\b/i.test(source)) {
    warnings.push(
      makeWarning("html_embed", "stripped", "表单/iframe/object/embed 等交互标签已剥离"),
    );
  }
  if (/javascript\s*:/i.test(source)) {
    warnings.push(makeWarning("html_javascript_url", "stripped", "javascript: URL 已剥离"));
  }
  if (/\son[a-z]{2,}\s*=/i.test(source)) {
    warnings.push(makeWarning("html_event_handler", "stripped", "HTML 事件处理属性已剥离"));
  }

  const cleaned = sanitizeHtml(source, {
    ...SANITIZE_HTML_OPTIONS,
    transformTags: {
      a: (tagName, attribs) => {
        const href = typeof attribs.href === "string" ? attribs.href.trim() : "";
        const out: Record<string, string> = { ...attribs };
        if (href && !isHttpUrl(href) && !href.startsWith("#") && !isMailtoUrl(href)) {
          delete out.href;
          warnings.push(
            makeWarning("html_link_scheme", "stripped", `站外链接已限制：${href.slice(0, 120)}`),
          );
        }
        out.rel = "noopener noreferrer nofollow";
        return { tagName, attribs: out };
      },
      img: (tagName, attribs) => {
        const src = typeof attribs.src === "string" ? attribs.src.trim() : "";
        const out: Record<string, string> = { ...attribs };
        if (!src || !isInsideMediaRoute(src, workSlug)) {
          delete out.src;
          warnings.push(
            makeWarning(
              "html_image_url",
              "stripped",
              `图片仅允许本篇媒体路由：${src.slice(0, 120)}`,
            ),
          );
        }
        out.loading = "lazy";
        out.decoding = "async";
        return { tagName, attribs: out };
      },
    },
    exclusiveFilter: (frame) => frame.tag === "img" && !frame.attribs?.src,
  });

  const html = rewriteHtmlIds(rewriteHtmlClasses(cleaned));
  return { html, warnings };
}

const isHttpUrl = (value: string): boolean => /^https?:\/\//i.test(value);

const isMailtoUrl = (value: string): boolean => /^mailto:/i.test(value);

export interface SanitizedWorkDocument {
  readonly html: string;
  readonly css: string;
  readonly warnings: CssSandboxWarningDto[];
}

/** Compile both authored channels with one merged warning list. */
export function sanitizeWorkDocument(
  document: { readonly html: string; readonly css: string },
  options: WorkskinSandboxOptions,
): SanitizedWorkDocument {
  const cssResult = scopeWorkskinCss(document.css, options);
  const htmlResult = sanitizeWorkHtml(document.html, options.workSlug);
  const warnings = [...cssResult.warnings, ...htmlResult.warnings];
  return { html: htmlResult.html, css: cssResult.css, warnings };
}

/** Plain text length used by the reading UI badge (CJK aware). */
export function countWorkskinWords(html: string): number {
  const text = sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} })
    .replace(/\s+/g, "")
    .trim();
  if (!text) return 0;
  const cjk = text.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g)?.length ?? 0;
  const rest = text.replace(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g, "").trim();
  const latin = rest ? rest.split(/[\s,.;:!?，。；：！？、]+/).filter(Boolean).length : 0;
  return cjk + latin;
}
