/**
 * 分级 PII 脱敏与纯外文段判定。
 *
 * 高危：QQ / 手机号 / 邮箱。全部替换为 `〔已隐去〕`。
 * `highRiskFindings` 是“脱敏之后重新扫描的残留数”，验收必须为 0。
 * `lowRiskMasked` 是本次脱敏命中数（含高危替换计数）。
 *
 * 真实姓名来自 OOXML `docProps/core.xml`，整份元数据不进入 HTML / bundle；
 * 这里仅以 `real_name` 记录一条“已丢弃元数据”的审计发现，不参与低危计数。
 */
import type { PiiReport } from "./types.js";

export const PII_MASK = "〔已隐去〕";

const QQ_LABEL_PATTERN =
  /(?:qq|企鹅|扣扣)\s*(?:号|号码|账号|帐户|账户|id)?\s*[:：]?\s*\d{5,12}(?!\d)/gi;
const QQ_BARE_PATTERN = /(?<![\d.])\d{5,12}(?![\d.])/g;
const PHONE_PATTERN = /(?<!\d)1[3-9]\d{9}(?!\d)/g;
const PHONE_CONTEXT_PATTERN = /(?:(?:\+|00)?86[-\s]?)?0\d{2,3}[-\s]?\d{7,8}(?!\d)/g;
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const NUMERIC_CONTEXT_PATTERN = /(?<![\d.])\d+(?![\d.])/g;

const QQ_CONTEXT_BEFORE =
  /(?:qq|企鹅|扣扣|联系方式|联系|加我|私信|账号|帐户|账户)\s*(?:[:：]|是|为|叫做|叫)?\s*$/i;
const QQ_CONTEXT_AFTER = /^\s*(?:[:：]|是|为|叫做|叫)?\s*(?:qq|企鹅|扣扣|联系方式|联系|加我|私信)/i;
const PHONE_CONTEXT_BEFORE =
  /(?:电话|手机|座机|联系方式|联系|tel|phone|mobile)\s*(?:[:：]|是|为|叫做|叫)?\s*$/i;

const CJK_CHAR = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;
const LATIN_CHAR = /[A-Za-z]/u;

export interface PiiScanCounts {
  qq: number;
  phone: number;
  email: number;
}

export interface PiiFinding {
  readonly sourceId: string;
  readonly kind: "qq" | "phone" | "email" | "real_name";
  readonly masked: string;
}

export interface RedactResult {
  readonly text: string;
  readonly report: PiiReport;
  readonly counts: PiiScanCounts;
}

export type PiiAuditSourceKind =
  | "work"
  | "review"
  | "review_postscript"
  | "comment"
  | "salon_post"
  | "event"
  | "author"
  | "collection"
  | "other";

export interface PiiAuditSource {
  readonly id: string;
  readonly kind: PiiAuditSourceKind;
  readonly text: string;
}

export interface PiiSourceAudit {
  readonly id: string;
  readonly kind: PiiAuditSourceKind;
  readonly highRiskFindings: number;
  readonly lowRiskNumericContextFindings: number;
  readonly informationalAuditFindings: number;
}

export interface PiiAuditReport extends PiiReport {
  /** 无联系方式上下文、长度 5–12 的裸数字；仅审计，不作为高危失败。 */
  readonly lowRiskNumericContextFindings: number;
  /** 所有未落入高危区间的裸数字，用于说明全源审计噪声规模。 */
  readonly informationalAuditFindings: number;
  readonly sources: readonly PiiSourceAudit[];
}

type HighRiskKind = "qq" | "phone" | "email";

interface HighRiskMatch {
  readonly kind: HighRiskKind;
  readonly start: number;
  readonly end: number;
  readonly raw: string;
}

function hasContext(
  text: string,
  start: number,
  end: number,
  pattern: RegExp,
  after?: RegExp,
): boolean {
  const before = text.slice(Math.max(0, start - 32), start);
  return pattern.test(before) || (after ? after.test(text.slice(end, end + 32)) : false);
}

