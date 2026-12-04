import type { HeatmapPeriodKey, MarketKey } from "@/lib/market-heatmap";

/**
 * Markdown report DSL for board heatmaps.
 *
 * A ```stock fenced block carries one report card. The block body is JSON so
 * there is exactly one grammar to validate (no "parse the sentence" ambiguity):
 *
 *   ```stock
 *   { "title": "近 20 日 涨幅前 12 板块", "period": "20d", "boards": 12, "change": ">=3%" }
 *   ```
 *
 * Keys:
 *   title    — heading shown above the map (defaults to the section heading)
 *   period   — "day" | "5d" | "10d" | "20d" | "60d" | "ytd" | "YYYY-MM-DD~YYYY-MM-DD"
 *   boards   — how many boards to render, 1..60 (default 12)
 *   change   — board filter: ">=3%" | "<=-3%" | "3%~8%" | "-8%~-3%" | "abs>=3%"
 *   market   — market universe key (default "all")
 *   sort     — "change-desc" (default) | "change-asc" | "size"
 *   stocks   — render individual stocks instead of board aggregates
 *
 * A chart block (or a stock block) can also hold a drawing command:
 *
 *   c zdfb             涨跌分布柱状图，统计最新交易日
 *   c zdfb 2022-11-01  统计指定交易日
 *   c zttj             涨停统计（连板 / 流通市值 / 近 365 日回撤）
 *   c zttj -10         从最近交易日往前数第 10 个交易日
 */

export const reportPeriodPresets = ["day", "5d", "10d", "20d", "60d", "ytd"] as const;
export type ReportPeriodPreset = (typeof reportPeriodPresets)[number];

export type ReportSort = "change-desc" | "change-asc" | "size";

/** board: 板块聚合；stocks: 单只股票的排名。 */
export type ReportScope = "boards" | "stocks";

export type ReportChangeFilter = {
  min: number | null;
  max: number | null;
  absolute: boolean;
};

export type ReportInstruction = {
  title: string;
  scope: ReportScope;
  periodLabel: string;
  /** Either a preset (relative window) or an explicit start/end day pair. */
  days: number | null;
  range: { start: string; end: string } | null;
  /**
   * 单日快照：往前数第 N 个交易日（今天算第 1 个）。j - -4 就是「往前第 4 个
   * 交易日那一天」，不是「近 4 个交易日」—— 前端没有交易日历，换算交给后端。
   */
  offset: number | null;
  boards: number;
  change: ReportChangeFilter | null;
  market: MarketKey;
  sort: ReportSort;
  /** Start/end used for the section heading, filled once resolved. */
  sourceLine: string;
};

export type ZdfbInstruction = {
  kind: "zdfb";
  target: ChartTarget;
};

/**
 * c zdfb / c zttj 共用的日期参数（薄翻译层）：
 *
 *   缺省      最近一个交易日
 *   -1        最近一个交易日；-N 是从最近交易日往前数第 N 个交易日
 *   4-27      本年度 4/27；若该日期晚于今天则取上一年（11-27 在今天 11-07 之后 => 去年 11-27）
 *   24-9-5    2024/9/5（两位年份按 20xx）
 *   2022-11-01 / 20221101  显式日期
 *
 * -N 交给后端按交易日历解析：前端没有本地交易日历，按自然日减会错过周末和节假日。
 */
export type ChartTarget =
  | { kind: "latest" }
  | { kind: "offset"; offset: number }
  | { kind: "date"; date: string };

export type ZttjInstruction = { kind: "zttj"; target: ChartTarget };

export type ChartInstruction = ZdfbInstruction | ZttjInstruction;

export type ParsedInstruction = {
  instruction: ReportInstruction;
  chart: ChartInstruction | null;
  error: string | null;
};

export type ParsedReportCard = {
  id: string;
  heading: string;
  /** Raw block body; the API re-parses it so client and server share one grammar. */
  body: string;
  /** board/stocks render a treemap, zdfb 涨跌分布, zttj 涨停统计. */
  kind: "board" | "stocks" | "zdfb" | "zttj";
  instruction: ReportInstruction;
  chart: ChartInstruction | null;
  error: string | null;
};

