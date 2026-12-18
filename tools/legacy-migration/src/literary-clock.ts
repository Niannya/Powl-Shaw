/**
 * 文学时钟语料：从已转换作品正文中抽取中文时间短语与自然时段意象，保留前后上下文。
 *
 * 时间映射与分级（保留“镜[子时]”“[一点]”等中文双关趣味，同时通过分槽/分短语限额避免单槽挤占）：
 * - `exact`：数字时刻 `HH:MM`、带时段前缀钟点（`凌晨三点`/`下午两点`）、明确分刻（`六点半`/`九点一刻`）、
 *   无前缀 12 小时制钟点（标记 `twelveHour: true`）、以及 `正午`/`午夜`/`子夜`；
 * - `shichen`：十二时辰（子 00:00、丑 02:00……亥 22:00，含“镜子时”等趣味命中），精确命中中点 ±15 分，
 *   并在所属完整两小时时辰内参与兜底；
 * - `period`：8 个覆盖全天 24 小时的自然时段意象词（深夜/破晓/清晨/上午/正午/午后/黄昏/入夜），
 *   仅在所属自然时段内参与未命中精确时刻时的零错配兜底；
 * - 无法解析时用 `(index*37)%24` 的确定性小时兜底，保证跨进程可重放。
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { LiteraryClockEntry, LiteraryClockPeriod, LiteraryClockPrecision } from "./types.js";

export interface ClockWork {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly authorDisplayText: string | null;
  readonly text: string;
}

const SHICHEN: Readonly<
  Record<string, { readonly hour: number; readonly period: LiteraryClockPeriod }>
> = {
  子: { hour: 0, period: "late_night" },
  丑: { hour: 2, period: "late_night" },
  寅: { hour: 4, period: "dawn" },
  卯: { hour: 6, period: "dawn" },
  辰: { hour: 8, period: "morning" },
  巳: { hour: 10, period: "late_morning" },
  午: { hour: 12, period: "noon" },
  未: { hour: 14, period: "afternoon" },
  申: { hour: 16, period: "afternoon" },
  酉: { hour: 18, period: "dusk" },
  戌: { hour: 20, period: "evening" },
  亥: { hour: 22, period: "evening" },
};

const CHINESE_DIGITS: Readonly<Record<string, number>> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const NUMERAL = "(?:[零〇一二两三四五六七八九十]{1,3}|\\d{1,2})";
const DAY_PERIOD_PREFIXES =
  "凌晨|黎明|拂晓|清晨|早晨|早上|大清早|今早|明早|上午|中午|正午|午间|晌午|下午|午后|傍晚|黄昏|日暮|晚上|晚间|傍夜|夜里|今夜|昨夜|深夜|半夜|夜半|午夜";

interface PeriodSpec {
  readonly period: LiteraryClockPeriod;
  readonly anchorTime: string;
  readonly pattern: RegExp;
}

const PERIOD_SPECS: readonly PeriodSpec[] = [
  {
    period: "late_night",
    anchorTime: "01:30",
    pattern: /(深夜|夜深|半夜|凌晨|夜半|三更|更深|夜阑|星夜|孤灯|夜已深|深更半夜)/gu,
  },
  {
    period: "dawn",
    anchorTime: "05:15",
    pattern: /(破晓|黎明|拂晓|晨曦|天微亮|天色微明|曙光|东方既白|启明星|日出|五更)/gu,
  },
  {
    period: "morning",
    anchorTime: "07:45",
    pattern: /(清晨|早晨|晨光|朝阳|朝霞|晨雾|晨风|晨露|晨钟|晨间)/gu,
  },
  {
    period: "late_morning",
    anchorTime: "10:15",
    pattern: /(上午|日上三竿|午前|近午|临近中午|晌午前)/gu,
  },
  {
    period: "noon",
    anchorTime: "12:15",
    pattern: /(中午|晌午|日中|午间|烈日当空|日正当中)/gu,
  },
  {
    period: "afternoon",
    anchorTime: "15:15",
    pattern: /(午后|下午|斜阳|日头偏西|西斜|日影西斜|过午)/gu,
  },
  {
    period: "dusk",
    anchorTime: "18:15",
    pattern: /(黄昏|傍晚|暮色|日落|夕阳|晚霞|薄暮|落日|残阳|暮霭|日暮|霞光|夕照|落晖)/gu,
  },
  {
    period: "evening",
    anchorTime: "20:45",
    pattern:
      /(入夜|夜幕|华灯初上|晚风|夜色|夜晚|初夜|傍夜|晚间|夜风|星光|月色|月光|万家灯火|灯火通明)/gu,
  },
];

export function periodForMinutes(totalMinutes: number): LiteraryClockPeriod {
  const m = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  if (m >= 240 && m < 390) return "dawn"; // 04:00–06:29
  if (m >= 390 && m < 540) return "morning"; // 06:30–08:59
  if (m >= 540 && m < 690) return "late_morning"; // 09:00–11:29
  if (m >= 690 && m < 810) return "noon"; // 11:30–13:29
  if (m >= 810 && m < 1020) return "afternoon"; // 13:30–16:59
  if (m >= 1020 && m < 1170) return "dusk"; // 17:00–19:29
  if (m >= 1170 && m < 1380) return "evening"; // 19:30–22:59
  return "late_night"; // 23:00–03:59
}

function parseChineseNumber(raw: string): number | null {
  if (/^\d+$/u.test(raw)) {
    const value = Number.parseInt(raw, 10);
    return Number.isFinite(value) ? value : null;
  }
  if (raw === "十") return 10;
  if (raw.startsWith("十")) {
    const rest = raw.slice(1);
    const unit = rest.length === 0 ? 1 : (CHINESE_DIGITS[rest] ?? null);
    return unit === null ? null : 10 + unit;
  }
  if (raw.endsWith("十")) {
    const tens = CHINESE_DIGITS[raw.slice(0, -1)] ?? null;
    return tens === null ? null : tens * 10;
  }
  if (raw.includes("十")) {
    const [tensRaw, onesRaw] = raw.split("十");
    const tens = tensRaw === undefined || tensRaw.length === 0 ? 1 : CHINESE_DIGITS[tensRaw];
    const ones = onesRaw === undefined || onesRaw.length === 0 ? 0 : CHINESE_DIGITS[onesRaw];
    if (tens === undefined || ones === undefined) return null;
    return tens * 10 + ones;
  }
  const single = CHINESE_DIGITS[raw];
  return single ?? null;
}

function formatTime(hour: number, minute: number): string {
  const normalizedHour = ((hour % 24) + 24) % 24;
  const normalizedMinute = Math.max(0, Math.min(59, minute));
  return `${String(normalizedHour).padStart(2, "0")}:${String(normalizedMinute).padStart(2, "0")}`;
}

function fallbackTime(index: number): string {
  // 与任务契约一致：未知时刻按 (index * 37) % 24:00 的整点确定性铺开。
  return formatTime((index * 37) % 24, 0);
}

interface TimeMatch {
  readonly start: number;
  readonly end: number;
  readonly phrase: string;
  readonly time: string;
  readonly precision: LiteraryClockPrecision;
  readonly period: LiteraryClockPeriod;
  readonly twelveHour: boolean;
  /** Higher rank wins when balancing slots (`3` digital/prefixed, `2` explicit min/shichen/fixed, `1` bare pun / period). */
  readonly priority: number;
}