function findHighRiskMatches(text: string): HighRiskMatch[] {
  const candidates: HighRiskMatch[] = [];
  const add = (kind: HighRiskKind, match: RegExpMatchArray): void => {
    const start = match.index ?? 0;
    candidates.push({ kind, start, end: start + match[0].length, raw: match[0] });
  };

  for (const match of text.matchAll(QQ_LABEL_PATTERN)) add("qq", match);
  for (const match of text.matchAll(QQ_BARE_PATTERN)) {
    if (
      hasContext(
        text,
        match.index ?? 0,
        (match.index ?? 0) + match[0].length,
        QQ_CONTEXT_BEFORE,
        QQ_CONTEXT_AFTER,
      )
    ) {
      add("qq", match);
    }
  }
  for (const match of text.matchAll(PHONE_PATTERN)) add("phone", match);
  for (const match of text.matchAll(PHONE_CONTEXT_PATTERN)) {
    if (
      hasContext(text, match.index ?? 0, (match.index ?? 0) + match[0].length, PHONE_CONTEXT_BEFORE)
    ) {
      add("phone", match);
    }
  }
  for (const match of text.matchAll(EMAIL_PATTERN)) add("email", match);

  // A labelled QQ/mobile match can overlap its bare numeric candidate. Keep the
  // longest span so one leak is counted and redacted exactly once.
  candidates.sort((left, right) => left.start - right.start || right.end - left.end);
  const accepted: HighRiskMatch[] = [];
  for (const candidate of candidates) {
    const previous = accepted.at(-1);
    if (previous && candidate.start < previous.end) continue;
    accepted.push(candidate);
  }
  return accepted;
}

function maskDigits(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  const tail = digits.slice(-4);
  return `***${tail}`;
}

function maskEmail(raw: string): string {
  const at = raw.lastIndexOf("@");
  if (at <= 0) return "***";
  return `${raw.slice(0, 1)}***${raw.slice(at)}`;
}

function findingFor(sourceId: string, match: HighRiskMatch): PiiFinding {
  if (match.kind === "email") {
    return { sourceId, kind: "email", masked: `email:${maskEmail(match.raw)}` };
  }
  return {
    sourceId,
    kind: match.kind,
    masked: `${match.kind}:${maskDigits(match.raw)}`,
  };
}

const FINDING_KIND_ORDER: readonly HighRiskKind[] = ["qq", "phone", "email"];

export function countPii(text: string): PiiScanCounts {
  const matches = findHighRiskMatches(text);
  return {
    qq: matches.filter((match) => match.kind === "qq").length,
    phone: matches.filter((match) => match.kind === "phone").length,
    email: matches.filter((match) => match.kind === "email").length,
  };
}

function isInsideHighRisk(match: RegExpMatchArray, highRisk: readonly HighRiskMatch[]): boolean {
  const start = match.index ?? 0;
  const end = start + match[0].length;
  return highRisk.some((candidate) => start < candidate.end && end > candidate.start);
}

/** 扫描原始文本，返回不含原文的高危发现与低危数字噪声分层。 */
export function auditPii(sources: readonly PiiAuditSource[]): PiiAuditReport {
  const findings: PiiFinding[] = [];
  const sourceAudits: PiiSourceAudit[] = [];
  let lowRiskNumericContextFindings = 0;
  let informationalAuditFindings = 0;

  for (const source of sources) {
    const highRisk = findHighRiskMatches(source.text);
    const sourceFindings = FINDING_KIND_ORDER.flatMap((kind) =>
      highRisk.filter((match) => match.kind === kind).map((match) => findingFor(source.id, match)),
    );
    findings.push(...sourceFindings);

    let sourceLowRisk = 0;
    let sourceInformational = 0;
    for (const numeric of source.text.matchAll(NUMERIC_CONTEXT_PATTERN)) {
      if (isInsideHighRisk(numeric, highRisk)) continue;
      sourceInformational += 1;
      if (numeric[0].length >= 5 && numeric[0].length <= 12) sourceLowRisk += 1;
    }
    lowRiskNumericContextFindings += sourceLowRisk;
    informationalAuditFindings += sourceInformational;
    sourceAudits.push({
      id: source.id,
      kind: source.kind,
      highRiskFindings: sourceFindings.length,
      lowRiskNumericContextFindings: sourceLowRisk,
      informationalAuditFindings: sourceInformational,
    });
  }

  return {
    highRiskFindings: findings.length,
    lowRiskMasked: 0,
    lowRiskNumericContextFindings,
    informationalAuditFindings,
    findings,
    sources: sourceAudits,
  };
}