const periodPresetDays: Record<Exclude<ReportPeriodPreset, "day" | "ytd">, number> = {
  "5d": 5,
  "10d": 10,
  "20d": 20,
  "60d": 60,
};

const defaultBoards = 12;
const maxBoards = 60;
const defaultStocks = 10;
const maxStocks = 200;
const defaultMarket: MarketKey = "all";

function isMarketKeyLike(value: string): value is MarketKey {
  return ["all", "sse", "szse", "hs300", "zza50", "zza500", "main", "cyb", "kcb"].includes(value);
}

function parsePeriod(raw: string): Pick<ReportInstruction, "days" | "range" | "periodLabel"> | { error: string } {
  const value = raw.trim();
  if (value === "day") {
    return { days: 1, range: null, periodLabel: "当日" };
  }
  if (value === "ytd") {
    const year = new Date().getFullYear();
    return { days: null, range: { start: `${year}-01-01`, end: "today" }, periodLabel: "今年以来" };
  }
  if ((reportPeriodPresets as readonly string[]).includes(value)) {
    const days = periodPresetDays[value as Exclude<ReportPeriodPreset, "day" | "ytd">];
    return { days, range: null, periodLabel: tradingDayLabel(days) };
  }

  const rangeMatch = /^(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})$/.exec(value);
  if (rangeMatch) {
    return {
      days: null,
      range: { start: rangeMatch[1], end: rangeMatch[2] },
      periodLabel: `${rangeMatch[1]} ~ ${rangeMatch[2]}`,
    };
  }

  return { error: `period 只支持 day / 5d / 10d / 20d / 60d / ytd / YYYY-MM-DD~YYYY-MM-DD，收到 "${raw}"` };
}

export function parseChangeFilter(raw: string): ReportChangeFilter | { error: string } {
  const value = raw.replace(/\s+/g, "");
  const absMatch = /^abs(>=|<=)(-?\d+(?:\.\d+)?)%$/.exec(value);
  if (absMatch) {
    const bound = Math.abs(Number(absMatch[2]));
    return absMatch[1] === ">=" ? { min: bound, max: null, absolute: true } : { min: null, max: bound, absolute: true };
  }

  const boundMatch = /^(>=|<=|>|<)(-?\d+(?:\.\d+)?)%$/.exec(value);
  if (boundMatch) {
    const bound = Number(boundMatch[2]);
    switch (boundMatch[1]) {
      case ">=":
        return { min: bound, max: null, absolute: false };
      case ">":
        return { min: bound, max: null, absolute: false };
      case "<=":
        return { min: null, max: bound, absolute: false };
      default:
        return { min: null, max: bound, absolute: false };
    }
  }

  const spanMatch = /^(-?\d+(?:\.\d+)?)%?~(-?\d+(?:\.\d+)?)%$/.exec(value);
  if (spanMatch) {
    const min = Number(spanMatch[1]);
    const max = Number(spanMatch[2]);
    return min <= max
      ? { min, max, absolute: false }
      : { error: `change 区间起点必须不大于终点："${raw}"` };
  }

  return { error: `change 写法支持 ">=3%"、"<=-3%"、"3%~8%"、"abs>=3%"，收到 "${raw}"` };
}

