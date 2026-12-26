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
  /官方精选|让第一本书|离线写下的随笔|精选书单/g,
  /DAWN\s+SUN-BIRD/gi,
  /暂不支持/g,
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

function isCopy(node, value) {
  // A call's identifier may itself be a concatenation or an interpolated event name.
  // Stop at the argument boundary so payloads and callback bodies are still audited.
  while (
    ts.isParenthesizedExpression(node.parent) ||
    ts.isAsExpression(node.parent) ||
    ts.isTemplateSpan(node.parent) ||
    ts.isTemplateExpression(node.parent) ||
    (ts.isBinaryExpression(node.parent) &&
      node.parent.operatorToken.kind === ts.SyntaxKind.PlusToken)
  ) {
    node = node.parent;
  }
  const attr = ts.findAncestor(
    node,
    (n) => ts.isJsxAttribute(n) || ts.isJsxElement(n) || ts.isFunctionLike(n),
  );
  if (
    attr &&
    ts.isJsxAttribute(attr) &&
    /^(?:className|id|key|href|src|type|name|role|data-.*)$/.test(attr.name.getText())
  )
    return false;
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
  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
    const callee = parent.expression.getText();
    if (/(?:^|\.)emitTo$/.test(callee) && parent.arguments?.[1] === node) return false;
    if (
      parent.arguments?.[0] === node &&
      /^(?:import|require|fetch|lsGet|lsSet|console\.\w+|localStorage\.\w+|(?:[\w$.]+\.)?(?:tauriInvoke|invoke|listen|once|emit|emitTo|addEventListener|removeEventListener|CustomEvent|Event))$/.test(
        callee,
      )
    )
      return false;
  }
  return !/^(?:https?:\/\/|\/[a-z0-9/_-]+$)/i.test(value);
}

function literalText(node) {
  if (ts.isJsxText(node) || (ts.isStringLiteral(node) && ts.isJsxAttribute(node.parent))) {
    // TypeScript leaves numeric character references intact in JSX.
    return node.text.replace(/&#(x[\da-f]+|\d+);/gi, (_, digits) => {
      const point = Number(/^x/i.test(digits) ? "0" + digits : digits);
      return point <= 0x10ffff ? String.fromCodePoint(point) : "\uFFFD";
    });
  }
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node))
    return literalText(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = literalText(node.left);
    const right = literalText(node.right);
    if (left !== undefined && right !== undefined) return left + right;
  }
  if (ts.isTemplateExpression(node)) {
    let value = node.head.text;
    for (const span of node.templateSpans) {
      const part = literalText(span.expression);
      if (part === undefined) return;
      value += part + span.literal.text;
    }
    return value;
  }
}

function scanSource(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const lineOf = (node) => tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;

  // Join only contiguous rendered text. A dynamic value or a new block ends the run.
  function visitChildren(children) {
    let text = "";
    let line;
    function flush() {
      if (text) inspect(file, line, text);
      text = "";
    }
    function append(child) {
      if (ts.isJsxFragment(child)) return child.children.forEach(append);
      if (
        ts.isJsxElement(child) &&
        /^(?:span|b|i|em|strong|small|mark|u)$/.test(child.openingElement.tagName.getText())
      ) {
        visit(child.openingElement);
        return child.children.forEach(append);
      }
      if (ts.isJsxExpression(child) && !child.expression) return; // JSX comment
      const part = literalText(ts.isJsxExpression(child) ? child.expression : child);
      if (part === undefined) {
        flush();
        visit(child);
      } else {
        if (!text) line = lineOf(child);
        text += ts.isJsxText(child) ? part.replace(/[ \t]*\r?\n\s*/g, "") : part;
      }
    }
    children.forEach(append);
    flush();
  }

  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      if (ts.isJsxElement(node)) visit(node.openingElement);
      return visitChildren(node.children);
    }
    const value = literalText(node);
    if (value !== undefined) {
      inspect(file, lineOf(node), value, isCopy(node, value));
      return;
    }
    if (ts.isTemplateExpression(node)) {
      // A dynamic substitution separates runs, but static substitutions on
      // either side still form contiguous copy.
      let text = node.head.text;
      let line = lineOf(node);
      for (const span of node.templateSpans) {
        const part = literalText(span.expression);
        if (part === undefined) {
          inspect(file, line, text, isCopy(node, text));
          visit(span.expression);
          text = "";
          line = lineOf(span.literal);
        } else {
          text += part;
        }
        text += span.literal.text;
      }
      inspect(file, line, text, isCopy(node, text));
      return;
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
