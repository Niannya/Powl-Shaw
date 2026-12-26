import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "../apps/web/node_modules/fflate/esm/index.mjs";
import {
  countWorkskinWords,
  sanitizeCompiledCss,
  sanitizeWorkDocument,
  sanitizeWorkHtml,
  scopeWorkskinCss,
  type WorkskinCssResult,
  type WorkskinHtmlResult,
} from "../apps/web/src/lib/server/workskin-sandbox.ts";
import {
  DOCX_IMPORT_MAX_BYTES,
  DocxImportError,
  importDocxToHtml,
  stripDocxUnsafeMarkup,
} from "../apps/web/src/lib/server/docx-importer.ts";

const OPTIONS = { workId: "w1", workSlug: "my-work" } as const;

type ColorSchemePolicy = "follow_site" | "light_only" | "custom_only";

const compile = (css: string, colorSchemePolicy?: ColorSchemePolicy): WorkskinCssResult =>
  scopeWorkskinCss(css, colorSchemePolicy ? { ...OPTIONS, colorSchemePolicy } : OPTIONS);

const sanitize = (html: string): WorkskinHtmlResult => sanitizeWorkHtml(html, OPTIONS.workSlug);

const warningCodes = (warnings: readonly { readonly code: string }[]): string[] =>
  warnings.map((warning) => warning.code);

const hasCode = (warnings: readonly { readonly code: string }[], code: string): boolean =>
  warningCodes(warnings).includes(code);

describe("P2 作品皮肤沙盒 · 作用域重写", () => {
  it("bare .hero 被加上画布作用域并改写为 ws-", () => {
    expect(compile(".hero{color:red}").css).toBe(".work-skin-canvas .ws-hero{color:red}");
  });

  it("#hero 的 id 被改写为 ws-id-", () => {
    expect(compile("#hero{color:red}").css).toBe(".work-skin-canvas #ws-id-hero{color:red}");
  });

  it("已带 ws- 前缀的类名被保留", () => {
    const result = compile(".ws-hero{color:red}");
    expect(result.css).toBe(".work-skin-canvas .ws-hero{color:red}");
    expect(result.warnings).toHaveLength(0);
  });

  it("选择器列表中的每一个选择器都被加作用域", () => {
    const css = compile(".hero, .card{color:red}").css;
    expect(css).toContain(".work-skin-canvas .ws-hero");
    expect(css).toContain(".work-skin-canvas .ws-card");
  });

  it("裸标签 p / em 被加作用域", () => {
    const css = compile("p, em{color:red}").css;
    expect(css).toContain(".work-skin-canvas p");
    expect(css).toContain(".work-skin-canvas em");
  });

  it(":where() 被保留且内部类名被改写", () => {
    const css = compile(":where(.a, .b){color:red}").css;
    expect(css).toContain(":where(.ws-a, .ws-b)");
    expect(css.startsWith(".work-skin-canvas ")).toBe(true);
  });

  it(":is() 被保留且后续组合器安全", () => {
    const css = compile(":is(.a, .b) > p{color:red}").css;
    expect(css).toContain(":is(.ws-a, .ws-b) > p");
  });

  it("逗号分隔安全，不会破坏函数内的逗号", () => {
    const css = compile(".x:not(.a, .b), .y{color:red}").css;
    expect(css).toContain(".ws-x:not(.ws-a, .ws-b)");
    expect(css).toContain(".ws-y");
  });

  it("后代选择器中的所有类都被改写", () => {
    expect(compile(".hero .card{color:red}").css).toBe(
      ".work-skin-canvas .ws-hero .ws-card{color:red}",
    );
  });

  it("已位于画布下的子代选择器不被二次加前缀", () => {
    const css = compile(".work-skin-canvas > .hero{color:red}").css;
    expect(css).toBe(".work-skin-canvas > .ws-hero{color:red}");
  });

  it("允许的 data-* 属性选择器被保留", () => {
    const result = compile("[data-bright]{filter:brightness(1.1)}");
    expect(result.css).toContain(".work-skin-canvas [data-bright]");
    expect(result.warnings).toHaveLength(0);
  });

  it("#hero .card 同时改写 id 与 class", () => {
    const css = compile("#hero .card{color:red}").css;
    expect(css).toContain("#ws-id-hero ");
    expect(css).toContain(".ws-card");
  });

  it("画布自身复合选择器被中和（不会被当成已作用域）", () => {
    const css = compile(".work-skin-canvas.work-skin-canvas{color:red}").css;
    expect(css.startsWith(".work-skin-canvas .work-skin-canvas")).toBe(true);
  });

  it(":is(.work-skin-canvas) 不能命中画布自身", () => {
    const css = compile(":is(.work-skin-canvas){color:red}").css;
    expect(css.startsWith(".work-skin-canvas :is(")).toBe(true);
  });

  it("伪类画布 .work-skin-canvas:hover 被中和", () => {
    const css = compile(".work-skin-canvas:hover{color:red}").css;
    expect(css.startsWith(".work-skin-canvas .work-skin-canvas:hover")).toBe(true);
  });
});