function todayInput() {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function toStockdbDay(input: string) {
  // Local calendar day, not UTC: before 08:00 Beijing time toISOString() is yesterday.
  return (input === "today" ? todayInput() : input).replaceAll("-", "");
}

type DslDateSpan =
  | { kind: "days"; days: number; label: string }
  | { kind: "offset"; offset: number; label: string }
  | { kind: "range"; range: { start: string; end: string }; label: string };

function pad2(value: number) {
  return String(value).padStart(2, "0");
}

/**
 * "-N" counts *trading* days, never calendar days. The label says so, otherwise
 * "近 5 日" reads like a calendar week and invites the 20260631-style arithmetic.
 * N=1 is the latest trading day, i.e. the same window as period "day".
 */
function tradingDayLabel(days: number) {
  return days === 1 ? "当日" : `近 ${days} 个交易日`;
}

/** 单日快照的标签：-4 读作「往前第 4 个交易日」，不当成区间。 */
function offsetDayLabel(offset: number) {
  return offset === 1 ? "当日" : `往前第 ${offset} 个交易日`;
}

function clampYear(year: number) {
  // Four-digit years are used as is; two-digit years are 2000-based (24 -> 2024).
  return year >= 100 ? year : 2000 + year;
}

/**
 * Video DSL date half: `-4` (the 4th trading day counting back from today) or
 * `4-27,7-1` / `24-9-5,25-7-1`.
 *
 * Rules, as specified:
 *   -4             往前数第 4 个交易日（今天算第 1 个）**那一天的快照**，不是近 4 日
 *   20d            最近 20 个交易日（区间涨跌）；区间只能用这种写法或显式日期
 *   4-27,7-1       本年度 4/27 至本年度 7/1
 *   11-27,7-1      上一年 11/27 至本年度 7/1（右端早于左端则跨到次年）
 *   24-9-5,25-7-1  2024/9/5 至 2025/7/1
 *   4-27,          本年度 4/27 至今天
 */
function parseDslDateSpan(raw: string): DslDateSpan | { error: string } {
  const value = raw.trim();
  // 区间写法：j - 20d（最近 20 个交易日）—— 与单日的 -20 区分开。
  const preset = /^(\d{1,3})d$/i.exec(value);
  if (preset) {
    const days = Number(preset[1]);
    if (days < 1 || days > 400) {
      return { error: `日期参数里的交易日数量需在 1~400，收到 ${days}` };
    }
    return { kind: "days", days, label: tradingDayLabel(days) };
  }

  const lastDays = /^-(\d{1,3}),?$/.exec(value);
  if (lastDays) {
    const offset = Number(lastDays[1]);
    if (offset < 1 || offset > 400) {
      return { error: `日期参数里的交易日数量需在 1~400，收到 ${offset}` };
    }
    return { kind: "offset", offset, label: offsetDayLabel(offset) };
  }

  const parts = value.replace(/,\s*$/, ',').split(',');
  if (parts.length > 2) {
    return { error: "日期参数格式：-20 或 4-27,7-1（起止用逗号分隔）" };
  }

  const parseOne = (text: string, fallbackYear: number | null) => {
    const match = /^(?:(\d{2}|\d{4})-)?(\d{1,2})-(\d{1,2})$/.exec(text.trim());
    if (!match) {
      return null;
    }
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) {
      return null;
    }
    const year = match[1] ? clampYear(Number(match[1])) : fallbackYear;
    return { year, month, day, explicitYear: Boolean(match[1]) };
  };

  const currentYear = new Date().getFullYear();
  const startPart = parseOne(parts[0], currentYear);
  if (!startPart || startPart.year === null) {
    return { error: `日期参数无法解析："${parts[0]}"` };
  }

  const hasEnd = parts.length === 2 && parts[1].trim().length > 0;
  const startDateOf = (year: number) => `${year}-${pad2(startPart.month)}-${pad2(startPart.day)}`;

  if (!hasEnd) {
    return { kind: "range", range: { start: startDateOf(startPart.year), end: "today" }, label: `${startDateOf(startPart.year)} ~ 最新` };
  }

  const parsedEnd = parseOne(parts[1], currentYear);
  if (!parsedEnd || parsedEnd.year === null) {
    return { error: `结束日期无法解析："${parts[1]}"` };
  }

  // Bare M-D on either side means the current year. When that puts the end before
  // the start, the start belongs to the previous year (11-27,7-1 => last Nov -> this Jul).
  let startYear = startPart.year;
  const endYear = parsedEnd.year;
  const endDateOf = (year: number) => `${year}-${pad2(parsedEnd.month)}-${pad2(parsedEnd.day)}`;
  const endsBeforeStart =
    parsedEnd.month < startPart.month ||
    (parsedEnd.month === startPart.month && parsedEnd.day < startPart.day);
  if (endsBeforeStart && startYear >= endYear) {
    startYear -= 1;
  }

  const startDate = startDateOf(startYear);
  const endDate = endDateOf(endYear);return { kind: "range", range: { start: startDate, end: endDate }, label: `${startDate} ~ ${endDate}` };
}