function adjustHour(hour: number, prefix: string): number {
  if (
    [
      "下午",
      "午后",
      "傍晚",
      "黄昏",
      "日暮",
      "晚上",
      "晚间",
      "傍夜",
      "夜里",
      "今夜",
      "昨夜",
    ].includes(prefix) &&
    hour >= 1 &&
    hour < 12
  ) {
    return hour + 12;
  }
  if (["凌晨", "半夜", "夜半", "午夜"].includes(prefix) && hour === 12) {
    return 0;
  }
  return hour;
}

const CONTEXT_PM_HINT = /(?:下午|午后|傍晚|黄昏|日暮|晚上|晚间|傍夜|夜里|今夜|昨夜)\s*$/u;
const CONTEXT_AM_HINT = /(?:凌晨|黎明|拂晓|清晨|早晨|早上|大清早|今早|明早|上午)\s*$/u;

function parseHourPhrase(phrase: string): {
  readonly time: string;
  readonly minutes: number;
  readonly twelveHour: boolean;
  readonly priority: number;
} | null {
  const prefix = new RegExp(`^(${DAY_PERIOD_PREFIXES})`, "u").exec(phrase)?.[1] ?? "";
  const core = prefix.length > 0 ? phrase.slice(prefix.length) : phrase;
  const match = new RegExp(
    `^(${NUMERAL})\\s*([点时])(?:\\s*(${NUMERAL})\\s*分|\\s*(一刻|半|三刻|整|钟))?`,
    "u",
  ).exec(core.trim());
  if (!match) return null;
  const hourRaw = match[1];
  if (hourRaw === undefined) return null;
  const rawHour = parseChineseNumber(hourRaw);
  if (rawHour === null || rawHour > 23) return null;
  let minute = 0;
  const minuteRaw = match[3];
  const suffixRaw = match[4];
  if (minuteRaw !== undefined) {
    const parsed = parseChineseNumber(minuteRaw);
    if (parsed === null || parsed > 59) return null;
    minute = parsed;
  } else if (suffixRaw === "一刻") minute = 15;
  else if (suffixRaw === "半") minute = 30;
  else if (suffixRaw === "三刻") minute = 45;

  const adjustedHour = adjustHour(rawHour, prefix);
  const hasExplicitMinute = minuteRaw !== undefined || suffixRaw !== undefined;
  const twelveHour = prefix.length === 0 && rawHour >= 1 && rawHour <= 11;
  const priority =
    prefix.length > 0 ? 3 : hasExplicitMinute || rawHour === 0 || rawHour >= 12 ? 2 : 1;
  return {
    time: formatTime(adjustedHour, minute),
    minutes: adjustedHour * 60 + minute,
    twelveHour,
    priority,
  };
}