describe("P2 作品皮肤沙盒 · 禁止的选择器逃逸", () => {
  it.each([
    "html",
    "body",
    ":root",
    ":has(.x)",
    ":global(.x)",
    "[data-theme]",
    '[class*="ps-"]',
    "[style]",
    "[data-anything]",
    ".ps-system-ui",
    "#ps-shell",
    ":host",
    '[id="ps-x"]',
  ])("%s 规则被整体丢弃并告警", (selector) => {
    const result = compile(`${selector}{color:red}`);
    expect(result.css).toBe("");
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it("html, body 规则被丢弃并产生两条告警", () => {
    const result = compile("html, body{margin:0}");
    expect(result.css).toBe("");
    expect(hasCode(result.warnings, "css_selector_escape")).toBe(true);
    expect(result.warnings).toHaveLength(2);
  });

  it("system 类名触发 css_system_class", () => {
    const result = compile(".ps-system-ui{color:red}");
    expect(hasCode(result.warnings, "css_system_class")).toBe(true);
  });

  it("system ID 触发 css_system_class", () => {
    const result = compile("#ps-shell{color:red}");
    expect(hasCode(result.warnings, "css_system_class")).toBe(true);
  });

  it.each([
    "@media print{.hero{color:red}}",
    '@import url("https://evil.example/x.css");',
    '@font-face{font-family:"x";src:url(https://evil/x.woff2)}',
    '@charset "utf-8";',
    '@namespace svg url("http://www.w3.org/2000/svg");',
    "@property --x{syntax:'<color>';inherits:false;initial-value:red}",
    "@layer base{.hero{color:red}}",
    "@page{margin:1cm}",
    "@counter-style evil{system:cyclic;symbols:a}",
    "@view-transition{navigation:auto}",
    "@container (min-width:1px){.hero{color:red}}",
    "@scope (.a){.hero{color:red}}",
    "@starting-style{.hero{opacity:0}}",
  ])("%s 被整体移除并告警", (css) => {
    const result = compile(css);
    expect(result.css).toBe("");
    expect(hasCode(result.warnings, "css_at_rule_blocked")).toBe(true);
  });

  it("禁止 at-rule 周围的普通规则仍然保留", () => {
    const css = compile("@media print{.hero{color:red}}.card{color:blue}").css;
    expect(css).not.toContain("@media");
    expect(css).toContain(".ws-card");
  });

  it("规则内部的 @keyframes 被移除并告警", () => {
    const result = compile(".hero{@keyframes spin{from{opacity:0}to{opacity:1}}}");
    expect(result.css).not.toContain("@keyframes");
    expect(hasCode(result.warnings, "css_nested_keyframes")).toBe(true);
  });

  it("嵌套 @supports 内的 @media 仍被移除", () => {
    const result = compile("@supports (display:grid){@media print{.hero{color:red}}}");
    expect(result.css).not.toContain("@media");
    expect(hasCode(result.warnings, "css_at_rule_blocked")).toBe(true);
  });

  it("@supports 内部的 @font-face 被移除", () => {
    const result = compile(
      '@supports (display:grid){@font-face{font-family:"x";src:url(https://evil/x.woff2)}}',
    );
    expect(result.css).not.toContain("@font-face");
    expect(result.css).toContain("@supports");
  });
});

describe("P2 作品皮肤沙盒 · 嵌套选择器拒绝", () => {
  it("顶层 & 嵌套规则被整条剥离并告警", () => {
    const result = compile("& .child{color:blue}");
    expect(result.css).toBe("");
    expect(result.css).not.toContain("&");
    expect(hasCode(result.warnings, "css_selector_escape")).toBe(true);
  });

  it("条件容器内的 & 嵌套同样被拒绝且不泄漏 &", () => {
    const result = compile("@supports (display:grid){& .child{color:blue}}");
    expect(result.css).not.toContain("&");
    expect(hasCode(result.warnings, "css_selector_escape")).toBe(true);
  });

  it("规则内条件容器中的 & 嵌套被拒绝", () => {
    const result = compile(".wrap{@supports (display:grid){& .child{color:blue}}}");
    expect(result.css).not.toContain("&");
    expect(hasCode(result.warnings, "css_selector_escape")).toBe(true);
  });

  it("伪类内部的 & 嵌套同样被拒绝", () => {
    const result = compile(":is(& .child){color:blue}");
    expect(result.css).not.toContain("&");
    expect(hasCode(result.warnings, "css_selector_escape")).toBe(true);
  });

  it("同级普通规则保留，只剥离含 & 的规则", () => {
    const result = compile(".hero{color:red}& .child{color:blue}.card{color:green}");
    expect(result.css).toContain(".work-skin-canvas .ws-hero{color:red}");
    expect(result.css).toContain(".work-skin-canvas .ws-card{color:green}");
    expect(result.css).not.toContain("&");
    expect(hasCode(result.warnings, "css_selector_escape")).toBe(true);
  });
});

describe("P2 作品皮肤沙盒 · 作者注释剥离", () => {
  it("编译产物剥离行间、声明值与 at-rule 边界的作者注释", () => {
    const result = compile(
      "/* ARTIST_NOTE_LEAK_MARKER_STANDALONE 作者私密手记 */\n" +
        ".hero{color:red;/* ARTIST_NOTE_LEAK_MARKER_DECL */background:blue;" +
        "width:calc(1px /* ARTIST_NOTE_LEAK_MARKER_VALUE */ + 2px)}",
    );
    expect(result.css).not.toContain("ARTIST_NOTE_LEAK_MARKER");
    expect(result.css).not.toContain("/*");
    expect(result.css).toContain(".work-skin-canvas .ws-hero{color:red;background:blue");
  });

  it("keyframes 周围的注释被剥离且关键帧样式保留", () => {
    const result = compile(
      "@keyframes fade /* ARTIST_NOTE_LEAK_MARKER_AT */ {from/* ARTIST_NOTE_LEAK_MARKER_FRAME */{opacity:0}to{opacity:1}}",
    );
    expect(result.css).not.toContain("ARTIST_NOTE_LEAK_MARKER");
    expect(result.css).toContain("@keyframes ws-w1-fade");
    expect(result.css).toContain("from{opacity:0}");
    expect(result.css).toContain("to{opacity:1}");
  });

  it("剥离嵌入选择器/声明值/自定义属性/at-rule 参数/keyframes 名内部的注释", () => {
    const result = compile(
      ".he/* ARTIST_NOTE_TOKEN_SELECTOR */ro{color:r/* ARTIST_NOTE_TOKEN_VALUE */ed;" +
        "--note:aa/* ARTIST_NOTE_TOKEN_CUSTOM */bb}" +
        "@supports (display:g/* ARTIST_NOTE_TOKEN_PARAMS */rid){.card{color:blue}}" +
        "@keyframes fa/* ARTIST_NOTE_TOKEN_NAME */de{f/* ARTIST_NOTE_TOKEN_FRAME */rom{opacity:0}to{opacity:1}}",
    );
    expect(result.css).not.toContain("ARTIST_NOTE_TOKEN");
    expect(result.css).not.toContain("/*");
    expect(result.css).toContain("@supports");
    expect(result.css).toContain("to{opacity:1}");
  });

  it("keyframes 帧规则中的 & 被剥离并告警", () => {
    const result = compile("@keyframes fade{&{opacity:0}to{opacity:1}}");
    expect(result.css).not.toContain("&");
    expect(result.css).toContain("to{opacity:1}");
    expect(hasCode(result.warnings, "css_selector_escape")).toBe(true);
  });

  it("content 字符串中的注释样式文本不被误删", () => {
    const result = compile('.hero{content:"/* ARTIST_NOTE_LITERAL 这是正文内容 */"}');
    expect(result.css).toContain('content:"/* ARTIST_NOTE_LITERAL 这是正文内容 */"');
  });
});

describe("P2 作品皮肤沙盒 · 历史编译产物注释清洗", () => {
  it("sanitizeCompiledCss 剥离旧产物中的作者注释并保留合法规则", () => {
    const cleaned = sanitizeCompiledCss(
      "/* ARTIST_NOTE_LEAK_MARKER_LEGACY */ .work-skin-canvas .ws-hero{color:red;/* ARTIST_NOTE_LEAK_MARKER_INLINE */background:blue}",
      OPTIONS,
    );
    expect(cleaned).not.toContain("ARTIST_NOTE_LEAK_MARKER");
    expect(cleaned).toContain(".work-skin-canvas .ws-hero");
    expect(cleaned).toContain("color:red");
    expect(cleaned).toContain("background:blue");
  });

  it("sanitizeCompiledCss 剥离 token 内部的作者注释", () => {
    const cleaned = sanitizeCompiledCss(
      ".work-skin-canvas .ws-hero{--note:aa/* ARTIST_NOTE_TOKEN_LEGACY */bb;color:r/* ARTIST_NOTE_TOKEN_LEGACY */ed}",
      OPTIONS,
    );
    expect(cleaned).not.toContain("ARTIST_NOTE_TOKEN_LEGACY");
    expect(cleaned).not.toContain("/*");
    expect(cleaned).toContain(".work-skin-canvas .ws-hero");
  });

  it("sanitizeCompiledCss 不误删 content 字符串中的注释文本", () => {
    const cleaned = sanitizeCompiledCss(
      '.work-skin-canvas .ws-hero{content:"/* 不是注释 */"}',
      OPTIONS,
    );
    expect(cleaned).toContain('content:"/* 不是注释 */"');
  });

  it("sanitizeCompiledCss 在解析失败时 fail-closed 返回空串", () => {
    expect(sanitizeCompiledCss("/* ARTIST_NOTE_LEAK_MARKER unterminated", OPTIONS)).toBe("");
    expect(sanitizeCompiledCss(".work-skin-canvas .ws-hero{color:red", OPTIONS)).toBe("");
    expect(sanitizeCompiledCss(".a{color:red}}", OPTIONS)).toBe("");
  });
});

describe("P2 作品皮肤沙盒 · 编译产物边界与旧内核残留", () => {
  it("合法 64KB 内原文的编译产物可超过原文预算但仍被接受", () => {
    const raw = Array.from({ length: 2_500 }, (_, index) => `.a${index}{color:red}`).join("");
    expect(Buffer.byteLength(raw, "utf8")).toBeLessThan(65_536);
    const compiled = compile(raw).css;
    expect(Buffer.byteLength(compiled, "utf8")).toBeGreaterThan(65_536);
    expect(sanitizeCompiledCss(compiled, OPTIONS)).not.toBe("");
  });

  it("仍有显式 maxBytes 上限供调用方收紧", () => {
    expect(
      sanitizeCompiledCss(".work-skin-canvas .ws-hero{color:red}", {
        ...OPTIONS,
        maxBytes: 8,
      }),
    ).toBe("");
  });

  it("progid/AlphaImageLoader 与 -ms-filter 旧内核外链被拒绝", () => {
    const loader =
      ".work-skin-canvas .ws-hero{filter:progid:DXImageTransform.Microsoft.AlphaImageLoader(src='https://evil.example/x.png')}";
    expect(sanitizeCompiledCss(loader, OPTIONS)).toBe("");
    const msFilter =
      ".work-skin-canvas .ws-hero{-ms-filter:\"progid:DXImageTransform.Microsoft.AlphaImageLoader(src='https://evil.example/x.png')\"}";
    expect(sanitizeCompiledCss(msFilter, OPTIONS)).toBe("");
  });

  it("@supports 条件中的同页/外链 url() 不触发整表拒绝", () => {
    const compiled =
      "@supports (background:url(https://evil.example/x.png)){.work-skin-canvas .ws-hero{color:red}}";
    expect(sanitizeCompiledCss(compiled, OPTIONS)).not.toBe("");
  });

  it("样式规则内的嵌套 @supports 在编译期剥离，避免读侧整表清空", () => {
    const result = compile(".hero{color:red;@supports (display:grid){display:grid}}");
    expect(result.css).not.toContain("@supports");
    expect(result.css).toContain("color:red");
    expect(hasCode(result.warnings, "css_nested_at_rule")).toBe(true);
  });
});

describe("P2 作品皮肤沙盒 · 已编译产物策略复验", () => {
  const compileLegit = (): string =>
    compile(
      [
        "@keyframes pulse{from{opacity:0}50%{opacity:.5}to{opacity:1}}",
        "@keyframes empty{}",
        "@keyframes fine{.5%{opacity:.25}to{opacity:1}}",
        ".hero{position:sticky;z-index:3;animation:pulse 1.2s ease-in-out infinite;",
        "background:url('/api/media/works/my-work/cover.png') center/cover;",
        "clip-path:polygon(0 0,100% 0,100% 100%);filter:blur(4px);",
        "box-shadow:0 0 4px #000,0 0 8px #111}",
        "@supports (display:grid){.grid{display:grid}}",
      ].join(""),
    ).css;

  it("合法编译产物（keyframes/冻结块/媒体 url/filter/双层阴影/supports）原样通过", () => {
    const compiled = compileLegit();
    expect(compiled).toContain("@keyframes ws-w1-pulse");
    expect(compiled).toContain("@keyframes ws-w1-empty");
    expect(compiled).toContain("@keyframes ws-w1-fine");
    expect(compiled).toContain("@media (prefers-reduced-motion: reduce)");
    expect(compiled).toContain("@supports (display:grid)");
    expect(compiled).toContain("animation:ws-w1-pulse");
    expect(compiled).toContain("background:url('/api/media/works/my-work/cover.png')");
    expect(compiled).toContain("box-shadow:0 0 4px #000,0 0 8px #111");
    expect(sanitizeCompiledCss(compiled, OPTIONS)).toBe(
      `.work-skin-canvas{overflow:clip;contain:layout paint}${compiled}`,
    );
  });

  it("缺少 workId/workSlug 上下文时 fail-closed", () => {
    const compiled = compileLegit();
    expect(sanitizeCompiledCss(compiled)).toBe("");
    expect(sanitizeCompiledCss(compiled, { workId: "", workSlug: "my-work" })).toBe("");
    expect(sanitizeCompiledCss(compiled, { workId: "w1", workSlug: "  " })).toBe("");
  });

  it("超过字节预算时 fail-closed", () => {
    const huge = `.work-skin-canvas .ws-x{--blob:${"a".repeat(70_000)}}`;
    expect(sanitizeCompiledCss(huge, { ...OPTIONS, maxBytes: 65_536 })).toBe("");
  });

  it.each([
    ["未加画布作用域的旧选择器", ".evil{color:red}"],
    ["html 选择器", "html{color:red}"],
    ["body 选择器", ".work-skin-canvas body{color:red}"],
    ["系统 ps- 类", ".work-skin-canvas .ps-shell{color:red}"],
    ["非 ws- 类", ".work-skin-canvas .hero{color:red}"],
    ["非 ws-id- id", ".work-skin-canvas #hero{color:red}"],
    ["非白名单 data-*", ".work-skin-canvas .ws-x[data-theme]{color:red}"],
    ["嵌套规则", ".work-skin-canvas .ws-x{& .ws-y{color:red}}"],
    ["通用兄弟组合器", ".work-skin-canvas ~ .ws-x{color:red}"],
    [":root 伪类", ".work-skin-canvas :root{color:red}"],
  ])("选择器违规整表拒绝：%s", (_name, css) => {
    expect(sanitizeCompiledCss(css, OPTIONS)).toBe("");
  });

  it.each([
    ["position:fixed", ".work-skin-canvas .ws-x{position:fixed}"],
    ["z-index 越界", ".work-skin-canvas .ws-x{z-index:99}"],
    ["filter 超预算", ".work-skin-canvas .ws-x{filter:blur(40px)}"],
    ["filter 非 px", ".work-skin-canvas .ws-x{filter:blur(2rem)}"],
    ["backdrop-filter 超预算", ".work-skin-canvas .ws-x{backdrop-filter:blur(20px)}"],
    ["三层阴影", ".work-skin-canvas .ws-x{box-shadow:0 0 1px #000,0 0 2px #000,0 0 3px #000}"],
    ["外部 url", ".work-skin-canvas .ws-x{background:url(https://evil.example/x.png)}"],
    [
      "越权作品 url",
      ".work-skin-canvas .ws-x{background:url('/api/media/works/other-work/x.png')}",
    ],
    ["注释混淆 url", ".work-skin-canvas .ws-x{background:u/**/rl(https://evil.example/x.png)}"],
    [
      "转义目录穿越 url",
      String.raw`.work-skin-canvas .ws-x{background:url('/api/media/works/my-work/\2e\2e/secret.png')}`,
    ],
    ["expression", ".work-skin-canvas .ws-x{width:expression(alert(1))}"],
    ["转义 expression", ".work-skin-canvas .ws-x{width:e\\78 pression(alert(1))}"],
    ["behavior", ".work-skin-canvas .ws-x{behavior:url(#default#time2)}"],
    ["content attr", ".work-skin-canvas .ws-x{content:attr(data-secret)}"],
    [
      "image-set 外部源",
      '.work-skin-canvas .ws-x{background:image-set("https://evil.example/x.png" 1x)}',
    ],
  ])("声明违规整表拒绝：%s", (_name, css) => {
    expect(sanitizeCompiledCss(css, OPTIONS)).toBe("");
  });

  it("backdrop-filter 预算按整表累计复验", () => {
    const over = [
      ".work-skin-canvas .ws-a{backdrop-filter:blur(4px)}",
      ".work-skin-canvas .ws-b{-webkit-backdrop-filter:blur(4px)}",
      ".work-skin-canvas .ws-c{backdrop-filter:blur(4px)}",
    ].join("");
    expect(sanitizeCompiledCss(over, OPTIONS)).toBe("");
  });

  it.each([
    ["@import", "@import url('https://evil.example/x.css');.work-skin-canvas .ws-x{color:red}"],
    [
      "注释混淆 @import",
      "@im/**/port url('https://evil.example/x.css');.work-skin-canvas .ws-x{color:red}",
    ],
    [
      "未重命名 keyframes",
      "@keyframes fade{from{opacity:0}}.work-skin-canvas .ws-x{animation:fade 1s}",
    ],
    [
      "keyframes 帧内违规声明",
      "@keyframes ws-w1-fade{from{position:fixed}}.work-skin-canvas .ws-x{animation:ws-w1-fade 1s}",
    ],
    ["未知 at-rule", "@foo{.work-skin-canvas .ws-x{color:red}}"],
    [
      "篡改冻结块",
      "@media (prefers-reduced-motion: reduce){.work-skin-canvas *{animation:none !important}}",
    ],
    ["媒体条件不符", "@media screen{.work-skin-canvas .ws-x{color:red}}"],
    ["supports 内违规声明", "@supports (display:grid){.work-skin-canvas .ws-x{position:fixed}}"],
    ["supports 内嵌套 at-rule", "@supports (display:grid){@keyframes ws-w1-x{from{opacity:0}}}"],
  ])("at-rule 违规整表拒绝：%s", (_name, css) => {
    expect(sanitizeCompiledCss(css, OPTIONS)).toBe("");
  });
});

describe("P2 作品皮肤沙盒 · keyframes 重命名", () => {
  it("@keyframes fade 被加上 workId 前缀", () => {
    const css = compile("@keyframes fade{from{opacity:0}to{opacity:1}}").css;
    expect(css).toContain("@keyframes ws-w1-fade");
  });

  it("animation 简写中的 fade 被同步重命名", () => {
    const css = compile(
      "@keyframes fade{from{opacity:0}to{opacity:1}}.hero{animation:fade 1s}",
    ).css;
    expect(css).toContain("animation:ws-w1-fade 1s");
  });

  it("两个不同 keyframes 各自重命名", () => {
    const css = compile(
      "@keyframes fade{from{opacity:0}}.hero{animation:fade 1s}@keyframes pop{to{opacity:1}}.hero{animation:pop 2s}",
    ).css;
    expect(css).toContain("@keyframes ws-w1-fade");
    expect(css).toContain("@keyframes ws-w1-pop");
  });

  it("animation 多名称简写全部重命名", () => {
    const css = compile(
      "@keyframes fade{from{opacity:0}}@keyframes pop{to{opacity:1}}.hero{animation:fade 1s, pop 2s}",
    ).css;
    expect(css).toContain("ws-w1-fade 1s, ws-w1-pop 2s");
  });

  it("动画名重命名稳定且不重复前缀", () => {
    const css = compile("@keyframes ws-w1-fade{from{opacity:0}}.hero{animation-name:fade}").css;
    expect(css).toContain("@keyframes ws-w1-fade");
    expect(css).not.toContain("ws-w1-ws-w1-");
  });
});

describe("P2 作品皮肤沙盒 · reduced-motion 冻结", () => {
  it("存在 keyframes 时追加 prefers-reduced-motion 冻结块", () => {
    const css = compile("@keyframes fade{from{opacity:0}}.hero{animation:fade 1s}").css;
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });

  it("冻结块引用 .work-skin-canvas 与 animation:none !important", () => {
    const css = compile("@keyframes fade{from{opacity:0}}").css;
    expect(css).toContain(".work-skin-canvas *");
    expect(css).toContain(".work-skin-canvas *::before");
    expect(css).toContain(".work-skin-canvas *::after");
    expect(css).toContain("animation:none !important");
  });

  it("没有 keyframes 时不追加冻结块", () => {
    expect(compile(".hero{color:red}").css).not.toContain("prefers-reduced-motion");
  });
});

describe("P2 作品皮肤沙盒 · 声明钳制", () => {
  it("position:fixed 降级为 sticky 并告警", () => {
    const result = compile(".hero{position:fixed}");
    expect(result.css).toContain("position:sticky");
    expect(hasCode(result.warnings, "css_fixed_downgraded")).toBe(true);
  });

  it("position:fixed!important 同样降级", () => {
    const result = compile(".hero{position:fixed!important}");
    expect(result.css).toMatch(/position:\s*sticky\s*!important/);
  });

  it("position:var(--p) 无法注入 fixed，降级为 relative", () => {
    const result = compile(".hero{position:var(--p)}");
    expect(result.css).toMatch(/position:\s*relative/);
    expect(result.css).not.toContain("fixed");
    expect(hasCode(result.warnings, "css_position_blocked")).toBe(true);
  });

  it("转义 f\\69 xed 无法绕过 position 白名单", () => {
    const result = compile(".hero{position:f\\69 xed}");
    expect(result.css).toMatch(/position:\s*sticky/);
    expect(result.css).not.toContain("fixed");
    expect(hasCode(result.warnings, "css_fixed_downgraded")).toBe(true);
  });

  it("z-index:-99 钳制为 -1", () => {
    const result = compile(".hero{z-index:-99}");
    expect(result.css).toContain("z-index:-1");
    expect(hasCode(result.warnings, "css_z_index_clamped")).toBe(true);
  });

  it("z-index:99 钳制为 20", () => {
    const result = compile(".hero{z-index:99}");
    expect(result.css).toContain("z-index:20");
  });

  it("z-index:7 保持不变且不告警", () => {
    const result = compile(".hero{z-index:7}");
    expect(result.css).toContain("z-index:7");
    expect(result.warnings).toHaveLength(0);
  });

  it("z-index:foo 声明被移除", () => {
    const result = compile(".hero{z-index:foo}");
    expect(result.css).not.toContain("z-index");
    expect(hasCode(result.warnings, "css_z_index_clamped")).toBe(true);
  });

  it("filter blur(40px) 钳制为 12px", () => {
    const result = compile(".hero{filter:blur(40px)}");
    expect(result.css).toContain("blur(12px)");
    expect(hasCode(result.warnings, "css_filter_blur_clamped")).toBe(true);
  });

  it("filter blur(3px) 保持不变", () => {
    const result = compile(".hero{filter:blur(3px)}");
    expect(result.css).toContain("blur(3px)");
    expect(result.warnings).toHaveLength(0);
  });

  it("-webkit-filter 与标准 filter 同样钳制", () => {
    const result = compile(".hero{-webkit-filter:blur(40px)}");
    expect(result.css).toContain("blur(12px)");
    expect(result.css).not.toContain("blur(40px)");
    expect(hasCode(result.warnings, "css_filter_blur_clamped")).toBe(true);
  });

  it("filter 中的 var() 被整体移除", () => {
    const result = compile(".hero{filter:var(--blur)}");
    expect(result.css).not.toContain("filter");
    expect(hasCode(result.warnings, "css_filter_blocked")).toBe(true);
  });

  it("backdrop-filter 前两处保留、第三处剥离", () => {
    const result = compile(
      ".a{backdrop-filter:blur(4px)}.b{backdrop-filter:blur(4px)}.c{backdrop-filter:blur(4px)}",
    );
    const occurrences = result.css.match(/backdrop-filter/g) ?? [];
    expect(occurrences).toHaveLength(2);
    expect(hasCode(result.warnings, "css_backdrop_filter_budget")).toBe(true);
  });

  it("backdrop-filter blur(20px) 钳制为 8px", () => {
    const result = compile(".hero{backdrop-filter:blur(20px)}");
    expect(result.css).toContain("blur(8px)");
    expect(hasCode(result.warnings, "css_backdrop_blur_clamped")).toBe(true);
  });

  it("backdrop-filter 中的 env() 被整体移除", () => {
    const result = compile(".hero{backdrop-filter:blur(env(--x))}");
    expect(result.css).not.toContain("backdrop-filter");
    expect(hasCode(result.warnings, "css_backdrop_filter_blocked")).toBe(true);
  });

  it.each(["blur(2rem)", "blur(1in)", "blur(calc(40px))"])(
    "filter 非 px 模糊 %s 被整体剥离",
    (fn) => {
      const result = compile(`.hero{filter:${fn}}`);
      expect(result.css).not.toContain("filter");
      expect(hasCode(result.warnings, "css_filter_blocked")).toBe(true);
    },
  );

  it("backdrop-filter 非 px 模糊被整体剥离", () => {
    const result = compile(".hero{backdrop-filter:blur(2rem)}");
    expect(result.css).not.toContain("backdrop-filter");
    expect(hasCode(result.warnings, "css_backdrop_filter_blocked")).toBe(true);
  });

  it("filter 中非模糊函数不受影响", () => {
    const result = compile(".hero{filter:brightness(2) saturate(1.5)}");
    expect(result.css).toContain("brightness(2)");
    expect(result.warnings).toHaveLength(0);
  });

  it("box-shadow 超过 2 层被截断为 2 层", () => {
    const result = compile(".hero{box-shadow:0 0 1px #000,0 0 2px #000,0 0 3px #000}");
    expect(result.css).not.toContain("3px");
    expect(result.css).toContain("0 0 2px #000");
    expect(hasCode(result.warnings, "css_shadow_layers")).toBe(true);
  });

  it("box-shadow 恰好 2 层保持不变", () => {
    const result = compile(".hero{box-shadow:0 0 1px #000,0 0 2px #000}");
    expect(result.css).toContain("0 0 1px #000,0 0 2px #000");
    expect(hasCode(result.warnings, "css_shadow_layers")).toBe(false);
  });
});

describe("P2 作品皮肤沙盒 · 转义属性名钳制", () => {
  it("转义 position 仍被降级为 sticky", () => {
    const result = compile(String.raw`.hero{\70 osition:fixed}`);
    expect(result.css).toContain("sticky");
    expect(result.css).not.toContain("fixed");
    expect(hasCode(result.warnings, "css_fixed_downgraded")).toBe(true);
  });

  it("转义 position:absolute 允许通过", () => {
    const result = compile(String.raw`.hero{\70 osition:absolute}`);
    expect(result.css).toContain("absolute");
    expect(hasCode(result.warnings, "css_position_blocked")).toBe(false);
  });

  it("转义 z-index 仍被钳制到 20", () => {
    const result = compile(String.raw`.hero{\7a -index:9999}`);
    expect(result.css).toContain("20");
    expect(result.css).not.toContain("9999");
    expect(hasCode(result.warnings, "css_z_index_clamped")).toBe(true);
  });

  it("转义 filter 仍被钳制为 12px", () => {
    const result = compile(String.raw`.hero{\66 ilter:blur(40px)}`);
    expect(result.css).toContain("blur(12px)");
    expect(result.css).not.toContain("blur(40px)");
    expect(hasCode(result.warnings, "css_filter_blur_clamped")).toBe(true);
  });

  it("转义 behavior 属性仍被整体移除", () => {
    const result = compile(String.raw`.hero{\62 ehavior:url(#x)}`);
    expect(result.css).not.toContain("ehavior");
    expect(hasCode(result.warnings, "css_property_blocked")).toBe(true);
  });

  it("转义 fixed 值仍被降级为 sticky", () => {
    const result = compile(String.raw`.hero{position:f\69 xed}`);
    expect(result.css).toContain("sticky");
    expect(result.css).not.toContain("xed");
    expect(hasCode(result.warnings, "css_fixed_downgraded")).toBe(true);
  });

  it("转义 z-index 数值仍被钳制到 20", () => {
    const result = compile(String.raw`.hero{z-index:9\39 99}`);
    expect(result.css).toContain("20");
    expect(result.css).not.toContain("9\\39 99");
    expect(hasCode(result.warnings, "css_z_index_clamped")).toBe(true);
  });

  it("转义 filter blur 值仍被钳制为 12px", () => {
    const result = compile(String.raw`.hero{filter:blur(4\30 px)}`);
    expect(result.css).toContain("blur(12px)");
    expect(hasCode(result.warnings, "css_filter_blur_clamped")).toBe(true);
  });

  it("转义 backdrop-filter blur 值仍被钳制为 8px", () => {
    const result = compile(String.raw`.hero{backdrop-filter:blur(2\30 px)}`);
    expect(result.css).toContain("blur(8px)");
    expect(hasCode(result.warnings, "css_backdrop_blur_clamped")).toBe(true);
  });
});

describe("P2 作品皮肤沙盒 · url() 白名单", () => {
  it("本篇媒体路由的 url() 被保留", () => {
    const result = compile(".hero{background:url(/api/media/works/my-work/a.png)}");
    expect(result.css).toContain("url(/api/media/works/my-work/a.png)");
    expect(result.warnings).toHaveLength(0);
  });

  it("带引号的本篇媒体路由被保留", () => {
    const css = compile('.hero{background:url("/api/media/works/my-work/a.png")}').css;
    expect(css).toContain('url("/api/media/works/my-work/a.png")');
  });

  it("#frag 片段 url() 被保留", () => {
    const css = compile(".hero{filter:url(#frag)}").css;
    expect(css).toContain("url(#frag)");
  });

  it.each([
    "https://evil.example/a.png",
    "//evil.example/a.png",
    "javascript:alert(1)",
    "data:text/html,<b>x</b>",
    "/api/media/works/other-work/a.png",
    "/api/private/x",
    "/api/media/works/my-work/../../etc/passwd",
  ])("外部或越权 url(%s) 被剥离为 none", (url) => {
    const result = compile(`.hero{background:url(${url})}`);
    expect(result.css).not.toContain(url);
    expect(result.css).toContain("none");
    expect(hasCode(result.warnings, "css_external_url")).toBe(true);
  });

  it("javascript: url 的括号残留也不会复原协议", () => {
    const css = compile(".hero{background:url(javascript:alert(1))}").css;
    expect(css).not.toContain("javascript:");
  });

  it("CSS 中的 </style> 被转义，无法逃逸样式标签", () => {
    const css = compile('.hero::after{content:"</style><script>alert(1)</script>"}').css;
    expect(css).not.toContain("</style");
  });

  it("大写 URL() 同样被剥离为 none 并告警", () => {
    const result = compile(".hero{background:URL(https://evil.example/a.png)}");
    expect(result.css).not.toContain("evil.example");
    expect(result.css).toContain("none");
    expect(hasCode(result.warnings, "css_external_url")).toBe(true);
  });

  it("自定义属性中的大写 URL() 也被剥离", () => {
    const result = compile(".hero{--bg:URL(https://evil.example/a.png)}");
    expect(result.css).not.toContain("evil.example");
    expect(hasCode(result.warnings, "css_external_url")).toBe(true);
  });

  it.each([
    String.raw`.hero{background:\75 rl(https://evil.example/a.png)}`,
    String.raw`.hero{background:u\72 l(https://evil.example/a.png)}`,
    ".hero{background:url/**/(https://evil.example/a.png)}",
  ])("转义或注释混淆的 url() 声明整体剥离：%s", (css) => {
    const result = compile(css);
    expect(result.css).not.toContain("evil.example");
    expect(result.css).not.toContain("\\75 rl(");
    expect(result.css).not.toContain("url/**/");
    expect(hasCode(result.warnings, "css_external_url")).toBe(true);
  });

  it("含混淆 url() 的声明整体剥离，不保留其中合法 url()", () => {
    const result = compile(
      String.raw`.hero{background:url(/api/media/works/my-work/a.png), \75 rl(https://evil.example/b.png)}`,
    );
    expect(result.css).not.toContain("evil.example");
    expect(result.css).not.toContain("url(/api/media/works/my-work/a.png)");
    expect(hasCode(result.warnings, "css_external_url")).toBe(true);
  });

  it.each([
    'image-set("https://evil.example/a.png" 1x)',
    '-webkit-image-set("https://evil.example/a.png" 1x)',
    'image("https://evil.example/a.png")',
  ])("image()/image-set() 字符串外链整体剥离：%s", (fn) => {
    const result = compile(`.hero{background-image:${fn}}`);
    expect(result.css).not.toContain("evil.example");
    expect(result.css).not.toContain("image");
    expect(hasCode(result.warnings, "css_external_url")).toBe(true);
  });

  it("image-set() 中的本篇路由同样保守剥离", () => {
    const result = compile(
      ".hero{background-image:image-set(url(/api/media/works/my-work/a.png) 1x)}",
    );
    expect(result.css).not.toContain("image-set");
    expect(hasCode(result.warnings, "css_external_url")).toBe(true);
  });
});

describe("P2 作品皮肤沙盒 · 体积与解析", () => {
  const budgetHead = ".hero{color:red}/*";
  const exactBudgetCss = `${budgetHead}${"x".repeat(65536 - budgetHead.length - 2)}*/`;
  const overBudgetCss = `${budgetHead}${"x".repeat(65536 - budgetHead.length - 1)}*/`;

  it("恰好 65536 字节的 CSS 被接受", () => {
    expect(new TextEncoder().encode(exactBudgetCss).byteLength).toBe(65536);
    const result = compile(exactBudgetCss);
    expect(result.css).not.toBe("");
    expect(hasCode(result.warnings, "css_too_large")).toBe(false);
  });

  it("超过 65536 字节整体拒绝并返回 error 级别", () => {
    const result = compile(overBudgetCss);
    expect(result.css).toBe("");
    const warning = result.warnings.find((entry) => entry.code === "css_too_large");
    expect(warning?.severity).toBe("error");
  });

  it("非法 CSS 返回空串与 css_parse_error", () => {
    const result = compile(".hero{color:red");
    expect(result.css).toBe("");
    const warning = result.warnings.find((entry) => entry.code === "css_parse_error");
    expect(warning?.severity).toBe("error");
  });

  it("空 CSS 返回空串且无告警", () => {
    const result = compile("");
    expect(result.css).toBe("");
    expect(result.warnings).toHaveLength(0);
  });

  it("纯空白 CSS 返回空串且无告警", () => {
    const result = compile("  \n\t ");
    expect(result.css).toBe("");
    expect(result.warnings).toHaveLength(0);
  });

  it("控制字符被移除后正常解析", () => {
    const css = compile(".hero\u0000\u0007{color:red}").css;
    expect(css).toBe(".work-skin-canvas .ws-hero{color:red}");
  });
});

describe("P2 作品皮肤沙盒 · content / behavior", () => {
  it("content: 外链 url() 被替换为 none", () => {
    const result = compile(".hero::after{content:url(https://evil/x)}");
    expect(result.css).not.toContain("https://evil");
    expect(result.css).toContain("content:none");
    expect(hasCode(result.warnings, "css_external_url")).toBe(true);
  });

  it("content: 内部 url() 声明被移除", () => {
    const result = compile(".hero::after{content:url(#frag)}");
    expect(result.css).not.toContain("content");
    expect(hasCode(result.warnings, "css_content_blocked")).toBe(true);
  });

  it("content: attr() 声明被移除", () => {
    const result = compile(".hero::after{content:attr(data-x)}");
    expect(result.css).not.toContain("content");
    expect(hasCode(result.warnings, "css_content_blocked")).toBe(true);
  });

  it("转义 attr() 仍被识别并移除", () => {
    const result = compile(String.raw`.hero::after{content:at\74 r(data-x)}`);
    expect(result.css).not.toContain("content");
    expect(hasCode(result.warnings, "css_content_blocked")).toBe(true);
  });

  it('content: "x" 字符串被保留', () => {
    const result = compile('.hero::after{content:"x"}');
    expect(result.css).toContain('content:"x"');
    expect(result.warnings).toHaveLength(0);
  });

  it("behavior 声明被移除", () => {
    const result = compile(".hero{behavior:url(#default#time2)}");
    expect(result.css).not.toContain("behavior");
    expect(hasCode(result.warnings, "css_property_blocked")).toBe(true);
  });

  it("-moz-binding 声明被移除", () => {
    const result = compile(".hero{-moz-binding:url(https://evil/xbl)}");
    expect(result.css).not.toContain("-moz-binding");
    expect(hasCode(result.warnings, "css_property_blocked")).toBe(true);
  });
});

describe("P2 作品皮肤沙盒 · 色彩策略", () => {
  it("follow_site 下 color 产生 warning 级告警", () => {
    const result = compile(".hero{color:red}", "follow_site");
    const warning = result.warnings.find((entry) => entry.code === "css_color_follow_site");
    expect(warning?.severity).toBe("warning");
  });

  it("follow_site 下 background 不产生色彩告警", () => {
    const result = compile(".hero{background:red}", "follow_site");
    expect(hasCode(result.warnings, "css_color_follow_site")).toBe(false);
  });

  it("custom_only 下 color 不产生告警", () => {
    const result = compile(".hero{color:red}", "custom_only");
    expect(hasCode(result.warnings, "css_color_follow_site")).toBe(false);
  });
});

describe("P2 作品皮肤沙盒 · HTML 清洗", () => {
  it("<script> 被剥离并告警", () => {
    const result = sanitize("<script>alert(1)</script>");
    expect(result.html).toBe("");
    expect(hasCode(result.warnings, "html_script")).toBe(true);
  });

  it("<style> 被剥离并告警", () => {
    const result = sanitize("<style>.a{}</style>");
    expect(result.html).toBe("");
    expect(hasCode(result.warnings, "html_style_tag")).toBe(true);
  });

  it("<iframe> 被剥离并告警", () => {
    const result = sanitize('<iframe src="https://evil.example"></iframe>');
    expect(result.html).toBe("");
    expect(hasCode(result.warnings, "html_embed")).toBe(true);
  });

  it("<form> 被剥离并告警", () => {
    const result = sanitize('<form action="/x"><input name="a"></form>');
    expect(result.html).toBe("");
    expect(hasCode(result.warnings, "html_embed")).toBe(true);
  });

  it("<input> 被剥离并告警", () => {
    const result = sanitize('<input type="text" value="x">');
    expect(result.html).toBe("");
    expect(hasCode(result.warnings, "html_embed")).toBe(true);
  });

  it("onclick 属性被剥离并告警", () => {
    const result = sanitize('<p onclick="steal()">a</p>');
    expect(result.html).toBe("<p>a</p>");
    expect(hasCode(result.warnings, "html_event_handler")).toBe(true);
  });

  it("style 内联属性被剥离并告警", () => {
    const result = sanitize('<p style="color:red">a</p>');
    expect(result.html).toBe("<p>a</p>");
    expect(hasCode(result.warnings, "html_inline_style")).toBe(true);
  });

  it("javascript: href 被剥离但保留安全 rel", () => {
    const result = sanitize('<a href="javascript:alert(1)">x</a>');
    expect(result.html).toContain('rel="noopener noreferrer nofollow"');
    expect(result.html).not.toContain("href=");
    expect(hasCode(result.warnings, "html_javascript_url")).toBe(true);
    expect(hasCode(result.warnings, "html_link_scheme")).toBe(true);
  });

  it("本篇媒体图片保留并补 loading/decoding", () => {
    const result = sanitize('<img src="/api/media/works/my-work/x.png" alt="x">');
    expect(result.html).toContain('src="/api/media/works/my-work/x.png"');
    expect(result.html).toContain('loading="lazy"');
    expect(result.html).toContain('decoding="async"');
    expect(result.warnings).toHaveLength(0);
  });

  it("站外图片被整体移除并告警", () => {
    const result = sanitize('<img src="https://evil.example/x.png" alt="x">');
    expect(result.html).toBe("");
    expect(hasCode(result.warnings, "html_image_url")).toBe(true);
  });

  it.each([
    "/api/media/works/my-work/%2e%2e/x.png",
    "/api/media/works/my-work/..%2f..%2fetc/passwd",
    "/api/media/works/my-work/%2E%2E/secret.png",
    "/api/media/works/my-work/..\\..\\etc\\passwd",
  ])("编码或反斜杠目录穿越图片被移除：%s", (src) => {
    const result = sanitize(`<img src="${src}" alt="x">`);
    expect(result.html).toBe("");
    expect(hasCode(result.warnings, "html_image_url")).toBe(true);
  });

  it("站外 http(s) 链接保留并强制 rel", () => {
    const result = sanitize('<a href="https://example.com/a">x</a>');
    expect(result.html).toContain('href="https://example.com/a"');
    expect(result.html).toContain('rel="noopener noreferrer nofollow"');
    expect(result.warnings).toHaveLength(0);
  });

  it("mailto 链接保留", () => {
    const result = sanitize('<a href="mailto:hello@example.com">x</a>');
    expect(result.html).toContain('href="mailto:hello@example.com"');
    expect(result.warnings).toHaveLength(0);
  });

  it("data: 链接被剥离", () => {
    const result = sanitize('<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>');
    expect(result.html).not.toContain("href=");
    expect(hasCode(result.warnings, "html_link_scheme")).toBe(true);
  });

  it("片段链接保留", () => {
    const result = sanitize('<a href="#note">x</a>');
    expect(result.html).toContain('href="#note"');
    expect(result.html).toContain('rel="noopener noreferrer nofollow"');
  });

  it("class 被改写为 ws- 且 system 类被删除", () => {
    const result = sanitize('<p class="hero ps-x">a</p>');
    expect(result.html).toBe('<p class="ws-hero">a</p>');
  });

  it("允许的 data-bright 属性保留", () => {
    expect(sanitize('<p data-bright="1">a</p>').html).toBe('<p data-bright="1">a</p>');
  });

  it("data-theme 属性被丢弃", () => {
    expect(sanitize('<p data-theme="dark">a</p>').html).toBe("<p>a</p>");
  });

  it("表格与 colspan 保留", () => {
    const html = sanitize('<table><tr><td colspan="2">x</td></tr></table>').html;
    expect(html).toContain("<table>");
    expect(html).toContain('colspan="2"');
  });

  it("<svg> 被移除", () => {
    expect(sanitize('<svg viewBox="0 0 1 1"><rect/></svg>').html).not.toContain("<svg");
  });
});

describe("P2 作品皮肤沙盒 · 文档组合与字数", () => {
  it("sanitizeWorkDocument 合并警告并同时编译两条通道", () => {
    const result = sanitizeWorkDocument(
      { html: '<p class="hero">hi<script>x</script></p>', css: ".hero{color:red}" },
      OPTIONS,
    );
    expect(result.html).toBe('<p class="ws-hero">hi</p>');
    expect(result.css).toContain(".work-skin-canvas .ws-hero");
    expect(hasCode(result.warnings, "html_script")).toBe(true);
  });

  it("sanitizeWorkDocument 对对抗输入不抛异常", () => {
    const result = sanitizeWorkDocument(
      {
        html: '\u0000<p class="ps-x"><img src="https://evil" onerror="x()">a</p>',
        css: "@media print{.x{position:fixed}}",
      },
      OPTIONS,
    );
    expect(typeof result.html).toBe("string");
    expect(typeof result.css).toBe("string");
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it("countWorkskinWords 统计 CJK 字符", () => {
    expect(countWorkskinWords("<p>汉字测试</p>")).toBe(4);
  });

  it("countWorkskinWords 统计标点分隔的拉丁单词", () => {
    expect(countWorkskinWords("<p>hello, world</p>")).toBe(2);
  });

  it("countWorkskinWords 混合 CJK 与拉丁并剥离标签", () => {
    expect(countWorkskinWords("<h1>标题</h1><p>hello</p>")).toBe(3);
  });

  it("countWorkskinWords 对空文档返回 0", () => {
    expect(countWorkskinWords("<p>   </p>")).toBe(0);
  });
});

describe("P2 作品皮肤沙盒 · 确定性", () => {
  it("同一 CSS 编译两次结果完全一致", () => {
    const css = "@keyframes fade{from{opacity:0}}.hero{animation:fade 1s;position:fixed}";
    expect(compile(css).css).toBe(compile(css).css);
  });

  it("同一 HTML 清洗两次结果完全一致", () => {
    const html = '<p class="hero" data-theme="dark" style="x">a<script>y</script></p>';
    expect(sanitize(html).html).toBe(sanitize(html).html);
  });
});

describe("P2 作品皮肤沙盒 · 敌意 CSS 模糊测试", () => {
  it("转义 @import 无法形成真实 at-rule", () => {
    const result = compile(String.raw`@\69 mport url(https://evil/x.css);.hero{color:red}`);
    expect(result.css).toBe("");
    expect(result.css).not.toMatch(/@import/);
    expect(hasCode(result.warnings, "css_parse_error")).toBe(true);
  });

  it("@supports 内嵌 @media 不残留媒体查询", () => {
    const css = compile("@supports (display:grid){@media (min-width:1px){.hero{color:red}}}").css;
    expect(css).not.toContain("@media");
  });

  it("300 个类的选择器炸弹全部被改写", () => {
    const classes = Array.from({ length: 300 }, (_, index) => `.c${index}`).join("");
    const css = compile(`${classes}{color:red}`).css;
    expect(css).toContain(".work-skin-canvas");
    expect(css).not.toMatch(/(^|[\s,])\.c\d/);
  });

  it("超大 z-index 被钳制到 20", () => {
    expect(compile(".hero{z-index:2147483647}").css).toContain("z-index:20");
  });

  it("负 blur 被钳制为 0", () => {
    const result = compile(".hero{filter:blur(-5px)}");
    expect(result.css).toContain("blur(0px)");
  });

  it('url("java\\0script:") 中的控制字符先被剥离再判定', () => {
    const css = compile('.hero{background:url("java\u0000script:alert(1)")}').css;
    expect(css).not.toContain("javascript:");
  });

  it("旧 IE expression() 不触发解析失败", () => {
    const result = compile(".hero{width:expression(alert(1))}");
    expect(typeof result.css).toBe("string");
    expect(result.css).toContain(".work-skin-canvas .ws-hero");
  });

  it("-moz-binding 被移除", () => {
    expect(compile(".hero{-moz-binding:url(https://evil/x)}").css).not.toContain("-moz-binding");
  });

  it("@supports 内的 @font-face 不残留", () => {
    const css = compile('@supports (display:grid){@font-face{font-family:"x";src:url(x)}}').css;
    expect(css).not.toContain("@font-face");
  });

  it("::part 伪元素被保留但选择器仍被作用域化", () => {
    const css = compile(".hero::part(label){color:red}").css;
    expect(css).toBe(".work-skin-canvas .ws-hero::part(label){color:red}");
  });

  it(":host 选择器被丢弃", () => {
    const result = compile(":host{color:red}");
    expect(result.css).toBe("");
  });

  it('[id="ps-x"] 选择器被丢弃', () => {
    expect(compile('[id="ps-x"]{color:red}').css).toBe("");
  });

  it("*{position:fixed;inset:0} 被作用域化且降级", () => {
    const result = compile("*{position:fixed;inset:0}");
    expect(result.css).toContain(".work-skin-canvas *");
    expect(result.css).toContain("position:sticky");
    expect(hasCode(result.warnings, "css_fixed_downgraded")).toBe(true);
  });

  it("@scope 被移除", () => {
    expect(compile("@scope (.a){.hero{color:red}}").css).toBe("");
  });

  it("@starting-style 被移除", () => {
    expect(compile("@starting-style{.hero{opacity:0}}").css).toBe("");
  });

  it("filter:var() 变量走私被拦截", () => {
    const result = compile(".hero{filter:blur(var(--n))}");
    expect(result.css).not.toContain("filter");
    expect(hasCode(result.warnings, "css_filter_blocked")).toBe(true);
  });
});

describe("P2 作品皮肤沙盒 · 敌意 HTML 模糊测试", () => {
  it("id 与 class 双向改写为 ws- 前缀，ps- 保留位被删除", () => {
    const result = sanitize('<h2 id="hero" class="card ps-system-ui">x</h2>');
    expect(result.html).toContain('id="ws-id-hero"');
    expect(result.html).toContain('class="ws-card"');
    expect(result.html).not.toContain("ps-system-ui");
    expect(result.html).not.toContain('id="ps-');
  });

  it("未闭合标签不会抛异常", () => {
    expect(typeof sanitize("<p>a<div><span>b").html).toBe("string");
  });

  it("嵌套 script 全部被移除", () => {
    const html = sanitize("<div><script><script>alert(1)</script></script></div>").html;
    expect(html).not.toContain("<script");
    expect(html).not.toContain("alert");
  });

  it("<img onerror> 被移除", () => {
    const result = sanitize('<img src="x" onerror="alert(1)">');
    expect(result.html).not.toContain("<img");
    expect(hasCode(result.warnings, "html_event_handler")).toBe(true);
  });

  it("实体编码的 javascript: URL 无法保留 href", () => {
    const result = sanitize('<a href="jav&#x61;script:alert(1)">x</a>');
    expect(result.html).not.toContain("href=");
    expect(result.html).not.toContain("javascript");
  });

  it("<math> 被移除", () => {
    expect(sanitize("<math><mi>x</mi></math>").html).not.toContain("<math");
  });

  it("<template> 及其脚本被移除", () => {
    const html = sanitize("<template><script>alert(1)</script></template>").html;
    expect(html).not.toContain("<template");
    expect(html).not.toContain("<script");
  });

  it("<base> 被移除", () => {
    expect(sanitize('<base href="https://evil.example/">').html).not.toContain("<base");
  });

  it("<meta http-equiv> 被移除", () => {
    const html = sanitize('<meta http-equiv="refresh" content="0;url=https://evil">').html;
    expect(html).not.toContain("<meta");
  });

  it("<link rel=stylesheet> 被移除", () => {
    const html = sanitize('<link rel="stylesheet" href="https://evil/x.css">').html;
    expect(html).not.toContain("<link");
  });

  it("<video poster> 被移除", () => {
    const html = sanitize('<video poster="https://evil/x.png"><source src="x"></video>').html;
    expect(html).not.toContain("<video");
  });

  it("<object data> 被移除并告警", () => {
    const result = sanitize('<object data="https://evil/x.swf"></object>');
    expect(result.html).not.toContain("<object");
    expect(hasCode(result.warnings, "html_embed")).toBe(true);
  });

  it("<iframe srcdoc> 被移除并告警", () => {
    const result = sanitize('<iframe srcdoc="<script>alert(1)</script>"></iframe>');
    expect(result.html).not.toContain("<iframe");
    expect(hasCode(result.warnings, "html_embed")).toBe(true);
  });

  it("注释包裹的 script 仍被移除", () => {
    const html = sanitize("<!--<script>alert(1)</script>-->").html;
    expect(html).not.toContain("<script");
  });

  it("内联 style 中的外链被整体剥离", () => {
    const result = sanitize('<div style="background:url(https://evil/x.png)">x</div>');
    expect(result.html).not.toContain("style=");
    expect(result.html).not.toContain("https://evil");
  });

  it("system 类名不残留在 class 属性中", () => {
    expect(sanitize('<p class="ps-shell">a</p>').html).not.toContain("ps-");
  });

  it("data-dim 白名单属性保留", () => {
    expect(sanitize("<h1 data-dim>a</h1>").html).toBe("<h1 data-dim>a</h1>");
  });

  it("协议相对链接被限制", () => {
    const result = sanitize('<a href="//evil.example/x">x</a>');
    expect(result.html).not.toContain("href=");
    expect(hasCode(result.warnings, "html_link_scheme")).toBe(true);
  });

  it("越权媒体路径（目录穿越）图片被移除", () => {
    const result = sanitize('<img src="/api/media/works/my-work/../../etc/passwd">');
    expect(result.html).not.toContain("<img");
    expect(hasCode(result.warnings, "html_image_url")).toBe(true);
  });
});

const DOCX_CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  "</Types>";

const DOCX_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  "</Relationships>";

const WORD_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

const documentXml = (body: string): string =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${WORD_NS}><w:body>${body}</w:body></w:document>`;

const paragraph = (text: string, styleId?: string): string => {
  const pPr = styleId ? `<w:pPr><w:pStyle w:val="${styleId}"/></w:pPr>` : "";
  return `<w:p>${pPr}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
};

const buildDocx = (body: string): Uint8Array =>
  zipSync({
    "[Content_Types].xml": strToU8(DOCX_CONTENT_TYPES),
    "_rels/.rels": strToU8(DOCX_RELS),
    "word/document.xml": strToU8(documentXml(body)),
  });

const sampleDocxBody =
  paragraph("Chapter", "Heading1") +
  "<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold text</w:t></w:r>" +
  '<w:r><w:t xml:space="preserve"> plain 汉字</w:t></w:r></w:p>';

const expectDocxError = async (
  promise: Promise<unknown>,
  code: "docx_empty" | "docx_too_large" | "docx_invalid",
): Promise<void> => {
  await expect(promise).rejects.toBeInstanceOf(DocxImportError);
  await expect(promise).rejects.toMatchObject({ code });
};

describe("P2 .docx 导入器", () => {
  it("把标题、粗体与正文转换为 HTML", async () => {
    const result = await importDocxToHtml(buildDocx(sampleDocxBody));
    expect(result.html).toContain("<h1>Chapter</h1>");
    expect(result.html).toContain("<strong>Bold text</strong>");
    expect(result.html).toContain("汉字");
  });

  it("wordCount 大于 0 且 plainText 含正文", async () => {
    const result = await importDocxToHtml(buildDocx(sampleDocxBody));
    expect(result.wordCount).toBeGreaterThan(0);
    expect(result.plainText).toContain("Chapter");
    expect(result.plainText).toContain("Bold text");
    expect(result.plainText).not.toContain("<");
  });

  it("接受 Uint8Array 与 ArrayBuffer 两种输入", async () => {
    const bytes = buildDocx(sampleDocxBody);
    const fromBytes = await importDocxToHtml(bytes);
    const arrayBuffer = bytes.slice().buffer as ArrayBuffer;
    const fromArrayBuffer = await importDocxToHtml(arrayBuffer);
    expect(fromArrayBuffer.html).toBe(fromBytes.html);
  });

  it("空 buffer 抛出 docx_empty", async () => {
    await expectDocxError(importDocxToHtml(new Uint8Array(0)), "docx_empty");
  });

  it("超过 maxBytes 抛出 docx_too_large", async () => {
    const bytes = buildDocx(sampleDocxBody);
    await expectDocxError(importDocxToHtml(bytes, { maxBytes: 32 }), "docx_too_large");
  });

  it("默认上限为 20 MB", () => {
    expect(DOCX_IMPORT_MAX_BYTES).toBe(20 * 1024 * 1024);
  });

  it("非 ZIP 垃圾字节抛出 docx_invalid", async () => {
    const garbage = new Uint8Array(128).fill(0x41);
    await expectDocxError(importDocxToHtml(garbage), "docx_invalid");
  });

  it("结构损坏的 ZIP 抛出 docx_invalid", async () => {
    const brokenZip = zipSync({ "word/document.xml": strToU8("<x/>") });
    await expectDocxError(importDocxToHtml(brokenZip), "docx_invalid");
  });

  it("mammoth 消息被映射为 docx_message 警告", async () => {
    const result = await importDocxToHtml(
      buildDocx(paragraph("styled", "FancyUnknownStyle") + paragraph("plain")),
    );
    expect(hasCode(result.warnings, "docx_message")).toBe(true);
    expect(result.warnings.every((warning) => warning.severity !== "error")).toBe(true);
  });

  it("mammoth 消息被截断到 50 条", async () => {
    const body = Array.from({ length: 30 }, (_, index) =>
      paragraph(`p${index}`, `UnknownStyle${index}`),
    ).join("");
    const result = await importDocxToHtml(buildDocx(body));
    const messages = result.warnings.filter((warning) => warning.code === "docx_message");
    expect(messages.length).toBeLessThanOrEqual(50);
  });

  it("导入结果不含 style= 内联样式", async () => {
    const result = await importDocxToHtml(buildDocx(sampleDocxBody));
    expect(result.html).not.toMatch(/\sstyle\s*=/i);
  });

  it("docx 文本中的 <script> 被 mammoth 转义，不产生真实标签", async () => {
    const result = await importDocxToHtml(
      buildDocx(paragraph("&lt;script&gt;alert(1)&lt;/script&gt;")),
    );
    expect(result.html).not.toMatch(/<script/i);
    expect(result.html).toContain("&lt;script&gt;");
    expect(hasCode(result.warnings, "docx_script")).toBe(false);
  });

  it("导入后控制字符不残留", async () => {
    const result = await importDocxToHtml(buildDocx(paragraph("a&#x1;b")));
    expect(result.html).not.toContain("\u0001");
  });
});

describe("P2 .docx 原始标记守卫", () => {
  it("剥离 script / style / iframe 与内联 style 并逐项告警", () => {
    const guard = stripDocxUnsafeMarkup(
      '<p style="color:red">a</p><script>x</script><style>.a{}</style><iframe src="https://evil"></iframe>',
    );
    expect(guard.html).not.toMatch(/<script|<style|<iframe|\sstyle\s*=/i);
    expect(hasCode(guard.warnings, "docx_script")).toBe(true);
    expect(hasCode(guard.warnings, "docx_style_tag")).toBe(true);
    expect(hasCode(guard.warnings, "docx_iframe")).toBe(true);
    expect(hasCode(guard.warnings, "docx_inline_style")).toBe(true);
  });

  it("守卫对干净 HTML 不产生告警", () => {
    const guard = stripDocxUnsafeMarkup("<p>hello</p>");
    expect(guard.html).toBe("<p>hello</p>");
    expect(guard.warnings).toHaveLength(0);
  });

  it("守卫移除单引号与无引号 style 属性", () => {
    const guard = stripDocxUnsafeMarkup("<p style='x'>a</p><p style=y>b</p>");
    expect(guard.html).not.toMatch(/style/);
    expect(guard.warnings).toHaveLength(1);
  });
});