function formatIsoDate(year: number, month: number, day: number) {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** 校验月日是否真实存在（春节没有 2/30，闰年才允许 2/29）。 */
function isValidMonthDay(year: number, month: number, day: number) {
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

/**
 * c zdfb / c zttj 的日期参数。today 可注入，单测不依赖当天日期。
 *
 *   缺省 / -1   最近一个交易日；-N 是往前数第 N 个交易日
 *   4-27        本年度 4/27；晚于今天则取上一年
 *   24-9-5      2024/9/5（两位年份按 20xx）
 *   2022-11-01  显式日期；也接受紧凑写法 20221101
 */
export function parseChartTarget(
  raw: string | undefined,
  today: string = todayInput()
): ChartTarget | { error: string } {
  // c zdfb -10, / c zttj -10, 末尾的逗号只是口语里的分隔符，和 j 指令一样容忍它。
  const value = (raw ?? "").trim().replace(/,$/, "");
  if (!value) {
    return { kind: "latest" };
  }

  const offsetMatch = /^-(\d{1,3})$/.exec(value);
  if (offsetMatch) {
    const offset = Number(offsetMatch[1]);
    if (offset < 1 || offset > 400) {
      return { error: `日期参数 -N 的 N 需在 1~400，收到 ${offset}` };
    }
    return { kind: "offset", offset };
  }

  // 紧凑写法 20221101 与显式 2022-11-01 等价。
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (compact) {
    return explicitDate(Number(compact[1]), Number(compact[2]), Number(compact[3]), value);
  }

  // 4-27 是月-日，24-9-5 是两位年份的完整日期：按段数区分，不靠猜。
  const parts = value.split("-");
  if (parts.length === 2) {
    const month = Number(parts[0]);
    const day = Number(parts[1]);
    if (!Number.isInteger(month) || !Number.isInteger(day)) {
      return { error: `日期参数无法解析："${value}"` };
    }
    const currentYear = Number(today.slice(0, 4));
    let year = currentYear;
    const candidate = formatIsoDate(year, month, day);
    // 用户口径：11-27 在今天之后 => 去年 11-27。
    if (candidate > today) {
      year -= 1;
    }
    if (!isValidMonthDay(year, month, day)) {
      return { error: `日期不存在："${value}"（${formatIsoDate(year, month, day)}）` };
    }
    return { kind: "date", date: formatIsoDate(year, month, day) };
  }

  const dashed = /^(\d{2}|\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  if (dashed) {
    const year = dashed[1].length === 4 ? Number(dashed[1]) : 2000 + Number(dashed[1]);
    return explicitDate(year, Number(dashed[2]), Number(dashed[3]), value);
  }

  return { error: `日期写法支持 -10、4-27、24-9-5、2022-11-01，收到 "${value}"` };
}

function explicitDate(year: number, month: number, day: number, raw: string): ChartTarget | { error: string } {
  if (!isValidMonthDay(year, month, day)) {
    return { error: `日期不存在："${raw}"` };
  }
  return { kind: "date", date: formatIsoDate(year, month, day) };
}

/**
 * Drawing DSL (薄翻译层): `c` is the chart verb, the next token picks the chart.
 *
 *   c zdfb             涨跌分布，统计最新交易日
 *   c zdfb -10         涨跌分布，从最近交易日往前数第 10 个交易日
 *   c zdfb 2022-11-01  涨跌分布，统计指定交易日
 *   c zttj             涨停统计，统计最新交易日
 *   c zttj -10         涨停统计，从最近交易日往前数第 10 个交易日
 *   c zttj 4-27        涨停统计，本年度 4/27（晚于今天则取上一年）
 */
export function parseChartDsl(
  raw: string
): { chart: ChartInstruction | null; error: string | null } | null {
  const text = raw.replace(/\r/g, "").trim();
  if (!/^c(\s|$)/.test(text)) {
    return null;
  }

  const body = text.replace(/^c/, "").trim();
  const match = /^(\S+)(?:\s+(\S+))?$/.exec(body);
  if (!match) {
    return {
      chart: null,
      error: "c 指令格式：c zdfb [日期] 或 c zttj [日期]，例如 c zttj -10",
    };
  }

  const kind = match[1].toLowerCase();
  if (kind !== "zdfb" && kind !== "zttj") {
    return {
      chart: null,
      error: `暂不支持的图表 "${match[1]}"，目前支持 zdfb（涨跌分布）与 zttj（涨停统计）`,
    };
  }

  // 两种图表共用一套日期语法：缺省最近交易日、-N 交易日偏移、4-27、24-9-5、显式日期。
  const target = parseChartTarget(match[2]);
  if ("error" in target) {
    return { chart: null, error: target.error };
  }
  return kind === "zttj"
    ? { chart: { kind: "zttj", target }, error: null }
    : { chart: { kind: "zdfb", target }, error: null };
}

/**
 * One-line DSL from the reference video:
 *
 *   j - -4 @5        往前数第 4 个交易日（今天算第 1 个）**那一天**，按涨幅取前 5 个板块
 *   j - 4-27,7-1 .8  4/27 ~ 7/1，按跌幅取前 8 个板块
 *
 * `j` + `-` separator, then the date span, then `@N` (gainers) or `.N` (losers).
 * The marker is optional and defaults to gainers.
 *
 * `-N` 是**单日快照**，不是「近 N 个交易日」：-4 只统计那一天自身的涨跌幅。
 * 想要一段区间就写 `20d`（最近 20 个交易日）或 `4-27,7-1`（显式起止）。
 */
export function parseStockDsl(raw: string): { instruction: ReportInstruction; error: string | null } | null {
  const text = raw.replace(/\r/g, '').trim();
  if (!/^j(\s|$)/.test(text)) {
    return null;
  }

  const body = text.replace(/^j/, '').trim();
  // "%" 紧跟 j：画个股热力图；其余语法（日期跨度 / @N / .N）与板块一致。
  const scope: ReportScope = /^%/.test(body) ? "stocks" : "boards";
  const scopeBody = scope === "stocks" ? body.replace(/^%\s*/, "") : body;
  // 板块写法的第一个 "-" 只是分隔符（j - -20,）；个股写法 j % -20, 里 "-20," 本身就是日期，
  // 所以只在 "-" 后跟空白时才剥掉分隔符。
  const payload = /^-\s/.test(scopeBody) ? scopeBody.replace(/^-\s*/, "") : scopeBody;
  const match = /^(.*?)(?:\s*([@.])\s*(\d{1,3}))?\s*$/.exec(payload);
  if (!match) {
    return { instruction: defaultInstruction(scope), error: "j 指令格式：j - -20, @5 或 j % -20, @10" };
  }

  const datePart = match[1].trim();
  const marker = match[2];
  const limit = scope === "stocks" ? maxStocks : maxBoards;
  const count = match[3] ? Number(match[3]) : scope === "stocks" ? defaultStocks : defaultBoards;

  const span = parseDslDateSpan(datePart);
  if ("error" in span) {
    return { instruction: defaultInstruction(scope), error: span.error };
  }
  if (!Number.isInteger(count) || count < 1 || count > limit) {
    return {
      instruction: defaultInstruction(scope),
      error: `${scope === "stocks" ? "显示股票数量" : "显示板块数量"}需在 1~${limit}，收到 ${match[3]}`,
    };
  }

  const instruction: ReportInstruction = {
    ...defaultInstruction(scope),
    days: span.kind === "days" ? span.days : null,
    range: span.kind === "range" ? span.range : null,
    offset: span.kind === "offset" ? span.offset : null,
    periodLabel: span.label,
    boards: count,
    sort: marker === "." ? "change-asc" : "change-desc",
  };
  return { instruction, error: null };
}

function defaultInstruction(scope: ReportScope = "boards"): ReportInstruction {
  return {
    title: scope === "stocks" ? "个股热力图" : "板块热力图",
    scope,
    periodLabel: "近 20 个交易日",
    days: 20,
    range: null,
    offset: null,
    boards: defaultBoards,
    change: null,
    market: defaultMarket,
    sort: "change-desc",
    sourceLine: "",
  };
}
export function parseInstructionBody(body: string, heading: string): ParsedInstruction {
  const base: ReportInstruction = {
    title: heading || "板块热力图",
    scope: "boards",
    periodLabel: "近 20 个交易日",
    days: 20,
    range: null,
    offset: null,
    boards: defaultBoards,
    change: null,
    market: defaultMarket,
    sort: "change-desc",
    sourceLine: "",
  };

  const trimmed = body.trim();
  if (!trimmed) {
    return { instruction: base, chart: null, error: null };
  }

  // c 指令先判：'c' 开头的 JSON 不存在，与 j 一样可以安全前置。
  if (/^c(\s|$)/.test(trimmed)) {
    const chart = parseChartDsl(trimmed);
    if (!chart) {
      return { instruction: base, chart: null, error: "无法解析 c 指令" };
    }
    return { instruction: base, chart: chart.chart, error: chart.error };
  }

  // Two accepted grammars in one block: the JSON form, or the compact video DSL
  // (j - -20, @5). JSON is tried first because it can never start with 'j'.
  if (/^j(\s|$)/.test(trimmed)) {
    const dsl = parseStockDsl(trimmed);
    if (!dsl) {
      return { instruction: base, chart: null, error: "无法解析 stock 代码块" };
    }
    const withTitle: ReportInstruction = {
      ...dsl.instruction,
      title: dsl.instruction.scope === "stocks" ? heading || "个股热力图" : base.title,
    };
    withTitle.sourceLine = withTitle.periodLabel;
    return { instruction: withTitle, chart: null, error: dsl.error };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return {
      instruction: base,
      chart: null,
      error: 'stock 代码块要么是 JSON（{ "period": "20d", "boards": 12 }），要么是 j 指令（j - -20, @5）',
    };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { instruction: base, chart: null, error: "stock 代码块必须是 JSON 对象" };
  }

  const record = raw as Record<string, unknown>;
  const instruction: ReportInstruction = { ...base };
  const errors: string[] = [];

  if (typeof record.title === "string" && record.title.trim()) {
    instruction.title = record.title.trim();
  }

  if (record.stocks !== undefined) {
    if (record.stocks === true) {
      instruction.scope = "stocks";
      instruction.title = heading || "个股热力图";
    } else if (record.stocks !== false) {
      errors.push("stocks 必须是布尔值");
    }
  }

  if (record.scope !== undefined) {
    if (record.scope === "boards" || record.scope === "stocks") {
      instruction.scope = record.scope;
      instruction.title = heading || (record.scope === "stocks" ? "个股热力图" : "板块热力图");
    } else {
      errors.push('scope 只支持 "boards" / "stocks"');
    }
  }

  if (record.period !== undefined) {
    if (typeof record.period !== "string") {
      errors.push("period 必须是字符串");
    } else {
      const parsed = parsePeriod(record.period);
      if ("error" in parsed) {
        errors.push(parsed.error);
      } else {
        instruction.days = parsed.days;
        instruction.range = parsed.range;
        instruction.offset = null;
        instruction.periodLabel = parsed.periodLabel;
      }
    }
  }

  if (record.boards !== undefined) {
    const boards = Number(record.boards);
    const limit = instruction.scope === "stocks" ? maxStocks : maxBoards;
    if (!Number.isInteger(boards) || boards < 1 || boards > limit) {
      errors.push(
        `${instruction.scope === "stocks" ? "boards（股票数）" : "boards"} 必须是 1~${limit} 的整数`
      );
    } else {
      instruction.boards = boards;
    }
  }

  if (record.change !== undefined) {
    if (typeof record.change !== "string") {
      errors.push("change 必须是字符串");
    } else {
      const parsed = parseChangeFilter(record.change);
      if ("error" in parsed) {
        errors.push(parsed.error);
      } else {
        instruction.change = parsed;
      }
    }
  }

  if (record.market !== undefined) {
    if (typeof record.market !== "string" || !isMarketKeyLike(record.market)) {
      errors.push(`market 只支持 ${["all", "sse", "szse", "hs300", "zza50", "zza500", "main", "cyb", "kcb"].join(" / ")}`);
    } else {
      instruction.market = record.market;
    }
  }

  if (record.sort !== undefined) {
    if (record.sort === "change-desc" || record.sort === "change-asc" || record.sort === "size") {
      instruction.sort = record.sort;
    } else {
      errors.push('sort 只支持 "change-desc" / "change-asc" / "size"');
    }
  }

  const start = instruction.range?.start ?? "";
  const end = instruction.range?.end ?? "";
  instruction.sourceLine =
    start && end
      ? `${start} ~ ${end === "today" ? "最新交易日" : end}`
      : instruction.periodLabel;

  return { instruction, chart: null, error: errors.length > 0 ? errors.join("；") : null };
}

/**
 * Split a markdown document into report cards. ```stock and ```chart fences become
 * cards; the closest preceding heading supplies the fallback title. Unknown fences
 * are ignored so the document can hold prose, tables and other diagrams.
 */
export function parseReportMarkdown(markdown: string): ParsedReportCard[] {
  const lines = markdown.split(/\r?\n/);
  const cards: ParsedReportCard[] = [];
  let heading = "";
  let index = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const headingMatch = /^#{1,6}\s+(.*)$/.exec(line.trim());
    if (headingMatch) {
      heading = headingMatch[1].trim();
      continue;
    }

    const fenceMatch = /^```(stock|chart)\b/.exec(line.trim());
    if (!fenceMatch) {
      continue;
    }

    const body: string[] = [];
    let closed = false;
    for (let j = i + 1; j < lines.length; j += 1) {
      if (/^```\s*$/.test(lines[j].trim())) {
        closed = true;
        i = j;
        break;
      }
      body.push(lines[j]);
    }

    const bodyText = body.join("\n");
    const parsed = parseInstructionBody(bodyText, heading);
    // The fence name (chart) and the c verb both mean "drawing": a bad c command
    // must surface as an error on the chart card, not silently become a board map.
    const chartFence = fenceMatch[1] === "chart";
    const hasChartCommand = /^c(\s|$)/.test(bodyText.trim());
    const isChart = chartFence || hasChartCommand;
    const error =
      chartFence && !hasChartCommand
        ? parsed.error ?? "chart 代码块只接受 c 指令，例如 c zdfb / c zttj"
        : parsed.error;
    cards.push({
      id: `card-${index++}`,
      heading: heading || parsed.instruction.title,
      body: bodyText,
      kind: isChart ? parsed.chart?.kind ?? "zdfb" : parsed.instruction.scope === "stocks" ? "stocks" : "board",
      instruction: parsed.instruction,
      chart: parsed.chart,
      error: closed ? error : error ?? "代码块缺少闭合的 ```",
    });
  }

  return cards;
}

