import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../apps/client/src/", import.meta.url));
// Select by source format, never by feature or directory name.
const sourceFile = /\.(?:[cm]?[jt]s|[jt]sx|json|css)$/i;
const corruption = /\uFFFD|\?{3,}/g;
const copyPatterns = [
  corruption,
  /\b(?:Tauri|Rust|SQLite3?|SQLCipher|SQL|FTS5|Turso|libSQL|Capacitor|Vite|React|WebView)\b/gi,
  /\b(?:PKCE|BYOS|Outbox|policy_mask|FOLIOS|THREADS|IPC|API|SDK|DTO|JWT|OAuth2?)\b/gi,
  /\b(?:DevTools|debug|TODO|FIXME|WIP|mock|stub|demo)\b/gi,
  /零网页|零演示|100%\s*原生|实色净纸/g,
  /官方精选|让第一本书/g,
  /调试|联调|开发(?:模式|专用|中)|占位(?:符|文案|页面)|(?:模拟|演示)数据|假数据|待接入/g,
];
const decoder = new TextDecoder("utf-8", { fatal: true });
let files = 0;
let violations = 0;

function report(file, line, problem) {
  violations++;
  console.error(`${relative(root, file)}:${line} ${problem}`);
}

function inspect(file, line, text, visible = true) {
  for (const pattern of visible ? copyPatterns : [corruption]) {
    for (const match of text.matchAll(pattern)) {
      const offset = text.slice(0, match.index).split("\n").length - 1;
      report(
        file,
        line + offset,
        pattern === corruption ? "damaged text" : `UI copy "${match[0]}"`,
      );
    }
  }
}

function isCopy(node) {
  const attr = ts.findAncestor(
    node,
    (n) => ts.isJsxAttribute(n) || ts.isJsxElement(n) || ts.isFunctionLike(n),
  );
  if (attr && ts.isJsxAttribute(attr)) {
    return !/^(?:className|id|key|href|src|type|name|role|data-.*)$/.test(attr.name.getText());
  }
  const parent = node.parent;
  if (
    ts.isPropertyAssignment(parent) &&
    (parent.name === node || /^(?:id|key|kind|type|className)$/.test(parent.name.getText()))
  )
    return false;
  if (ts.isElementAccessExpression(parent) || ts.isCaseClause(parent)) return false;
  if (
    ts.isBinaryExpression(parent) &&
    [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(
      parent.operatorToken.kind,
    )
  )
    return false;
  // A fetch URL can be a template whose first token contains /api/.
  const argument = ts.isTemplateHead(node) ? parent : node;
  const call = argument.parent;
  if (
    (ts.isCallExpression(call) || ts.isNewExpression(call)) &&
    call.arguments?.[0] === argument &&
    /^(?:import|require|fetch|tauriInvoke|lsGet|lsSet|console\.\w+|localStorage\.\w+|listen|(?:window|document)\.(?:addEventListener|removeEventListener)|CustomEvent)$/.test(
      call.expression.getText(),
    )
  )
    return false;
  if (/^(?:https?:\/\/|\/[a-z0-9/_-]+$)/i.test(node.text)) return false;
  return true;
}

function scanSource(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return;
    const jsx = ts.isJsxText(node);
    if (jsx || ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
      const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
      let value = jsx ? node.text.trimStart() : node.text;
      // The TypeScript AST leaves numeric character references intact in JSX.
      if (jsx || ts.isJsxAttribute(node.parent)) {
        value = value.replace(/&#(x[\da-f]+|\d+);/gi, (_, digits) => {
          const point = Number(/^x/i.test(digits) ? "0" + digits : digits);
          return point <= 0x10ffff ? String.fromCodePoint(point) : "\uFFFD";
        });
      }
      inspect(file, line, value, jsx || isCopy(node));
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
}

function scanCss(file, source) {
  // Tokenize quoted strings before interpreting comment delimiters inside them.
  const tokens = /\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g;
  for (const { 0: token, index } of source.matchAll(tokens)) {
    if (token.startsWith("/*")) continue;
    const before = source.slice(0, index);
    const value = token
      .slice(1, -1)
      .replace(/\\([\da-f]{1,6})\s?/gi, (_, hex) =>
        String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)),
      );
    inspect(
      file,
      before.split("\n").length,
      value,
      /(?:\bcontent|--[\w-]+)\s*:[^;{}]*$/i.test(before),
    );
  }
}

function scan(dir) {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (/^(?:\.env|operations$|restore-private|\.codex$)/i.test(item.name)) continue;
    const path = join(dir, item.name);
    if (item.isDirectory()) {
      scan(path);
      continue;
    }
    if (!item.isFile() || !sourceFile.test(item.name)) continue;
    files++;
    const bytes = readFileSync(path);
    let source;
    try {
      source = decoder.decode(bytes);
    } catch {
      report(path, 1, "invalid UTF-8");
      continue;
    }
    if (/\.css$/i.test(path)) scanCss(path, source);
    else scanSource(path, source);
  }
}

scan(root);
console.log(`[verify-client-copy] ${files} files, ${violations} violations`);
if (!files || violations) process.exitCode = 1;