/** 对任意文本做一次高危 PII 替换，返回脱敏文本与审计报告。 */
export function redactPii(text: string, sourceId: string): RedactResult {
  const matches = findHighRiskMatches(text);
  const findings = FINDING_KIND_ORDER.flatMap((kind) =>
    matches.filter((match) => match.kind === kind).map((match) => findingFor(sourceId, match)),
  );
  let next = text;
  for (const match of [...matches].sort((left, right) => right.start - left.start)) {
    next = `${next.slice(0, match.start)}${PII_MASK}${next.slice(match.end)}`;
  }

  // 脱敏后重新扫描；正常情况下必然为 0，作为回归护栏。
  const residual = countPii(next);
  const highRiskFindings = residual.qq + residual.phone + residual.email;

  return {
    text: next,
    report: {
      highRiskFindings,
      lowRiskMasked: findings.length,
      findings,
    },
    counts: {
      qq: findings.filter((finding) => finding.kind === "qq").length,
      phone: findings.filter((finding) => finding.kind === "phone").length,
      email: findings.filter((finding) => finding.kind === "email").length,
    },
  };
}

export function maskPii(text: string): string {
  return redactPii(text, "audit").text;
}

/** 记录一条“已从 OOXML 元数据中丢弃真名”的发现（内容不保留真名）。 */
export function realNameFinding(sourceId: string): PiiFinding {
  return { sourceId, kind: "real_name", masked: PII_MASK };
}

export function mergePiiReports(reports: readonly PiiReport[]): PiiReport {
  let highRiskFindings = 0;
  let lowRiskMasked = 0;
  const findings: PiiFinding[] = [];
  for (const report of reports) {
    highRiskFindings += report.highRiskFindings;
    lowRiskMasked += report.lowRiskMasked;
    findings.push(...report.findings);
  }
  return { highRiskFindings, lowRiskMasked, findings };
}

export function withExtraFindings(report: PiiReport, findings: readonly PiiFinding[]): PiiReport {
  return {
    highRiskFindings: report.highRiskFindings,
    lowRiskMasked: report.lowRiskMasked,
    findings: [...report.findings, ...findings],
  };
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function htmlToPlainText(html: string): string {
  const withoutBlocks = html
    .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\s*br\s*\/?\s*>/gi, "\n")
    .replace(/<\s*\/\s*p\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeHtmlEntities(withoutBlocks);
}

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_match, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 16)),
    );
}

/** 去空白后的有效字符数。 */
export function countEffectiveChars(text: string): number {
  return Array.from(text).filter((char) => !/\s/u.test(char)).length;
}

/**
 * 纯外文段判定：CJK 占比 < 5%，且拉丁字母占非空白字符 >= 60% → "en"；
 * 不含 CJK、但也不是拉丁文（如西里尔/希腊文）→ "und"；中文段 → null。
 */
export function classifyParagraphLang(text: string): "en" | "und" | null {
  const compact = Array.from(text).filter(
    (char) =>
      !/\s/u.test(char) &&
      !/[，。！？；：、“”‘’（）《》〈〉【】…—·,.!?;:'"()<>[\]{}/\\|@#$%^&*+=~`_-]/u.test(char),
  );
  if (compact.length === 0) return null;
  const cjk = compact.filter((char) => CJK_CHAR.test(char)).length;
  const latin = compact.filter((char) => LATIN_CHAR.test(char)).length;
  if (cjk / compact.length >= 0.05) return null;
  if (latin / compact.length >= 0.6) return "en";
  const letters = compact.filter((char) => /\p{L}/u.test(char)).length;
  return letters >= 3 ? "und" : null;
}

/** 为 HTML 纯外文段补 `lang` 属性；其他段落原样保留。 */
export function applyParagraphLanguages(html: string): string {
  return html.replace(
    /<p(\s[^>]*)?>([\s\S]*?)<\/p>/gi,
    (full, attrs: string | undefined, inner: string) => {
      if (/\slang\s*=/i.test(attrs ?? "")) return full;
      const lang = classifyParagraphLang(htmlToPlainText(inner));
      if (lang === null) return full;
      return `<p lang="${lang}"${attrs ?? ""}>${inner}</p>`;
    },
  );
}

/** 最小 HTML 消毒：移除脚本/样式/事件属性/javascript: 链接。 */
export function sanitizeHtml(html: string): string {
  return html
    .replace(/<\s*(script|style|iframe|object|embed)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\s*(script|style|iframe|object|embed)[^>]*\/?\s*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|src)\s*=\s*("|')\s*javascript:[^"']*\2/gi, '$1="#"');
}