export function changeFilterMatches(changePct: number, filter: ReportChangeFilter | null) {
  if (!filter) {
    return true;
  }
  const value = filter.absolute ? Math.abs(changePct) : changePct;
  if (filter.min !== null && value < filter.min) {
    return false;
  }
  if (filter.max !== null && value > filter.max) {
    return false;
  }
  return true;
}

export function describeInstruction(instruction: ReportInstruction) {
  const noun = instruction.scope === "stocks" ? "只股票" : "个板块";
  const parts = [instruction.periodLabel, `前 ${instruction.boards} ${noun}`];
  if (instruction.change) {
    const { min, max, absolute } = instruction.change;
    if (absolute) {
      parts.push(`|涨跌| ${max === null ? `≥${min}%` : `≤${max}%`}`);
    } else if (min !== null && max !== null) {
      parts.push(`${min}% ~ ${max}%`);
    } else if (min !== null) {
      parts.push(`≥ ${min}%`);
    } else {
      parts.push(`≤ ${max}%`);
    }
  }
  parts.push(instruction.sort === "size" ? "按成交额" : instruction.sort === "change-asc" ? "涨幅升序" : "涨幅降序");
  return parts.join(" · ");
}

export function periodQueryFor(instruction: ReportInstruction) {
  if (instruction.offset !== null) {
    return { offset: String(instruction.offset) };
  }
  if (instruction.days !== null) {
    return { days: String(instruction.days) };
  }
  if (instruction.range) {
    return { start: toStockdbDay(instruction.range.start), end: toStockdbDay(instruction.range.end) };
  }
  return { days: "20" };
}

export type { HeatmapPeriodKey };