function collectMatches(text: string): TimeMatch[] {
  const matches: TimeMatch[] = [];
  const coveredRanges: { start: number; end: number }[] = [];

  const overlapsExisting = (start: number, end: number): boolean =>
    coveredRanges.some((r) => start < r.end && end > r.start);

  const push = (
    match: RegExpExecArray,
    info: {
      time: string;
      precision: LiteraryClockPrecision;
      period: LiteraryClockPeriod;
      twelveHour: boolean;
      priority: number;
    },
    dedupeOverlap = false,
  ): void => {
    const phrase = match[0].trim();
    if (phrase.length === 0) return;
    const offset = match.index + match[0].indexOf(phrase);
    const end = offset + phrase.length;
    if (dedupeOverlap && overlapsExisting(offset, end)) return;
    matches.push({ start: offset, end, phrase, ...info });
    if (info.precision !== "period") {
      coveredRanges.push({ start: offset, end });
    }
  };

  // 1. Digital clock times (`19:48`, `08:30`, optionally preceded by `晚间`/`下午`/`凌晨` etc.)
  const clockPattern = new RegExp(
    `(?:(?:${DAY_PERIOD_PREFIXES})\\s*)?(?<!\\d)([01]?\\d|2[0-3])[:：]([0-5]\\d)(?!\\d)`,
    "gu",
  );
  for (const match of text.matchAll(clockPattern)) {
    const rawHour = Number.parseInt(match[1] ?? "", 10);
    const minute = Number.parseInt(match[2] ?? "", 10);
    if (!Number.isFinite(rawHour) || !Number.isFinite(minute)) continue;
    const prefixMatch = new RegExp(`^(${DAY_PERIOD_PREFIXES})`, "u").exec(match[0].trim());
    const prefix = prefixMatch?.[1] ?? "";
    const precedingSlice = text.slice(Math.max(0, (match.index ?? 0) - 6), match.index ?? 0);
    const inferredPrefix =
      prefix ||
      (CONTEXT_PM_HINT.exec(precedingSlice)?.[0]?.trim() ?? "") ||
      (CONTEXT_AM_HINT.exec(precedingSlice)?.[0]?.trim() ?? "");
    const hour = adjustHour(rawHour, inferredPrefix);
    const totalMinutes = hour * 60 + minute;
    push(match as RegExpExecArray, {
      time: formatTime(hour, minute),
      precision: "exact",
      period: periodForMinutes(totalMinutes),
      twelveHour: false,
      priority: 4,
    });
  }

  // 2. Hour phrases (`凌晨三点`, `下午两点半`, `六点一刻`, and playful `一点`/`一时`)
  const hourPhrasePattern = new RegExp(
    `(?:${DAY_PERIOD_PREFIXES})?\\s*${NUMERAL}\\s*[点时](?:\\s*${NUMERAL}\\s*分|\\s*(?:一刻|半|三刻|整|钟))?`,
    "gu",
  );
  for (const match of text.matchAll(hourPhrasePattern)) {
    const parsed = parseHourPhrase(match[0]);
    if (parsed !== null) {
      push(
        match as RegExpExecArray,
        {
          time: parsed.time,
          precision: "exact",
          period: periodForMinutes(parsed.minutes),
          twelveHour: parsed.twelveHour,
          priority: parsed.priority,
        },
        true,
      );
    }
  }

  // 3. Twelve traditional shichen (keeps playful matches like `镜[子时]`!)
  const shichenPattern = /([子丑寅卯辰巳午未申酉戌亥])时(?:\s*(一刻|半|三刻))?/gu;
  for (const match of text.matchAll(shichenPattern)) {
    const spec = SHICHEN[match[1] ?? ""];
    if (spec === undefined) continue;
    const suffix = match[2];
    const offset = suffix === "一刻" ? 15 : suffix === "半" ? 30 : suffix === "三刻" ? 45 : 0;
    push(
      match as RegExpExecArray,
      {
        time: formatTime(spec.hour, offset),
        precision: "shichen",
        period: spec.period,
        twelveHour: false,
        priority: 3,
      },
      true,
    );
  }

  // 4. Fixed pinpoint markers (`正午`, `午夜`, `子夜`, `黄昏`)
  const fixedPattern = /(正午|午夜|子夜|黄昏)/gu;
  for (const match of text.matchAll(fixedPattern)) {
    const word = match[1];
    if (word === "正午") {
      push(
        match as RegExpExecArray,
        { time: "12:00", precision: "exact", period: "noon", twelveHour: false, priority: 2 },
        true,
      );
    } else if (word === "午夜" || word === "子夜") {
      push(
        match as RegExpExecArray,
        { time: "00:00", precision: "exact", period: "late_night", twelveHour: false, priority: 2 },
        true,
      );
    } else if (word === "黄昏") {
      push(
        match as RegExpExecArray,
        { time: "18:00", precision: "exact", period: "dusk", twelveHour: false, priority: 2 },
        true,
      );
    }
  }

  // 5. Natural time-of-day imagery words (8 diurnal periods covering all 24h)
  for (const spec of PERIOD_SPECS) {
    for (const match of text.matchAll(spec.pattern)) {
      push(
        match as RegExpExecArray,
        {
          time: spec.anchorTime,
          precision: "period",
          period: spec.period,
          twelveHour: false,
          priority: 1,
        },
        true,
      );
    }
  }

  matches.sort((a, b) => a.start - b.start || a.end - b.end);
  return matches;
}

const SENTENCE_BREAK_BEFORE = /[。！？!?\n]/gu;
const SENTENCE_BREAK_AFTER = /[。！？!?…」』\n]/u;
const CONTEST_HEADER_NOISE = /^(?:科幻组|奇幻组|文学组|第[一二三四五六七八九十\d]+[届轮组])/u;

function context(text: string, match: TimeMatch): { before: string; after: string } {
  const rawBefore = text.slice(Math.max(0, match.start - 56), match.start);
  let beforeClip = rawBefore;
  let lastBreak = -1;
  for (const m of rawBefore.matchAll(SENTENCE_BREAK_BEFORE)) {
    if (m.index !== undefined) lastBreak = m.index + m[0].length;
  }
  if (lastBreak >= 0 && rawBefore.length - lastBreak <= 38) {
    beforeClip = rawBefore.slice(lastBreak);
  } else {
    const chars = Array.from(rawBefore);
    beforeClip = chars.slice(Math.max(0, chars.length - 30)).join("");
    const clauseBreak = beforeClip.search(/[，,、；;：:]/u);
    if (clauseBreak >= 0 && beforeClip.length - clauseBreak - 1 >= 6) {
      beforeClip = beforeClip.slice(clauseBreak + 1);
    }
  }
  const before = beforeClip
    .replace(/\s+/gu, " ")
    .replace(/^[，,、；;：:。！？!?…—\s]+/u, "")
    .trim();

  const rawAfter = text.slice(match.end, match.end + 56);
  const afterChars = Array.from(rawAfter);
  let afterClip = afterChars.slice(0, 32).join("");
  const endIdx = rawAfter.search(SENTENCE_BREAK_AFTER);
  if (endIdx >= 0 && endIdx <= 48) {
    let end = endIdx + 1;
    if (rawAfter[endIdx] === "…" && rawAfter[end] === "…") end += 1;
    if (rawAfter[end] === "」" || rawAfter[end] === "』" || rawAfter[end] === "”") end += 1;
    afterClip = rawAfter.slice(0, end);
  }
  const after = afterClip.replace(/\s+/gu, " ").trim();
  return { before, after };
}

function splitSentences(text: string): string[] {
  return text
    .split(/[。！？!?]+/u)
    .map((sentence) => sentence.replace(/\s+/gu, " ").trim())
    .filter((sentence) => sentence.length >= 8 && sentence.length <= 80);
}

function isReadableQuote(before: string, phrase: string, after: string): boolean {
  const full = `${before}${phrase}${after}`.trim();
  if (full.length < 6) return false;
  if (CONTEST_HEADER_NOISE.test(full)) return false;
  // Reject bare log/diary timestamps like `[2052年11月25日 10:44]` or `2024/1/19 22:35 晴`
  const surrounding = `${before} ${after}`
    .replace(/\d{2,4}\s*[年/.-]\s*\d{1,2}\s*[月/.-]\s*\d{1,2}\s*日?/gu, "")
    .replace(/(?:星期|周)[一二三四五六日天]|(?:晴|阴|雨|雪|多云)$/gu, "")
    .replace(/[\d\s[\]()（）【】「」『』“”"'.,，。！？!?：:;；、—…\-/~·]/gu, "");
  if (surrounding.length < 3) return false;
  return true;
}

export interface MineClockOptions {
  readonly minEntries?: number;
  readonly maxEntries?: number;
  readonly perWorkLimit?: number;
  readonly maxPerTimeSlot?: number;
  readonly maxPerBarePhrase?: number;
  readonly maxPerPeriod?: number;
}

interface CandidateRecord {
  readonly entry: LiteraryClockEntry;
  readonly priority: number;
  readonly isBarePun: boolean;
  readonly workOrder: number;
  readonly offset: number;
}

export function mineLiteraryClock(
  works: readonly ClockWork[],
  options: MineClockOptions = {},
): LiteraryClockEntry[] {
  const minEntries = options.minEntries ?? 40;
  const maxEntries = options.maxEntries ?? 1600;
  const perWorkLimit = options.perWorkLimit ?? 16;
  const maxPerTimeSlot = options.maxPerTimeSlot ?? 28;
  const maxPerBarePhrase = options.maxPerBarePhrase ?? 8;
  const maxPerPeriod = options.maxPerPeriod ?? 64;

  const candidates: CandidateRecord[] = [];
  const seen = new Set<string>();
  const usedWorks = new Set<string>();

  for (let workOrder = 0; workOrder < works.length; workOrder += 1) {
    const work = works[workOrder]!;
    const text = work.text.replace(/\r\n?/gu, "\n");
    if (text.trim().length === 0) continue;
    const perWorkSlotSeen = new Set<string>();

    for (const match of collectMatches(text)) {
      const { before, after } = context(text, match);
      if (!isReadableQuote(before, match.phrase, after)) continue;
      const key = `${work.id}:${match.precision}:${match.time}:${match.phrase}:${before.slice(-8)}`;
      if (seen.has(key)) continue;
      const workSlotKey =
        match.precision === "period"
          ? `period:${match.period}`
          : `${match.precision}:${match.time}:${match.phrase}`;
      if (perWorkSlotSeen.has(workSlotKey)) continue;
      seen.add(key);
      perWorkSlotSeen.add(workSlotKey);

      const entry: LiteraryClockEntry = {
        workId: work.id,
        workSlug: work.slug,
        workTitle: work.title,
        authorDisplayText: work.authorDisplayText,
        quoteBefore: before,
        matchedTimePhrase: match.phrase,
        quoteAfter: after,
        time: match.time,
        precision: match.precision,
        period: match.period,
        ...(match.twelveHour ? { twelveHour: true } : {}),
      };
      candidates.push({
        entry,
        priority: match.priority,
        isBarePun: match.precision === "exact" && match.priority === 1,
        workOrder,
        offset: match.start,
      });
    }
  }

  // Sort candidates so higher-specificity clock expressions and diverse works fill slots before
  // high-frequency bare phrases (`一点`, `一时`), while still retaining playful puns within quota.
  const exactAndShichen = candidates
    .filter((c) => c.entry.precision !== "period")
    .sort((a, b) => b.priority - a.priority || a.workOrder - b.workOrder || a.offset - b.offset);
  const periodOnly = candidates
    .filter((c) => c.entry.precision === "period")
    .sort((a, b) => a.workOrder - b.workOrder || a.offset - b.offset);

  const selected: LiteraryClockEntry[] = [];
  const perWorkCounts = new Map<string, number>();
  const perTimeCounts = new Map<string, number>();
  const perBarePhraseCounts = new Map<string, number>();
  const perPeriodCounts = new Map<string, number>();
  const perPeriodPhraseCounts = new Map<string, number>();

  const takeIfAllowed = (item: CandidateRecord): boolean => {
    if (selected.length >= maxEntries) return false;
    const { entry } = item;
    const workCount = perWorkCounts.get(entry.workId) ?? 0;
    if (workCount >= perWorkLimit) return false;

    if (entry.precision === "period") {
      const periodKey = entry.period ?? "evening";
      const pCount = perPeriodCounts.get(periodKey) ?? 0;
      if (pCount >= maxPerPeriod) return false;
      const phraseBucket = `${periodKey}:${entry.matchedTimePhrase}`;
      const phraseCap = Math.max(6, Math.ceil(maxPerPeriod / 5));
      if ((perPeriodPhraseCounts.get(phraseBucket) ?? 0) >= phraseCap) return false;
      perPeriodCounts.set(periodKey, pCount + 1);
      perPeriodPhraseCounts.set(phraseBucket, (perPeriodPhraseCounts.get(phraseBucket) ?? 0) + 1);
    } else {
      const slotCount = perTimeCounts.get(entry.time) ?? 0;
      if (slotCount >= maxPerTimeSlot) return false;
      if (item.isBarePun) {
        const bareCount = perBarePhraseCounts.get(entry.matchedTimePhrase) ?? 0;
        if (bareCount >= maxPerBarePhrase) return false;
        perBarePhraseCounts.set(entry.matchedTimePhrase, bareCount + 1);
      }
      perTimeCounts.set(entry.time, slotCount + 1);
    }

    perWorkCounts.set(entry.workId, workCount + 1);
    usedWorks.add(entry.workId);
    selected.push(entry);
    return true;
  };

  for (const item of exactAndShichen) {
    takeIfAllowed(item);
  }
  for (const item of periodOnly) {
    takeIfAllowed(item);
  }

  if (selected.length < minEntries) {
    let syntheticIndex = 0;
    for (const work of works) {
      if (selected.length >= minEntries) break;
      if (usedWorks.has(work.id)) continue;
      for (const sentence of splitSentences(work.text)) {
        if (selected.length >= minEntries) break;
        const time = fallbackTime(syntheticIndex);
        syntheticIndex += 1;
        const key = `${work.id}:synthetic:${sentence.slice(0, 20)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        selected.push({
          workId: work.id,
          workSlug: work.slug,
          workTitle: work.title,
          authorDisplayText: work.authorDisplayText,
          quoteBefore: sentence.slice(0, 30),
          matchedTimePhrase: "（时刻佚失）",
          quoteAfter: "",
          time,
        });
      }
    }
  }

  return selected.slice(0, maxEntries);
}

export function clockEntryKey(entry: LiteraryClockEntry): string {
  return `${entry.workId}:${entry.time}:${entry.matchedTimePhrase}:${entry.quoteBefore.slice(-8)}`;
}

export async function writeLiteraryClock(
  filePath: string,
  entries: readonly LiteraryClockEntry[],
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify({ version: 1, entries }, null, 2)}\n`, "utf8");
}
